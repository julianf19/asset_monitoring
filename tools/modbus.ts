// Reads the heat pump straight from this computer (USB–RS485 adapter), with the same register map
// and decoding as the server (src/lib/points.ts). Run `npm run modbus -- help`.
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { SerialPort } from 'serialport';
import { BLOCKS, POINTS, formatValue, pointFor } from '$lib/points';
import { decodeBlock } from '$lib/server/decode';
import { ModbusException, ModbusRTU, TimeoutError, type Transport } from './rtu';

const HELP = `Modbus RTU client for the heat pump.

  npm run modbus -- ports                         list serial ports
  npm run modbus -- scan                          find the device: tries baud rates, parity and ids 1-10
  npm run modbus -- read --start 1 --count 20     read registers once, as a table
  npm run modbus -- read --block hp               read a block from points.ts, with decoded values
  npm run modbus -- map --start 1 --count 200     read registers one by one: which ones exist?
  npm run modbus -- sweep --start 1 --count 10000 read a large range 100 at a time, list non-zero registers
  npm run modbus -- watch                         poll all blocks of points.ts, show decoded values

Options
  --port <path>        serial port (default: the only USB serial port)
  --baud <n>           9600        --parity none|even|odd (none)     --stop 1|2 (1)
  --id <n>             device id / slave address (1)
  --fn 3|4             3 = holding registers (default), 4 = input registers
  --start <n>          first register, numbered like the Teltonika "First Register" (address + 1)
  --count <n>          number of registers
  --block <name>       use start/count/fn of a block in src/lib/points.ts
  --timeout <ms>       answer timeout (1000)
  --interval <s>       watch: seconds between polls (10)
  --csv <file>         watch: also append every poll to a CSV file
  --post <url>         watch: also send every poll to the server like the router does, e.g.
                       http://localhost:5173/api/ingest (token from INGEST_TOKEN)
  --ids <a-b>          scan: id range (1-10)       --register <n> scan: register to probe (1)
`;

const { positionals, values: o } = parseArgs({
	allowPositionals: true,
	options: {
		port: { type: 'string' },
		baud: { type: 'string', default: '9600' },
		parity: { type: 'string', default: 'none' },
		stop: { type: 'string', default: '1' },
		id: { type: 'string', default: '1' },
		fn: { type: 'string' },
		start: { type: 'string' },
		count: { type: 'string' },
		block: { type: 'string' },
		timeout: { type: 'string', default: '1000' },
		interval: { type: 'string', default: '10' },
		csv: { type: 'string' },
		post: { type: 'string' },
		ids: { type: 'string', default: '1-10' },
		register: { type: 'string', default: '1' }
	}
});

type Parity = 'none' | 'even' | 'odd';

async function findPort(): Promise<string> {
	if (o.port) return o.port;
	const usb = (await SerialPort.list())
		.map((p) => p.path.replace('/dev/tty.', '/dev/cu.')) // macOS: cu.* is the one to open
		.filter((p) => /usbserial|usbmodem|wchusbserial|ttyUSB|ttyACM/i.test(p));
	if (usb.length === 1) return usb[0];
	throw new Error(usb.length ? `several USB serial ports, pick one with --port: ${usb.join(', ')}` : 'no USB serial port found (adapter plugged in?)');
}

async function open(path: string, baud: number, parity: Parity, stop: number, timeout: number) {
	const sp = new SerialPort({ path, baudRate: baud, parity, stopBits: stop as 1 | 2, dataBits: 8, autoOpen: false });
	await new Promise<void>((res, rej) => sp.open((e) => (e ? rej(e) : res())));
	const t: Transport = {
		write: (d) => new Promise((res, rej) => sp.write(d, (e) => (e ? rej(e) : sp.drain(() => res())))),
		onData: (cb) => sp.on('data', cb)
	};
	return {
		rtu: new ModbusRTU(t, timeout),
		close: () => new Promise<void>((res) => (sp.isOpen ? sp.close(() => res()) : res()))
	};
}

const pad = (s: unknown, n: number) => String(s).padStart(n);
const signed = (w: number) => (w >= 0x8000 ? w - 0x10000 : w);
const hex = (w: number) => '0x' + w.toString(16).padStart(4, '0');
const fmtValue = formatValue;

