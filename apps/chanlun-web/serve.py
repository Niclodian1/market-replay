#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Zero-dependency high-performance local server for chanlun-web.

Features:
  - Transparent precompressed .br / .gz passthrough (zero runtime compression CPU)
  - In-memory gzip cache for dynamic/uncompressed text assets + ETag / 304 Not Modified
  - CORS headers (Access-Control-Allow-Origin: *) for local thin-frontend dev
  - On-demand Chanlun calculation endpoint: GET /api/chanlun/<SYM>?tf=1D&old=0 (LRU cached)
  - Data status & fast rebuild endpoint: GET /api/data-status, POST /api/rebuild-kbin

Usage:
  python apps/chanlun-web/serve.py [--host 127.0.0.1] [--port 8081]
"""
from __future__ import annotations

import argparse
import gzip
import http.server
import json
import mimetypes
import os
import sys
import threading
import time
from collections import OrderedDict
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
BIN_DIR = HERE / "data-bin"

sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE / "tools"))

COMPRESSIBLE_EXTS = frozenset({".html", ".css", ".js", ".mjs", ".json", ".svg", ".txt", ".xml", ".webmanifest"})
EXTRA_MIME = {
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".webmanifest": "application/manifest+json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".kbin": "application/octet-stream",
    ".cbin": "application/octet-stream",
    ".bin": "application/octet-stream",
    ".wasm": "application/wasm",
}


class _LRUCache:
    def __init__(self, maxsize: int = 32):
        self._max = maxsize
        self._lock = threading.Lock()
        self._data: OrderedDict = OrderedDict()

    def get(self, key):
        with self._lock:
            val = self._data.get(key)
            if val is not None:
                self._data.move_to_end(key)
            return val

    def set(self, key, val):
        with self._lock:
            self._data[key] = val
            self._data.move_to_end(key)
            while len(self._data) > self._max:
                self._data.popitem(last=False)


_GZIP_CACHE = _LRUCache(maxsize=64)
_CHANLUN_CACHE = _LRUCache(maxsize=6)
_REBUILD_LOCK = threading.Lock()


def _compute_chanlun_on_demand(sym: str, tf: str, include_old: bool) -> bytes:
    """Compute Chanlun overlays on-demand using accelerated chanlun-core."""
    import pandas as pd
    import build_all_symbols as builder

    sym_u = sym.upper()
    tf_u = tf.upper()
    if tf_u not in ("1D", "1W"):
        raise ValueError(f"Unsupported timeframe: {tf}")
    panel = next((p for p in builder.PANELS if p[0] == sym_u), None)
    if not panel:
        raise KeyError(f"Unknown symbol: {sym}")

    daily_path = builder.DATA / panel[2]["1D"]
    if not daily_path.exists():
        raise FileNotFoundError(f"Missing parquet: {daily_path}")
    st = daily_path.stat()
    cache_key = (sym_u, tf_u, include_old, st.st_mtime_ns, st.st_size)
    cached = _CHANLUN_CACHE.get(cache_key)
    if cached is not None:
        return cached

    df = pd.read_parquet(daily_path)
    if tf_u == "1W":
        df = builder.resample_daily_to_weekly(df)
    bars, epochs = builder._bars_from_frame(df)
    lv = builder.analyze(
        bars, epochs, tf_u,
        include_old=include_old,
        include_merged_clones=False,
    )
    lv.pop("_internal", None)
    # Strip OHLCV/MACD already present in KBIN client store to keep overlay payload tiny
    for k in ("candles", "volume", "macdDiff", "macdDea", "macdHist",
              "macdMergedDiff", "macdMergedDea", "macdMergedHist"):
        lv.pop(k, None)
    raw = json.dumps({"symbol": sym_u, "tf": tf_u, "level": lv}, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    _CHANLUN_CACHE.set(cache_key, raw)
    return raw


class FastChanlunHandler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def _holding_data(self, market=False):
        # Never use the static site's wildcard CORS helpers for personal records.
        port = self.server.server_port
        host = self.headers.get("Host")
        same_origin = (self.client_address[0] == "127.0.0.1"
                       and host in (f"127.0.0.1:{port}", f"localhost:{port}")
                       and self.headers.get("Origin", f"http://{host}") == f"http://{host}"
                       and self.headers.get("Sec-Fetch-Site", "same-origin") == "same-origin"
                       and self.headers.get("X-Holding-Library") == "1")
        status = 200
        if not same_origin:
            self.close_connection = True
            status, body = 403, b'{}'
        else:
            import holding_cases
            if market:
                try:
                    size = int(self.headers.get("Content-Length", 0))
                    if not 0 < size <= 512:
                        self.close_connection = True
                        raise ValueError("invalid length")
                    params = json.loads(self.rfile.read(size))
                    bars = holding_cases.candles(params["sym"], int(params["opened"]), int(params["closed"]))
                    body = json.dumps(bars, separators=(",", ":")).encode()
                except (KeyError, TypeError, ValueError, OverflowError):
                    status, body = 422, b'{}'
                except Exception:
                    status, body = 502, b'{}'
            elif holding_cases.LIBRARY.is_file():
                body = holding_cases.LIBRARY.read_bytes()
            else:
                status, body = 404, b'{}'
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def log_message(self, fmt: str, *args) -> None:
        if os.environ.get("CHANLUN_QUIET") == "1":
            return
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    def _accepted_encodings(self) -> set[str]:
        hdr = self.headers.get("Accept-Encoding") or ""
        return {part.split(";")[0].strip().lower() for part in hdr.split(",") if part.strip()}

    def _send_bytes(
        self,
        status: int,
        body: bytes,
        content_type: str,
        encoding: str | None = None,
        etag: str | None = None,
        cache_control: str = "no-cache",
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache_control)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Vary", "Accept-Encoding")
        if encoding:
            self.send_header("Content-Encoding", encoding)
        if etag:
            self.send_header("ETag", etag)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _send_json(self, status: int, obj: dict) -> None:
        raw = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        enc = None
        if "gzip" in self._accepted_encodings() and len(raw) > 512:
            raw = gzip.compress(raw, compresslevel=6)
            enc = "gzip"
        self._send_bytes(status, raw, "application/json; charset=utf-8", encoding=enc, cache_control="no-store")

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, HEAD, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_HEAD(self) -> None:
        self.do_GET()

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/api/holding-market":
            return self._holding_data(market=True)
        if parsed.path == "/api/rebuild-kbin":
            if not _REBUILD_LOCK.acquire(blocking=False):
                self._send_json(409, {"ok": False, "error": "rebuild already in progress"})
                return
            try:
                import build_all_symbols as builder
                t0 = time.perf_counter()
                manifest = builder.build_all_kbin(incremental=True, precompress=True)
                self._send_json(200, {
                    "ok": True,
                    "ms": round((time.perf_counter() - t0) * 1000, 1),
                    "symbols": len(manifest.get("symbols") or {}),
                    "builtAt": manifest.get("builtAt"),
                })
            except Exception as exc:
                self._send_json(500, {"ok": False, "error": str(exc)})
            finally:
                _REBUILD_LOCK.release()
            return
        self._send_json(404, {"ok": False, "error": "not found"})

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = unquote(parsed.path)
        query = parse_qs(parsed.query)

        # ---- API endpoints ----
        if path == "/api/holding-library":
            return self._holding_data()
        if path == "/api/health":
            self._send_json(200, {"ok": True, "server": "chanlun-web/serve.py"})
            return

        if path == "/api/data-status":
            man = BIN_DIR / "manifest.json"
            if not man.exists():
                self._send_json(404, {"ok": False, "error": "data-bin/manifest.json missing"})
                return
            self._serve_file(man, query, cache_override="no-cache")
            return

        if path.startswith("/api/chanlun/"):
            sym = path.split("/api/chanlun/", 1)[1].strip("/")
            tf = (query.get("tf") or ["1D"])[0]
            include_old = (query.get("old") or ["0"])[0] in ("1", "true", "yes")
            try:
                raw = _compute_chanlun_on_demand(sym, tf, include_old)
                enc = None
                if "gzip" in self._accepted_encodings() and len(raw) > 512:
                    raw = gzip.compress(raw, compresslevel=6)
                    enc = "gzip"
                self._send_bytes(200, raw, "application/json; charset=utf-8", encoding=enc, cache_control="no-cache")
            except KeyError as exc:
                self._send_json(404, {"ok": False, "error": str(exc)})
            except ValueError as exc:
                self._send_json(400, {"ok": False, "error": str(exc)})
            except Exception as exc:
                self._send_json(500, {"ok": False, "error": str(exc)})
            return

        # ---- Static files ----
        rel = path.lstrip("/") or "index.html"
        target = (HERE / rel).resolve()
        try:
            target.relative_to(HERE)
        except ValueError:
            self._send_bytes(403, b"Forbidden", "text/plain; charset=utf-8")
            return
        if target.is_dir():
            target = target / "index.html"
        if not target.is_file():
            self._send_bytes(404, b"Not Found", "text/plain; charset=utf-8")
            return
        self._serve_file(target, query)

    def _serve_file(self, target: Path, query: dict, cache_override: str | None = None) -> None:
        st = target.stat()
        etag = f'W/"{st.st_mtime_ns:x}-{st.st_size:x}"'
        if self.headers.get("If-None-Match") == etag:
            self.send_response(304)
            self.send_header("ETag", etag)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return

        ext = target.suffix.lower()
        ctype = EXTRA_MIME.get(ext) or mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        accept = self._accepted_encodings()

        # Cache strategy: hashed/versioned assets immutable, HTML/manifest no-cache
        if cache_override:
            cc = cache_override
        elif "sha" in query or "v" in query:
            cc = "public, max-age=31536000, immutable"
        elif ext in (".html", ".json") or target.name == "sw.js":
            cc = "no-cache"
        else:
            cc = "public, max-age=300, must-revalidate"

        # 1. Precompressed .br passthrough (zero runtime CPU)
        br_path = Path(str(target) + ".br")
        if "br" in accept and br_path.is_file() and br_path.stat().st_mtime_ns >= st.st_mtime_ns - 1_000_000_000:
            self._send_bytes(200, br_path.read_bytes(), ctype, encoding="br", etag=etag, cache_control=cc)
            return

        # 2. Precompressed .gz passthrough
        gz_path = Path(str(target) + ".gz")
        if "gzip" in accept and gz_path.is_file() and gz_path.stat().st_mtime_ns >= st.st_mtime_ns - 1_000_000_000:
            self._send_bytes(200, gz_path.read_bytes(), ctype, encoding="gzip", etag=etag, cache_control=cc)
            return

        # 3. Cached dynamic gzip for compressible text files
        if "gzip" in accept and ext in COMPRESSIBLE_EXTS and st.st_size >= 1024:
            ckey = (str(target), st.st_mtime_ns, st.st_size)
            gz_bytes = _GZIP_CACHE.get(ckey)
            if gz_bytes is None:
                gz_bytes = gzip.compress(target.read_bytes(), compresslevel=6, mtime=0)
                _GZIP_CACHE.set(ckey, gz_bytes)
            self._send_bytes(200, gz_bytes, ctype, encoding="gzip", etag=etag, cache_control=cc)
            return

        self._send_bytes(200, target.read_bytes(), ctype, encoding=None, etag=etag, cache_control=cc)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8081)
    args = parser.parse_args()

    httpd = http.server.ThreadingHTTPServer((args.host, args.port), FastChanlunHandler)
    print(f"chanlun-web fast server -> http://{args.host}:{args.port}/  (br/gzip + ETag + /api/chanlun)", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nstopped")
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
