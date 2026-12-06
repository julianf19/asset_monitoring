<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import Chart from '$lib/Chart.svelte';
	import { POINTS, pointFor } from '$lib/points';

	let { data } = $props();

	const RANGES = [
		{ key: '6h', label: '6 h', s: 6 * 3600 },
		{ key: '24h', label: '24 h', s: 86400 },
		{ key: '7d', label: '7 days', s: 7 * 86400 },
		{ key: '30d', label: '30 days', s: 30 * 86400 }
	];
	const COLORS = ['#e8590c', '#1c7ed6', '#2f9e44', '#ae3ec9', '#f59f00', '#0c8599', '#e03131', '#5c7cfa'];

	// Configured points first (in points.ts order), then anything else the router sends.
	const order = Object.keys(POINTS);
	let tiles = $derived(
		[...data.latest].sort((a, b) => {
			const ia = order.indexOf(a.name), ib = order.indexOf(b.name);
			return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || a.name.localeCompare(b.name);
		})
	);
	let lastTs = $derived(Math.max(0, ...data.latest.map((l) => l.ts)));

	// A preset (always ending now) or a custom span of whole days picked in the date inputs.
	type Range = { key: string; s: number } | { key: 'custom'; from: string; to: string };
	let range = $state<Range>(RANGES[1]);
	let selected = $state<string[] | null>(null); // null = default: all temperatures
	let chosen = $derived(
		// Default: the points marked chart: true in points.ts, else the first four.
		selected ?? tiles.filter((t) => pointFor(t.name).chart).map((t) => t.name).concat(
			tiles.some((t) => pointFor(t.name).chart) ? [] : tiles.slice(0, 4).map((t) => t.name)
		)
	);
	let color = (name: string) => COLORS[Math.max(0, tiles.findIndex((t) => t.name === name)) % COLORS.length];

	let now = $state(Math.floor(Date.now() / 1000));
	let chart = $state<{ from: number; to: number; series: Record<string, { t: number; v: number }[]> } | null>(null);

	// Local calendar day <-> "YYYY-MM-DD" as used by <input type="date">.
	const dayStart = (d: string) => Math.floor(new Date(`${d}T00:00:00`).getTime() / 1000);
	const dayString = (ts: number) => {
		const d = new Date(ts * 1000);
		return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
	};

	function windowOf(r: Range): { from: number; to: number } {
		const nowS = Math.floor(Date.now() / 1000);
		if ('s' in r) return { from: nowS - r.s, to: nowS };
		const end = dayStart(r.to) + 86400; // "to" day included
		return { from: dayStart(r.from), to: Math.min(end, nowS) };
	}

	// The date inputs follow the shown window, so after "7 days" they read last week → today.
	let fromDate = $state('');
	let toDate = $state('');
	$effect(() => {
		if (range.key === 'custom' && 'from' in range) {
			fromDate = range.from;
			toDate = range.to;
		} else {
			const w = windowOf(range);
			fromDate = dayString(w.from);
			toDate = dayString(w.to);
		}
	});
	let today = $derived(dayString(now));

	function pickDates() {
		if (!fromDate || !toDate) return;
		// Swapped by mistake: show the span anyway.
		const [from, to] = fromDate <= toDate ? [fromDate, toDate] : [toDate, fromDate];
		range = { key: 'custom', from, to };
	}

	async function loadSeries(names: string[], r: Range) {
		const { from, to } = windowOf(r);
		if (!names.length) return (chart = { from, to, series: {} });
		const res = await fetch(`/api/series?names=${encodeURIComponent(names.join(','))}&from=${from}&to=${to}`);
		if (res.ok) chart = { from, to, ...(await res.json()) };
	}

	$effect(() => {
		loadSeries(chosen, range);
	});

	// Refresh every minute (the router sends about once a minute).
	$effect(() => {
		const id = setInterval(() => {
			now = Math.floor(Date.now() / 1000);
			invalidateAll();
			loadSeries(chosen, range);
		}, 60_000);
		return () => clearInterval(id);
	});

	function toggle(name: string) {
		const cur = chosen;
		selected = cur.includes(name) ? cur.filter((n) => n !== name) : [...cur, name];
	}

	function fmt(name: string, v: number) {
		const p = pointFor(name);
		return p.states?.[Math.round(v)] ?? v.toFixed(p.decimals ?? 1);
	}
	function ago(ts: number) {
		const s = Math.max(0, now - ts);
		if (s < 90) return `${s} s ago`;
		if (s < 5400) return `${Math.round(s / 60)} min ago`;
		if (s < 172800) return `${Math.round(s / 3600)} h ago`;
		return `${Math.round(s / 86400)} days ago`;
	}
</script>

<svelte:head><title>Heat pump</title></svelte:head>

