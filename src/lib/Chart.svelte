<script lang="ts">
	import 'uplot/dist/uPlot.min.css';
	import type uPlot from 'uplot';

	type Line = { name: string; label: string; unit?: string; color: string; points: { t: number; v: number }[] };
	let { lines, from, to }: { lines: Line[]; from: number; to: number } = $props();

	let el: HTMLDivElement;
	let width = $state(800);

	// uPlot wants one shared x array: merge all timestamps, null where a series has no value.
	function align(lines: Line[]): uPlot.AlignedData {
		const xs = [...new Set(lines.flatMap((l) => l.points.map((p) => p.t)))].sort((a, b) => a - b);
		const idx = new Map(xs.map((x, i) => [x, i]));
		const ys = lines.map((l) => {
			const y: (number | null)[] = new Array(xs.length).fill(null);
			for (const p of l.points) y[idx.get(p.t)!] = p.v;
			return y;
		});
		return [xs, ...ys] as uPlot.AlignedData;
	}

	$effect(() => {
		const data = align(lines);
		const units = [...new Set(lines.map((l) => l.unit ?? ''))];
		const w = width;
		let plot: uPlot | undefined;
		let cancelled = false;
		import('uplot').then(({ default: UPlot }) => {
			if (cancelled) return;
			const css = getComputedStyle(el);
			const fg = css.getPropertyValue('--muted').trim() || '#888';
			const grid = css.getPropertyValue('--grid').trim() || '#8883';
			const axis = (unit: string, side: 1 | 3) => ({
				scale: unit,
				side,
				stroke: fg,
				grid: { stroke: grid, show: side === 3 },
				ticks: { stroke: grid },
				values: (_u: uPlot, vals: number[]) => vals.map((v) => `${+v.toFixed(2)}${unit ? ' ' + unit : ''}`),
				size: 70
			});
			plot = new UPlot(
				{
					width: w,
					height: 340,
					scales: { x: { time: true, min: from, max: to } },
					series: [
						{},
						...lines.map((l) => ({
							label: l.label,
							scale: l.unit ?? '',
							stroke: l.color,
							width: 2,
							spanGaps: false,
							value: (_u: uPlot, v: number | null) => (v == null ? '–' : `${v.toFixed(1)} ${l.unit ?? ''}`)
						}))
					],
					axes: [
						{ stroke: fg, grid: { stroke: grid }, ticks: { stroke: grid } },
						...units.slice(0, 2).map((u, i) => axis(u, i === 0 ? 3 : 1))
					],
					legend: { live: true }
				},
				data,
				el
			);
		});
		return () => {
			cancelled = true;
			plot?.destroy();
		};
	});
</script>

<div class="chart" bind:this={el} bind:clientWidth={width}></div>

<style>
	.chart {
		width: 100%;
		min-height: 380px;
	}
	.chart :global(.u-legend) {
		color: var(--fg);
		font-size: 0.85rem;
	}
</style>
