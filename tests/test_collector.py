"""Testy bez Bluetooth: python3 -m unittest discover -s tests"""

import json
import tempfile
import unittest
from pathlib import Path

from collector.db import Database
from collector.export import DATA_FILE, Exporter
from collector.ftms import TreadmillData, parse_treadmill_data
from collector.miscale import ScaleReading, parse_scale
from collector.trackers import ScaleTracker, TreadmillTracker


def frame(hexstr: str) -> bytes:
    return bytes.fromhex(hexstr)


# Skutečné rámce z URTM024 (FW V90.04.11)
IDLE = frame("9c 25 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00")
WALKING = frame("9c 25 5e 01 1e 00 00 5a 00 00 00 00 00 00 00 04 00 00 00 00 00 36 00 0d 00 00")
PAUSED = frame("9c 25 00 00 28 00 00 5a 00 00 00 00 00 00 00 04 00 00 00 00 00 38 00 12 00 00")


def td(elapsed, distance, kcal, steps=0, speed=3.0):
    return TreadmillData(speed_kmh=speed, distance_m=distance, kcal=kcal,
                         elapsed_s=elapsed, steps=steps)


class FtmsTest(unittest.TestCase):
    def test_walking(self):
        d = parse_treadmill_data(WALKING)
        self.assertEqual(d, TreadmillData(speed_kmh=3.5, distance_m=30, kcal=4,
                                          elapsed_s=54, steps=13))

    def test_idle(self):
        d = parse_treadmill_data(IDLE)
        self.assertEqual((d.elapsed_s, d.distance_m, d.kcal, d.steps), (0, 0, 0, 0))

    def test_truncated(self):
        with self.assertRaises(ValueError):
            parse_treadmill_data(WALKING[:20])


class MiScaleTest(unittest.TestCase):
    def test_kg_stable(self):
        # ctrl 0x22 = stabilni, kg; 0x3a98 / 200 = 75.0 kg
        r = parse_scale(bytes([0x22, 0x98, 0x3A]))
        self.assertEqual(r, ScaleReading(kg=75.0, stable=True, removed=False))

    def test_removed(self):
        r = parse_scale(bytes([0xA2, 0x98, 0x3A]))
        self.assertTrue(r.stable and r.removed)

    def test_short(self):
        self.assertIsNone(parse_scale(b"\x22"))


class DbTestCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.db = Database(self.dir / "t.sqlite")
        self.exporter = Exporter(self.db, self.dir)

    def tearDown(self):
        self.db.close()
        self.tmp.cleanup()

    def weights(self):
        return [tuple(r) for r in self.db.conn.execute("SELECT ts, kg, invalid FROM weights ORDER BY id")]

    def sessions(self):
        return [tuple(r) for r in self.db.conn.execute(
            "SELECT started_at, elapsed_s, distance_m, kcal, steps FROM sessions ORDER BY id")]


class ScaleTrackerTest(DbTestCase):
    def test_one_weighing_one_row(self):
        s = ScaleTracker(self.db, self.exporter)
        s.on_reading(ScaleReading(80.0, False, False), 1000)
        s.on_reading(ScaleReading(80.1, True, False), 1001)
        s.on_reading(ScaleReading(80.2, True, False), 1002)    # dorovnání -> update
        s.on_reading(ScaleReading(80.2, True, True), 1005)     # sestoupil
        s.on_reading(ScaleReading(80.2, True, True), 1010)     # opakované vysílání
        self.assertEqual(self.weights(), [(1001, 80.2, 0)])

    def test_new_weighing_later(self):
        s = ScaleTracker(self.db, self.exporter)
        s.on_reading(ScaleReading(80.0, True, True), 1000)
        s.on_reading(ScaleReading(80.0, True, True), 1000 + 3600)
        self.assertEqual(len(self.weights()), 2)

    def test_invalid_flag(self):
        s = ScaleTracker(self.db, self.exporter)
        s.on_reading(ScaleReading(80.0, True, True), 1000)
        s.on_reading(ScaleReading(60.0, True, True), 2000)     # host
        s.on_reading(ScaleReading(60.1, True, True), 3000)     # host znovu - pořád vadné
        s.on_reading(ScaleReading(79.5, True, True), 4000)
        self.assertEqual([w[2] for w in self.weights()], [0, 1, 1, 0])

    def test_export_excludes_invalid(self):
        s = ScaleTracker(self.db, self.exporter)
        s.on_reading(ScaleReading(80.0, True, True), 1000)
        s.on_reading(ScaleReading(60.0, True, True), 2000)
        data = json.loads((self.dir / DATA_FILE).read_text())
        self.assertEqual(data["weights"], [[1000, 80.0]])


class TreadmillTrackerTest(DbTestCase):
    def test_session_with_pause_and_reconnect(self):
        t = TreadmillTracker(self.db, self.exporter)
        t.on_connect()
        t.on_data(parse_treadmill_data(IDLE), 1000)
        t.on_data(td(1, 0, 0), 1001)
        t.on_data(td(47, 30, 3, speed=0), 1050)                  # pauza
        t.on_disconnect(1060)
        t.on_connect()                                          # reconnect, pás pořád zapnutý
        t.on_data(td(47, 30, 3, speed=0), 1070)
        t.on_data(parse_treadmill_data(WALKING), 1080)
        t.on_data(parse_treadmill_data(PAUSED), 1082)
        self.assertEqual(self.sessions(), [(1000, 56, 40, 4, 18)])

    def test_power_cycle_new_session(self):
        t = TreadmillTracker(self.db, self.exporter)
        t.on_connect()
        t.on_data(td(100, 200, 10, speed=0), 1000)
        t.on_disconnect(1001)
        t.on_connect()
        t.on_data(parse_treadmill_data(IDLE), 1500)              # vypnuto/zapnuto
        t.on_data(td(5, 0, 0), 1505)
        t.on_data(td(200, 300, 15, speed=0), 1700)
        self.assertEqual(self.sessions(), [(900, 100, 200, 10, 0), (1500, 200, 300, 15, 0)])

    def test_counters_drop_without_zero(self):
        t = TreadmillTracker(self.db, self.exporter)
        t.on_connect()
        t.on_data(td(100, 200, 10, speed=0), 1000)
        t.on_data(td(3, 0, 0, speed=0), 1010)
        self.assertEqual(len(self.sessions()), 2)

    def test_long_gap_new_session(self):
        t = TreadmillTracker(self.db, self.exporter)
        t.on_connect()
        t.on_data(td(100, 200, 10, speed=0), 1000)
        t.on_disconnect(1001)
        t.on_connect()
        t.on_data(td(500, 900, 40, speed=0), 1000 + 2 * 3600)
        self.assertEqual(len(self.sessions()), 2)


if __name__ == "__main__":
    unittest.main()
