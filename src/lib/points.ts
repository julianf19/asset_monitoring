// The heat pump's register map. This file is the only place that says what each register means.
//
// Heat pump: Haier R290 Super Aqua (Hydro Split / All in One), Modbus port CN2 on the indoor unit.
// Source: service manual SYJS-08-2024 REV.A, chapter 8 "Modbus" (docs/250312_SM_A2W_R290_…pdf, p. 88-93).
// Bus: 9600 baud, 8 data bits, no parity, 1 stop bit; device address 1; function 03 only (it ignores 04);
// at most 50 registers per request (manual p. 89).
//
// The router reads whole BLOCKS of registers, raw, and sends them as they are. The server keeps
// every raw block and decodes the POINTS below from them. Change a point here (register, type, scale)
// and deploy: at startup the server sees the change and re-decodes all stored history.
//
// Register numbers use the router's numbering: the same number you would type in the Teltonika
// "First Register" field, which counts from 1 (register = Modbus address + 1).
// This Haier's manual numbers are the Modbus addresses themselves (checked on the device on
// 2026-12-04: manual 40101 "on-off" is at address 40101), hence M(): manual number → register.
const M = (manual: number) => manual + 1;

export type Block = {
	/** First Register of the block's request on the router. */
	start: number;
	/** Register Count on the router (max 125; this heat pump: max 50). Documentation only: the server uses what arrives. */
	count: number;
	/** Function on the router: 3 = holding registers (default), 4 = input registers. Used by tools/modbus.ts. */
	fn?: 3 | 4;
};

/** Key = request Name on the router. Three requests: the readable registers are manual 40101-40205. */
export const BLOCKS: Record<string, Block> = {
	hp1: { start: M(40101), count: 50 }, // manual 40101-40150: state, settings, outputs, outdoor + tank temperatures
	hp2: { start: M(40151), count: 50 }, // manual 40151-40200: water temperatures, refrigerant circuit, flow, power
	hp3: { start: M(40201), count: 5 } // manual 40201-40205: fault codes
};

export type RegType = 'int16' | 'uint16' | 'int32' | 'uint32' | 'float32';

export type Point = {
	label: string;
	unit?: string;
	decimals?: number;
	/** Where the value comes from. Without block, the point is a value the router sends by name. */
	block?: string;
	register?: number;
	/** Default int16 (signed, so −3.5 °C sent as 65501 decodes right). 32-bit types use 2 registers. */
	type?: RegType;
	/** For 32-bit types: true when the first register holds the low word. Default false. */
	lowWordFirst?: boolean;
	/** Read one bit (0 = least significant) of a 16-bit register: 0 or 1. For status/alarm words. */
	bit?: number;
	/** shown = decoded * scale + offset. Heat pumps often send tenths of a degree: scale 0.1. */
	scale?: number;
	offset?: number;
	/** Text for coded values (modes, on/off), shown instead of the number. */
	states?: Record<number, string>;
	/** In the dashboard chart by default. */
	chart?: boolean;
};

const ON_OFF = { 0: 'Off', 1: 'On' };
const MODES = {
	0: 'Auto', 1: 'Cooling', 2: 'Heating', 3: 'DHW', 4: 'Pool', 5: 'Heating + pool',
	6: 'Auto + DHW', 7: 'Cooling + DHW', 8: 'Heating + DHW'
};
const temp = (label: string, manual: number, block: string, chart = false): Point => ({
	label, unit: '°C', decimals: 1, block, register: M(manual), scale: 0.1, chart
});
// Setpoints are sent in steps of 0.5 °C (32 = 16 °C).
const setpoint = (label: string, manual: number): Point => ({
	label, unit: '°C', decimals: 1, block: 'hp1', register: M(manual), scale: 0.5
});

// Order = order on screen. Zone 2, pool and solar registers are left out: not installed
// (their sensors read −30.0 °C).
export const POINTS: Record<string, Point> = {
	// State
	on_off: { label: 'Heat pump', block: 'hp1', register: M(40101), states: ON_OFF },
	operating_mode: { label: 'Operating mode', block: 'hp2', register: M(40153), states: MODES },
	mode_setting: { label: 'Mode setting', block: 'hp1', register: M(40102), states: MODES },
	defrosting: { label: 'Defrosting', block: 'hp1', register: M(40139), states: { 0: 'No', 1: 'Yes' } },
	fault_code: { label: 'Fault code', block: 'hp3', register: M(40205), decimals: 0 },
	fault_subcode: { label: 'Fault subcode', block: 'hp3', register: M(40204), decimals: 0 },

	// Temperatures
	outdoor_temp: temp('Outdoor temperature', 40141, 'hp1', true),
	water_out_temp: temp('Water outlet (Two)', 40152, 'hp2', true),
	water_in_temp: temp('Water inlet (Twi)', 40151, 'hp2', true),
	dhw_tank_temp: temp('DHW tank', 40147, 'hp1', true),
	zone1_setpoint: setpoint('Zone 1 setpoint', 40103),
	dhw_setpoint: setpoint('DHW setpoint', 40107),

	// Energy and water
	electric_power: { label: 'Electrical power', unit: 'W', decimals: 0, block: 'hp2', register: M(40195), type: 'uint32' },
	heat_power: { label: 'Heat output', unit: 'W', decimals: 0, block: 'hp2', register: M(40197), type: 'uint32' },
	water_flow: { label: 'Water flow', unit: 'L/min', decimals: 1, block: 'hp2', register: M(40191), scale: 0.1 },
	water_pressure: { label: 'Water pressure', unit: 'bar', decimals: 1, block: 'hp2', register: M(40192), scale: 0.1 },
	input_current: { label: 'Input current', unit: 'A', decimals: 1, block: 'hp2', register: M(40194), scale: 0.1 },

	// Refrigerant circuit
	compressor_freq: { label: 'Compressor frequency', unit: 'Hz', decimals: 1, block: 'hp2', register: M(40159), scale: 0.1 },
	compressor_current: { label: 'Compressor current', unit: 'A', decimals: 1, block: 'hp2', register: M(40193), scale: 0.1 },
	fan_speed: { label: 'Fan speed', unit: 'rpm', decimals: 0, block: 'hp2', register: M(40160) },
	high_pressure: { label: 'High pressure', unit: 'bar', decimals: 2, block: 'hp2', register: M(40157), scale: 0.01 },
	low_pressure: { label: 'Low pressure', unit: 'bar', decimals: 2, block: 'hp2', register: M(40158), scale: 0.01 },
	discharge_temp: temp('Compressor discharge', 40161, 'hp2'),
	suction_temp: temp('Compressor suction', 40162, 'hp2'),
	ipm_temp: temp('IPM (inverter) temperature', 40163, 'hp2'),
	thi_temp: temp('Thi sensor', 40164, 'hp2'),
	tho_temp: temp('Tho sensor', 40165, 'hp2'),

	// Outputs
	zone1_pump: { label: 'Zone 1 pump', block: 'hp1', register: M(40132), states: ON_OFF },
	tank_heater: { label: 'Tank electric heater', block: 'hp1', register: M(40138), states: ON_OFF }
};

export function pointFor(name: string): Point {
	return POINTS[name] ?? { label: name };
}

/** A value as text: its state name if it has one, else the number with its unit. */
export function formatValue(name: string, v: number): string {
	const p = pointFor(name);
	const state = p.states?.[Math.round(v)];
	if (state !== undefined) return state;
	return `${v.toFixed(p.decimals ?? 1)}${p.unit ? ' ' + p.unit : ''}`;
}
