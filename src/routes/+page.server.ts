import { latest } from '$lib/server/db';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = () => ({ latest: latest(), now: Math.floor(Date.now() / 1000) });
