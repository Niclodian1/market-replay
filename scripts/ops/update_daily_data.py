#!/usr/bin/env python3
"""增量补齐 data/ 目录下的 1D 日线数据（本地 parquet 数据仓库）。

覆盖范围:
  - 美股: AAPL MSFT NVDA GOOGL META TSLA AMZN BRK-B JPM
          + PLTR COIN AVGO MU WMT AMD NFLX INTC SNDK (Yahoo Finance, auto_adjust)
  - A股:  002460.SZ 300750.SZ 600900.SS 000333.SZ 603259.SS 300033.SZ (同上)
  - 指数: ^N225 日经225 / ^GSPC 标普500 / ^NDX 纳斯达克100 (Yahoo Finance)
          / 399006.SZ 创业板指 / 000688.SS 科创50 (东方财富日线, Yahoo 无历史)
          均落盘 data/indices/
  - 贵金属: XAUUSD + XAGUSD白银 (Dukascopy → 刷新 data/market/<SYM>_1d.parquet 缓存,
          并同步到 data/gold/<SYM>_1day.parquet)
  - 加密新品种(仅 --init-new): SOL PEPE (Binance现货) / HYPE (Hyperliquid原生)
          三级别 1D+4H+1H → data/crypto/<SYM>_USD_*.parquet

用法:
  python3 scripts/ops/update_daily_data.py            # 增量补齐到最近完整交易日
  python3 scripts/ops/update_daily_data.py --init-new # 初始化缺失的新品种全量数据
  python3 scripts/ops/update_daily_data.py --manifest # 仅重建 manifest.csv
"""

from __future__ import annotations

import argparse
import asyncio
import sys
from pathlib import Path

import pandas as pd

REPO = Path(__file__).resolve().parents[2]
DATA_ROOT = REPO / "data"
MANIFEST_PATH = REPO / "experiments" / "ma_a_atr_entry" / "manifest.csv"
DAY_SECONDS = 24 * 3600
TF_SECONDS = {"1day": DAY_SECONDS, "4h": 4 * 3600, "1h": 3600}

