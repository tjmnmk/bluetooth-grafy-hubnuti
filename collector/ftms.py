"""Parser FTMS Treadmill Data (0x2ACD) včetně Urevo rozšíření o kroky.

Ověřeno na Urevo SpaceWalk 3S (URTM024, FW V90.04.11): flags 0x259c, 26 B.
"""

from __future__ import annotations

from dataclasses import dataclass

FTMS_SERVICE_UUID = "00001826-0000-1000-8000-00805f9b34fb"
TREADMILL_DATA_UUID = "00002acd-0000-1000-8000-00805f9b34fb"

_NOT_AVAILABLE_U16 = 0xFFFF


@dataclass(frozen=True)
class TreadmillData:
    speed_kmh: float | None = None
    distance_m: int | None = None
    kcal: int | None = None
    elapsed_s: int | None = None
    steps: int | None = None


def parse_treadmill_data(data: bytes) -> TreadmillData:
    """Rozparsuje notifikaci Treadmill Data. Při zkrácených datech vyhodí ValueError."""
    if len(data) < 2:
        raise ValueError(f"prilis kratka data: {len(data)} B")
    flags = int.from_bytes(data[0:2], "little")
    pos = 2

    def take(size: int) -> int:
        nonlocal pos
        if pos + size > len(data):
            raise ValueError(f"data konci predcasne (flags=0x{flags:04x}, len={len(data)})")
        value = int.from_bytes(data[pos:pos + size], "little")
        pos += size
        return value

    out: dict[str, int | float] = {}
    # Pole jsou v pořadí podle specifikace FTMS; nepotřebná jen přeskakujeme.
    if not flags & 0x0001:                  # bit 0 = "More Data" (invertovaný)
        out["speed_kmh"] = take(2) / 100
    if flags & 0x0002:                      # average speed
        take(2)
    if flags & 0x0004:                      # total distance
        out["distance_m"] = take(3)
    if flags & 0x0008:                      # inclination + ramp angle
        take(4)
    if flags & 0x0010:                      # elevation gain +/-
        take(4)
    if flags & 0x0020:                      # instantaneous pace
        take(1)
    if flags & 0x0040:                      # average pace
        take(1)
    if flags & 0x0080:                      # expended energy: total, per hour, per minute
        kcal = take(2)
        take(3)
        if kcal != _NOT_AVAILABLE_U16:
            out["kcal"] = kcal
    if flags & 0x0100:                      # heart rate
        take(1)
    if flags & 0x0200:                      # metabolic equivalent
        take(1)
    if flags & 0x0400:                      # elapsed time
        out["elapsed_s"] = take(2)
    if flags & 0x0800:                      # remaining time
        take(2)
    if flags & 0x1000:                      # force on belt + power output
        take(4)
    if flags & 0x2000:                      # Urevo: kroky (mimo specifikaci)
        out["steps"] = take(3)
    return TreadmillData(**out)
