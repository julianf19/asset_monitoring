import { error, json } from '@sveltejs/kit';
import { series } from '$lib/server/db';
import type { RequestHandler } from './$types';

// GET /api/series?names=flow_temp,return_temp&from=<unix s>&to=<unix s>
export const GET: RequestHandler = ({ url }) => {
	const names = (url.searchParams.get('names') ?? '').split(',').filter(Boolean).slice(0, 20);
	const to = Number(url.searchParams.get('to')) || Math.floor(Date.now() / 1000);
	const from = Number(url.searchParams.get('from')) || to - 86400;
	if (!names.length || from >= to) error(400, 'names, from < to required');
	return json(series(names, from, to));
};