# panel_id → (yahoo_symbol, 显示名, 子目录)
STOCK_PANELS = {
    "AAPL_1day": ("AAPL", "Apple", "stocks"),
    "MSFT_1day": ("MSFT", "Microsoft", "stocks"),
    "NVDA_1day": ("NVDA", "NVIDIA", "stocks"),
    "GOOGL_1day": ("GOOGL", "Alphabet", "stocks"),
    "META_1day": ("META", "Meta", "stocks"),
    "TSLA_1day": ("TSLA", "Tesla", "stocks"),
    "AMZN_1day": ("AMZN", "Amazon", "stocks"),
    "BRK_B_1day": ("BRK-B", "Berkshire", "stocks"),
    "JPM_1day": ("JPM", "JPMorgan", "stocks"),
    # ---- 2026-08 新增 ----
    "PLTR_1day": ("PLTR", "Palantir", "stocks"),
    "COIN_1day": ("COIN", "Coinbase", "stocks"),
    "AVGO_1day": ("AVGO", "Broadcom", "stocks"),
    "MU_1day": ("MU", "Micron", "stocks"),
    "WMT_1day": ("WMT", "Walmart", "stocks"),
    "AMD_1day": ("AMD", "AMD", "stocks"),
    "NFLX_1day": ("NFLX", "Netflix", "stocks"),
    "INTC_1day": ("INTC", "Intel", "stocks"),
    "SNDK_1day": ("SNDK", "SanDisk", "stocks"),
    # ---- 2026-11 最小化均衡扩容（宏观利率 + 跨行业个股龙头） ----
    "TLT_1day": ("TLT", "20年美债ETF", "stocks"),
    "TSM_1day": ("TSM", "台积电", "stocks"),
    "LLY_1day": ("LLY", "礼来", "stocks"),
    "XOM_1day": ("XOM", "埃克森美孚", "stocks"),
    "FCX_1day": ("FCX", "自由港铜矿", "stocks"),
    # ---- 2026-12 核心主池扩容（美股跨风格 ETF + 工业/网安/高波/慢牛/设备/金融） ----
    "IWM_1day": ("IWM", "罗素2000ETF", "stocks"),
    "XBI_1day": ("XBI", "生物科技ETF", "stocks"),
    "MSTR_1day": ("MSTR", "Strategy", "stocks"),
    "CAT_1day": ("CAT", "卡特彼勒", "stocks"),
    "ANET_1day": ("ANET", "Arista", "stocks"),
    "CRWD_1day": ("CRWD", "CrowdStrike", "stocks"),
    "SHOP_1day": ("SHOP", "Shopify", "stocks"),
    "COST_1day": ("COST", "好市多", "stocks"),
    "UNH_1day": ("UNH", "联合健康", "stocks"),
    "ASML_1day": ("ASML", "阿斯麦", "stocks"),
    "GS_1day": ("GS", "高盛", "stocks"),
    "ORCL_1day": ("ORCL", "甲骨文", "stocks"),
}
# A股: panel_id → (yahoo_symbol, 显示名); 落盘 cn_equity/
CN_PANELS = {
    "600519_SS_1day": ("600519.SS", "贵州茅台"),
    "002460_SZ_1day": ("002460.SZ", "赣锋锂业"),
    "300750_SZ_1day": ("300750.SZ", "宁德时代"),
    "600900_SS_1day": ("600900.SS", "长江电力"),
    "000333_SZ_1day": ("000333.SZ", "美的集团"),
    "603259_SS_1day": ("603259.SS", "药明康德"),
    "300033_SZ_1day": ("300033.SZ", "同花顺"),
}
# 港股: 与 A 股同一套 yfinance 增量，避免再停在旧截止日期
HK_PANELS = {
    "0700_HK_1day": ("0700.HK", "腾讯"),
    "9988_HK_1day": ("9988.HK", "阿里巴巴"),
}
# 指数: 与股票同一套 yfinance 日线增量, 落盘 data/indices/
INDEX_PANELS = {
    "N225_1day": ("^N225", "日经225"),
    "SPX_1day": ("^GSPC", "标普500"),
    "NDX_1day": ("^NDX", "纳斯达克100"),
    "HSI_1day": ("^HSI", "恒生指数"),
}
# 外汇: Yahoo 日线, 落盘 data/fx/
FX_PANELS = {
    "USDJPY_1day": ("JPY=X", "美元/日元"),
}
# 历史起始裁剪(跳过 Yahoo 早期纯收盘一字横盘段)
INIT_MIN_DATE = {
    "^HSI": "1990-01-01",
}
# A股指数: Yahoo 没有完整日线, 走东方财富 K 线; panel_id → (secid, 代码, 显示名)
CN_INDEX_PANELS = {
    "399006_SZ_1day": ("0.399006", "399006.SZ", "创业板指数"),
    "000688_SS_1day": ("1.000688", "000688.SS", "科创50"),
}
# 加密三级别: panel前缀 → (canonical_symbol, 来源); 1D+4H+1H 对齐 BTC/ETH 口径
CRYPTO_INIT = {
    "SOL_USD": ("SOL-USD", "binance"),
    "PEPE_USD": ("PEPE-USD", "binance"),
    "HYPE_USD": ("HL:HYPE", "hyperliquid"),   # Hyperliquid 原生所, TGE 2024-11-29 起
}
# 贵金属: panel_id → (dukascopy pair, product符号); parquet 落盘 data/gold/(贵金属目录)
METAL_PANELS = {
    "XAUUSD_1day": ("XAU-USD", "XAUUSD"),
    "XAGUSD_1day": ("XAG-USD", "XAGUSD"),
}


