// Raw Modbus registers → real values, following the map in $lib/points.
import { createHash } from 'node:crypto';
import { BLOCKS, POINTS, type Point } from '$lib/points';

/** Registers as unsigned 16-bit words, whatever 16-bit type the router was set to. */
export function toWords(values: number[]): number[] {
	return values.map((v) => (Math.trunc(v) & 0xffff) >>> 0);
}

/** Decodes one point from a block's words, or undefined if its registers are not in the block. */
export function decodePoint(words: number[], start: number, p: Point): number | undefined {
	if (p.register === undefined) return undefined;
	const i = p.register - start;
	const type = p.type ?? 'int16';
	const wide = type === 'int32' || type === 'uint32' || type === 'float32';
	if (i < 0 || i + (wide ? 1 : 0) >= words.length) return undefined;

	let v: number;
	if (p.bit !== undefined) v = (words[i] >> p.bit) & 1;
	else if (type === 'uint16') v = words[i];
	else if (type === 'int16') v = words[i] >= 0x8000 ? words[i] - 0x10000 : words[i];
	else {
		const [hi, lo] = p.lowWordFirst ? [words[i + 1], words[i]] : [words[i], words[i + 1]];
		const u = hi * 0x10000 + lo;
		if (type === 'uint32') v = u;
		else if (type === 'int32') v = u >= 0x80000000 ? u - 0x100000000 : u;
		else {
			const dv = new DataView(new ArrayBuffer(4));
			dv.setUint32(0, u);
			v = dv.getFloat32(0);
			if (!Number.isFinite(v)) return undefined;
		}
	}
	return v * (p.scale ?? 1) + (p.offset ?? 0);
}

/** All points that come from the given block, decoded. */
export function decodeBlock(block: string, words: number[]): [string, number][] {
	const b = BLOCKS[block];
	if (!b) return [];
	const out: [string, number][] = [];
	for (const [name, p] of Object.entries(POINTS)) {
		if (p.block !== block) continue;
		const v = decodePoint(words, b.start, p);
		if (v !== undefined) out.push([name, v]);
	}
	return out;
}

/** Changes whenever anything that affects decoding changes (not labels or units). */
export function mapHash(): string {
	const decoding = Object.entries(POINTS)
		.filter(([, p]) => p.block)
		.map(([name, p]) => [name, p.block, p.register, p.type, p.lowWordFirst, p.bit, p.scale, p.offset]);
	return createHash('sha1').update(JSON.stringify([BLOCKS, decoding])).digest('hex');
}
