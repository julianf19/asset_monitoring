import { describe, expect, it } from 'vitest';
import { parsePayload, parseTime } from './parse';

const NOW = 1_764_079_200; // 2025-11-25 14:00 UTC

describe('parsePayload', () => {
	it('reads Teltonika-style records with a stringified register array', () => {
		const body = JSON.stringify([
			{ TS: String(NOW - 60), ID: '1', IP: '', Name: 'flow_temp', Addr: '100', Data: '[352]' },
			{ TS: String(NOW - 60), ID: '1', IP: '', Name: 'return_temp', Addr: '101', Data: '[298]' }
		]);
		expect(parsePayload(body, NOW)).toEqual([
			{ name: 'flow_temp', ts: NOW - 60, value: 352 },
			{ name: 'return_temp', ts: NOW - 60, value: 298 }
		]);
	});

	it('handles the {input1: [...]} wrapper and lowercase keys', () => {
		const body = JSON.stringify({ input1: [{ time: NOW, request_name: 'dhw_temp', data: 48.5 }] });
		expect(parsePayload(body, NOW)).toEqual([{ name: 'dhw_temp', ts: NOW, value: 48.5 }]);
	});

	it('splits multi-register data into suffixed names', () => {
		const body = JSON.stringify([{ Name: 'temps', Data: '[1, 2, 3]' }]);
		expect(parsePayload(body, NOW).map((s) => [s.name, s.value])).toEqual([
			['temps_0', 1],
			['temps_1', 2],
			['temps_2', 3]
		]);
	});

	it('accepts a flat object of numbers and skips metadata', () => {
		const body = JSON.stringify({ ts: NOW, flow_temp: 35.2, outdoor_temp: '-3.5', ID: 1, note: 'x' });
		expect(parsePayload(body, NOW)).toEqual([
			{ name: 'flow_temp', ts: NOW, value: 35.2 },
			{ name: 'outdoor_temp', ts: NOW, value: -3.5 }
		]);
	});

	it('accepts concatenated JSON objects', () => {
		const body = `{"Name":"a","Data":"1"}\n{"Name":"b","Data":"2"}`;
		expect(parsePayload(body, NOW).map((s) => s.name)).toEqual(['a', 'b']);
	});

	it('drops N/A values and falls back to receive time for bad clocks', () => {
		const body = JSON.stringify([
			{ TS: '0', Name: 'a', Data: '21' },
			{ TS: String(NOW), Name: 'b', Data: 'N/A' }
		]);
		expect(parsePayload(body, NOW)).toEqual([{ name: 'a', ts: NOW, value: 21 }]);
	});

	it('returns nothing for garbage', () => {
		expect(parsePayload('hello', NOW)).toEqual([]);
	});
});

describe('parseTime', () => {
	it('understands seconds, milliseconds, ISO and day/month/year', () => {
		expect(parseTime(NOW, NOW)).toBe(NOW);
		expect(parseTime(NOW * 1000, NOW)).toBe(NOW);
		expect(parseTime('2025-11-25T14:00:00Z', NOW)).toBe(NOW);
		expect(parseTime('25/11/2025 14:00:00', NOW)).toBe(parseTime('2025-11-25 14:00:00', NOW));
		expect(parseTime(NOW + 3600, NOW)).toBeUndefined();
	});
});

describe('parseRecords', () => {
	it('keeps a register block together, in order', async () => {
		const { parseRecords } = await import('./parse');
		const body = JSON.stringify([{ TS: String(NOW), Name: 'hp', Data: '[215, 65501, 0]' }]);
		const [rec] = parseRecords(body, NOW);
		expect(rec.name).toBe('hp');
		expect(rec.values.map(([, v]) => v)).toEqual([215, 65501, 0]);
	});
});