def _drop_incomplete_candle(df: pd.DataFrame, bar_seconds: int = DAY_SECONDS) -> pd.DataFrame:
    """过滤未走完的 bar(收盘时间必须已过); bar_seconds 按周期取值。"""
    now_ts = int(pd.Timestamp.now(tz="UTC").timestamp())
    return df[pd.to_numeric(df["time"], errors="coerce") + bar_seconds <= now_ts].copy()


def _fetch_yahoo_increment(symbol: str, start: pd.Timestamp) -> pd.DataFrame:
    import yfinance as yf

    raw = yf.download(symbol, start=start.strftime("%Y-%m-%d"), auto_adjust=True,
                      progress=False, threads=False)
    if raw.empty:
        return pd.DataFrame(columns=["time", "open", "high", "low", "close", "volume"])
    return _yahoo_frame(raw)


def _yahoo_frame(raw) -> pd.DataFrame:
    """yfinance DataFrame → 标准六列(time秒/open/high/low/close/volume)，自动修正 H/L 包络。"""
    if isinstance(raw.columns, pd.MultiIndex):
        raw.columns = raw.columns.get_level_values(0)
    raw = raw.dropna(subset=["Open", "High", "Low", "Close"])
    if raw.empty:
        return pd.DataFrame(columns=["time", "open", "high", "low", "close", "volume"])
    index = pd.to_datetime(raw.index, utc=True).floor("s").as_unit("s")
    o = raw["Open"].to_numpy(dtype=float)
    h = raw["High"].to_numpy(dtype=float)
    l = raw["Low"].to_numpy(dtype=float)
    c = raw["Close"].to_numpy(dtype=float)
    import numpy as np
    h_fix = np.maximum.reduce([o, h, l, c])
    l_fix = np.minimum.reduce([o, h, l, c])
    return pd.DataFrame({
        "time": index.astype("int64").to_numpy(dtype="int64"),
        "open": o,
        "high": h_fix,
        "low": l_fix,
        "close": c,
        "volume": raw["Volume"].fillna(0).to_numpy(dtype=float),
    })


def init_stock_full(panel_id: str, symbol: str, subdir: str) -> None:
    """新品种首次全量下载(period=max, 与 run_experiment.py 同口径，带瞬时失败重试)。"""
    import time as _time
    import yfinance as yf

    raw = pd.DataFrame()
    for attempt in range(3):
        raw = yf.download(symbol, period="max", auto_adjust=True, progress=False, threads=False)
        if not raw.empty:
            break
        raw = yf.Ticker(symbol).history(period="max", auto_adjust=True)
        if not raw.empty:
            break
        _time.sleep(1.5 * (attempt + 1))
    if raw.empty:
        raise RuntimeError(f"{symbol} Yahoo 全量下载为空")
    frame = _drop_incomplete_candle(_yahoo_frame(raw))
    min_date = INIT_MIN_DATE.get(symbol)
    if min_date:
        min_ts = int(pd.Timestamp(min_date, tz="UTC").timestamp())
        frame = frame[frame["time"] >= min_ts].reset_index(drop=True)
    out = DATA_ROOT / subdir / f"{panel_id}.parquet"
    out.parent.mkdir(parents=True, exist_ok=True)
    frame.to_parquet(out, index=False)
    last = pd.to_datetime(int(frame["time"].iloc[-1]), unit="s", utc=True).date()
    print(f"[init]   {symbol:<10} 全量 {len(frame):>6} 根 → {subdir}/{panel_id} (截止 {last})")


