// Pretends to be the Teltonika router: posts the heat pump's raw register blocks every minute.
//
//   node scripts/simulate.mjs [url] [--backfill hours]
//
// URL defaults to http://localhost:5173/api/ingest; the token comes from INGEST_TOKEN.
// --backfill 48 first sends 48 h of history (one point a minute), then one reading a minute live.

const args = process.argv.slice(2);
const url = args.find((a) => a.startsWith('http')) ?? 'http://localhost:5173/api/ingest';
const backfillIdx = args.indexOf('--backfill');
const backfillHours = backfillIdx >= 0 ? Number(args[backfillIdx + 1]) : 0;
const token = process.env.INGEST_TOKEN ?? 'dev-token';

// The three raw blocks of the Haier R290 (see src/lib/points.ts), as the router sends them.
// Index = manual register number - block start (40101, 40151, 40201).
function blocks(ts) {
	const day = Math.sin(((ts % 86400) / 86400) * 2 * Math.PI - Math.PI / 2); // -1 at night, 1 mid-day
	const outdoor = 40 + 70 * day + 8 * Math.sin(ts / 5000); // tenths of °C, dips below 0
	const running = Math.sin(ts / 1700) > -0.3; // compressor cycles
	const out = running ? 350 - outdoor * 0.4 + 10 * Math.sin(ts / 600) : 280;
	const hp1 = new Array(50).fill(0);
	const hp2 = new Array(50).fill(0);
	const hp3 = new Array(5).fill(0);
	Object.assign(hp1, { 0: 1, 1: 8, 2: 57, 6: 90, 31: running ? 1 : 0, 40: outdoor, 46: 435 + 20 * Math.sin(ts / 20000) });
	const power = running ? 1200 + 300 * Math.sin(ts / 900) : 15;
	Object.assign(hp2, {
		0: out - (running ? 50 : 5), 1: out, 2: 2,
		6: running ? 1150 : 700, 7: running ? 430 : 650, 8: running ? 600 : 0, 9: running ? 505 : 0,
		10: running ? 470 : 250, 11: running ? 50 : 80, 12: 130, 13: 278, 14: 438,
		40: running ? 182 : 0, 41: 12, 42: running ? 24 : 0, 43: power / 230 * 10, 44: 0, 45: power
	});
	return [['hp1', hp1], ['hp2', hp2], ['hp3', hp3]].map(([Name, r]) => ({
		TS: String(ts), ID: '1', Name, Data: JSON.stringify(r.map((v) => Math.round(v) & 0xffff))
	}));
}

function reading(ts) {
	return blocks(ts);
}

async function post(records) {
	const res = await fetch(url, {
		method: 'POST',
		headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
		body: JSON.stringify(records)
	});
	if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
	return res.json();
}

const now = Math.floor(Date.now() / 1000);
if (backfillHours > 0) {
	const batch = [];
	for (let ts = now - backfillHours * 3600; ts < now; ts += 60) {
		batch.push(...reading(ts));
		if (batch.length >= 200) await post(batch.splice(0));
	}
	if (batch.length) await post(batch);
	console.log(`backfilled ${backfillHours} h`);
}

const tick = async () => console.log(new Date().toISOString(), await post(reading(Math.floor(Date.now() / 1000))));
await tick();
if (!args.includes('--once')) setInterval(tick, 60_000);
