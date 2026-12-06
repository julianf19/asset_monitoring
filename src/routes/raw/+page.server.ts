import { BLOCKS, POINTS } from '$lib/points';
import { latestBlocks, recentRaw } from '$lib/server/db';
import { decodeBlock, toWords } from '$lib/server/decode';
import { parseRecords } from '$lib/server/parse';
import type { PageServerLoad } from './$types';

// Debug view: the latest registers of each block (to build the map in points.ts), then what the
// router actually sent and what was read from it.
export const load: PageServerLoad = () => {
	const blocks = latestBlocks().map((b) => {
		const start = BLOCKS[b.block]?.start ?? 1;
		return {
			block: b.block,
			ts: b.ts,
			configured: !!BLOCKS[b.block],
			rows: b.words.map((w, i) => {
				const register = start + i;
				const points = Object.entries(POINTS)
					.filter(([, p]) => p.block === b.block && p.register !== undefined)
					.filter(([, p]) => {
						const wide = ['int32', 'uint32', 'float32'].includes(p.type ?? '');
						return register === p.register || (wide && register === p.register! + 1);
					})
					.map(([name]) => name);
				return { register, raw: w, signed: w >= 0x8000 ? w - 0x10000 : w, points };
			})
		};
	});

	const payloads = recentRaw(30).map((p) => ({
		...p,
		records: parseRecords(p.body, p.received_at).map((r) => {
			const words = BLOCKS[r.name] ? toWords(r.values.map(([, v]) => v)) : null;
			return {
				name: r.name,
				ts: r.ts,
				block: !!words,
				values: words ? decodeBlock(r.name, words) : r.values.map(([s, v]) => [r.name + s, v] as [string, number]),
				registers: words?.length ?? 0
			};
		})
	}));

	return { blocks, payloads };
};