def update_stock(panel_id: str, symbol: str, overlap_days: int = 7, subdir: str = "stocks") -> None:
    path = DATA_ROOT / subdir / f"{panel_id}.parquet"
    if not path.exists():
        init_stock_full(panel_id, symbol, subdir)   # 缺失即自动全量初始化
        return
    old = pd.read_parquet(path)
    last_ts = int(old["time"].iloc[-1])
    start = pd.Timestamp(last_ts, unit="s", tz="UTC") - pd.Timedelta(days=overlap_days)
    fresh = _drop_incomplete_candle(_fetch_yahoo_increment(symbol, start))
    min_expected = int(start.timestamp()) - 30 * DAY_SECONDS
    if not fresh.empty and int(fresh["time"].min()) < min_expected:
        raise ValueError(f"{symbol} 返回异常时间戳 {int(fresh['time'].min())}，保留原文件")
    merged = (
        pd.concat([old, fresh], ignore_index=True)
        .drop_duplicates("time", keep="last")
        .sort_values("time")
        .reset_index(drop=True)
    )
    added = len(merged) - len(old)
    temporary=path.with_suffix('.parquet.tmp')
    merged.to_parquet(temporary, index=False)
    temporary.replace(path)
    new_last = pd.to_datetime(int(merged["time"].iloc[-1]), unit="s", utc=True).date()
    print(f"[stocks] {symbol:<6} +{added:>4} bars → 截止 {new_last}")


# ---- 加密新品种初始化: Binance 现货 / Hyperliquid → 标准六列 parquet ----
def _candles_frame(candles: list[dict]) -> pd.DataFrame:
    df = pd.DataFrame(candles)
    cols = ["time", "open", "high", "low", "close", "volume"]
    df = df[cols].astype({"time": "int64"})
    return df.sort_values("time").drop_duplicates("time").reset_index(drop=True)


async def _fetch_crypto_full(canonical: str, source: str, interval: str) -> list[dict]:
    """全史K线。Binance 内部自动翻页; Hyperliquid 单次≤5000根, 这里手动向前翻页。"""
    sys.path.insert(0, str(REPO / "apps" / "platform-api"))
    if source == "binance":
        from app.providers.binance import BinanceSpotProvider

        return await BinanceSpotProvider().get_time_series(canonical, interval, outputsize=10**7)
    if source == "hyperliquid":
        from app.providers.hyperliquid import get_hyperliquid_provider

        prov = get_hyperliquid_provider()
        out: list[dict] = []
        seen: set[int] = set()
        before = None
        while True:
            try:
                batch = await prov.get_time_series(canonical, interval, outputsize=5000, before=before)
            except Exception:
                if out:
                    break          # 已拿到部分数据, 翻页尽头/网络尾错可接受
                raise
            fresh = [c for c in batch if c["time"] not in seen]
            out.extend(fresh)
            seen.update(c["time"] for c in fresh)
            if len(batch) < 5000 or not fresh:
                break
            before = min(c["time"] for c in batch)
        return sorted(out, key=lambda c: c["time"])
    raise ValueError(f"未知加密来源: {source}")


def init_crypto(prefix: str, canonical: str, source: str) -> None:
    async def _fetch_all():
        # 三个级别共用同一事件循环: provider 的 httpx 连接绑定 loop,
        # 跨 asyncio.run 复用单例会报 "Event loop is closed"
        return {tf: await _fetch_crypto_full(canonical, source, tf) for tf in TF_SECONDS}

    frames = asyncio.run(_fetch_all())
    for tf, candles in frames.items():
        frame = _drop_incomplete_candle(_candles_frame(candles), TF_SECONDS[tf])
        path = DATA_ROOT / "crypto" / f"{prefix}_{tf}.parquet"
        path.parent.mkdir(parents=True, exist_ok=True)
        frame.to_parquet(path, index=False)
        last = pd.to_datetime(int(frame["time"].iloc[-1]), unit="s", utc=True)
        print(f"[crypto] {prefix:<8} {tf:<5} {len(frame):>6} 根 → 截止 {last.date()} {last.hour:02d}:00")


