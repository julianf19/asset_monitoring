import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { env } from '$env/dynamic/private';
import { BLOCKS, pointFor } from '$lib/points';
import { decodeBlock, mapHash, toWords } from './decode';
import type { Rec } from './parse';

const path = env.DB_PATH || 'data/monitoring.db';
mkdirSync(dirname(path), { recursive: true });

export const db = new Database(path);
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');

db.exec(`
	-- One row per value per poll. ts = seconds since epoch (UTC). value already decoded and scaled.
	-- derived = 1: decoded from a block below, so rebuilt whenever the register map changes.
	CREATE TABLE IF NOT EXISTS readings (
		name    TEXT    NOT NULL,
		ts      INTEGER NOT NULL,
		value   REAL    NOT NULL,
		derived INTEGER NOT NULL DEFAULT 0,
		PRIMARY KEY (name, ts)
	) WITHOUT ROWID;

	-- The raw registers of each block read, as a JSON array of 16-bit words. Kept forever: the
	-- source of truth that readings are decoded from (about 5 bytes per register per poll).
	CREATE TABLE IF NOT EXISTS blocks (
		block     TEXT    NOT NULL,
		ts        INTEGER NOT NULL,
		registers TEXT    NOT NULL,
		PRIMARY KEY (block, ts)
	) WITHOUT ROWID;

	CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

	-- Every body the router sent, kept a few days to debug the payload format (page /raw).
	CREATE TABLE IF NOT EXISTS raw_payloads (
		id          INTEGER PRIMARY KEY,
		received_at INTEGER NOT NULL,
		body        TEXT    NOT NULL,
		samples     INTEGER NOT NULL
	);
	CREATE INDEX IF NOT EXISTS raw_payloads_received ON raw_payloads (received_at);
`);

// Databases created before blocks existed.
if (!(db.pragma('table_info(readings)') as { name: string }[]).some((c) => c.name === 'derived')) {
	db.exec('ALTER TABLE readings ADD COLUMN derived INTEGER NOT NULL DEFAULT 0');
}

const insertReading = db.prepare(
	'INSERT OR REPLACE INTO readings (name, ts, value, derived) VALUES (?, ?, ?, ?)'
);
const insertBlock = db.prepare('INSERT OR REPLACE INTO blocks (block, ts, registers) VALUES (?, ?, ?)');
const insertRaw = db.prepare(
	'INSERT INTO raw_payloads (received_at, body, samples) VALUES (?, ?, ?)'
);
const pruneRaw = db.prepare('DELETE FROM raw_payloads WHERE received_at < ?');
const rawRetentionDays = Number(env.RAW_RETENTION_DAYS || 7);

/** Stores what one POST contained; returns how many readings it gave. */
export const storeIngest = db.transaction((body: string, recs: Rec[], now: number) => {
	let count = 0;
	for (const r of recs) {
		if (BLOCKS[r.name]) {
			// A register block: keep it raw, store the points decoded from it.
			const words = toWords(r.values.map(([, v]) => v));
			insertBlock.run(r.name, r.ts, JSON.stringify(words));
			for (const [name, value] of decodeBlock(r.name, words)) {
				insertReading.run(name, r.ts, value, 1);
				count++;
			}
		} else {
			// A value the router sends by name (no block): scaled per points.ts, stored as is.
			for (const [suffix, raw] of r.values) {
				const name = r.name + suffix;
				const p = pointFor(name);
				insertReading.run(name, r.ts, raw * (p.scale ?? 1) + (p.offset ?? 0), 0);
				count++;
			}
		}
	}
	insertRaw.run(now, body.slice(0, 100_000), count);
	pruneRaw.run(now - rawRetentionDays * 86400);
	return count;
});

/** Re-decodes every stored block with the current register map. */
export const rebuildReadings = db.transaction(() => {
	db.prepare('DELETE FROM readings WHERE derived = 1').run();
	// In pages: SQLite can't insert while a query on the same connection is still iterating, and a
	// year of blocks is too much to load at once on a 1 GB server.
	const page = db.prepare(
		`SELECT block, ts, registers FROM blocks WHERE (block, ts) > (?, ?) ORDER BY block, ts LIMIT 5000`
	);
	let n = 0;
	let cursor: [string, number] = ['', 0];
	for (;;) {
		const rows = page.all(...cursor) as { block: string; ts: number; registers: string }[];
		if (!rows.length) break;
		for (const row of rows) {
			for (const [name, value] of decodeBlock(row.block, JSON.parse(row.registers))) {
				insertReading.run(name, row.ts, value, 1);
				n++;
			}
		}
		const last = rows[rows.length - 1];
		cursor = [last.block, last.ts];
	}
	db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('map_hash', ?)").run(mapHash());
	return n;
});

// At startup: if points.ts changed how registers are decoded, redo the history.
const stored = db.prepare("SELECT value FROM meta WHERE key = 'map_hash'").get() as
	| { value: string }
	| undefined;
if (stored?.value !== mapHash()) {
	// A failure here must not take the app down: new data keeps being stored and decoded, and the
	// next restart tries again (the hash is only saved on success).
	try {
		const t = Date.now();
		const n = rebuildReadings();
		console.log(`register map changed: re-decoded ${n} readings in ${Date.now() - t} ms`);
	} catch (e) {
		console.error('register map changed, but re-decoding the history failed:', e);
	}
}

/** Latest raw words of each block, for the mapping table on /raw. */
export function latestBlocks() {
	return db
		.prepare(
			`SELECT b.block, b.ts, b.registers FROM blocks b
			 JOIN (SELECT block, max(ts) AS ts FROM blocks GROUP BY block) m USING (block, ts)`
		)
		.all()
		.map((r) => {
			const row = r as { block: string; ts: number; registers: string };
			return { block: row.block, ts: row.ts, words: JSON.parse(row.registers) as number[] };
		});
}

export type Latest = { name: string; ts: number; value: number };

export function latest(): Latest[] {
	return db
		.prepare(
			`SELECT r.name, r.ts, r.value FROM readings r
			 JOIN (SELECT name, max(ts) AS ts FROM readings GROUP BY name) m USING (name, ts)
			 ORDER BY r.name`
		)
		.all() as Latest[];
}

/** Averages per time bucket so a month of 1-minute data stays a few hundred points per series. */
export function series(names: string[], from: number, to: number, maxPoints = 600) {
	const step = Math.max(1, Math.ceil((to - from) / maxPoints));
	// CAST: JS numbers are bound as REAL, which would make the division non-integer.
	const stmt = db.prepare(
		`SELECT CAST(ts / @step AS INTEGER) * @step AS t, avg(value) AS v FROM readings
		 WHERE name = @name AND ts BETWEEN @from AND @to
		 GROUP BY t ORDER BY t`
	);
	return {
		step,
		series: Object.fromEntries(
			names.map((name) => [name, stmt.all({ name, from, to, step }) as { t: number; v: number }[]])
		)
	};
}

export function recentRaw(limit = 50) {
	return db
		.prepare('SELECT id, received_at, body, samples FROM raw_payloads ORDER BY id DESC LIMIT ?')
		.all(limit) as { id: number; received_at: number; body: string; samples: number }[];
}
