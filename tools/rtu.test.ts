import { describe, expect, it } from 'vitest';
import { ModbusException, ModbusRTU, TimeoutError, buildRead, crc16, type Transport } from './rtu';

function frame(bytes: number[]): Buffer {
	const b = Buffer.from(bytes);
	const crc = Buffer.alloc(2);
	crc.writeUInt16LE(crc16(b));
	return Buffer.concat([b, crc]);
}

/** A fake heat pump on the bus: id 1, holding registers 0..19 hold 100+address. */
function fakeDevice(opts: { echo?: boolean; split?: boolean; silent?: boolean; id?: number } = {}): Transport {
	let listener: (b: Buffer) => void = () => {};
	const send = (b: Buffer) => {
		if (!opts.split) return setTimeout(() => listener(b), 5);
		setTimeout(() => listener(b.subarray(0, 3)), 5); // a serial port delivers in pieces
		setTimeout(() => listener(b.subarray(3)), 15);
	};
	return {
		onData: (cb) => (listener = cb),
		async write(req) {
			if (opts.echo) listener(Buffer.from(req));
			if (opts.silent || req[0] !== (opts.id ?? 1)) return;
			const [fn, addr, count] = [req[1], req.readUInt16BE(2), req.readUInt16BE(4)];
			if (fn !== 3) return send(frame([req[0], fn | 0x80, 1]));
			if (addr + count > 20) return send(frame([req[0], fn | 0x80, 2]));
			const data = Array.from({ length: count }, (_, i) => [0, 100 + addr + i]).flat();
			send(frame([req[0], fn, count * 2, ...data]));
		}
	};
}

describe('Modbus RTU', () => {
	it('builds frames with the standard CRC', () => {
		expect(buildRead(1, 3, 0, 10).toString('hex')).toBe('01030000000ac5cd');
	});

	it('reads registers', async () => {
		const m = new ModbusRTU(fakeDevice(), 200, 0);
		expect(await m.read(1, 3, 4, 3)).toEqual([104, 105, 106]);
	});

	it('copes with echo and answers arriving in pieces', async () => {
		const m = new ModbusRTU(fakeDevice({ echo: true, split: true }), 200, 0);
		expect(await m.read(1, 3, 0, 2)).toEqual([100, 101]);
	});

	it('reports Modbus exceptions', async () => {
		const m = new ModbusRTU(fakeDevice(), 200, 0);
		await expect(m.read(1, 3, 18, 5)).rejects.toThrow(ModbusException);
		await expect(m.read(1, 4, 0, 1)).rejects.toMatchObject({ code: 1 });
	});

	it('times out when nobody answers, then works again', async () => {
		const m = new ModbusRTU(fakeDevice(), 100, 0);
		await expect(m.read(2, 3, 0, 1)).rejects.toThrow(TimeoutError);
		expect(await m.read(1, 3, 0, 1)).toEqual([100]);
	});
});