def init_new_panels() -> None:
    """下载全部缺失的新品种面板(美股/A股 yfinance 全量 + 加密三级别)。"""
    missing_stocks = [(pid, sym, sub) for pid, (sym, _n, sub) in STOCK_PANELS.items()
                      if not (DATA_ROOT / sub / f"{pid}.parquet").exists()]
    for pid, sym, sub in missing_stocks:
        init_stock_full(pid, sym, sub)
    missing_cn = [(pid, sym) for pid, (sym, _n) in CN_PANELS.items()
                  if not (DATA_ROOT / "cn_equity" / f"{pid}.parquet").exists()]
    for pid, sym in missing_cn:
        init_stock_full(pid, sym, "cn_equity")
    missing_hk = [(pid, sym) for pid, (sym, _n) in HK_PANELS.items()
                  if not (DATA_ROOT / "hk_equity" / f"{pid}.parquet").exists()]
    for pid, sym in missing_hk:
        init_stock_full(pid, sym, "hk_equity")
    missing_idx = [(pid, sym) for pid, (sym, _n) in INDEX_PANELS.items()
                   if not (DATA_ROOT / "indices" / f"{pid}.parquet").exists()]
    for pid, sym in missing_idx:
        init_stock_full(pid, sym, "indices")
    missing_fx = [(pid, sym) for pid, (sym, _n) in FX_PANELS.items()
                  if not (DATA_ROOT / "fx" / f"{pid}.parquet").exists()]
    for pid, sym in missing_fx:
        init_stock_full(pid, sym, "fx")
    missing_cn_idx = [pid for pid in CN_INDEX_PANELS
                      if not (DATA_ROOT / "indices" / f"{pid}.parquet").exists()]
    for pid in missing_cn_idx:
        update_cn_index(pid)
    for prefix, (canonical, source) in CRYPTO_INIT.items():
        if any(not (DATA_ROOT / "crypto" / f"{prefix}_{tf}.parquet").exists() for tf in TF_SECONDS):
            init_crypto(prefix, canonical, source)
    print(f"[init-new] 完成: 新增美股 {len(missing_stocks)} / A股 {len(missing_cn)} / 港股 {len(missing_hk)} "
          f"/ 指数 {len(missing_idx)} / 外汇 {len(missing_fx)} / A股指数 {len(missing_cn_idx)} / 加密 "
          f"{sum(1 for p in CRYPTO_INIT if (DATA_ROOT / 'crypto' / f'{p}_1day.parquet').exists())} 个品种")


def _fetch_eastmoney_index(secid: str, start: str = '0') -> pd.DataFrame:
    """东方财富日K: date,open,close,high,low,volume,... 时间戳用 UTC 零点对齐 Yahoo A股。"""
    import time as _time

    import requests

    url = "https://push2his.eastmoney.com/api/qt/stock/kline/get"
    params = {
        "secid": secid,
        "fields1": "f1",
        "fields2": "f51,f52,f53,f54,f55,f56",
        "klt": "101",
        "fqt": "0",
        "beg": start,
        "end": pd.Timestamp.now(tz="UTC").strftime('%Y%m%d'),
        "lmt": "10000" if start == '0' else "1000",
    }
    last_err: Exception | None = None
    response = None
    for attempt in range(4):
        try:
            response = requests.get(
                url, params=params, headers={"User-Agent": "Mozilla/5.0"}, timeout=45.0
            )
            response.raise_for_status()
            break
        except Exception as exc:
            last_err = exc
            _time.sleep(1.5 * (attempt + 1))
    else:
        raise RuntimeError(f"东方财富 {secid} 拉取失败") from last_err
    klines = ((response.json() or {}).get("data") or {}).get("klines") or []
    rows = []
    for line in klines:
        parts = str(line).split(",")
        if len(parts) < 6:
            continue
        day = pd.Timestamp(parts[0], tz="UTC")
        rows.append({
            "time": int(day.timestamp()),
            "open": float(parts[1]),
            "high": float(parts[3]),
            "low": float(parts[4]),
            "close": float(parts[2]),
            "volume": float(parts[5]),
        })
    if not rows:
        return pd.DataFrame(columns=["time", "open", "high", "low", "close", "volume"])
    return (
        pd.DataFrame(rows)
        .astype({"time": "int64"})
        .sort_values("time")
        .drop_duplicates("time")
        .reset_index(drop=True)
    )


