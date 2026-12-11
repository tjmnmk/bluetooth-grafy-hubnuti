#!/usr/bin/env python3
"""Diagnostika pásu Urevo (FTMS).

Najde pás, vypíše GATT strom, přečte čitelné charakteristiky a po zadanou dobu
loguje všechny notifikace/indikace v hexu. Treadmill Data (0x2ACD) navíc dekóduje.

Nic do pásu nezapisuje (kromě přihlášení k notifikacím), Control Point se nepoužívá.

Použití:
    python3 probe_treadmill.py                     # sken podle jména URTM* / služby FTMS
    python3 probe_treadmill.py -a AA:BB:CC:DD:EE:FF -d 120 | tee probe.log

Pás inzeruje jen krátce po zapnutí -> spusť skript a pak pás zapni.
Aplikace Urevo v telefonu musí být zavřená (pás unese jen jedno spojení).
"""

import argparse
import asyncio
import struct
import sys
import time

from bleak import BleakClient, BleakScanner

FTMS_SERVICE = "00001826-0000-1000-8000-00805f9b34fb"
TREADMILL_DATA = "00002acd-0000-1000-8000-00805f9b34fb"

T0 = time.monotonic()


def log(msg: str) -> None:
    print(f"[{time.monotonic() - T0:8.2f}] {msg}", flush=True)


def decode_treadmill_data(data: bytes) -> str:
    """Dekóduje FTMS Treadmill Data podle flagů (+ Urevo kroky v bitu 13)."""
    try:
        flags = struct.unpack_from("<H", data, 0)[0]
        i = 2
        out = [f"flags=0x{flags:04x}"]

        def u8():
            nonlocal i
            v = data[i]
            i += 1
            return v

        def u16():
            nonlocal i
            v = struct.unpack_from("<H", data, i)[0]
            i += 2
            return v

        def s16():
            nonlocal i
            v = struct.unpack_from("<h", data, i)[0]
            i += 2
            return v

        def u24():
            nonlocal i
            v = int.from_bytes(data[i:i + 3], "little")
            i += 3
            return v

        if not flags & (1 << 0):
            out.append(f"speed={u16() / 100:.2f}km/h")
        if flags & (1 << 1):
            out.append(f"avg_speed={u16() / 100:.2f}km/h")
        if flags & (1 << 2):
            out.append(f"distance={u24()}m")
        if flags & (1 << 3):
            out.append(f"incline={s16() / 10:.1f}% ramp={s16() / 10:.1f}")
        if flags & (1 << 4):
            out.append(f"elev+={u16() / 10:.1f}m elev-={u16() / 10:.1f}m")
        if flags & (1 << 5):
            out.append(f"pace={u8()}")
        if flags & (1 << 6):
            out.append(f"avg_pace={u8()}")
        if flags & (1 << 7):
            out.append(f"kcal={u16()} kcal/h={u16()} kcal/min={u8()}")
        if flags & (1 << 8):
            out.append(f"hr={u8()}")
        if flags & (1 << 9):
            out.append(f"met={u8() / 10:.1f}")
        if flags & (1 << 10):
            out.append(f"elapsed={u16()}s")
        if flags & (1 << 11):
            out.append(f"remaining={u16()}s")
        if flags & (1 << 12):
            out.append(f"force={s16()} power={s16()}W")
        if flags & (1 << 13):
            out.append(f"steps(urevo)={u24()}")
        if i != len(data):
            out.append(f"!! zbylo {len(data) - i} B / precteno {i} z {len(data)}")
        return " ".join(out)
    except (struct.error, IndexError) as e:
        return f"!! chyba dekodovani: {e}"


def is_treadmill(dev, adv) -> bool:
    name = (adv.local_name or dev.name or "").upper()
    return name.startswith("URTM") or FTMS_SERVICE in adv.service_uuids


async def find_device(address: str | None, timeout: float):
    log(f"skenuji max {timeout:.0f} s ... (zapni pas)")
    seen = set()

    def flt(dev, adv):
        if dev.address not in seen:
            seen.add(dev.address)
            log(f"  videno: {dev.address} name={adv.local_name or dev.name!r} "
                f"rssi={adv.rssi} uuids={adv.service_uuids}")
        if address:
            return dev.address.upper() == address.upper()
        return is_treadmill(dev, adv)

    return await BleakScanner.find_device_by_filter(flt, timeout=timeout)


async def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("-a", "--address", help="MAC adresa pasu (jinak hleda URTM*/FTMS)")
    ap.add_argument("-d", "--duration", type=float, default=90,
                    help="jak dlouho logovat notifikace v sekundach (default 90)")
    ap.add_argument("-s", "--scan-timeout", type=float, default=60,
                    help="jak dlouho skenovat (default 60)")
    args = ap.parse_args()

    dev = await find_device(args.address, args.scan_timeout)
    if dev is None:
        log("pas nenalezen")
        return 1
    log(f"nalezen: {dev.address} {dev.name!r}, pripojuji ...")

    async with BleakClient(dev, timeout=20) as client:
        log("pripojeno, GATT strom:")
        notifiable = []
        for svc in client.services:
            log(f"SERVICE {svc.uuid}  ({svc.description})")
            for ch in svc.characteristics:
                props = ",".join(ch.properties)
                line = f"  CHAR {ch.uuid} h=0x{ch.handle:04x} [{props}] ({ch.description})"
                if "read" in ch.properties:
                    try:
                        val = await client.read_gatt_char(ch)
                        txt = bytes(val).decode("utf-8", "replace") if val.isascii() else ""
                        line += f"\n      = {bytes(val).hex(' ')}"
                        if txt.isprintable() and txt:
                            line += f"  {txt!r}"
                    except Exception as e:  # noqa: BLE001 - diagnostika
                        line += f"\n      ! read selhal: {e}"
                log(line)
                for d in ch.descriptors:
                    log(f"    DESC {d.uuid} h=0x{d.handle:04x}")
                if "notify" in ch.properties or "indicate" in ch.properties:
                    notifiable.append(ch)

        def make_cb(ch):
            def cb(_sender, data: bytearray):
                raw = bytes(data)
                msg = f"NOTIFY {ch.uuid[4:8]} len={len(raw)} {raw.hex(' ')}"
                if ch.uuid.lower() == TREADMILL_DATA:
                    msg += f"\n           -> {decode_treadmill_data(raw)}"
                log(msg)
            return cb

        for ch in notifiable:
            try:
                await client.start_notify(ch, make_cb(ch))
                log(f"odebiram {ch.uuid}")
            except Exception as e:  # noqa: BLE001
                log(f"! start_notify {ch.uuid} selhal: {e}")

        log(f"loguji {args.duration:.0f} s - rozjed pas, zmen rychlost, zastav ho ...")
        await asyncio.sleep(args.duration)
    log("hotovo")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(asyncio.run(main()))
    except KeyboardInterrupt:
        sys.exit(130)
