"""Logika nad surovými daty: jedno vážení = jeden záznam, jedno zapnutí pásu = jeden trénink.

Nezávisí na bleak, aby šla testovat bez Bluetooth.
"""

from __future__ import annotations

import logging

from .db import Counters, Database
from .export import Exporter
from .ftms import TreadmillData
from .miscale import ScaleReading

log = logging.getLogger(__name__)


class ScaleTracker:
    """Váha opakovaně vysílá stejné měření; ukládáme ho jednou.

    Během jednoho vážení (do sestoupení nebo do odmlky váhy) se záznam jen přepisuje
    poslední ustálenou hodnotou. Po sestoupení váha ještě chvíli vysílá finální hodnotu -
    ta se zahodí díky kontrole duplicity v posledních DUPLICATE_WINDOW_S.
    """

    WEIGHING_TIMEOUT_S = 60
    DUPLICATE_WINDOW_S = 600

    def __init__(self, db: Database, exporter: Exporter):
        self.db = db
        self.exporter = exporter
        self.current_id: int | None = None
        self.current_kg: float | None = None
        self.last_seen = 0

    def _close(self) -> None:
        self.current_id = None
        self.current_kg = None

    def on_reading(self, r: ScaleReading, now: int) -> None:
        if self.current_id is not None and now - self.last_seen > self.WEIGHING_TIMEOUT_S:
            self._close()
        self.last_seen = now

        if r.stable and r.kg > 0:
            if self.current_id is not None:
                if abs(r.kg - self.current_kg) >= 0.005:
                    invalid = self.db.update_weight(self.current_id, r.kg)
                    self.current_kg = r.kg
                    log.info("vazeni upraveno: %.2f kg%s", r.kg, " (VADNE)" if invalid else "")
                    self.exporter.export_now()
            elif not self.db.has_recent_weight(r.kg, now - self.DUPLICATE_WINDOW_S):
                self.current_id, invalid = self.db.insert_weight(now, r.kg)
                self.current_kg = r.kg
                log.info("vazeni: %.2f kg%s", r.kg, " (VADNE)" if invalid else "")
                self.exporter.export_now()

        if r.removed:
            self._close()


class TreadmillTracker:
    """Převádí notifikace pásu na tréninky.

    Pás nemá stop, jen pauzu; čítače se nulují až vypnutím. Trénink = jedno zapnutí.
    - nulové čítače => pás je čerstvě zapnutý, další nenulová data jsou nový trénink
    - pokles čítačů => nový trénink
    - po znovupřipojení bez viděné nuly se navazuje na poslední trénink, pokud čítače
      neklesly a od posledního zápisu neuplynulo víc než RESUME_MAX_GAP_S
    """

    WRITE_EVERY_S = 10
    RESUME_MAX_GAP_S = 3600

    def __init__(self, db: Database, exporter: Exporter):
        self.db = db
        self.exporter = exporter
        self.session_id: int | None = None
        self.last: Counters | None = None
        self.reset_seen = False
        self.dirty = False
        self.last_write = 0

    def on_connect(self) -> None:
        self.session_id = None
        self.last = None
        self.reset_seen = False
        self.dirty = False

    def on_disconnect(self, now: int) -> None:
        self.flush(now)
        self.session_id = None

    def _resolve_session(self, c: Counters, now: int) -> int:
        if not self.reset_seen:
            prev = self.db.last_session()
            if (prev is not None
                    and now - prev.updated_at <= self.RESUME_MAX_GAP_S
                    and not c.any_decreased_from(prev.counters)):
                log.info("navazuji na trenink #%d", prev.id)
                return prev.id
        session_id = self.db.create_session(now - c.elapsed_s, now, c)
        log.info("novy trenink #%d", session_id)
        return session_id

    def on_data(self, d: TreadmillData, now: int) -> None:
        c = Counters(d.elapsed_s or 0, d.distance_m or 0, d.kcal or 0, d.steps)

        if c.is_zero():
            if self.session_id is not None:
                self.flush(now)
                log.info("citace vynulovany, trenink #%d ukoncen", self.session_id)
            self.session_id = None
            self.last = None
            self.reset_seen = True
            return

        if self.session_id is None:
            self.session_id = self._resolve_session(c, now)
            self.last_write = now
        elif self.last is not None and c.any_decreased_from(self.last):
            self.flush(now)
            self.session_id = self.db.create_session(now - c.elapsed_s, now, c)
            self.last_write = now
            log.info("citace klesly, novy trenink #%d", self.session_id)

        if c != self.last:
            self.last = c
            self.dirty = True

        stopped = d.speed_kmh is not None and d.speed_kmh == 0
        if self.dirty and (stopped or now - self.last_write >= self.WRITE_EVERY_S):
            self.flush(now)

    def flush(self, now: int) -> None:
        if self.session_id is None or self.last is None or not self.dirty:
            return
        self.db.update_session(self.session_id, now, self.last)
        self.dirty = False
        self.last_write = now
        self.exporter.mark_dirty()