def update_cn_index(panel_id: str) -> None:
    """A股指数全日线覆盖写入(东方财富单次返回全历史, 比增量更稳)。"""
    secid, symbol, _name = CN_INDEX_PANELS[panel_id]
    path = DATA_ROOT / "indices" / f"{panel_id}.parquet"
    path.parent.mkdir(parents=True, exist_ok=True)
    old = pd.read_parquet(path) if path.exists() else None
    start='0' if old is None else (pd.to_datetime(int(old.time.max()),unit='s',utc=True)-pd.Timedelta(days=7)).strftime('%Y%m%d')
    try:
        frame = _drop_incomplete_candle(_fetch_eastmoney_index(secid, start))
        if frame.empty:
            raise RuntimeError(f"{symbol} 东方财富日线为空")
    except Exception as exc:
        print(f"[index]  {symbol:<10} 东方财富不可用({type(exc).__name__})，改用腾讯行情", flush=True)
        frame = _drop_incomplete_candle(_fetch_tencent_index(secid, start))
        if frame.empty:
            raise RuntimeError(f"{symbol} 腾讯日线为空")
    if old is not None:
        frame=pd.concat([old,frame],ignore_index=True).drop_duplicates('time',keep='last').sort_values('time').reset_index(drop=True)
    temporary=path.with_suffix('.parquet.tmp')
    frame.to_parquet(temporary,index=False)
    temporary.replace(path)
    added = len(frame) - (0 if old is None else len(old))
    last = pd.to_datetime(int(frame["time"].iloc[-1]), unit="s", utc=True).date()
    print(f"[index]  {symbol:<10} {len(frame):>6} 根 {added:+d} → 截止 {last}")


def _fetch_tencent_index(secid: str, start: str = '0') -> pd.DataFrame:
    """东方财富不可达时的备用源：腾讯行情日K(同口径 UTC 零点对齐, 成交量单位一致)。

    东方财富 push2his 从境外网络经常直接断连, 这里用腾讯同一指数兜底。
    注意腾讯返回列序是 [date, open, close, high, low, volume]。
    """
    import requests

    code = ("sh" if secid.startswith("1.") else "sz") + secid.split(".")[-1]
    response = requests.get(
        "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get",
        params={"param": f"{code},day,,,1000,"},
        headers={"User-Agent": "Mozilla/5.0"},
        timeout=30.0,
    )
    response.raise_for_status()
    block = (response.json().get("data") or {}).get(code) or {}
    rows = block.get("day") or block.get("qfqday") or []
    if not rows:
        raise RuntimeError(f"腾讯 {code} 日线为空")
    records = []
    for row in rows:
        date = str(row[0])
        if start != '0' and date.replace('-', '') < start:
            continue
        records.append((
            int(pd.Timestamp(date, tz='UTC').timestamp()),
            float(row[1]), float(row[3]), float(row[4]), float(row[2]), float(row[5]),
        ))
    return (pd.DataFrame(records, columns=["time", "open", "high", "low", "close", "volume"])
            .sort_values("time").reset_index(drop=True))


METAL_EASTMONEY_FALLBACK = {
    "XAUUSD_1day": "122.XAU",
    "XAGUSD_1day": "122.XAG",
}


