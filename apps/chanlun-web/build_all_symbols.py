#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""批量运行缠论引擎 → 为 data/ 下全部品种生成 index.html 可切换的 data_<sym>.js。

品种清单覆盖仓库数据仓库的全部面板。系统周期固定为 1D + 1W（周线由日线按
ISO 周、周一 00:00 UTC 聚合），小时/分钟级不再进入网页数据。

用法: python3 build_all_symbols.py [SYM ...]   # 不带参数则跑全部
输出: apps/chanlun-web/data-view/data_<sym小写>.js  (window.MARKET_DATA = {...})
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

_HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(_HERE))
sys.path.insert(0, str(_HERE / "tools"))

from chanlun import (  # noqa: E402
    WEB_SUB_RELATION, WEB_UP_RELATION, _strip_internal, _sync_merged,
    analyze, link_levels,
)
import kbin_codec as codec  # noqa: E402

TF_ORDER = ("1D", "1W")

REPO = _HERE.parents[1]
DATA = REPO / "data"
BIN_DIR = _HERE / "data-bin"

# key, 显示名, {级别: parquet 相对 data/ 的路径}
PANELS: list[tuple[str, str, dict[str, str]]] = [
    ("BTC", "BTC/USD", {"1D": "crypto/BTC_USD_1day.parquet"}),
    ("ETH", "ETH/USD", {"1D": "crypto/ETH_USD_1day.parquet"}),
    ("XAUUSD", "XAUUSD 现货黄金", {"1D": "gold/XAUUSD_1day.parquet"}),
    ("XAGUSD", "XAGUSD 现货白银", {"1D": "gold/XAGUSD_1day.parquet"}),
    ("N225", "N225 日经225", {"1D": "indices/N225_1day.parquet"}),
    ("SPX", "SPX 标普500", {"1D": "indices/SPX_1day.parquet"}),
    ("NDX", "NDX 纳斯达克100", {"1D": "indices/NDX_1day.parquet"}),
    ("399006_SZ", "399006.SZ 创业板指数", {"1D": "indices/399006_SZ_1day.parquet"}),
    ("000688_SS", "000688.SS 科创50", {"1D": "indices/000688_SS_1day.parquet"}),
    ("AAPL", "AAPL 苹果", {"1D": "stocks/AAPL_1day.parquet"}),
    ("MSFT", "MSFT 微软", {"1D": "stocks/MSFT_1day.parquet"}),
    ("NVDA", "NVDA 英伟达", {"1D": "stocks/NVDA_1day.parquet"}),
    ("GOOGL", "GOOGL 谷歌", {"1D": "stocks/GOOGL_1day.parquet"}),
    ("META", "META Meta", {"1D": "stocks/META_1day.parquet"}),
    ("TSLA", "TSLA 特斯拉", {"1D": "stocks/TSLA_1day.parquet"}),
    ("AMZN", "AMZN 亚马逊", {"1D": "stocks/AMZN_1day.parquet"}),
    ("BRK_B", "BRK.B 伯克希尔", {"1D": "stocks/BRK_B_1day.parquet"}),
    ("JPM", "JPM 摩根大通", {"1D": "stocks/JPM_1day.parquet"}),
    ("0700_HK", "0700.HK 腾讯", {"1D": "hk_equity/0700_HK_1day.parquet"}),
    ("9988_HK", "9988.HK 阿里巴巴", {"1D": "hk_equity/9988_HK_1day.parquet"}),
    ("600519_SS", "600519.SS 贵州茅台", {"1D": "cn_equity/600519_SS_1day.parquet"}),
    # ---- 2026-08 新增 ----
    ("PLTR", "PLTR Palantir", {"1D": "stocks/PLTR_1day.parquet"}),
    ("COIN", "COIN Coinbase", {"1D": "stocks/COIN_1day.parquet"}),
    ("AVGO", "AVGO 博通", {"1D": "stocks/AVGO_1day.parquet"}),
    ("MU", "MU 美光", {"1D": "stocks/MU_1day.parquet"}),
    ("WMT", "WMT 沃尔玛", {"1D": "stocks/WMT_1day.parquet"}),
    ("AMD", "AMD 超威半导体", {"1D": "stocks/AMD_1day.parquet"}),
    ("NFLX", "NFLX 奈飞", {"1D": "stocks/NFLX_1day.parquet"}),
    ("INTC", "INTC 英特尔", {"1D": "stocks/INTC_1day.parquet"}),
    ("SNDK", "SNDK 闪迪", {"1D": "stocks/SNDK_1day.parquet"}),
    ("SOL", "SOL Solana", {"1D": "crypto/SOL_USD_1day.parquet"}),
    ("PEPE", "PEPE Pepe", {"1D": "crypto/PEPE_USD_1day.parquet"}),
    ("HYPE", "HYPE Hyperliquid", {"1D": "crypto/HYPE_USD_1day.parquet"}),
    ("002460_SZ", "002460.SZ 赣锋锂业", {"1D": "cn_equity/002460_SZ_1day.parquet"}),
    ("300750_SZ", "300750.SZ 宁德时代", {"1D": "cn_equity/300750_SZ_1day.parquet"}),
    ("600900_SS", "600900.SS 长江电力", {"1D": "cn_equity/600900_SS_1day.parquet"}),
    ("000333_SZ", "000333.SZ 美的集团", {"1D": "cn_equity/000333_SZ_1day.parquet"}),
    ("603259_SS", "603259.SS 药明康德", {"1D": "cn_equity/603259_SS_1day.parquet"}),
    ("300033_SZ", "300033.SZ 同花顺", {"1D": "cn_equity/300033_SZ_1day.parquet"}),
    # ---- 2026-11 最小化均衡扩容（宏观利率/外汇/港指 + 跨行业个股龙头） ----
    ("TLT", "TLT 20年美债ETF", {"1D": "stocks/TLT_1day.parquet"}),
    ("USDJPY", "USDJPY 美元/日元", {"1D": "fx/USDJPY_1day.parquet"}),
    ("HSI", "HSI 恒生指数", {"1D": "indices/HSI_1day.parquet"}),
    ("TSM", "TSM 台积电", {"1D": "stocks/TSM_1day.parquet"}),
    ("LLY", "LLY 礼来", {"1D": "stocks/LLY_1day.parquet"}),
    ("XOM", "XOM 埃克森美孚", {"1D": "stocks/XOM_1day.parquet"}),
    ("FCX", "FCX 自由港铜矿", {"1D": "stocks/FCX_1day.parquet"}),
    # ---- 2026-12 核心主池扩容（美股跨风格 ETF + 工业/网安/高波/慢牛/设备/金融） ----
    ("IWM", "IWM 罗素2000ETF", {"1D": "stocks/IWM_1day.parquet"}),
    ("XBI", "XBI 生物科技ETF", {"1D": "stocks/XBI_1day.parquet"}),
    ("MSTR", "MSTR Strategy", {"1D": "stocks/MSTR_1day.parquet"}),
    ("CAT", "CAT 卡特彼勒", {"1D": "stocks/CAT_1day.parquet"}),
    ("ANET", "ANET Arista", {"1D": "stocks/ANET_1day.parquet"}),
    ("CRWD", "CRWD CrowdStrike", {"1D": "stocks/CRWD_1day.parquet"}),
    ("SHOP", "SHOP Shopify", {"1D": "stocks/SHOP_1day.parquet"}),
    ("COST", "COST 好市多", {"1D": "stocks/COST_1day.parquet"}),
    ("UNH", "UNH 联合健康", {"1D": "stocks/UNH_1day.parquet"}),
    ("ASML", "ASML 阿斯麦", {"1D": "stocks/ASML_1day.parquet"}),
    ("GS", "GS 高盛", {"1D": "stocks/GS_1day.parquet"}),
    ("ORCL", "ORCL 甲骨文", {"1D": "stocks/ORCL_1day.parquet"}),
]


