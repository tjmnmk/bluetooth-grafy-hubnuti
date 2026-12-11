"""SQLite úložiště vážení a tréninků na pásu. Časy jsou unix sekundy (UTC)."""

from __future__ import annotations

import sqlite3
from dataclasses import dataclass
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS weights (
    id      INTEGER PRIMARY KEY,
    ts      INTEGER NOT NULL,
    kg      REAL    NOT NULL,
    invalid INTEGER NOT NULL DEFAULT 0   -- 1 = odchylka > INVALID_DELTA_KG, do grafů nejde
);
CREATE INDEX IF NOT EXISTS weights_ts ON weights(ts);

CREATE TABLE IF NOT EXISTS sessions (
    id         INTEGER PRIMARY KEY,
    started_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    elapsed_s  INTEGER NOT NULL,
    distance_m INTEGER NOT NULL,
    kcal       INTEGER NOT NULL,
    steps      INTEGER
);
CREATE INDEX IF NOT EXISTS sessions_started ON sessions(started_at);
"""

INVALID_DELTA_KG = 10.0
KG_EPSILON = 0.005


@dataclass(frozen=True)
class Counters:
    """Kumulativní čítače pásu za jedno zapnutí."""
    elapsed_s: int
    distance_m: int
    kcal: int
    steps: int | None

    def is_zero(self) -> bool:
        return self.elapsed_s == 0 and self.distance_m == 0 and self.kcal == 0

    def any_decreased_from(self, other: Counters) -> bool:
        return (self.elapsed_s < other.elapsed_s
                or self.distance_m < other.distance_m
                or self.kcal < other.kcal)


@dataclass(frozen=True)
class SessionRow:
    id: int
    started_at: int
    updated_at: int
    counters: Counters


class Database:
    def __init__(self, path: str | Path):
        self.conn = sqlite3.connect(str(path))
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA journal_mode=WAL")
        self.conn.execute("PRAGMA synchronous=NORMAL")
        self.conn.executescript(SCHEMA)

    def close(self) -> None:
        self.conn.close()

    # --- váha -------------------------------------------------------------

    def _is_invalid(self, kg: float, exclude_id: int | None) -> bool:
        row = self.conn.execute(
            "SELECT kg FROM weights WHERE invalid = 0 AND id IS NOT ? "
            "ORDER BY ts DESC, id DESC LIMIT 1",
            (exclude_id,),
        ).fetchone()
        return row is not None and abs(kg - row["kg"]) > INVALID_DELTA_KG

    def insert_weight(self, ts: int, kg: float) -> tuple[int, bool]:
        """Vloží vážení; vrací (id, invalid)."""
        with self.conn:
            invalid = self._is_invalid(kg, None)
            cur = self.conn.execute(
                "INSERT INTO weights (ts, kg, invalid) VALUES (?, ?, ?)", (ts, kg, int(invalid))
            )
        return cur.lastrowid, invalid

    def update_weight(self, row_id: int, kg: float) -> bool:
        """Přepíše hodnotu probíhajícího vážení; vrací nový příznak invalid."""
        with self.conn:
            invalid = self._is_invalid(kg, row_id)
            self.conn.execute(
                "UPDATE weights SET kg = ?, invalid = ? WHERE id = ?", (kg, int(invalid), row_id)
            )
        return invalid

    def has_recent_weight(self, kg: float, since_ts: int) -> bool:
        row = self.conn.execute(
            "SELECT 1 FROM weights WHERE ts >= ? AND abs(kg - ?) < ? LIMIT 1",
            (since_ts, kg, KG_EPSILON),
        ).fetchone()
        return row is not None

    # --- pás --------------------------------------------------------------

    def last_session(self) -> SessionRow | None:
        row = self.conn.execute(
            "SELECT * FROM sessions ORDER BY started_at DESC, id DESC LIMIT 1"
        ).fetchone()
        if row is None:
            return None
        return SessionRow(
            id=row["id"],
            started_at=row["started_at"],
            updated_at=row["updated_at"],
            counters=Counters(row["elapsed_s"], row["distance_m"], row["kcal"], row["steps"]),
        )

    def create_session(self, started_at: int, now: int, c: Counters) -> int:
        with self.conn:
            cur = self.conn.execute(
                "INSERT INTO sessions (started_at, updated_at, elapsed_s, distance_m, kcal, steps) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (started_at, now, c.elapsed_s, c.distance_m, c.kcal, c.steps),
            )
        return cur.lastrowid

    def update_session(self, session_id: int, now: int, c: Counters) -> None:
        with self.conn:
            self.conn.execute(
                "UPDATE sessions SET updated_at = ?, elapsed_s = ?, distance_m = ?, kcal = ?, "
                "steps = ? WHERE id = ?",
                (now, c.elapsed_s, c.distance_m, c.kcal, c.steps, session_id),
            )

    # --- export -----------------------------------------------------------

    def valid_weights(self) -> list[sqlite3.Row]:
        return self.conn.execute(
            "SELECT ts, kg FROM weights WHERE invalid = 0 ORDER BY ts, id"
        ).fetchall()

    def sessions(self) -> list[sqlite3.Row]:
        return self.conn.execute(
            "SELECT started_at, updated_at, elapsed_s, distance_m, kcal, steps "
            "FROM sessions WHERE elapsed_s > 0 ORDER BY started_at, id"
        ).fetchall()