def update_metal(panel_id: str) -> None:
    """贵金属日线增量：优先 Dukascopy，不可用或滞后时自动回退东方财富伦敦现货(122.XAU/122.XAG)。"""
    pair, product = METAL_PANELS[panel_id]
    metal_path = DATA_ROOT / "gold" / f"{panel_id}.parquet"
    old = pd.read_parquet(metal_path) if metal_path.exists() else pd.DataFrame(
        columns=["time", "open", "high", "low", "close", "volume"]
    )
    stale_floor = int(pd.Timestamp.now(tz="UTC").normalize().timestamp()) - 4 * DAY_SECONDS

    complete = pd.DataFrame()
    source_tag = "dukascopy"
    try:
        sys.path.insert(0, str(REPO / "apps" / "platform-api"))
        from app.providers.dukascopy import DukascopyMetalProvider

        candles = asyncio.run(DukascopyMetalProvider(pair, product).get_full_history(product, "1day"))
        frame = pd.DataFrame(candles)[["time", "open", "high", "low", "close", "volume"]]
        complete = _drop_incomplete_candle(frame)
    except Exception as exc:
        print(f"[metal]  {product:<6} Dukascopy 异常({type(exc).__name__})，尝试伦敦现货备用源", flush=True)

    if complete.empty or int(complete["time"].max()) < stale_floor:
        secid = METAL_EASTMONEY_FALLBACK.get(panel_id)
        if not secid:
            raise RuntimeError(f"{product} 原数据源未返回最近行情，保留原文件")
        start = (
            "0"
            if old.empty
            else (pd.to_datetime(int(old["time"].max()), unit="s", utc=True) - pd.Timedelta(days=3)).strftime("%Y%m%d")
        )
        fresh = _drop_incomplete_candle(_fetch_eastmoney_index(secid, start))
        if fresh.empty or int(fresh["time"].max()) < stale_floor:
            raise RuntimeError(f"{product} 伦敦现货备用源也未返回最近行情，保留原文件")
        # 严格保留既有历史 Dukascopy K 线，只向后增量追加更新的收盘日线
        if not old.empty:
            fresh = fresh[fresh["time"] > int(old["time"].max())].copy()
            complete = pd.concat([old, fresh], ignore_index=True).drop_duplicates("time", keep="last").sort_values("time").reset_index(drop=True)
        else:
            complete = fresh
        source_tag = f"eastmoney:{secid}"

    metal_path.parent.mkdir(parents=True, exist_ok=True)
    temporary = metal_path.with_suffix(".parquet.tmp")
    complete.to_parquet(temporary, index=False)
    temporary.replace(metal_path)
    added = len(complete) - len(old)
    last = pd.to_datetime(int(complete["time"].iloc[-1]), unit="s", utc=True).date()
    print(f"[metal]  {product:<6} +{added:>4} bars → 截止 {last} ({source_tag}, 共 {len(complete)} 行)")