/** Which block (if any) and what range a read/watch command is about. */
function target() {
	if (o.block) {
		const b = BLOCKS[o.block];
		if (!b) throw new Error(`no block "${o.block}" in points.ts (blocks: ${Object.keys(BLOCKS).join(', ')})`);
		return { block: o.block, start: b.start, count: b.count, fn: (Number(o.fn) || b.fn || 3) as 3 | 4 };
	}
	return { block: undefined, start: Number(o.start ?? 1), count: Number(o.count ?? 10), fn: (Number(o.fn) || 3) as 3 | 4 };
}

function explain(e: unknown): string {
	if (e instanceof ModbusException) return `the device answered with an error — ${e.message}`;
	if (e instanceof TimeoutError) return e.message;
	return e instanceof Error ? e.message : String(e);
}

async function main() {
	const cmd = positionals[0] ?? 'help';
	if (cmd === 'help') return console.log(HELP);

	if (cmd === 'ports') {
		for (const p of await SerialPort.list()) console.log(p.path.replace('/dev/tty.', '/dev/cu.'), p.serialNumber ?? '');
		return;
	}

	const port = await findPort();
	const baud = Number(o.baud);
	const parity = o.parity as Parity;
	const stop = Number(o.stop);
	const id = Number(o.id);
	const timeout = Number(o.timeout);

	if (cmd === 'scan') {
		const [a, b = a] = o.ids.split('-').map(Number);
		const reg = Number(o.register);
		console.log(`Scanning ${port}: ids ${a}-${b}, register ${reg}, functions 3 and 4…`);
		let found = 0;
		for (const sbaud of [9600, 19200, 38400, 4800, 57600, 115200, 2400]) {
			for (const spar of ['none', 'even', 'odd'] as Parity[]) {
				process.stdout.write(`  ${pad(sbaud, 6)} ${spar.padEnd(4)}  `);
				const c = await open(port, sbaud, spar, 1, 150);
				const hits: string[] = [];
				for (let sid = a; sid <= b; sid++) {
					for (const fn of [3, 4] as const) {
						try {
							const [w] = await c.rtu.read(sid, fn, reg - 1, 1);
							hits.push(`id ${sid} fn ${fn}: register ${reg} = ${w}`);
							break;
						} catch (e) {
							if (e instanceof ModbusException) {
								// Alive: it parsed our frame. The register or function is just not valid.
								hits.push(`id ${sid} fn ${fn}: answers, but ${e.message}`);
								break;
							}
						}
					}
				}
				await c.close();
				console.log(hits.length ? 'FOUND' : '-');
				for (const h of hits) console.log(`      ${h}`);
				found += hits.length;
			}
			if (found) break; // the first setting that works is the one
		}
		if (!found) {
			console.log(`\nNothing answered. Check: power, A/B swapped, GND, Modbus enabled in the heat pump menu,\nits address (try --ids 1-247), or a register that exists (--register <n> from the manual).`);
		} else {
			console.log(`\nUse those settings for the other commands, e.g. --baud … --parity … --id …`);
		}
		return;
	}

	const c = await open(port, baud, parity, stop, timeout);
	const where = `${port} ${baud} ${parity} ${stop} · id ${id}`;
	try {
		if (cmd === 'read') {
			const t = target();
			const words = await c.rtu.read(id, t.fn, t.start - 1, t.count);
			const decoded = t.block ? new Map<number, string[]>() : null;
			if (t.block) {
				const values = new Map(decodeBlock(t.block, words));
				for (const [name, p] of Object.entries(POINTS)) {
					if (p.block !== t.block || p.register === undefined || !values.has(name)) continue;
					const list = decoded!.get(p.register) ?? [];
					list.push(`${p.label}: ${fmtValue(name, values.get(name)!)}`);
					decoded!.set(p.register, list);
				}
			}
			console.log(`${where} · ${t.fn === 3 ? 'holding' : 'input'} registers ${t.start}-${t.start + t.count - 1}${t.block ? ` (block ${t.block})` : ''}\n`);
			console.log(`Register  Address     Raw  Signed     Hex  ${t.block ? 'Point' : ''}`);
			words.forEach((w, i) => {
				const r = t.start + i;
				console.log(`${pad(r, 8)} ${pad(r - 1, 8)} ${pad(w, 7)} ${pad(signed(w), 7)}  ${hex(w)}  ${decoded?.get(r)?.join(', ') ?? ''}`);
			});
			return;
		}

		if (cmd === 'map') {
			const t = target();
			console.log(`${where} · reading ${t.fn === 3 ? 'holding' : 'input'} registers ${t.start}-${t.start + t.count - 1} one by one\n`);
			console.log(`Register  Address     Raw  Signed     Hex`);
			let ok = 0, missing = 0, timeouts = 0;
			for (let r = t.start; r < t.start + t.count; r++) {
				try {
					const [w] = await c.rtu.read(id, t.fn, r - 1, 1);
					console.log(`${pad(r, 8)} ${pad(r - 1, 8)} ${pad(w, 7)} ${pad(signed(w), 7)}  ${hex(w)}`);
					ok++;
					timeouts = 0;
				} catch (e) {
					if (e instanceof ModbusException) missing++;
					else if (e instanceof TimeoutError && ++timeouts >= 3) {
						console.log(`\nStopped at register ${r}: 3 timeouts in a row — ${e.message}`);
						break;
					} else if (!(e instanceof TimeoutError)) throw e;
				}
			}
			console.log(`\n${ok} registers answered, ${missing} refused (do not exist).`);
			return;
		}

		if (cmd === 'sweep') {
			const t = target();
			const end = t.start + t.count - 1;
			console.log(`${where} · ${t.fn === 3 ? 'holding' : 'input'} registers ${t.start}-${end}, 100 at a time, non-zero only\n`);
			let nonzero = 0, refused = 0, silent = 0;
			for (let r = t.start; r <= end; r += 100) {
				const n = Math.min(100, end - r + 1);
				try {
					const words = await c.rtu.read(id, t.fn, r - 1, n);
					const hits = words.map((w, i) => [r + i, w]).filter(([, w]) => w !== 0);
					if (hits.length) {
						console.log(`  ${r}-${r + n - 1}: ` + hits.map(([reg, w]) => `${reg}=${signed(w)}`).join('  '));
					}
					nonzero += hits.length;
				} catch (e) {
					if (e instanceof ModbusException) refused++;
					else if (e instanceof TimeoutError) silent++;
					else throw e;
				}
			}
			console.log(`\n${nonzero} non-zero registers. Ranges of 100: ${refused} refused (error answer), ${silent} not answered.`);
			return;
		}

		if (cmd === 'watch') {
			const blocks = o.block ? [o.block] : Object.keys(BLOCKS);
			const interval = Number(o.interval) * 1000;
			const names = Object.keys(POINTS).filter((n) => blocks.includes(POINTS[n].block ?? ''));
			if (o.csv && !existsSync(o.csv)) writeFileSync(o.csv, ['time', ...names].join(',') + '\n');
			for (;;) {
				const started = Date.now();
				const values = new Map<string, number>();
				const errors: string[] = [];
				const records: { TS: string; Name: string; Data: string }[] = [];
				for (const name of blocks) {
					const b = BLOCKS[name];
					try {
						const words = await c.rtu.read(id, b.fn ?? 3, b.start - 1, b.count);
						for (const [n, v] of decodeBlock(name, words)) values.set(n, v);
						records.push({ TS: String(Math.floor(Date.now() / 1000)), Name: name, Data: JSON.stringify(words) });
					} catch (e) {
						errors.push(`block ${name} (registers ${b.start}-${b.start + b.count - 1}): ${explain(e)}`);
					}
				}
				let posted = '';
				if (o.post && records.length) {
					try {
						const res = await fetch(o.post, {
							method: 'POST',
							headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.INGEST_TOKEN ?? ''}` },
							body: JSON.stringify(records)
						});
						posted = res.ok ? ` · sent: ${(await res.json()).stored} values` : ` · send failed: HTTP ${res.status}`;
					} catch (e) {
						posted = ` · send failed: ${explain(e)}`;
					}
				}
				const time = new Date();
				if (process.stdout.isTTY) console.clear();
				console.log(`${where} · ${time.toLocaleTimeString()} · every ${o.interval} s · Ctrl+C to stop${o.csv ? ` · logging to ${o.csv}` : ''}${posted}\n`);
				for (const n of names) {
					console.log(`  ${pointFor(n).label.padEnd(28)} ${values.has(n) ? fmtValue(n, values.get(n)!) : '–'}`);
				}
				for (const e of errors) console.log(`\n  ! ${e}`);
				if (o.csv && values.size) {
					appendFileSync(o.csv, [time.toISOString(), ...names.map((n) => values.get(n) ?? '')].join(',') + '\n');
				}
				await new Promise((r) => setTimeout(r, Math.max(0, interval - (Date.now() - started))));
			}
		}

		console.log(`Unknown command "${cmd}".\n\n${HELP}`);
	} catch (e) {
		console.error(`\n${where}: ${explain(e)}`);
		process.exitCode = 1;
	} finally {
		await c.close();
	}
}

main().catch((e) => {
	console.error(explain(e));
	process.exit(1);
});
