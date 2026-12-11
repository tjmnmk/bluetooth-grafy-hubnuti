"""Export dat ze SQLite do statického data.json (atomicky přes rename)."""

from __future__ import annotations

import json
import logging
import os
import time
from pathlib import Path

from .db import Database

log = logging.getLogger(__name__)

DATA_FILE = "data.json"


def build_payload(db: Database) -> dict:
    return {
        "generated_at": int(time.time()),
        # [ts, kg] - jen platná vážení
        "weights": [[r["ts"], r["kg"]] for r in db.valid_weights()],
        "sessions": [
            {
                "start": r["started_at"],
                "end": r["updated_at"],
                "elapsed": r["elapsed_s"],
                "distance": r["distance_m"],
                "kcal": r["kcal"],
                "steps": r["steps"],
            }
            for r in db.sessions()
        ],
    }


def write_atomic(path: Path, payload: dict) -> None:
    tmp = path.with_name(path.name + ".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


class Exporter:
    """Drží příznak změny; collector volá export_now() nebo periodicky export_if_dirty()."""

    def __init__(self, db: Database, out_dir: str | Path):
        self.db = db
        self.path = Path(out_dir) / DATA_FILE
        self.dirty = True

    def mark_dirty(self) -> None:
        self.dirty = True

    def export_now(self) -> None:
        try:
            write_atomic(self.path, build_payload(self.db))
            self.dirty = False
        except OSError:
            log.exception("export do %s selhal", self.path)

    def export_if_dirty(self) -> None:
        if self.dirty:
            self.export_now()
