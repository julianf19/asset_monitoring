// Endpoint the Teltonika router posts to ("Data to Server", server type HTTP).
// Auth: header "Authorization: Bearer <INGEST_TOKEN>" or ?token=<INGEST_TOKEN> in the URL.
import { error, json } from '@sveltejs/kit';
import { timingSafeEqual } from 'node:crypto';
import { gunzipSync, inflateSync } from 'node:zlib';
import { env } from '$env/dynamic/private';
import { storeIngest } from '$lib/server/db';
import { parseRecords } from '$lib/server/parse';
import type { RequestHandler } from './$types';

function tokenOk(given: string | null): boolean {
	const expected = env.INGEST_TOKEN;
	if (!expected || !given) return false;
	const a = Buffer.from(given);
	const b = Buffer.from(expected);
	return a.length === b.length && timingSafeEqual(a, b);
}

async function readBody(request: Request): Promise<string> {
	const buf = Buffer.from(await request.arrayBuffer());
	// "Compression: Gzip/Deflate" in Data to Server compresses the body itself.
	if (buf[0] === 0x1f && buf[1] === 0x8b) return gunzipSync(buf).toString('utf8');
	if (buf[0] === 0x78) {
		try {
			return inflateSync(buf).toString('utf8');
		} catch {
			/* plain text that happens to start with "x" */
		}
	}
	return buf.toString('utf8');
}

export const POST: RequestHandler = async ({ request, url }) => {
	const auth = request.headers.get('authorization');
	const given = auth?.replace(/^Bearer\s+/i, '') ?? url.searchParams.get('token');
	if (!tokenOk(given)) error(401, 'bad token');

	const body = await readBody(request);
	if (body.length > 1_000_000) error(413, 'too large');

	const now = Math.floor(Date.now() / 1000);
	const stored = storeIngest(body, parseRecords(body, now), now);
	return json({ ok: true, stored });
};
