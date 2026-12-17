"""Build a private holding library from review cards, /live exports and public USD-M candles."""

from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import math
import re
import subprocess
import zipfile
from datetime import datetime, timezone
from pathlib import Path

APP = Path(__file__).resolve().parents[1]
ROOT = APP.parents[1]
PRIVATE = ROOT / "trading-zzy"
LIBRARY = PRIVATE / "复盘案例.json"
CACHE = ROOT / "data/live_day0/holding"
DAY = 86400


def daily(symbol, day):
    name = f"{symbol}-1m-{day}.zip"
    url = f"https://data.binance.vision/data/futures/um/daily/klines/{symbol}/1m/{name}"
    CACHE.mkdir(parents=True, exist_ok=True)
    archive = CACHE / name
    checksum = CACHE / (name + ".CHECKSUM")
    if archive.exists() and checksum.exists():
        raw, sha = archive.read_bytes(), checksum.read_text().split()[0]
    else:

        def download(address):
            return subprocess.check_output(["curl", "-fsS", "--max-time", "20", "--retry", "1", address])

        raw, sha = download(url), download(url + ".CHECKSUM").decode().split()[0]
    if hashlib.sha256(raw).hexdigest() != sha:
        raise ValueError(f"{name} 校验失败")
    if not archive.exists() or not checksum.exists():
        archive.write_bytes(raw)
        checksum.write_text(sha)
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        reader = csv.reader(io.TextIOWrapper(z.open(name[:-4] + ".csv")))
        return [[int(r[0]) // 1000, *map(float, r[1:5])] for r in reader if r and r[0] != "open_time"]


def candles(symbol, opened, closed):
    if not re.fullmatch(r"[A-Z0-9]{2,24}USDT", symbol) or not (0 <= closed - opened <= 31 * DAY):
        raise ValueError("仅支持 31 天内已平仓的 USDT 合约")
    if not 1567296000 <= opened <= closed <= datetime.now(timezone.utc).timestamp():
        raise ValueError("请检查成交时间")
    # Full 15m buckets, plus post-exit context and a fixed training horizon.
    lo = opened // 900 * 900 - 64 * 3600
    hi = max((closed // 900 + 1) * 900 + 6 * 3600, (opened // 900 + 1) * 900 + DAY)
    bars = []
    for t in range(lo // DAY * DAY, hi, DAY):
        day = datetime.fromtimestamp(t, timezone.utc).date().isoformat()
        bars.extend(b for b in daily(symbol, day) if lo <= b[0] < hi)
    if len(bars) * 60 != hi - lo or any(
        b[0] != lo + i * 60 or not (0 < b[3] <= min(b[1], b[4]) <= max(b[1], b[4]) <= b[2] < math.inf)
        for i, b in enumerate(bars)
    ):
        raise ValueError(f"{symbol} 分钟线有缺口或价格异常，未使用其他市场替代")
    return bars


def case(row):
    c = dict(row)
    for key in ("opened", "closed"):
        if isinstance(c[key], str):
            dt = datetime.fromisoformat(c[key])
            if dt.tzinfo is None:
                raise ValueError("成交时间必须包含时区")
            c[key] = int(dt.timestamp())
    c.update(source="live", tf="15m", id=f"live-{c['sym']}-{c['opened']}-{c['dir']}")
    c["minutes"] = candles(c["sym"], c["opened"], c["closed"])
    return c


def bundle(data, path):
    html = (APP / "holding.html").read_text()
    css = (APP / "css/holding.css").read_text()
    html = html.replace('<link rel="stylesheet" href="css/holding.css">', f"<style>{css}</style>")
    html = html.replace(
        "<!-- private-data -->",
        '<script type="application/json" id="seed">' + data.replace("<", r"\u003c") + "</script>",
    )

    def inline(m):
        js = (APP / m[1]).read_text().replace("</script", r"<\/script")
        return f"<script>{js}</script>"

    html = re.sub(r'<script src="([\w./-]+)"></script>', inline, html)
    path.write_text(html)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cards", type=Path, nargs="*")
    parser.add_argument("--practice", type=Path)
    parser.add_argument("--offline", action="store_true")
    args = parser.parse_args()
    lib = json.loads(LIBRARY.read_text()) if LIBRARY.exists() else {"format": "holding-library-v1", "cases": []}
    cases = {c["id"]: c for c in lib["cases"]}
    for file in args.cards:
        rows = json.loads(file.read_text())
        for row in rows["cases"] if isinstance(rows, dict) else rows:
            c = case(row)
            cases[c["id"]] = c
    lib["cases"] = sorted(cases.values(), key=lambda x: x["opened"])
    if args.practice:
        sessions = json.loads(args.practice.read_text())["sessions"]
        lib["sessions"] = [
            dict(
                id=s["id"],
                sym=s["sym"],
                tf=s["tf"],
                cond=s["cond"],
                trades=s["trades"],
                research={"bars": s["research"]["bars"]},
            )
            for s in sessions
            if s.get("research") and s["trades"] and s["cond"] in ("完成", "爆仓")
        ]
    PRIVATE.mkdir(exist_ok=True)
    encoded = json.dumps(lib, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    temp = LIBRARY.with_suffix(".tmp")
    temp.write_text(encoded)
    temp.replace(LIBRARY)
    if args.offline:
        bundle(encoded, PRIVATE / "持仓复盘库.html")
    print(f"{len(cases)} live cases, {len(lib.get('sessions', []))} practice sessions → {LIBRARY}")