<main>
	<header>
		<h1>Heat pump</h1>
		{#if lastTs}
			<p class="status" class:stale={now - lastTs > 300}>
				<span class="dot"></span> Last data {ago(lastTs)}
				· {new Date(lastTs * 1000).toLocaleString()}
			</p>
		{/if}
	</header>

	{#if !tiles.length}
		<section class="empty">
			<p>No readings yet.</p>
			<p>
				Once the Teltonika router posts to <code>/api/ingest</code>, values appear here. Check
				<a href="/raw">received payloads</a> to see what arrived.
			</p>
		</section>
	{:else}
		<section class="tiles">
			{#each tiles as t (t.name)}
				{@const p = pointFor(t.name)}
				<button
					class="tile"
					class:on={chosen.includes(t.name)}
					style:--c={color(t.name)}
					onclick={() => toggle(t.name)}
					title="Show/hide in chart"
				>
					<span class="label">{p.label}</span>
					<span class="value">{fmt(t.name, t.value)}{#if !p.states?.[Math.round(t.value)]}<small>{p.unit ?? ''}</small>{/if}</span>
					<span class="time" class:stale={now - t.ts > 300}>{ago(t.ts)}</span>
				</button>
			{/each}
		</section>

		<section class="panel">
			<div class="toolbar">
				<div class="ranges">
					{#each RANGES as r (r.key)}
						<button class:on={range.key === r.key} onclick={() => (range = r)}>{r.label}</button>
					{/each}
				</div>
				<div class="dates" class:on={range.key === 'custom'}>
					<label>From <input type="date" bind:value={fromDate} max={today} onchange={pickDates} /></label>
					<label>to <input type="date" bind:value={toDate} max={today} onchange={pickDates} /></label>
				</div>
				<span class="hint">Click a tile to add or remove it from the chart</span>
			</div>
			{#if chart && chosen.length}
				<Chart
					from={chart.from}
					to={chart.to}
					lines={chosen.map((name) => ({
						name,
						label: pointFor(name).label,
						unit: pointFor(name).unit,
						color: color(name),
						points: chart?.series[name] ?? []
					}))}
				/>
			{:else}
				<p class="hint pad">Select a value above.</p>
			{/if}
		</section>
	{/if}

	<footer><a href="/raw">Received payloads</a></footer>
</main>

<style>
	:global(:root) {
		--bg: #f6f7f9;
		--card: #fff;
		--fg: #1d2129;
		--muted: #6b7280;
		--line: #e3e6ea;
		--grid: #e9ecef;
		--ok: #2f9e44;
		--warn: #e8590c;
	}
	@media (prefers-color-scheme: dark) {
		:global(:root) {
			--bg: #111418;
			--card: #1a1e24;
			--fg: #e6e8eb;
			--muted: #9aa1ab;
			--line: #2a3038;
			--grid: #252a31;
		}
	}
	:global(body) {
		margin: 0;
		background: var(--bg);
		color: var(--fg);
		font: 15px/1.45 system-ui, -apple-system, 'Segoe UI', sans-serif;
	}
	:global(a) {
		color: inherit;
	}
	main {
		max-width: 1100px;
		margin: 0 auto;
		padding: 24px 16px 48px;
	}
	header {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 8px;
		margin-bottom: 20px;
	}
	h1 {
		margin: 0;
		font-size: 1.5rem;
	}
	.status {
		margin: 0;
		color: var(--muted);
		font-size: 0.9rem;
	}
	.dot {
		display: inline-block;
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: var(--ok);
		margin-right: 4px;
	}
	.status.stale .dot {
		background: var(--warn);
	}
	.tiles {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
		gap: 12px;
		margin-bottom: 16px;
	}
	.tile {
		all: unset;
		cursor: pointer;
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding: 14px 16px;
		background: var(--card);
		border: 1px solid var(--line);
		border-left: 4px solid var(--line);
		border-radius: 10px;
	}
	.tile.on {
		border-left-color: var(--c);
	}
	.tile:focus-visible {
		outline: 2px solid var(--c);
	}
	.label {
		color: var(--muted);
		font-size: 0.85rem;
	}
	.value {
		font-size: 1.8rem;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
	}
	.value small {
		font-size: 0.9rem;
		font-weight: 400;
		color: var(--muted);
		margin-left: 4px;
	}
	.time {
		font-size: 0.75rem;
		color: var(--muted);
	}
	.time.stale {
		color: var(--warn);
	}
	.panel,
	.empty {
		background: var(--card);
		border: 1px solid var(--line);
		border-radius: 10px;
		padding: 16px;
	}
	.toolbar {
		display: flex;
		justify-content: space-between;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px;
		margin-bottom: 12px;
	}
	.ranges {
		display: flex;
		gap: 4px;
	}
	.ranges button {
		font: inherit;
		font-size: 0.85rem;
		padding: 4px 12px;
		border: 1px solid var(--line);
		background: transparent;
		color: var(--fg);
		border-radius: 6px;
		cursor: pointer;
	}
	.ranges button.on {
		background: var(--fg);
		color: var(--card);
		border-color: var(--fg);
	}
	.dates {
		display: flex;
		gap: 8px;
		font-size: 0.85rem;
		color: var(--muted);
	}
	.dates input {
		font: inherit;
		color: var(--fg);
		background: transparent;
		border: 1px solid var(--line);
		border-radius: 6px;
		padding: 3px 6px;
		margin-left: 4px;
	}
	.dates.on input {
		border-color: var(--fg);
	}
	.hint {
		color: var(--muted);
		font-size: 0.8rem;
	}
	.pad {
		padding: 40px 0;
		text-align: center;
	}
	footer {
		margin-top: 24px;
		font-size: 0.85rem;
		color: var(--muted);
	}
</style>
