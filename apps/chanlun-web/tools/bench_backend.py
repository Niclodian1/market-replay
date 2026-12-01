#!/usr/bin/env python3
"""Backend & binary storage benchmark for chanlun-web optimization.

Measures:
  1. 46-symbol KBIN full build & incremental rebuild wall time + disk/Brotli sizes vs legacy data-view/*.js.
  2. Context CBIN + auxiliary JSON/Brotli sizes vs legacy JS files.
  3. chanlun-core analyze() runtime on BTC 1D and XOM 1D (new-only & full new+old) + RSS delta.

Usage:
  python apps/chanlun-web/tools/bench_backend.py
"""
from __future__ import annotations

import os
import sys
import time
from pathlib import Path

import psutil

HERE = Path(__file__).resolve().parent
WEB_DIR = HERE.parent
REPO_ROOT = WEB_DIR.parent.parent
sys.path.insert(0, str(WEB_DIR))
sys.path.insert(0, str(REPO_ROOT / "packages" / "chanlun-core"))

import build_all_symbols as builder  # noqa: E402
from chanlun_core import analyze  # noqa: E402


def dir_size(pattern_paths) -> int:
    return sum(p.stat().st_size for p in pattern_paths if p.is_file())


def main() -> None:
    proc = psutil.Process(os.getpid())
    print("=== 1. KBIN 46-Symbol Build & Storage Benchmark ===")

    t0 = time.perf_counter()
    builder.build_all_kbin(incremental=False, precompress=True)
    t_full = time.perf_counter() - t0

    t0 = time.perf_counter()
    builder.build_all_kbin(incremental=True, precompress=True)
    t_incr = time.perf_counter() - t0

    bin_dir = WEB_DIR / "data-bin"
    view_dir = WEB_DIR / "data-view"
    kbin_raw = dir_size(bin_dir.glob("*.kbin"))
    kbin_br = dir_size(bin_dir.glob("*.kbin.br"))
    legacy_js = dir_size(view_dir.glob("data*.js")) if view_dir.exists() else 0

    btc_kbin_br = (bin_dir / "btc.kbin.br").stat().st_size
    xom_kbin_br = (bin_dir / "xom.kbin.br").stat().st_size
    ctx_cbin_br = (bin_dir / "context.cbin.br").stat().st_size if (bin_dir / "context.cbin.br").exists() else 0
    m3s_sum_br = (bin_dir / "macd3seg_summary.json.br").stat().st_size if (bin_dir / "macd3seg_summary.json.br").exists() else 0
    fng_br = (bin_dir / "fng.json.br").stat().st_size if (bin_dir / "fng.json.br").exists() else 0

    print(f"  Full 46-symbol KBIN build : {t_full:.2f} s")
    print(f"  Incremental KBIN rebuild  : {t_incr:.2f} s")
    print(f"  All 46 *.kbin raw         : {kbin_raw / 1048576:.2f} MB")
    print(f"  All 46 *.kbin.br (Brotli) : {kbin_br / 1048576:.2f} MB")
    if legacy_js > 0:
        print(f"  Legacy data-view/data*.js : {legacy_js / 1048576:.2f} MB  (ratio: {legacy_js / kbin_br:.1f}x smaller)")
    print(f"  btc.kbin.br               : {btc_kbin_br / 1024:.1f} KB")
    print(f"  xom.kbin.br               : {xom_kbin_br / 1024:.1f} KB")
    print(f"  context.cbin.br           : {ctx_cbin_br / 1024:.1f} KB")
    print(f"  macd3seg_summary.json.br  : {m3s_sum_br / 1024:.1f} KB")
    print(f"  fng.json.br               : {fng_br / 1024:.1f} KB")

    print("\n=== 2. chanlun-core Engine Benchmark (Warm Numba) ===")
    # Warmup JIT once
    import pandas as pd
    btc_panel = next(p for p in builder.PANELS if p[0] == "BTC")
    xom_panel = next(p for p in builder.PANELS if p[0] == "XOM")
    btc_bars, btc_ep = builder._bars_from_frame(pd.read_parquet(REPO_ROOT / "data" / btc_panel[2]["1D"]))
    xom_bars, xom_ep = builder._bars_from_frame(pd.read_parquet(REPO_ROOT / "data" / xom_panel[2]["1D"]))
    _ = analyze(btc_bars[:200], btc_ep[:200], "1D", include_old=False, include_merged_clones=False)

    rss_before = proc.memory_info().rss / 1048576
    for name, bars, ep in [("BTC 1D", btc_bars, btc_ep), ("XOM 1D", xom_bars, xom_ep)]:
        t0 = time.perf_counter()
        res_new = analyze(bars, ep, "1D", include_old=False, include_merged_clones=False)
        ms_new = (time.perf_counter() - t0) * 1000
        t0 = time.perf_counter()
        analyze(bars, ep, "1D", include_old=True, include_merged_clones=True)
        ms_all = (time.perf_counter() - t0) * 1000
        print(
            f"  {name:6s} ({len(bars):5d} bars) | new-only: {ms_new:7.1f} ms | "
            f"full(new+old): {ms_all:7.1f} ms | strokes={len(res_new['strokesRaw'])} segs={len(res_new['segmentsRaw'])}"
        )
    rss_after = proc.memory_info().rss / 1048576
    print(f"  Process RSS: {rss_before:.1f} MB -> {rss_after:.1f} MB")


if __name__ == "__main__":
    main()
