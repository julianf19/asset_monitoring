<script lang="ts">
	import { pointFor } from '$lib/points';

	let { data } = $props();
	const pretty = (body: string) => {
		try {
			return JSON.stringify(JSON.parse(body), null, 2);
		} catch {
			return body;
		}
	};
	const time = (ts: number) => new Date(ts * 1000).toLocaleString();
</script>

<svelte:head><title>Received data</title></svelte:head>

<main>
	<p><a href="/">← Dashboard</a></p>

	<h1>Register blocks</h1>
	<p class="muted">
		The latest raw registers of each block, to build the map in <code>src/lib/points.ts</code>. Compare
		with the heat pump's display: 215 in a register showing 21.5 °C means scale 0.1. A value around
		65 000 is a negative number: read it as signed (int16, the default).
	</p>
	{#each data.blocks as b (b.block)}
		<h2>
			{b.block} <span class="muted">· {time(b.ts)} · {b.rows.length} registers</span>
			{#if !b.configured}<span class="bad">not in BLOCKS</span>{/if}
		</h2>
		<div class="regs">
			<table>
				<thead><tr><th>Register</th><th>Raw</th><th>Signed</th><th>Point</th></tr></thead>
				<tbody>
					{#each b.rows as r (r.register)}
						<tr class:mapped={r.points.length}>
							<td>{r.register}</td>
							<td>{r.raw}</td>
							<td>{r.signed}</td>
							<td>{r.points.map((n) => pointFor(n).label).join(', ')}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	{:else}
		<p>No register block received yet.</p>
	{/each}

	<h1>Received payloads</h1>
	<p class="muted">
		The last {data.payloads.length} bodies posted to <code>/api/ingest</code> (kept a few days), with
		the values stored from each.
	</p>
	{#each data.payloads as p (p.id)}
		<article>
			<h2>
				{time(p.received_at)}
				<span class:bad={p.samples === 0}>{p.samples} value{p.samples === 1 ? '' : 's'} stored</span>
			</h2>
			<div class="cols">
				<pre>{pretty(p.body)}</pre>
				<table>
					<tbody>
						{#each p.records.slice(0, 20) as r, i (i)}
							{#if r.block}
								<tr><td colspan="2" class="muted">block {r.name}: {r.registers} registers</td></tr>
							{/if}
							{#each r.values as [name, v] (name)}
								<tr><td>{pointFor(name).label}</td><td>{+v.toFixed(3)} {pointFor(name).unit ?? ''}</td></tr>
							{/each}
						{:else}
							<tr><td class="bad">Nothing recognised in this payload</td></tr>
						{/each}
					</tbody>
				</table>
			</div>
		</article>
	{:else}
		<p>Nothing received yet.</p>
	{/each}
</main>

<style>
	main {
		max-width: 1100px;
		margin: 0 auto;
		padding: 24px 16px;
		font: 14px/1.45 system-ui, sans-serif;
	}
	h1 {
		font-size: 1.3rem;
		margin-top: 32px;
	}
	article {
		border-top: 1px solid #8884;
		padding: 8px 0;
	}
	h2 {
		font-size: 0.95rem;
		display: flex;
		gap: 12px;
	}
	.cols {
		display: grid;
		grid-template-columns: 2fr 1fr;
		gap: 16px;
	}
	.regs {
		max-height: 420px;
		overflow: auto;
		border: 1px solid #8884;
		border-radius: 6px;
		display: inline-block;
	}
	.regs th {
		position: sticky;
		top: 0;
		background: Canvas;
		text-align: left;
	}
	.regs td:nth-child(2),
	.regs td:nth-child(3) {
		text-align: right;
		font-variant-numeric: tabular-nums;
	}
	tr.mapped {
		background: #2f9e4418;
	}
	pre {
		margin: 0;
		padding: 8px;
		background: #8881;
		border-radius: 6px;
		overflow: auto;
		max-height: 320px;
		font-size: 12px;
	}
	td,
	th {
		padding: 2px 10px;
	}
	.muted {
		color: #888;
		font-weight: normal;
	}
	.bad {
		color: #e8590c;
	}
</style>