def rebuild_manifest() -> None:
    rows = []
    for panel_id, (symbol, name, subdir) in STOCK_PANELS.items():
        rows.append(_row(panel_id, symbol, name,
                         "1day", "US equity", "Yahoo Finance adjusted",
                         DATA_ROOT / subdir / f"{panel_id}.parquet"))
    for panel_id, (symbol, name) in CN_PANELS.items():
        rows.append(_row(panel_id, symbol, name,
                         "1day", "CN equity", "Yahoo Finance adjusted",
                         DATA_ROOT / "cn_equity" / f"{panel_id}.parquet"))
    for panel_id, (symbol, name) in HK_PANELS.items():
        rows.append(_row(panel_id, symbol, name,
                         "1day", "HK equity", "Yahoo Finance adjusted",
                         DATA_ROOT / "hk_equity" / f"{panel_id}.parquet"))
    for panel_id, (symbol, name) in INDEX_PANELS.items():
        rows.append(_row(panel_id, symbol, name,
                         "1day", "index", "Yahoo Finance adjusted",
                         DATA_ROOT / "indices" / f"{panel_id}.parquet"))
    for panel_id, (symbol, name) in FX_PANELS.items():
        rows.append(_row(panel_id, symbol, name,
                         "1day", "fx", "Yahoo Finance",
                         DATA_ROOT / "fx" / f"{panel_id}.parquet"))
    for panel_id, (_secid, symbol, name) in CN_INDEX_PANELS.items():
        rows.append(_row(panel_id, symbol, name,
                         "1day", "index", "East Money daily",
                         DATA_ROOT / "indices" / f"{panel_id}.parquet"))
    for panel_id in METAL_PANELS:
        pair, product = METAL_PANELS[panel_id]
        rows.append(_row(panel_id, product, product, "1day", "gold", "Dukascopy snapshot",
                         DATA_ROOT / "gold" / f"{panel_id}.parquet"))
    crypto_sources = {"BTC-USD": None, "ETH-USD": None}
    for prefix, (canonical, source) in CRYPTO_INIT.items():
        crypto_sources[canonical] = source
        source_label = {"binance": "Binance spot full history",
                        "hyperliquid": "Hyperliquid native candles"}[source]
        for timeframe in TF_SECONDS:
            rows.append(_row(f"{prefix}_{timeframe}", canonical, canonical, timeframe, "crypto",
                             source_label,
                             DATA_ROOT / "crypto" / f"{prefix}_{timeframe}.parquet"))
    for symbol in ("BTC-USD", "ETH-USD"):
        safe = symbol.replace("-", "_")
        for timeframe, tfs in (("1day", "1day"), ("4h", "4h"), ("1h", "1h")):
            rows.append(_row(f"{safe}_{timeframe}", symbol, symbol, timeframe, "crypto",
                             "Binance spot closed candles; legacy timestamps preserved",
                             DATA_ROOT / "crypto" / f"{safe}_{tfs}.parquet"))
    manifest = pd.DataFrame([r for r in rows if r]).sort_values(["asset_class", "symbol", "timeframe"])
    manifest.to_csv(MANIFEST_PATH, index=False)
    print(f"[manifest] {MANIFEST_PATH} ({len(manifest)} panels)")


def _row(panel_id, symbol, name, timeframe, asset_class, source, path: Path) -> dict | None:
    if not path.exists():
        return None   # 面板尚未初始化(如未跑 --init-new), 跳过不报错
    frame = pd.read_parquet(path)
    return {
        "panel_id": panel_id,
        "symbol": symbol,
        "name": name,
        "timeframe": timeframe,
        "asset_class": asset_class,
        "source": source,
        "bars": len(frame),
        "start": pd.to_datetime(int(frame["time"].iloc[0]), unit="s", utc=True).isoformat(),
        "end": pd.to_datetime(int(frame["time"].iloc[-1]), unit="s", utc=True).isoformat(),
        "snapshot": str(path.relative_to(REPO)),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", action="store_true", help="仅重建 manifest.csv")
    parser.add_argument("--init-new", action="store_true",
                        help="下载缺失的新品种全量数据(美股/A股 yfinance + 加密三级别), 不做增量")
    args = parser.parse_args()

    if args.manifest:
        rebuild_manifest()
        return

    if args.init_new:
        init_new_panels()
        rebuild_manifest()
        return

    for panel_id, (symbol, _name, subdir) in STOCK_PANELS.items():
        update_stock(panel_id, symbol, subdir=subdir)
    for panel_id, (symbol, _name) in CN_PANELS.items():
        update_stock(panel_id, symbol, subdir="cn_equity")
    for panel_id, (symbol, _name) in HK_PANELS.items():
        update_stock(panel_id, symbol, subdir="hk_equity")
    for panel_id, (symbol, _name) in INDEX_PANELS.items():
        update_stock(panel_id, symbol, subdir="indices")
    for panel_id, (symbol, _name) in FX_PANELS.items():
        update_stock(panel_id, symbol, subdir="fx")
    for panel_id in CN_INDEX_PANELS:
        update_cn_index(panel_id)
    for panel_id in METAL_PANELS:
        update_metal(panel_id)
    rebuild_manifest()


if __name__ == "__main__":
    main()
