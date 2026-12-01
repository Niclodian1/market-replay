#!/usr/bin/env python3
"""周线聚合：ISO 周一 00:00 UTC、OHLCV 因果、不完整周保留。"""
from __future__ import annotations

import sys
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from build_all_symbols import resample_daily_to_weekly  # noqa: E402


def _days(start: str, n: int, open0: float = 100.0) -> pd.DataFrame:
    idx = pd.date_range(start, periods=n, freq="D", tz="UTC")
    rows = []
    px = open0
    for i, ts in enumerate(idx):
        o = px
        h = o + 2 + i % 3
        l = o - 1
        c = o + (1 if i % 2 == 0 else -0.5)
        rows.append({
            "time": int(ts.timestamp()),
            "open": o, "high": h, "low": l, "close": c, "volume": 10.0 + i,
        })
        px = c
    return pd.DataFrame(rows)


def test_iso_week_monday_timestamp() -> None:
    # 2024-01-01 是周一；7 根日线 → 1 根周线，时间为周一 00:00 UTC
    df = _days("2024-01-01", 7)
    w = resample_daily_to_weekly(df)
    assert len(w) == 1, w
    assert int(w.iloc[0]["time"]) == 1704067200  # 2024-01-01 00:00:00Z
    assert w.iloc[0]["open"] == df.iloc[0]["open"]
    assert w.iloc[0]["close"] == df.iloc[-1]["close"]
    assert w.iloc[0]["high"] == df["high"].max()
    assert w.iloc[0]["low"] == df["low"].min()
    assert w.iloc[0]["volume"] == df["volume"].sum()


def test_two_weeks_and_partial() -> None:
    df = _days("2024-01-01", 10)  # 周一到下周四 → 2 根周线
    w = resample_daily_to_weekly(df)
    assert len(w) == 2, w
    assert int(w.iloc[0]["time"]) == 1704067200
    assert int(w.iloc[1]["time"]) == 1704672000  # 2024-01-08
    assert w.iloc[1]["open"] == df.iloc[7]["open"]
    assert w.iloc[1]["close"] == df.iloc[-1]["close"]


def test_stock_week_skips_weekend() -> None:
    # 仅交易日 Mon–Fri
    all_days = _days("2024-01-01", 7)
    trading = all_days.iloc[:5].copy()  # drop Sat/Sun
    w = resample_daily_to_weekly(trading)
    assert len(w) == 1
    assert int(w.iloc[0]["time"]) == 1704067200
    assert w.iloc[0]["close"] == trading.iloc[-1]["close"]
    assert w.iloc[0]["volume"] == trading["volume"].sum()


def test_empty() -> None:
    w = resample_daily_to_weekly(pd.DataFrame())
    assert w.empty
    assert list(w.columns) == ["time", "open", "high", "low", "close", "volume"]


def test_reversed_two_day_open_close() -> None:
    df = _days("2024-01-01", 2)
    rev = df.iloc[::-1].reset_index(drop=True)
    w = resample_daily_to_weekly(rev)
    assert len(w) == 1
    assert w.iloc[0]["open"] == df.iloc[0]["open"]
    assert w.iloc[0]["close"] == df.iloc[1]["close"]
    assert w.iloc[0]["high"] == df["high"].max()
    assert w.iloc[0]["low"] == df["low"].min()


if __name__ == "__main__":
    test_iso_week_monday_timestamp()
    test_two_weeks_and_partial()
    test_stock_week_skips_weekend()
    test_empty()
    test_reversed_two_day_open_close()
    print("PASS weekly resample")
