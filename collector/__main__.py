"""Spuštění:

    python -m collector run    --db data/grafy.sqlite --www www --scale-mac C8:0F:10:C7:8B:3E
    python -m collector export --db data/grafy.sqlite --www www
"""

from __future__ import annotations

import argparse
import asyncio
import logging
import signal
import sys
from pathlib import Path

from .db import Database
from .export import Exporter
from .trackers import ScaleTracker, TreadmillTracker


async def _run(args: argparse.Namespace, db: Database) -> None:
    from .ble import Collector  # bleak jen pro "run"

    exporter = Exporter(db, args.www)
    collector = Collector(
        exporter=exporter,
        scale=ScaleTracker(db, exporter),
        treadmill=TreadmillTracker(db, exporter),
        scale_mac=args.scale_mac,
        treadmill_mac=args.treadmill_mac,
    )
    task = asyncio.current_task()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(sig, task.cancel)
    try:
        await collector.run()
    except asyncio.CancelledError:
        logging.info("ukoncuji")


def main() -> int:
    ap = argparse.ArgumentParser(prog="collector")
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("run", "export"):
        p = sub.add_parser(name)
        p.add_argument("--db", required=True, help="cesta k SQLite databazi")
        p.add_argument("--www", required=True, help="adresar webu, kam se zapisuje data.json")
        if name == "run":
            p.add_argument("--scale-mac", required=True, help="MAC adresa vahy")
            p.add_argument("--treadmill-mac",
                           help="MAC adresa pasu (jinak se hleda podle jmena URTM*)")
    ap.add_argument("-v", "--verbose", action="store_true")
    args = ap.parse_args()

    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(levelname)s %(name)s: %(message)s",
    )

    Path(args.db).parent.mkdir(parents=True, exist_ok=True)
    db = Database(args.db)
    try:
        if args.cmd == "export":
            Exporter(db, args.www).export_now()
        else:
            asyncio.run(_run(args, db))
    finally:
        db.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
