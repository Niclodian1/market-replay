#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Lossless columnar binary codecs for chanlun-web (KBIN v1 & CBIN v1).

KBIN v1 (single-symbol 1D OHLCV):
  Header (40 bytes, little-endian):
    0..4   magic        b"KBIN"
    4..6   version      uint16 (= 1)
    6..8   flags        uint16 (bit0: EXACT_SEC, bit1: HAS_VOL)
    8..12  n            uint32 (bar count)
    12..16 reserved     uint32 (= 0)
    16..24 baseTime     int64  (epoch[0] in UTC seconds)
    24..32 scale        float64 (power-of-10 fixed-point multiplier)
    32..40 firstOpenInt int64  (round(open[0] * scale))
  Body (4-byte aligned columnar arrays):
    dOpen   : int32[n]   (open[i] - close[i-1], dOpen[0] = 0)
    body    : int32[n]   (close[i] - open[i])
    upWick  : int32[n]   (high[i] - max(open[i], close[i]))
    dnWick  : int32[n]   (min(open[i], close[i]) - low[i])
    volume  : float32[n]
    timeDel : int32[n] (seconds) if EXACT_SEC else int16[n] (days)

CBIN v1 (macro + benchmarks + earnings context):
  Header (12 bytes, little-endian):
    0..4   magic        b"CBIN"
    4..6   version      uint16 (= 1)
    6..8   flags        uint16 (= 0)
    8..12  metaLen      uint32 (UTF-8 JSON byte length)
  Meta JSON (padded with NUL to 4-byte boundary):
    { meta, epochBaseDay, macroCount, benchOrder: [{key, count}], earnings }
  Body (4-byte aligned columnar arrays):
    macro: uint16[M] (padded to 4B) + float32[M] us10y + float32[M] dxy + float32[M] vix
    each bench: uint16[B] (padded to 4B) + float32[B] close
