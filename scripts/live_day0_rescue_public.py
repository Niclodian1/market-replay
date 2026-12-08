#!/usr/bin/env python3
"""Day-0 公开行情紧急备份脚本（零 API Key · 仅依赖标准库 + httpx）。

用途：
    在币安 `/futures/data/*` 近 30 天公开历史滑窗过期前，封存
    `2026-12-01T00:00:00Z ~ 2026-12-08T12:00:00Z` 期间 BTCUSDT/ETHUSDT/SOLUSDT 的：
    - 现货 1m / 15m 原始 12 列 K 线 (`GET /api/v3/klines`)
    - 合约 1m / 15m 原始 12 列 K 线 (`GET /fapi/v1/klines`)
    - 公开合约持仓量历史 (`/futures/data/openInterestHist`, 5m / 15m) [bucket_end]
    - 全市场多空账户比 (`/futures/data/globalLongShortAccountRatio`, 5m / 15m) [bucket_end]
    - 大户多空账户比 (`/futures/data/topLongShortAccountRatio`, 5m / 15m) [bucket_end]
    - 大户多空持仓比 (`/futures/data/topLongShortPositionRatio`, 5m / 15m) [bucket_end]
    - 主动买卖量比 (`/futures/data/takerlongshortRatio`, 5m / 15m) [bucket_start]
    - 资金费率历史 (`/fapi/v1/fundingRate`) [funding_settlement_time]

    默认输出到仓库外 `~/.local/share/market-replay/day0_rescue/`（支持 `--out-dir`），
    附带 `manifest.json`（显式标注时间戳语义 bucket_end vs bucket_start + SHA-256 校验和）
    并支持断点续跑（已落盘且 SHA-256 一致的文件默认跳过，可用 `--force` 强制重拉）。

用法示例：
    python3 scripts/live_day0_rescue_public.py
    BINANCE_PROXY_URL=http://127.0.0.1:7890 python3 scripts/live_day0_rescue_public.py
    python3 scripts/live_day0_rescue_public.py --out-dir /tmp/day0 --symbols BTCUSDT,ETHUSDT,SOLUSDT
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx

SPOT_BASE_URLS = (
    "https://data-api.binance.vision",
    "https://api.binance.com",
)
FUTURES_BASE_URL = "https://fapi.binance.com"

DEFAULT_SYMBOLS = ("BTCUSDT", "ETHUSDT", "SOLUSDT")
DEFAULT_START_ISO = "2026-12-01T00:00:00Z"
DEFAULT_END_ISO = "2026-12-08T12:00:00Z"
DEFAULT_OUT_DIR = Path.home() / ".local" / "share" / "market-replay" / "day0_rescue"

KLINE_INTERVALS = ("1m", "15m")
FUTURES_DATA_PERIODS = ("5m", "15m")

# 显式区分 bucket_end 与 bucket_start 时间戳语义，避免后续对齐 K 线时产生 1-bar 偏移
FUTURES_DATA_ENDPOINTS: tuple[tuple[str, str, str], ...] = (
    ("openInterestHist", "/futures/data/openInterestHist", "bucket_end"),
    ("globalLongShortAccountRatio", "/futures/data/globalLongShortAccountRatio", "bucket_end"),
    ("topLongShortAccountRatio", "/futures/data/topLongShortAccountRatio", "bucket_end"),
    ("topLongShortPositionRatio", "/futures/data/topLongShortPositionRatio", "bucket_end"),
    ("takerlongshortRatio", "/futures/data/takerlongshortRatio", "bucket_start"),
)

TIMESTAMP_SEMANTICS_DOC: dict[str, str] = {
    "spot_klines": "open_time_ms=col[0], close_time_ms=col[6] (raw 12-column Binance array)",
    "futures_klines": "open_time_ms=col[0], close_time_ms=col[6] (raw 12-column Binance array)",
    "openInterestHist": "bucket_end",
    "globalLongShortAccountRatio": "bucket_end",
    "topLongShortAccountRatio": "bucket_end",
    "topLongShortPositionRatio": "bucket_end",
    "takerlongshortRatio": "bucket_start",
    "fundingRate": "funding_settlement_time",
}


def parse_iso_utc_ms(value: str) -> int:
    text = value.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    dt = datetime.fromisoformat(text)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.astimezone(timezone.utc).timestamp() * 1000)


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def atomic_write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with tmp.open("w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def atomic_write_ndjson(path: Path, rows: list[Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with tmp.open("w", encoding="utf-8") as fh:
        for row in rows:
            fh.write(json.dumps(row, ensure_ascii=False, separators=(",", ":")))
            fh.write("\n")
    os.replace(tmp, path)


def _request_json(
    client: httpx.Client,
    base_urls: tuple[str, ...],
    path: str,
    params: dict[str, Any],
    *,
    max_retries: int = 4,
    sleep_fn=time.sleep,
) -> Any:
    last_exc: Exception | None = None
    for attempt in range(max_retries):
        for base_url in base_urls:
            try:
                resp = client.get(f"{base_url}{path}", params=params)
                if resp.status_code in (418, 429, 500, 502, 503, 504):
                    retry_after = float(resp.headers.get("Retry-After") or (1.5 * (attempt + 1)))
                    last_exc = RuntimeError(f"HTTP {resp.status_code} on {path}")
                    sleep_fn(min(retry_after, 10.0))
                    continue
                resp.raise_for_status()
                return resp.json()
            except (httpx.HTTPError, ValueError) as exc:
                last_exc = exc
                sleep_fn(min(0.5 * (attempt + 1), 3.0))
    assert last_exc is not None
    raise last_exc


def fetch_raw_klines(
    client: httpx.Client,
    *,
    base_urls: tuple[str, ...],
    path: str,
    symbol: str,
    interval: str,
    start_ms: int,
    end_ms: int,
    page_limit: int,
    sleep_fn=time.sleep,
) -> list[list[Any]]:
    cursor = start_ms
    by_open_time: dict[int, list[Any]] = {}
    while cursor <= end_ms:
        rows = _request_json(
            client,
            base_urls,
            path,
            {
                "symbol": symbol,
                "interval": interval,
                "startTime": cursor,
                "endTime": end_ms,
                "limit": page_limit,
            },
            sleep_fn=sleep_fn,
        )
        if not isinstance(rows, list) or not rows:
            break
        max_open = cursor
        for row in rows:
            if not isinstance(row, list) or len(row) < 12:
                continue
            open_ts = int(row[0])
            if start_ms <= open_ts <= end_ms:
                by_open_time[open_ts] = row[:12]
            if open_ts > max_open:
                max_open = open_ts
        if len(rows) < page_limit or max_open + 1 <= cursor:
            break
        cursor = max_open + 1
        sleep_fn(0.05)
    return [by_open_time[ts] for ts in sorted(by_open_time)]


def fetch_futures_data_series(
    client: httpx.Client,
    *,
    path: str,
    symbol: str,
    period: str,
    start_ms: int,
    end_ms: int,
    page_limit: int = 500,
    sleep_fn=time.sleep,
) -> list[dict[str, Any]]:
    cursor = start_ms
    by_ts: dict[int, dict[str, Any]] = {}
    while cursor <= end_ms:
        rows = _request_json(
            client,
            (FUTURES_BASE_URL,),
            path,
            {
                "symbol": symbol,
                "period": period,
                "startTime": cursor,
                "endTime": end_ms,
                "limit": page_limit,
            },
            sleep_fn=sleep_fn,
        )
        if not isinstance(rows, list) or not rows:
            break
        max_ts = cursor
        for row in rows:
            if not isinstance(row, dict) or "timestamp" not in row:
                continue
            ts = int(row["timestamp"])
            if start_ms <= ts <= end_ms:
                by_ts[ts] = row
            if ts > max_ts:
                max_ts = ts
        if len(rows) < page_limit or max_ts + 1 <= cursor:
            break
        cursor = max_ts + 1
        sleep_fn(0.05)
    return [by_ts[ts] for ts in sorted(by_ts)]


def fetch_funding_rate_history(
    client: httpx.Client,
    *,
    symbol: str,
    start_ms: int,
    end_ms: int,
    page_limit: int = 1000,
    sleep_fn=time.sleep,
) -> list[dict[str, Any]]:
    cursor = start_ms
    by_ts: dict[int, dict[str, Any]] = {}
    while cursor <= end_ms:
        rows = _request_json(
            client,
            (FUTURES_BASE_URL,),
            "/fapi/v1/fundingRate",
            {
                "symbol": symbol,
                "startTime": cursor,
                "endTime": end_ms,
                "limit": page_limit,
            },
            sleep_fn=sleep_fn,
        )
        if not isinstance(rows, list) or not rows:
            break
        max_ts = cursor
        for row in rows:
            if not isinstance(row, dict) or "fundingTime" not in row:
                continue
            ts = int(row["fundingTime"])
            if start_ms <= ts <= end_ms:
                by_ts[ts] = row
            if ts > max_ts:
                max_ts = ts
        if len(rows) < page_limit or max_ts + 1 <= cursor:
            break
        cursor = max_ts + 1
        sleep_fn(0.05)
    return [by_ts[ts] for ts in sorted(by_ts)]


def _load_or_init_manifest(
    manifest_path: Path,
    *,
    symbols: list[str],
    start_iso: str,
    end_iso: str,
    start_ms: int,
    end_ms: int,
    proxy_used: bool,
) -> dict[str, Any]:
    if manifest_path.exists():
        try:
            existing = json.loads(manifest_path.read_text(encoding="utf-8"))
            if isinstance(existing, dict) and isinstance(existing.get("files"), dict):
                existing["updated_at_utc"] = utc_now_iso()
                existing["timestamp_semantics"] = dict(TIMESTAMP_SEMANTICS_DOC)
                existing["proxy_used"] = proxy_used
                return existing
        except (OSError, ValueError):
            pass
    now_iso = utc_now_iso()
    return {
        "schema_version": "day0_rescue_v1",
        "created_at_utc": now_iso,
        "updated_at_utc": now_iso,
        "window_start_utc": start_iso,
        "window_end_utc": end_iso,
        "window_start_ms": start_ms,
        "window_end_ms": end_ms,
        "symbols": symbols,
        "proxy_used": proxy_used,
        "timestamp_semantics": dict(TIMESTAMP_SEMANTICS_DOC),
        "files": {},
    }


def _can_resume_skip(out_dir: Path, manifest: dict[str, Any], rel_path: str, force: bool) -> bool:
    if force:
        return False
    entry = manifest.get("files", {}).get(rel_path)
    if not isinstance(entry, dict) or entry.get("status") != "ok":
        return False
    file_path = out_dir / rel_path
    if not file_path.exists():
        return False
    expected_sha = entry.get("sha256")
    return bool(expected_sha) and sha256_file(file_path) == expected_sha


def run_rescue(
    *,
    out_dir: Path,
    symbols: list[str],
    start_iso: str = DEFAULT_START_ISO,
    end_iso: str = DEFAULT_END_ISO,
    proxy_url: str | None = None,
    force: bool = False,
    client: httpx.Client | None = None,
    sleep_fn=time.sleep,
) -> dict[str, Any]:
    start_ms = parse_iso_utc_ms(start_iso)
    end_ms = parse_iso_utc_ms(end_iso)
    if end_ms <= start_ms:
        raise ValueError("end time must be strictly after start time")

    out_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = out_dir / "manifest.json"
    manifest = _load_or_init_manifest(
        manifest_path,
        symbols=symbols,
        start_iso=start_iso,
        end_iso=end_iso,
        start_ms=start_ms,
        end_ms=end_ms,
        proxy_used=bool(proxy_url),
    )

    owns_client = client is None
    http = client or httpx.Client(
        proxy=proxy_url or None,
        trust_env=False,
        timeout=httpx.Timeout(30.0, connect=10.0),
    )

    def _record_and_save(
        rel_path: str,
        *,
        dataset: str,
        endpoint: str,
        symbol: str,
        interval_or_period: str | None,
        timestamp_semantics: str,
        rows: list[Any],
        ts_extractor,
    ) -> None:
        target = out_dir / rel_path
        atomic_write_ndjson(target, rows)
        first_ts = ts_extractor(rows[0]) if rows else None
        last_ts = ts_extractor(rows[-1]) if rows else None
        manifest["files"][rel_path] = {
            "relative_path": rel_path,
            "dataset": dataset,
            "endpoint": endpoint,
            "symbol": symbol,
            "interval_or_period": interval_or_period,
            "timestamp_semantics": timestamp_semantics,
            "row_count": len(rows),
            "first_ts_ms": first_ts,
            "last_ts_ms": last_ts,
            "sha256": sha256_file(target),
            "status": "ok",
            "fetched_at_utc": utc_now_iso(),
        }
        manifest["updated_at_utc"] = utc_now_iso()
        atomic_write_json(manifest_path, manifest)

    try:
        for symbol in symbols:
            sym = symbol.strip().upper()
            if not sym:
                continue

            # 1) Spot raw 12-col klines (1m, 15m)
            for interval in KLINE_INTERVALS:
                rel = f"{sym}/spot_klines_{interval}.ndjson"
                if _can_resume_skip(out_dir, manifest, rel, force):
                    continue
                rows = fetch_raw_klines(
                    http,
                    base_urls=SPOT_BASE_URLS,
                    path="/api/v3/klines",
                    symbol=sym,
                    interval=interval,
                    start_ms=start_ms,
                    end_ms=end_ms,
                    page_limit=1000,
                    sleep_fn=sleep_fn,
                )
                _record_and_save(
                    rel,
                    dataset="spot_klines",
                    endpoint="/api/v3/klines",
                    symbol=sym,
                    interval_or_period=interval,
                    timestamp_semantics="open_time_ms=col[0], close_time_ms=col[6]",
                    rows=rows,
                    ts_extractor=lambda r: int(r[0]),
                )

            # 2) Futures raw 12-col klines (1m, 15m)
            for interval in KLINE_INTERVALS:
                rel = f"{sym}/futures_klines_{interval}.ndjson"
                if _can_resume_skip(out_dir, manifest, rel, force):
                    continue
                rows = fetch_raw_klines(
                    http,
                    base_urls=(FUTURES_BASE_URL,),
                    path="/fapi/v1/klines",
                    symbol=sym,
                    interval=interval,
                    start_ms=start_ms,
                    end_ms=end_ms,
                    page_limit=1500,
                    sleep_fn=sleep_fn,
                )
                _record_and_save(
                    rel,
                    dataset="futures_klines",
                    endpoint="/fapi/v1/klines",
                    symbol=sym,
                    interval_or_period=interval,
                    timestamp_semantics="open_time_ms=col[0], close_time_ms=col[6]",
                    rows=rows,
                    ts_extractor=lambda r: int(r[0]),
                )

            # 3) Futures /futures/data/* positioning & taker ratios (5m, 15m)
            for name, path, semantics in FUTURES_DATA_ENDPOINTS:
                for period in FUTURES_DATA_PERIODS:
                    rel = f"{sym}/{name}_{period}.ndjson"
                    if _can_resume_skip(out_dir, manifest, rel, force):
                        continue
                    rows = fetch_futures_data_series(
                        http,
                        path=path,
                        symbol=sym,
                        period=period,
                        start_ms=start_ms,
                        end_ms=end_ms,
                        page_limit=500,
                        sleep_fn=sleep_fn,
                    )
                    _record_and_save(
                        rel,
                        dataset=name,
                        endpoint=path,
                        symbol=sym,
                        interval_or_period=period,
                        timestamp_semantics=semantics,
                        rows=rows,
                        ts_extractor=lambda r: int(r["timestamp"]),
                    )

            # 4) Futures funding rate history
            rel = f"{sym}/fundingRate.ndjson"
            if not _can_resume_skip(out_dir, manifest, rel, force):
                rows = fetch_funding_rate_history(
                    http,
                    symbol=sym,
                    start_ms=start_ms,
                    end_ms=end_ms,
                    page_limit=1000,
                    sleep_fn=sleep_fn,
                )
                _record_and_save(
                    rel,
                    dataset="fundingRate",
                    endpoint="/fapi/v1/fundingRate",
                    symbol=sym,
                    interval_or_period=None,
                    timestamp_semantics="funding_settlement_time",
                    rows=rows,
                    ts_extractor=lambda r: int(r["fundingTime"]),
                )
    finally:
        if owns_client:
            http.close()

    atomic_write_json(manifest_path, manifest)
    return manifest


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Archive Binance Day-0 public klines, OI/L-S/taker ratios, and funding rates (zero API key)."
    )
    parser.add_argument(
        "--symbols",
        default=",".join(DEFAULT_SYMBOLS),
        help="Comma-separated Binance symbols (default: BTCUSDT,ETHUSDT,SOLUSDT)",
    )
    parser.add_argument(
        "--start",
        default=DEFAULT_START_ISO,
        help=f"Window start ISO-8601 UTC (default: {DEFAULT_START_ISO})",
    )
    parser.add_argument(
        "--end",
        default=DEFAULT_END_ISO,
        help=f"Window end ISO-8601 UTC (default: {DEFAULT_END_ISO})",
    )
    parser.add_argument(
        "--out-dir",
        default=str(DEFAULT_OUT_DIR),
        help=f"Output directory outside repo (default: {DEFAULT_OUT_DIR})",
    )
    parser.add_argument(
        "--proxy",
        default=None,
        help="Explicit HTTP/SOCKS proxy URL for Binance (defaults to BINANCE_PROXY_URL env var)",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Re-download even if file already exists in manifest.json with matching SHA-256",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    symbols = [s.strip().upper() for s in args.symbols.split(",") if s.strip()]
    proxy_url = args.proxy if args.proxy is not None else (os.environ.get("BINANCE_PROXY_URL") or None)
    out_dir = Path(args.out_dir).expanduser().resolve()
    manifest = run_rescue(
        out_dir=out_dir,
        symbols=symbols,
        start_iso=args.start,
        end_iso=args.end,
        proxy_url=proxy_url,
        force=args.force,
    )
    total_files = len(manifest["files"])
    total_rows = sum(item.get("row_count", 0) for item in manifest["files"].values())
    print(f"Day-0 rescue complete: {total_files} files, {total_rows} rows -> {out_dir}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
