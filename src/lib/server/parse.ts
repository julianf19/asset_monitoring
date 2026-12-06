// Turns what the Teltonika router POSTs into (name, time, value) samples.
//
// Teltonika does not document the exact JSON its "Data to Server → Modbus" input produces, and the
// keys depend on which values are ticked in the data input. So this parser is deliberately loose:
//
// 1. Records: any object with a request-name key and a data key, e.g.
//      {"TS":"1732540800","Name":"flow_temp","Data":"[352]"}
//    possibly nested in arrays or under {"input1": [...]}. The data can be a number, a numeric
//    string, a JSON string ("[352]"), an array (several registers → name_0, name_1, ...) or an
//    object ({"1": 352} → name_1).
// 2. Flat objects of numbers, e.g. {"flow_temp": 35.2, "ts": 1732540800} (custom format, or
//    curl tests).
//
// Every raw body is stored too (see db.ts), so a payload this misses can be inspected on /raw.

export type Sample = { name: string; ts: number; value: number };
/** One request's result as sent: values in order, with the suffix each would get as a sample. */
export type Rec = { name: string; ts: number; values: [string, number][] };

const NAME_KEYS = /^(request[ _-]?name|name|request|rn)$/i;
const DATA_KEYS = /^(register[ _-]?data|data|value|values|raw[ _-]?data)$/i;
const TIME_KEYS = /^(ts|time|timestamp|date|datetime)$/i;
// Metadata the router may add next to the values; never stored as readings.
const META_KEYS = /^(id|sid|st|ip|addr|address|size|data[ _-]?size|server.*|start.*|full.*)$/i;

/** Seconds since epoch, or undefined if the value is not a plausible timestamp. */
export function parseTime(v: unknown, now: number): number | undefined {
	let t: number | undefined;
	if (typeof v === 'number') t = v;
	else if (typeof v === 'string' && v.trim() !== '') {
		const s = v.trim();
		if (/^\d+(\.\d+)?$/.test(s)) t = Number(s);
		else {
			// "25/11/2026 14:00:00" (Day/Month/Year) → ISO order first.
			const dmy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})[ T](.*)$/);
			const iso = dmy ? `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')} ${dmy[4]}` : s;
			// "2026-11-25 14:00:00" (router local time, no zone) or ISO 8601.
			const ms = Date.parse(iso.includes('T') ? iso : iso.replace(' ', 'T'));
			if (!Number.isNaN(ms)) t = ms / 1000;
		}
	}
	if (t === undefined) return undefined;
	if (t > 1e12) t = t / 1000; // milliseconds
	t = Math.floor(t);
	// Reject a router clock that is unset (1970) or ahead of us; fall back to receive time.
	if (t < 1_577_836_800 || t > now + 300) return undefined;
	return t;
}

function toNumber(v: unknown): number | undefined {
	if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
	if (typeof v === 'boolean') return v ? 1 : 0;
	if (typeof v === 'string') {
		const s = v.trim();
		if (s === '' || /^n\/?a$/i.test(s)) return undefined;
		const n = Number(s);
		return Number.isFinite(n) ? n : undefined;
	}
	return undefined;
}

/** Expands one data value into [suffix, number] pairs ('' for a single value). */
function expandData(v: unknown): [string, number][] {
	if (typeof v === 'string') {
		const s = v.trim();
		if (s.startsWith('[') || s.startsWith('{')) {
			try {
				return expandData(JSON.parse(s));
			} catch {
				// "[352, 120" or similar: fall through to space/comma separated numbers
			}
		}
		const parts = s.replace(/^\[|\]$/g, '').split(/[\s,;]+/).filter(Boolean);
		if (parts.length > 1) return expandData(parts);
	}
	if (Array.isArray(v)) {
		if (v.length === 1) return expandData(v[0]);
		return v.flatMap((x, i) => expandData(x).map(([k, n]) => [`_${i}${k}`, n] as [string, number]));
	}
	if (v && typeof v === 'object') {
		const entries = Object.entries(v);
		if (entries.length === 1) return expandData(entries[0][1]);
		return entries.flatMap(([key, x]) =>
			expandData(x).map(([k, n]) => [`_${key}${k}`, n] as [string, number])
		);
	}
	const n = toNumber(v);
	return n === undefined ? [] : [['', n]];
}

function findKey(obj: Record<string, unknown>, re: RegExp): string | undefined {
	return Object.keys(obj).find((k) => re.test(k));
}

function walk(node: unknown, now: number, out: Rec[], inheritedTs?: number) {
	if (Array.isArray(node)) {
		for (const x of node) walk(x, now, out, inheritedTs);
		return;
	}
	if (!node || typeof node !== 'object') return;
	const obj = node as Record<string, unknown>;

	const timeKey = findKey(obj, TIME_KEYS);
	const ts = (timeKey && parseTime(obj[timeKey], now)) || inheritedTs || now;

	const nameKey = findKey(obj, NAME_KEYS);
	const dataKey = findKey(obj, DATA_KEYS);
	if (nameKey && dataKey && typeof obj[nameKey] === 'string') {
		const name = (obj[nameKey] as string).trim();
		out.push({ name, ts, values: expandData(obj[dataKey]) });
		return;
	}

	// Flat object of numbers ({"flow_temp": 35.2}); objects/arrays inside are walked further.
	for (const [k, v] of Object.entries(obj)) {
		if (k === timeKey || META_KEYS.test(k)) continue;
		if (v && typeof v === 'object') walk(v, now, out, ts);
		else {
			const n = toNumber(v);
			if (n !== undefined) out.push({ name: k, ts, values: [['', n]] });
		}
	}
}

export function parseRecords(body: string, now = Math.floor(Date.now() / 1000)): Rec[] {
	let json: unknown;
	try {
		json = JSON.parse(body);
	} catch {
		// Some RUTOS versions send several JSON objects one after another, or one per line.
		const parts = body.match(/\{[^{}]*\}/g);
		if (!parts) return [];
		json = parts.flatMap((p) => {
			try {
				return [JSON.parse(p)];
			} catch {
				return [];
			}
		});
	}
	const out: Rec[] = [];
	walk(json, now, out);
	return out.filter((r) => r.name.length > 0 && r.name.length <= 100 && r.values.length > 0);
}

/** Every value as its own sample; a multi-value record gives name_0, name_1, ... */
export function toSamples(recs: Rec[]): Sample[] {
	return recs.flatMap((r) => r.values.map(([suffix, value]) => ({ name: r.name + suffix, ts: r.ts, value })));
}

export function parsePayload(body: string, now = Math.floor(Date.now() / 1000)): Sample[] {
	return toSamples(parseRecords(body, now));
}
