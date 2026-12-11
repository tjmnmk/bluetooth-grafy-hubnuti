"""Parser reklamních dat Xiaomi Mi Scale 2 (služba Weight Scale 0x181D)."""

from __future__ import annotations

from dataclasses import dataclass

WEIGHT_SCALE_SERVICE_UUID = "0000181d-0000-1000-8000-00805f9b34fb"

_LB_TO_KG = 0.45359237
_JIN_TO_KG = 0.5


@dataclass(frozen=True)
class ScaleReading:
    kg: float
    stable: bool     # ustálené měření
    removed: bool    # člověk sestoupil z váhy


def parse_scale(data: bytes) -> ScaleReading | None:
    if len(data) < 3:
        return None
    ctrl = data[0]
    raw = int.from_bytes(data[1:3], "little")
    if ctrl & 0x01:
        kg = raw / 100 * _LB_TO_KG
    elif ctrl & 0x10:
        kg = raw / 100 * _JIN_TO_KG
    else:
        kg = raw / 200
    return ScaleReading(kg=round(kg, 2), stable=bool(ctrl & 0x20), removed=bool(ctrl & 0x80))