"""
from __future__ import annotations

import gzip
import hashlib
import json
import math
import struct
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np

try:
    import brotli
except ImportError:  # pragma: no cover
    brotli = None

KBIN_MAGIC = b"KBIN"
KBIN_VERSION = 1
KBIN_HEADER_FMT = "<4sHHIIqdq"
KBIN_HEADER_SIZE = struct.calcsize(KBIN_HEADER_FMT)  # 40 bytes
FLAG_EXACT_SEC = 1
FLAG_HAS_VOL = 2

CBIN_MAGIC = b"CBIN"
CBIN_VERSION = 1
CBIN_HEADER_FMT = "<4sHHI"
CBIN_HEADER_SIZE = struct.calcsize(CBIN_HEADER_FMT)  # 12 bytes
CBIN_BASE_DAY = -3653  # 1960-01-01 in Unix days (covers 1960..2139 in uint16)


def choose_price_scale(max_price: float) -> float:
    """Pick largest power of 10 so max_price * scale <= 1e9 (fits safely in int32 deltas)."""
    if not math.isfinite(max_price) or max_price <= 0:
        return 1e4
    exp = math.floor(math.log10(1e9 / max_price))
    exp = max(-6, min(14, exp))
    return float(10 ** exp)


def encode_kbin(
    times: np.ndarray,
    opens: np.ndarray,
    highs: np.ndarray,
    lows: np.ndarray,
    closes: np.ndarray,
    volumes: np.ndarray | None = None,
) -> bytes:
    """Vectorized lossless KBIN v1 encoding from 1D OHLCV numpy arrays."""
    t = np.asarray(times, dtype=np.int64)
    n = int(t.shape[0])
    if n == 0:
        return struct.pack(KBIN_HEADER_FMT, KBIN_MAGIC, KBIN_VERSION, 0, 0, 0, 0, 1.0, 0)

    o = np.asarray(opens, dtype=np.float64)
    h = np.asarray(highs, dtype=np.float64)
    l = np.asarray(lows, dtype=np.float64)
    c = np.asarray(closes, dtype=np.float64)

    # Enforce OHLC envelope invariant matching _bars_from_frame
    hi = np.maximum(np.maximum(o, c), np.maximum(h, l))
    lo = np.minimum(np.minimum(o, c), np.minimum(h, l))

    pmax = float(np.max(hi))
    scale = choose_price_scale(pmax)

    oi = np.rint(o * scale).astype(np.int64)
    hi_i = np.rint(hi * scale).astype(np.int64)
    lo_i = np.rint(lo * scale).astype(np.int64)
    ci = np.rint(c * scale).astype(np.int64)

    # Keep envelope exact after integer rounding
    top_oc = np.maximum(oi, ci)
    bot_oc = np.minimum(oi, ci)
    hi_i = np.maximum(hi_i, top_oc)
    lo_i = np.minimum(lo_i, bot_oc)

    d_open = np.empty(n, dtype=np.int64)
    d_open[0] = 0
    if n > 1:
        d_open[1:] = oi[1:] - ci[:-1]
    body = ci - oi
    up_wick = hi_i - top_oc
    dn_wick = bot_oc - lo_i

    # Verify int32 bounds; fall back to smaller scale if extreme outlier
    max_abs = max(
        int(np.max(np.abs(d_open))),
        int(np.max(np.abs(body))),
        int(np.max(up_wick)),
        int(np.max(dn_wick)),
    )
    if max_abs > 2_000_000_000:
        scale /= 10.0
        oi = np.rint(o * scale).astype(np.int64)
        hi_i = np.rint(hi * scale).astype(np.int64)
        lo_i = np.rint(lo * scale).astype(np.int64)
        ci = np.rint(c * scale).astype(np.int64)
        top_oc = np.maximum(oi, ci)
        bot_oc = np.minimum(oi, ci)
        hi_i = np.maximum(hi_i, top_oc)
        lo_i = np.minimum(lo_i, bot_oc)
        d_open[0] = 0
        if n > 1:
            d_open[1:] = oi[1:] - ci[:-1]
        body = ci - oi
        up_wick = hi_i - top_oc
        dn_wick = bot_oc - lo_i

    base_time = int(t[0])
    dt = np.diff(t) if n > 1 else np.empty(0, dtype=np.int64)
    use_days = (n == 1) or (
        bool(np.all(dt % 86400 == 0))
        and int(np.max(np.abs(dt // 86400))) < 32767
    )

    flags = FLAG_HAS_VOL if volumes is not None else 0
    if not use_days:
        flags |= FLAG_EXACT_SEC

    vol = (
        np.asarray(volumes, dtype=np.float32)
        if volumes is not None
        else np.zeros(n, dtype=np.float32)
    )

    if use_days:
        ddays = np.empty(n, dtype="<i2")
        ddays[0] = 0
        if n > 1:
            ddays[1:] = (dt // 86400).astype("<i2")
        time_bytes = ddays.tobytes()
    else:
        dsec = np.empty(n, dtype="<i4")
        dsec[0] = 0
        if n > 1:
            dsec[1:] = dt.astype("<i4")
        time_bytes = dsec.tobytes()

    header = struct.pack(
        KBIN_HEADER_FMT,
        KBIN_MAGIC,
        KBIN_VERSION,
        flags,
        n,
        0,
        base_time,
        scale,
        int(oi[0]),
    )
    return b"".join((
        header,
        d_open.astype("<i4").tobytes(),
        body.astype("<i4").tobytes(),
        up_wick.astype("<i4").tobytes(),
        dn_wick.astype("<i4").tobytes(),
        vol.astype("<f4").tobytes(),
        time_bytes,
    ))


def decode_kbin(buf: bytes | memoryview) -> dict[str, Any]:
    """Decode KBIN v1 buffer back into numpy arrays."""
    mv = memoryview(buf)
    magic, version, flags, n, _res, base_time, scale, first_open = struct.unpack_from(
        KBIN_HEADER_FMT, mv, 0
    )
    if magic != KBIN_MAGIC or version != KBIN_VERSION:
        raise ValueError(f"Invalid KBIN header: magic={magic!r}, version={version}")
    if n == 0:
        empty_f = np.empty(0, dtype=np.float64)
        return {
            "times": np.empty(0, dtype=np.int64),
            "open": empty_f, "high": empty_f, "low": empty_f, "close": empty_f,
            "volume": np.empty(0, dtype=np.float32),
            "scale": scale, "flags": flags,
        }

    off = KBIN_HEADER_SIZE
    d_open = np.frombuffer(mv, dtype="<i4", count=n, offset=off); off += 4 * n
    body = np.frombuffer(mv, dtype="<i4", count=n, offset=off); off += 4 * n
    up_w = np.frombuffer(mv, dtype="<i4", count=n, offset=off); off += 4 * n
    dn_w = np.frombuffer(mv, dtype="<i4", count=n, offset=off); off += 4 * n
    volume = np.frombuffer(mv, dtype="<f4", count=n, offset=off).copy(); off += 4 * n

    if flags & FLAG_EXACT_SEC:
        dsec = np.frombuffer(mv, dtype="<i4", count=n, offset=off).astype(np.int64)
        times = base_time + np.cumsum(dsec)
    else:
        ddays = np.frombuffer(mv, dtype="<i2", count=n, offset=off).astype(np.int64)
        times = base_time + np.cumsum(ddays) * 86400

    # Reconstruct integer OHLC via cumulative sum:
    # c[i] = first_open + sum_{k<=i}(d_open[k] + body[k])
    step = d_open.astype(np.int64) + body.astype(np.int64)
    ci = first_open + np.cumsum(step)
    oi = ci - body.astype(np.int64)
    top_oc = np.maximum(oi, ci)
    bot_oc = np.minimum(oi, ci)
    hi_i = top_oc + up_w.astype(np.int64)
    lo_i = bot_oc - dn_w.astype(np.int64)

    inv = 1.0 / scale
    return {
        "times": times,
        "open": oi * inv,
        "high": hi_i * inv,
        "low": lo_i * inv,
        "close": ci * inv,
        "volume": volume,
        "scale": scale,
        "flags": flags,
    }


def _ymd_to_day(ymd: str) -> int:
    dt = datetime.strptime(ymd, "%Y-%m-%d").replace(tzinfo=timezone.utc)
    return int(dt.timestamp() // 86400)


def _pad4(b: bytes) -> bytes:
    rem = len(b) & 3
    return b if rem == 0 else b + b"\x00" * (4 - rem)


def encode_cbin(payload: dict[str, Any]) -> bytes:
    """Encode context_data payload (macro + benchmarks + earnings) into CBIN v1."""
    macro = payload.get("macro") or {}
    m_dates = macro.get("dates") or []
    m_n = len(m_dates)
    m_days = np.array([_ymd_to_day(d) - CBIN_BASE_DAY for d in m_dates], dtype="<u2")

    def _f32_arr(seq: list[Any]) -> bytes:
        arr = np.array(
            [np.nan if v is None else float(v) for v in seq], dtype="<f4"
        )
        return arr.tobytes()

    benchmarks = payload.get("benchmarks") or {}
    bench_order = []
    bench_chunks = []
    for key in sorted(benchmarks.keys()):
        b = benchmarks[key] or {}
        ds = b.get("d") or []
        cs = b.get("c") or []
        cnt = min(len(ds), len(cs))
        bench_order.append({"key": key, "count": cnt})
        bdays = np.array([_ymd_to_day(d) - CBIN_BASE_DAY for d in ds[:cnt]], dtype="<u2")
        bench_chunks.append(_pad4(bdays.tobytes()))
        bench_chunks.append(_f32_arr(cs[:cnt]))

    meta_obj = {
        "meta": payload.get("meta") or {},
        "baseDay": CBIN_BASE_DAY,
        "macroCount": m_n,
        "benchmarks": bench_order,
        "earnings": payload.get("earnings") or {},
    }
    meta_raw = json.dumps(meta_obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    meta_padded = _pad4(meta_raw)

    header = struct.pack(CBIN_HEADER_FMT, CBIN_MAGIC, CBIN_VERSION, 0, len(meta_raw))
    parts = [
        header,
        meta_padded,
        _pad4(m_days.tobytes()),
        _f32_arr((macro.get("us10y") or [])[:m_n]),
        _f32_arr((macro.get("dxy") or [])[:m_n]),
        _f32_arr((macro.get("vix") or [])[:m_n]),
        *bench_chunks,
    ]
    return b"".join(parts)


def decode_cbin(buf: bytes | memoryview) -> dict[str, Any]:
    """Decode CBIN v1 buffer back to structured dict (for tests/verification)."""
    mv = memoryview(buf)
    magic, version, _flags, meta_len = struct.unpack_from(CBIN_HEADER_FMT, mv, 0)
    if magic != CBIN_MAGIC or version != CBIN_VERSION:
        raise ValueError(f"Invalid CBIN header: magic={magic!r}, version={version}")
    meta = json.loads(bytes(mv[CBIN_HEADER_SIZE : CBIN_HEADER_SIZE + meta_len]).decode("utf-8"))
    off = CBIN_HEADER_SIZE + ((meta_len + 3) & ~3)

    base_day = int(meta["baseDay"])
    m_n = int(meta["macroCount"])
    m_days = np.frombuffer(mv, dtype="<u2", count=m_n, offset=off).astype(np.int64) + base_day
    off += ((2 * m_n + 3) & ~3)
    us10y = np.frombuffer(mv, dtype="<f4", count=m_n, offset=off).copy(); off += 4 * m_n
    dxy = np.frombuffer(mv, dtype="<f4", count=m_n, offset=off).copy(); off += 4 * m_n
    vix = np.frombuffer(mv, dtype="<f4", count=m_n, offset=off).copy(); off += 4 * m_n

    benches = {}
    for item in meta["benchmarks"]:
        cnt = int(item["count"])
        bdays = np.frombuffer(mv, dtype="<u2", count=cnt, offset=off).astype(np.int64) + base_day
        off += ((2 * cnt + 3) & ~3)
        bclose = np.frombuffer(mv, dtype="<f4", count=cnt, offset=off).copy(); off += 4 * cnt
        benches[item["key"]] = {"days": bdays, "close": bclose}

    return {
        "meta": meta["meta"],
        "macro": {"days": m_days, "us10y": us10y, "dxy": dxy, "vix": vix},
        "benchmarks": benches,
        "earnings": meta["earnings"],
    }


def write_asset(path: Path, raw: bytes, precompress: bool = True) -> dict[str, Any]:
    """Atomically write asset and optional precompressed .br / .gz sidecars."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_bytes(raw)
    tmp.replace(path)

    info: dict[str, Any] = {
        "rawBytes": len(raw),
        "sha": hashlib.sha256(raw).hexdigest()[:12],
    }
    if precompress:
        gz = gzip.compress(raw, compresslevel=9, mtime=0)
        gtmp = Path(str(path) + ".gz.tmp")
        gtmp.write_bytes(gz)
        gtmp.replace(Path(str(path) + ".gz"))
        info["gzBytes"] = len(gz)
        if brotli is not None:
            br = brotli.compress(raw, quality=9)
            btmp = Path(str(path) + ".br.tmp")
            btmp.write_bytes(br)
            btmp.replace(Path(str(path) + ".br"))
            info["brBytes"] = len(br)
    return info


def extract_macd3seg_summary(src_js_path: Path, out_json_path: Path, precompress: bool = True) -> dict[str, Any]:
    """Extract ~15KB card-wall summary from 5MB macd3seg_data.js (strips bulky per-bar events/trades)."""
    txt = src_js_path.read_text(encoding="utf-8")
    obj = json.loads(txt[txt.find("{") : txt.rfind("}") + 1])
    slim_series = {}
    for k, v in (obj.get("series") or {}).items():
        if not isinstance(v, dict):
            continue
        slim_series[k] = {
            "meta": v.get("meta") or {},
            "summary": v.get("summary") or {},
        }
    out_obj = {
        "engine": obj.get("engine", "macd_3seg_divergence/1.0.0"),
        "generated": obj.get("generated", ""),
        "series": slim_series,
    }
    raw = json.dumps(out_obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return write_asset(out_json_path, raw, precompress=precompress)