def resample_daily_to_weekly(df: pd.DataFrame) -> pd.DataFrame:
    """把日线 OHLCV 聚合成 ISO 周线。

    周边界: 周一 00:00 UTC（ISO 周）。K 线时间为该周周一 00:00 UTC。
    不完整首周/当周保留（与实盘未收盘周线一致）。股票自然周内缺周末/假日
    的交易日仍并入同一 ISO 周。
    """
    if df is None or df.empty:
        return pd.DataFrame(columns=["time", "open", "high", "low", "close", "volume"])
    out = df.copy()
    out["time"] = out["time"].astype("int64")
    out = out.sort_values("time").reset_index(drop=True)
    dt = pd.to_datetime(out["time"], unit="s", utc=True)
    week_start = (dt - pd.to_timedelta(dt.dt.dayofweek, unit="D")).dt.floor("D")
    out["_week"] = week_start
    weekly = (
        out.groupby("_week", sort=True)
        .agg(
            open=("open", "first"),
            high=("high", "max"),
            low=("low", "min"),
            close=("close", "last"),
            volume=("volume", "sum"),
        )
        .reset_index()
        .dropna(subset=["open", "high", "low", "close"])
    )
    weekly["time"] = [int(ts.timestamp()) for ts in weekly["_week"]]
    return weekly[["time", "open", "high", "low", "close", "volume"]]


