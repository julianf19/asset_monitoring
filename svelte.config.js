import adapter from '@sveltejs/adapter-node';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

export default {
	preprocess: vitePreprocess(),
	kit: {
		adapter: adapter(),
		// The Teltonika router posts without an Origin header, often as
		// application/x-www-form-urlencoded (libcurl's default), which SvelteKit's CSRF check rejects
		// with 403. Safe to disable: no form actions or cookies here, and /api/ingest needs a token.
		// (Deprecated option; csrf.trustedOrigins cannot allow a missing Origin.)
		csrf: { checkOrigin: false }
	}
};
