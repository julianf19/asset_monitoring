import { describe, expect, it } from 'vitest';
import { decodePoint, toWords } from './decode';

describe('decodePoint', () => {
	// Block starting at register 10: [21.5 °C, -3.5 °C as uint16, 0x0001 0x86A0 = 100000, status 0b101]
	const words = toWords([215, 65501, 1, 0x86a0, 5]);

	it('reads int16 by default, signed', () => {
		expect(decodePoint(words, 10, { label: '', register: 10, scale: 0.1 })).toBeCloseTo(21.5);
		expect(decodePoint(words, 10, { label: '', register: 11, scale: 0.1 })).toBeCloseTo(-3.5);
		expect(decodePoint(words, 10, { label: '', register: 11, type: 'uint16' })).toBe(65501);
	});

	it('accepts registers the router already sent as signed', () => {
		expect(toWords([-35])).toEqual([65501]);
	});

	it('combines two registers for 32-bit types, in either word order', () => {
		expect(decodePoint(words, 10, { label: '', register: 12, type: 'uint32' })).toBe(100000);
		expect(decodePoint(toWords([0x86a0, 1]), 1, { label: '', register: 1, type: 'uint32', lowWordFirst: true })).toBe(100000);
		expect(decodePoint(toWords([0xffff, 0xfffe]), 1, { label: '', register: 1, type: 'int32' })).toBe(-2);
		expect(decodePoint(toWords([0x41a8, 0]), 1, { label: '', register: 1, type: 'float32' })).toBe(21);
	});

	it('reads single bits', () => {
		expect(decodePoint(words, 10, { label: '', register: 14, bit: 0 })).toBe(1);
		expect(decodePoint(words, 10, { label: '', register: 14, bit: 1 })).toBe(0);
		expect(decodePoint(words, 10, { label: '', register: 14, bit: 2 })).toBe(1);
	});

	it('gives nothing for registers outside the block', () => {
		expect(decodePoint(words, 10, { label: '', register: 9 })).toBeUndefined();
		expect(decodePoint(words, 10, { label: '', register: 15 })).toBeUndefined();
		expect(decodePoint(words, 10, { label: '', register: 14, type: 'uint32' })).toBeUndefined();
	});
});