def _bars_from_frame(df: pd.DataFrame):
    df = df.sort_values("time").reset_index(drop=True)
    epochs = df["time"].to_numpy(dtype=np.int64).tolist()
    o_arr = df["open"].to_numpy(dtype=np.float64)
    h_arr = df["high"].to_numpy(dtype=np.float64)
    l_arr = df["low"].to_numpy(dtype=np.float64)
    c_arr = df["close"].to_numpy(dtype=np.float64)
    v_arr = df["volume"].to_numpy(dtype=np.float64)
    hi_arr = np.maximum(np.maximum(o_arr, c_arr), np.maximum(h_arr, l_arr))
    lo_arr = np.minimum(np.minimum(o_arr, c_arr), np.minimum(h_arr, l_arr))
    bars = [
        {
            "idx": idx,
            "open": float(o),
            "high": float(hi),
            "low": float(lo),
            "close": float(c),
            "volume": float(v),
        }
        for idx, (o, hi, lo, c, v) in enumerate(
            zip(o_arr.tolist(), hi_arr.tolist(), lo_arr.tolist(), c_arr.tolist(), v_arr.tolist())
        )
    ]
    return bars, epochs


def _bars_from_parquet(path: Path):
    return _bars_from_frame(pd.read_parquet(path))


def build_kbin(
    key: str,
    name: str,
    tf_paths: dict[str, str],
    out_dir: Path = BIN_DIR,
    precompress: bool = True,
    prev_entry: dict | None = None,
    incremental: bool = False,
) -> dict:
    """Fast vectorized build: Parquet -> lossless KBIN v1 (+ optional .br/.gz)."""
    daily_rel = tf_paths.get("1D")
    if not daily_rel:
        raise ValueError(f"{key} 缺少 1D 日线路径")
    daily_path = DATA / daily_rel
    if not daily_path.exists():
        raise FileNotFoundError(f"{key} 1D: {daily_path} 不存在")

    st = daily_path.stat()
    out_file = out_dir / f"{key.lower()}.kbin"
    if (
        incremental
        and prev_entry
        and out_file.exists()
        and prev_entry.get("srcMtimeNs") == st.st_mtime_ns
        and prev_entry.get("srcSize") == st.st_size
    ):
        return prev_entry

    df = pd.read_parquet(daily_path).sort_values("time").drop_duplicates("time", keep="last")
    t = df["time"].to_numpy(dtype=np.int64)
    o = df["open"].to_numpy(dtype=np.float64)
    h = df["high"].to_numpy(dtype=np.float64)
    l = df["low"].to_numpy(dtype=np.float64)
    c = df["close"].to_numpy(dtype=np.float64)
    v = df["volume"].to_numpy(dtype=np.float64)

    raw = codec.encode_kbin(t, o, h, l, c, v)
    info = codec.write_asset(out_file, raw, precompress=precompress)
    return {
        "key": key,
        "symbol": name,
        "file": out_file.name,
        "source": f"data/{daily_rel}",
        "nBars": int(len(t)),
        "firstTs": int(t[0]) if len(t) else 0,
        "lastTs": int(t[-1]) if len(t) else 0,
        "lastDate": datetime.fromtimestamp(int(t[-1]), tz=timezone.utc).strftime("%Y-%m-%d") if len(t) else "",
        "srcMtimeNs": st.st_mtime_ns,
        "srcSize": st.st_size,
        **info,
    }


