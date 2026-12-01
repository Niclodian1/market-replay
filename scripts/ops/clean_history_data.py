#!/usr/bin/env python3
"""清洗历史日线 parquet 异常数据并按需刷新贵金属与前端 data-view/*.js。

清洗规则（幂等、原子落盘）：
  1. SPX / N225：裁掉开头连续纯收盘一字横线（O=H=L=C），从首根真实 OHLC 起算（SPX 1962-01-02，N225 1988-04-08）。
  2. A 股 / 港股：剔除 Yahoo 停牌零成交占位行（O=H=L=C 且 volume<=0），保留有成交量的真实涨跌停；修正极少数 H/L 越界。
  3. XAUUSD / XAGUSD：尝试走 Dukascopy 增量补齐到最近交易日；修正 1999~2002 年 H/L 越界；裁掉 XAGUSD 2002 全年断档前的残片（保留 2003-01-02 起连续 23+ 年）。
  4. 仅重编本次改动的品种 data-view/data_<sym>.js。
"""
from __future__ import annotations

import sys
from pathlib import Path

import pandas as pd

REPO = Path(__file__).resolve().parents[2]
DATA = REPO / "data"
sys.path.insert(0, str(REPO / "scripts" / "ops"))
sys.path.insert(0, str(REPO / "apps" / "chanlun-web"))


def atomic_save(df: pd.DataFrame, path: Path) -> None:
    tmp = path.with_suffix(".parquet.tmp")
    df.to_parquet(tmp, index=False)
    tmp.replace(path)


def fix_hl_bounds(df: pd.DataFrame) -> tuple[pd.DataFrame, int]:
    out = df.copy()
    real_hi = out[["open", "high", "low", "close"]].max(axis=1)
    real_lo = out[["open", "high", "low", "close"]].min(axis=1)
    fixed = int(((out["high"] < real_hi - 1e-12) | (out["low"] > real_lo + 1e-12)).sum())
    if fixed:
        out["high"] = real_hi
        out["low"] = real_lo
    return out, fixed


def trim_leading_flat(path: Path, label: str) -> bool:
    df = pd.read_parquet(path).sort_values("time").drop_duplicates("time").reset_index(drop=True)
    n0 = len(df)
    has_range = (df["high"] > df["low"]) | (df["open"] != df["close"])
    if not has_range.any():
        return False
    first_real = int(has_range.idxmax())
    df, fixed = fix_hl_bounds(df.iloc[first_real:].reset_index(drop=True))
    dropped = n0 - len(df)
    if dropped or fixed:
        atomic_save(df, path)
        d0 = pd.to_datetime(int(df["time"].iloc[0]), unit="s", utc=True).date()
        d1 = pd.to_datetime(int(df["time"].iloc[-1]), unit="s", utc=True).date()
        print(f"[trim]   {label:<10} -{dropped:>5} 开头纯收盘横线, 修badHL={fixed} → {len(df)} 根 ({d0}..{d1})")
        return True
    print(f"[clean]  {label:<10} 无需清理 ({len(df)} 根)")
    return False


def clean_equity_suspensions(path: Path, label: str) -> bool:
    df = pd.read_parquet(path).sort_values("time").drop_duplicates("time").reset_index(drop=True)
    n0 = len(df)
    is_flat = (df["open"] == df["high"]) & (df["high"] == df["low"]) & (df["low"] == df["close"])
    is_zero_vol = df["volume"].fillna(0) <= 0
    keep = ~(is_flat & is_zero_vol)
    df = df[keep].reset_index(drop=True)
    df, fixed = fix_hl_bounds(df)
    dropped = n0 - len(df)
    if dropped or fixed:
        atomic_save(df, path)
        print(f"[equity] {label:<10} -{dropped:>4} 停牌零量横线, 修badHL={fixed} → {len(df)} 根")
        return True
    print(f"[equity] {label:<10} 干净 ({len(df)} 根)")
    return False


def update_and_clean_metals() -> list[str]:
    import update_daily_data as daily

    changed: list[str] = []
    for panel_id, sym in [("XAUUSD_1day", "XAUUSD"), ("XAGUSD_1day", "XAGUSD")]:
        try:
            daily.update_metal(panel_id)
        except Exception as exc:
            print(f"[metal]  {sym:<10} Dukascopy 增量跳过({type(exc).__name__}: {exc})，继续清洗本地文件")
        path = DATA / "gold" / f"{panel_id}.parquet"
        df = pd.read_parquet(path).sort_values("time").drop_duplicates("time").reset_index(drop=True)
        n0 = len(df)
        dropped_gap = 0
        # XAGUSD 2002 全年断档(367天): 从断档后首个连续交易日(2003-01-02)起截齐
        if sym == "XAGUSD":
            diffs = df["time"].diff().fillna(0)
            big_gaps = df.index[diffs > 86400 * 180].tolist()
            if big_gaps:
                cut = int(big_gaps[-1])
                df = df.iloc[cut:].reset_index(drop=True)
                dropped_gap = n0 - len(df)
        df, fixed = fix_hl_bounds(df)
        atomic_save(df, path)
        d0 = pd.to_datetime(int(df["time"].iloc[0]), unit="s", utc=True).date()
        d1 = pd.to_datetime(int(df["time"].iloc[-1]), unit="s", utc=True).date()
        print(f"[metal]  {sym:<10} -{dropped_gap:>4} 断档前残片, 修badHL={fixed} → {len(df)} 根 ({d0}..{d1})")
        changed.append(sym)
    return changed


def main() -> None:
    import build_all_symbols as builder

    to_rebuild: list[str] = []
    if trim_leading_flat(DATA / "indices" / "SPX_1day.parquet", "SPX"):
        to_rebuild.append("SPX")
    if trim_leading_flat(DATA / "indices" / "N225_1day.parquet", "N225"):
        to_rebuild.append("N225")

    for subdir, syms in [
        ("cn_equity", ["600519_SS", "300750_SZ", "002460_SZ", "600900_SS", "000333_SZ", "603259_SS", "300033_SZ"]),
        ("hk_equity", ["0700_HK", "9988_HK"]),
    ]:
        for sym in syms:
            p = DATA / subdir / f"{sym}_1day.parquet"
            if p.exists() and clean_equity_suspensions(p, sym):
                to_rebuild.append(sym)

    to_rebuild.extend(update_and_clean_metals())
    to_rebuild = list(dict.fromkeys(to_rebuild))
    if not to_rebuild:
        print("无需重编 data-view 文件")
        return
    print(f"\n=== 重编 {len(to_rebuild)} 个品种 data-view/*.js: {', '.join(to_rebuild)} ===")
    panel_map = {k: (k, name, paths) for k, name, paths in builder.PANELS}
    for sym in to_rebuild:
        if sym in panel_map:
            builder.build(*panel_map[sym])


if __name__ == "__main__":
    main()
