// Minimal Modbus RTU master: read holding (3) / input (4) registers over any byte transport.
// Kept free of the serial port so it can be tested against a fake device (rtu.test.ts).

export type Transport = {
	write(data: Buffer): Promise<void>;
	/** Called with every chunk of bytes received. */
	onData(cb: (chunk: Buffer) => void): void;
};

export const EXCEPTIONS: Record<number, string> = {
	1: 'illegal function (this device does not support this function code: try the other one, 3 or 4)',
	2: 'illegal data address (a register in this range does not exist)',
	3: 'illegal data value (count too large?)',
	4: 'device failure',
	5: 'acknowledge (busy, try again)',
	6: 'device busy',
	10: 'gateway path unavailable',
	11: 'gateway target did not respond'
};

export class ModbusException extends Error {
	constructor(public code: number) {
		super(`Modbus exception ${code}: ${EXCEPTIONS[code] ?? 'unknown'}`);
	}
}
export class TimeoutError extends Error {}

export function crc16(buf: Uint8Array): number {
	let crc = 0xffff;
	for (const b of buf) {
		crc ^= b;
		for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
	}
	return crc;
}

/** Request frame. `address` is the 0-based Modbus address on the wire. */
export function buildRead(id: number, fn: 3 | 4, address: number, count: number): Buffer {
	const b = Buffer.alloc(8);
	b.writeUInt8(id, 0);
	b.writeUInt8(fn, 1);
	b.writeUInt16BE(address, 2);
	b.writeUInt16BE(count, 4);
	b.writeUInt16LE(crc16(b.subarray(0, 6)), 6);
	return b;
}

type Parsed = { need: true } | { need: false; registers: number[] } | { need: false; error: Error };

/** Tries to read a complete response for `req` from the bytes received so far. */
export function parseResponse(buf: Buffer, req: Buffer): Parsed {
	// RS485 adapters without echo cancellation hand back our own request first.
	if (buf.length >= req.length && buf.subarray(0, req.length).equals(req)) buf = buf.subarray(req.length);
	else if (buf.length < req.length && req.subarray(0, buf.length).equals(buf)) return { need: true }; // echo still arriving
	if (buf.length < 3) return { need: true };
	const [id, fn] = [req[0], req[1]];
	if (buf[0] !== id) return { need: false, error: new Error(`answer from device ${buf[0]}, expected ${id} (noise, or two devices on the bus with the same id?)`) };
	if (buf[1] === (fn | 0x80)) {
		if (buf.length < 5) return { need: true };
		if (crc16(buf.subarray(0, 3)) !== buf.readUInt16LE(3)) return { need: false, error: new Error('bad CRC on exception answer') };
		return { need: false, error: new ModbusException(buf[2]) };
	}
	if (buf[1] !== fn) return { need: false, error: new Error(`unexpected function ${buf[1]} in answer`) };
	const len = 3 + buf[2] + 2;
	if (buf.length < len) return { need: true };
	if (crc16(buf.subarray(0, len - 2)) !== buf.readUInt16LE(len - 2)) {
		return { need: false, error: new Error('bad CRC (wrong baud rate/parity, or noise on the line: check A/B and termination)') };
	}
	const registers: number[] = [];
	for (let i = 0; i < buf[2] / 2; i++) registers.push(buf.readUInt16BE(3 + 2 * i));
	return { need: false, registers };
}

export class ModbusRTU {
	private rx = Buffer.alloc(0);
	private waiter: (() => void) | null = null;

	constructor(
		private t: Transport,
		public timeoutMs = 1000,
		/** Silence between frames; Modbus asks for at least 3.5 characters (~4 ms at 9600 baud). */
		private gapMs = 20
	) {
		t.onData((chunk) => {
			this.rx = Buffer.concat([this.rx, chunk]);
			this.waiter?.();
		});
	}

	/** Reads `count` registers; `address` is 0-based (register number - 1). Splits over 125. */
	async read(id: number, fn: 3 | 4, address: number, count: number): Promise<number[]> {
		const out: number[] = [];
		for (let done = 0; done < count; done += 125) {
			out.push(...(await this.readOnce(id, fn, address + done, Math.min(125, count - done))));
		}
		return out;
	}

	private async readOnce(id: number, fn: 3 | 4, address: number, count: number): Promise<number[]> {
		await new Promise((r) => setTimeout(r, this.gapMs));
		this.rx = Buffer.alloc(0); // drop anything left over from a previous, timed-out answer
		const req = buildRead(id, fn, address, count);
		await this.t.write(req);
		const deadline = Date.now() + this.timeoutMs;
		for (;;) {
			const p = parseResponse(this.rx, req);
			if (!p.need) {
				if ('error' in p) throw p.error;
				if (p.registers.length !== count) throw new Error(`asked ${count} registers, got ${p.registers.length}`);
				return p.registers;
			}
			const left = deadline - Date.now();
			if (left <= 0) {
				throw new TimeoutError(
					this.rx.length
						? `incomplete answer (${this.rx.length} bytes: ${this.rx.toString('hex')}) — wrong baud rate or parity?`
						: 'no answer (wrong id, baud rate or parity, A/B swapped, or not powered?)'
				);
			}
			await new Promise<void>((resolve) => {
				const timer = setTimeout(resolve, left);
				this.waiter = () => {
					clearTimeout(timer);
					resolve();
				};
			});
			this.waiter = null;
		}
	}
}