def build_auxiliary_bin(out_dir: Path = BIN_DIR, precompress: bool = True) -> dict:
    """Convert fng_data.js and macd3seg_data.js summary into tiny JSON/compressed assets."""
    aux: dict = {}
    dv = _HERE / "data-view"

    # 1. Fear & Greed JSON (~9 KB br): merge local cache + live Alternative.me API so CI never 404s
    fng_obj: dict[str, int] = {}
    fng_js = dv / "fng_data.js"
    if fng_js.exists():
        txt = fng_js.read_text(encoding="utf-8")
        i, j = txt.find("{"), txt.rfind("}")
        if i >= 0 and j > i:
            try:
                fng_obj.update(json.loads(txt[i : j + 1]))
            except Exception:
                pass
    try:
        import urllib.request
        with urllib.request.urlopen("https://api.alternative.me/fng/?limit=0&format=json", timeout=10) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
        for item in payload.get("data") or []:
            ts = int(item["timestamp"])
            ymd = datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m-%d")
            fng_obj[ymd] = int(item["value"])
    except Exception:
        pass
    if fng_obj:
        ordered = dict(sorted(fng_obj.items()))
        raw = json.dumps(ordered, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        aux["fng"] = {
            "file": "fng.json",
            **codec.write_asset(out_dir / "fng.json", raw, precompress=precompress),
        }

    # 2. MACD 3-seg summary JSON (~15 KB vs 5 MB full file)
    m3s_js = dv / "macd3seg_data.js"
    if m3s_js.exists():
        aux["macd3segSummary"] = {
            "file": "macd3seg_summary.json",
            **codec.extract_macd3seg_summary(
                m3s_js, out_dir / "macd3seg_summary.json", precompress=precompress
            ),
        }

    # 3. Context CBIN (if context_data.js or cache exists)
    ctx_cache = DATA / "context" / "context_cache.json"
    ctx_js = dv / "context_data.js"
    ctx_obj = None
    if ctx_cache.exists():
        ctx_obj = json.loads(ctx_cache.read_text(encoding="utf-8"))
    elif ctx_js.exists():
        txt = ctx_js.read_text(encoding="utf-8")
        i, j = txt.find("{"), txt.rfind("}")
        if i >= 0 and j > i:
            ctx_obj = json.loads(txt[i : j + 1])
    if ctx_obj is not None:
        raw = codec.encode_cbin(ctx_obj)
        aux["context"] = {
            "file": "context.cbin",
            **codec.write_asset(out_dir / "context.cbin", raw, precompress=precompress),
        }

    return aux


def build_all_kbin(
    wanted: set[str] | None = None,
    out_dir: Path = BIN_DIR,
    precompress: bool = True,
    incremental: bool = False,
) -> dict:
    """Build KBIN binary catalog + manifest.json for all (or selected) symbols."""
    t0 = time.perf_counter()
    out_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = out_dir / "manifest.json"
    prev_syms: dict = {}
    if manifest_path.exists():
        try:
            prev_syms = json.loads(manifest_path.read_text(encoding="utf-8")).get("symbols") or {}
        except Exception:
            prev_syms = {}

    symbols_out = dict(prev_syms)
    built = 0
    skipped = 0
    for key, name, paths in PANELS:
        if wanted and key not in wanted:
            continue
        prev = prev_syms.get(key)
        entry = build_kbin(
            key, name, paths,
            out_dir=out_dir,
            precompress=precompress,
            prev_entry=prev,
            incremental=incremental,
        )
        if incremental and prev is entry:
            skipped += 1
        else:
            built += 1
        symbols_out[key] = entry

    aux = build_auxiliary_bin(out_dir=out_dir, precompress=precompress)
    manifest = {
        "version": 1,
        "builtAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "timeframes": list(TF_ORDER),
        "symbols": symbols_out,
        "aux": aux,
    }
    raw_man = json.dumps(manifest, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    codec.write_asset(manifest_path, raw_man, precompress=precompress)

    tot_raw = sum(v.get("rawBytes", 0) for v in symbols_out.values())
    tot_br = sum(v.get("brBytes", v.get("gzBytes", 0)) for v in symbols_out.values())
    elapsed = (time.perf_counter() - t0) * 1000
    print(
        f"[kbin] built={built} skipped={skipped} total={len(symbols_out)} "
        f"| raw={tot_raw/1048576:.2f}MB compressed={tot_br/1048576:.2f}MB "
        f"| {elapsed:.1f}ms -> {out_dir}"
    )
    return manifest


def build(key: str, name: str, tf_paths: dict[str, str]) -> None:
    t0 = time.time()
    daily_rel = tf_paths.get("1D")
    if not daily_rel:
        raise ValueError(f"{key} 缺少 1D 日线路径")
    daily_path = DATA / daily_rel
    if not daily_path.exists():
        raise FileNotFoundError(f"{key} 1D: {daily_path} 不存在")
    daily_df = pd.read_parquet(daily_path)
    weekly_df = resample_daily_to_weekly(daily_df)
    if weekly_df.empty:
        raise ValueError(f"{key} 日线无法聚合成周线")

    levels_out = {
        "1D": analyze(*_bars_from_frame(daily_df), "1D"),
        "1W": analyze(*_bars_from_frame(weekly_df), "1W"),
    }
    levels_out = {tf: levels_out[tf] for tf in TF_ORDER if tf in levels_out}
    link_levels(levels_out, sub_relation=WEB_SUB_RELATION, up_relation=WEB_UP_RELATION)
    _sync_merged(levels_out)
    _strip_internal(levels_out)

    payload = {
        "meta": {
            "symbol": name,
            "timeframes": list(levels_out.keys()),
            "subRelation": dict(WEB_SUB_RELATION),
            "multiTF": True,
            "source": f"data/{daily_rel} + 1W resampled",
        },
        "levels": levels_out,
    }
    # BTC 直接写主数据文件 data.js(页面默认加载, 与 chanlun.py main 默认一致)
    out_path = _HERE / "data-view" / ("data.js" if key == "BTC" else f"data_{key.lower()}.js")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    temporary = out_path.with_suffix(".js.tmp")
    with open(temporary, "w", encoding="utf-8") as f:
        f.write("window.MARKET_DATA = ")
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
        f.write(";\n")
        # 非 BTC 品种没有回测交易层, 显式清空避免残留上一品种的数据
        if key != "BTC":
            f.write("window.TRADES_DATA = null;\n")
    temporary.replace(out_path)

    m = levels_out["1D"]["meta"]
    print(f"[{key:<10}] {name:<22} 级别{list(levels_out)} · 1D {m['nBars']}根 "
          f"笔{m['nStrokes']} 段{m['nSegments']} 中枢{m['nPivotsStroke']}/{m['nPivotsSegment']} "
          f"买卖点 笔{m['nBuy1S']+m['nBuy2S']+m['nBuy3S']}+{m['nSell1S']+m['nSell2S']+m['nSell3S']}"
          f"/段{m['nBuy1G']+m['nBuy2G']+m['nBuy3G']}+{m['nSell1G']+m['nSell2G']+m['nSell3G']} "
          f"({time.time()-t0:.1f}s) → {out_path.name}")


def main(argv: list[str]) -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("symbols", nargs="*", help="品种代码列表(空=全部)")
    parser.add_argument("--mode", choices=("fast", "legacy", "both"), default="fast",
                        help="fast=生成 data-bin/*.kbin[.br] (~1s); legacy=生成旧 data-view/*.js; both=双输出")
    parser.add_argument("--incremental", action="store_true", help="跳过 parquet 未变更的品种")
    parser.add_argument("--no-precompress", action="store_true", help="不生成 .br/.gz 预压缩文件")
    args = parser.parse_args(argv)
    wanted = {a.upper() for a in args.symbols} or None

    if args.mode in ("fast", "both"):
        build_all_kbin(
            wanted=wanted,
            precompress=not args.no_precompress,
            incremental=args.incremental,
        )
    if args.mode in ("legacy", "both"):
        print(f"缠论引擎批量计算 · 品种数 {len(PANELS if not wanted else [p for p in PANELS if p[0] in wanted])}")
        for key, name, paths in PANELS:
            if wanted and key not in wanted:
                continue
            build(key, name, paths)


if __name__ == "__main__":
    main(sys.argv[1:])
