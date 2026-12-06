#!/usr/bin/env python3
"""Pretends to be the heat pump on RS485: a Modbus RTU slave (server) for testing the router.

Wire the router's RS485 to a USB-RS485 dongle on this computer, then:

    python3 scripts/modbus_slave.py /dev/tty.usbserial-XXXX
    python3 scripts/modbus_slave.py /dev/tty.usbserial-XXXX --id 1 --baud 9600 --parity N

Serves registers 1..COUNT (router numbering, "First Register" counts from 1) for both
function 3 (holding) and 4 (input), with the same values. Values change every few seconds
and match the example map in src/lib/points.ts, so /raw on the server shows plausible
temperatures. Every request is printed, so you see exactly what the router asks for.
A read outside 1..COUNT gets Modbus exception 02 (illegal data address), like a real device.

Needs pyserial only:  python3 -m pip install pyserial   (or in a venv)
List serial ports:    ls /dev/tty.usb*     (macOS)   /  ls /dev/ttyUSB*  (Linux)
"""

import argparse
import math
import struct
import sys
import time

try:
    import serial
except ImportError:
    sys.exit("pyserial is missing: python3 -m pip install pyserial")


def crc16(data: bytes) -> int:
    crc = 0xFFFF
    for b in data:
        crc ^= b
        for _ in range(8):
            crc = (crc >> 1) ^ 0xA001 if crc & 1 else crc >> 1
    return crc


def with_crc(frame: bytes) -> bytes:
    return frame + struct.pack("<H", crc16(frame))


def registers(count: int, t: float) -> list[int]:
    """Register values (index 0 = register 1), same shape as scripts/simulate.mjs."""
    outdoor = round(-35 + 20 * math.sin(t / 60))  # tenths of °C, goes below 0
    running = math.sin(t / 45) > -0.3
    flow = round(380 + 10 * math.sin(t / 10)) if running else 280
    ret = flow - (50 if running else 10)
    dhw = round(480 + 20 * math.sin(t / 120))
    energy = int(t // 4) % 1_000_000  # 0.1 kWh, can exceed 65535 → 2 registers
    r = [0] * count
    values = {
        1: outdoor & 0xFFFF,  # int16 as the wire carries it: -3.5 °C → 65501
        2: flow,
        3: ret,
        4: dhw,
        5: round(45 + 15 * math.sin(t / 20)) if running else 0,
        10: energy >> 16,  # uint32, high word first
        11: energy & 0xFFFF,
        12: 1 if running else 0,  # status word, bit 0 = compressor
    }
    for reg, v in values.items():
        if reg <= count:
            r[reg - 1] = v
    return r


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("port", help="serial device, e.g. /dev/tty.usbserial-A10KXYZ")
    p.add_argument("--id", type=int, default=1, help="slave address = router's Server ID (default 1)")
    p.add_argument("--baud", type=int, default=9600)
    p.add_argument("--parity", choices="NEO", default="N")
    p.add_argument("--stopbits", type=int, choices=(1, 2), default=1)
    p.add_argument("--count", type=int, default=20, help="registers served, 1..COUNT (default 20)")
    args = p.parse_args()

    ser = serial.Serial(
        args.port, args.baud, bytesize=8, parity=args.parity, stopbits=args.stopbits, timeout=0.05
    )
    print(f"Slave {args.id} on {args.port}, {args.baud} 8{args.parity}{args.stopbits}, "
          f"registers 1..{args.count} (FC 3 and 4). Ctrl-C to stop.")

    t0 = time.monotonic()
    buf = bytearray()
    while True:
        chunk = ser.read(256)
        if not chunk:
            if buf:  # silence after bytes = end of frame; leftovers are noise or another slave's traffic
                print(f"  ignored {len(buf)} byte(s): {buf.hex(' ')}")
                buf.clear()
            continue
        buf += chunk
        # Read requests are always 8 bytes: id, fc, addr(2), count(2), crc(2).
        while len(buf) >= 8:
            frame = bytes(buf[:8])
            if crc16(frame[:6]) != struct.unpack("<H", frame[6:])[0]:
                del buf[0]  # resync
                continue
            del buf[:8]
            slave, fc, addr, qty = struct.unpack(">BBHH", frame[:6])
            if slave != args.id:
                print(f"  request for slave {slave} (we are {args.id}): no answer")
                continue
            first = addr + 1  # router numbering
            if fc not in (3, 4):
                ser.write(with_crc(bytes([slave, fc | 0x80, 0x01])))  # illegal function
                print(f"FC {fc} not supported → exception 01")
                continue
            if not 1 <= qty <= 125 or first < 1 or first + qty - 1 > args.count:
                ser.write(with_crc(bytes([slave, fc | 0x80, 0x02])))  # illegal data address
                print(f"FC {fc} registers {first}..{first + qty - 1} → exception 02 (outside 1..{args.count})")
                continue
            regs = registers(args.count, time.monotonic() - t0)[addr : addr + qty]
            ser.write(with_crc(bytes([slave, fc, 2 * qty]) + struct.pack(f">{qty}H", *regs)))
            print(f"FC {fc} registers {first}..{first + qty - 1} → {regs}")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
