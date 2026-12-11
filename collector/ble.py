"""BLE smyčka: pasivně poslouchá váhu, k pásu se připojuje, jakmile ho uvidí."""

from __future__ import annotations

import asyncio
import logging
import time

from bleak import BleakClient, BleakScanner
from bleak.backends.device import BLEDevice
from bleak.backends.scanner import AdvertisementData

from .export import Exporter
from .ftms import FTMS_SERVICE_UUID, TREADMILL_DATA_UUID, parse_treadmill_data
from .miscale import WEIGHT_SCALE_SERVICE_UUID, parse_scale
from .trackers import ScaleTracker, TreadmillTracker

log = logging.getLogger(__name__)

TREADMILL_NAME_PREFIX = "URTM"
CONNECT_TIMEOUT_S = 20
STALE_AFTER_S = 30        # pás posílá data 1x/s; delší ticho = mrtvé spojení
RETRY_DELAY_S = 10
EXPORT_INTERVAL_S = 30


class Collector:
    def __init__(self, exporter: Exporter, scale: ScaleTracker, treadmill: TreadmillTracker,
                 scale_mac: str, treadmill_mac: str | None):
        self.exporter = exporter
        self.scale = scale
        self.treadmill = treadmill
        self.scale_mac = scale_mac.upper()
        self.treadmill_mac = treadmill_mac.upper() if treadmill_mac else None
        self._treadmill_seen = asyncio.Event()
        self._treadmill_device: BLEDevice | None = None
        self._connected = False
        self._scanning = False
        self._last_data = 0.0

    # --- reklamy ----------------------------------------------------------

    def _is_treadmill(self, device: BLEDevice, adv: AdvertisementData) -> bool:
        if self.treadmill_mac:
            return device.address.upper() == self.treadmill_mac
        name = (adv.local_name or device.name or "").upper()
        return name.startswith(TREADMILL_NAME_PREFIX) and FTMS_SERVICE_UUID in adv.service_uuids

    def _on_advertisement(self, device: BLEDevice, adv: AdvertisementData) -> None:
        if device.address.upper() == self.scale_mac:
            data = adv.service_data.get(WEIGHT_SCALE_SERVICE_UUID)
            reading = parse_scale(bytes(data)) if data else None
            if reading is not None:
                try:
                    self.scale.on_reading(reading, int(time.time()))
                except Exception:
                    log.exception("zpracovani vazeni selhalo")
            return
        if not self._connected and self._is_treadmill(device, adv):
            self._treadmill_device = device
            self._treadmill_seen.set()

    # --- skener -----------------------------------------------------------

    async def _start_scanner(self, scanner: BleakScanner) -> None:
        if not self._scanning:
            await scanner.start()
            self._scanning = True

    async def _stop_scanner(self, scanner: BleakScanner) -> None:
        if self._scanning:
            self._scanning = False
            try:
                await scanner.stop()
            except Exception:
                log.warning("zastaveni skeneru selhalo", exc_info=True)

    # --- pás --------------------------------------------------------------

    def _on_treadmill_data(self, _sender, data: bytearray) -> None:
        self._last_data = time.monotonic()
        try:
            parsed = parse_treadmill_data(bytes(data))
        except ValueError as e:
            log.warning("neplatna data z pasu: %s (%s)", e, bytes(data).hex(" "))
            return
        try:
            self.treadmill.on_data(parsed, int(time.time()))
        except Exception:
            log.exception("zpracovani dat z pasu selhalo")

    async def _treadmill_connection(self, scanner: BleakScanner) -> None:
        device = self._treadmill_device
        disconnected = asyncio.Event()
        log.info("pripojuji pas %s (%s)", device.address, device.name)
        try:
            async with BleakClient(device, disconnected_callback=lambda _c: disconnected.set(),
                                   timeout=CONNECT_TIMEOUT_S) as client:
                self._connected = True
                self.treadmill.on_connect()
                self._last_data = time.monotonic()
                await client.start_notify(TREADMILL_DATA_UUID, self._on_treadmill_data)
                log.info("pas pripojen")
                # Během spojení dál posloucháme váhu.
                await self._start_scanner(scanner)
                try:
                    while not disconnected.is_set():
                        try:
                            await asyncio.wait_for(disconnected.wait(), timeout=5)
                        except asyncio.TimeoutError:
                            pass
                        if time.monotonic() - self._last_data > STALE_AFTER_S:
                            log.warning("pas %d s neposlal data, odpojuji", STALE_AFTER_S)
                            break
                finally:
                    await self._stop_scanner(scanner)
            log.info("pas odpojen")
        except Exception as e:
            log.warning("spojeni s pasem selhalo: %s", e)
            await asyncio.sleep(RETRY_DELAY_S)
        finally:
            self._connected = False
            self.treadmill.on_disconnect(int(time.time()))
            self.exporter.export_now()

    # --- hlavní smyčky ----------------------------------------------------

    async def _export_loop(self) -> None:
        while True:
            await asyncio.sleep(EXPORT_INTERVAL_S)
            self.exporter.export_if_dirty()

    async def run(self) -> None:
        self.exporter.export_now()
        export_task = asyncio.create_task(self._export_loop())
        scanner = BleakScanner(detection_callback=self._on_advertisement)
        try:
            while True:
                try:
                    await self._start_scanner(scanner)
                except Exception as e:
                    log.warning("skenovani nelze spustit: %s", e)
                    await asyncio.sleep(RETRY_DELAY_S)
                    continue
                try:
                    await self._treadmill_seen.wait()
                finally:
                    # BlueZ nemá rád připojování během skenování.
                    await self._stop_scanner(scanner)
                self._treadmill_seen.clear()
                await self._treadmill_connection(scanner)
                self._treadmill_seen.clear()
        finally:
            export_task.cancel()
            await self._stop_scanner(scanner)
            self.exporter.export_now()
