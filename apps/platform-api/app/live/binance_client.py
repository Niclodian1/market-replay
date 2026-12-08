"""严格只读 Binance USD-M 合约客户端（仅白名单内 10 个 GET 端点）。

安全边界：
- 物理不存在任何下单/改单/撤单/划转/杠杆修改接口，仅实现 GET 请求；
- 强制显式 proxy=BINANCE_PROXY_URL or None, trust_env=False，与飞书直连完全隔离；
- 严禁在日志或异常消息中打印 API Key、API Secret、HMAC 签名或代理凭证。
"""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import logging
import re
import time
from decimal import Decimal
from typing import Any, Callable, Awaitable
from urllib.parse import urlencode

import httpx

logger = logging.getLogger(__name__)

FUTURES_BASE_URL = "https://fapi.binance.com"
SPOT_FX_BASE_URL = "https://data-api.binance.vision"

# 物理只读白名单（仅模块一必需的 10 个 GET 端点）
ALLOWED_FUTURES_GET_PATHS: frozenset[str] = frozenset({
    "/fapi/v1/time",
    "/fapi/v1/positionSide/dual",
    "/fapi/v2/balance",
    "/fapi/v2/account",
    "/fapi/v2/positionRisk",
    "/fapi/v1/userTrades",
    "/fapi/v1/income",
    "/fapi/v1/klines",
    "/fapi/v1/markPriceKlines",
})
ALLOWED_SPOT_GET_PATHS: frozenset[str] = frozenset({
    "/api/v3/klines",
})

# userTrades 单次 startTime/endTime 查询严格 <= 7 天（留 60 秒边界裕量避免毫秒跨界）
MAX_USER_TRADES_WINDOW_MS = 7 * 86_400_000 - 60_000
INCOME_PAGE_LIMIT = 1000
USER_TRADES_PAGE_LIMIT = 1000
MARK_KLINES_PAGE_LIMIT = 1500
SPOT_KLINES_PAGE_LIMIT = 1000

_SIG_RE = re.compile(r"(signature=)[^&\s]+", re.IGNORECASE)
_CRED_RE = re.compile(r"(https?|socks5h?|socks4a?)://[^/\s@]+@", re.IGNORECASE)


class BinanceReadOnlyError(RuntimeError):
    """脱敏后的 Binance 只读 API 异常。"""

    def __init__(self, message: str, *, status_code: int | None = None, binance_code: int | None = None):
        super().__init__(message)
        self.status_code = status_code
        self.binance_code = binance_code


def redact_sensitive_text(text: str, secrets: tuple[str, ...] = ()) -> str:
    """脱敏签名、密钥与代理账密，确保绝不泄漏到日志或错误响应。"""
    out = _SIG_RE.sub(r"\1***", text)
    out = _CRED_RE.sub(r"\1://***@", out)
    for secret in secrets:
        if secret and len(secret) >= 4:
            out = out.replace(secret, "***")
    return out


class BinanceReadOnlyClient:
    """Binance USD-M 严格只读异步客户端。"""

    def __init__(
        self,
        *,
        api_key: str,
        api_secret: str,
        proxy_url: str | None = None,
        futures_base_url: str = FUTURES_BASE_URL,
        spot_base_url: str = SPOT_FX_BASE_URL,
        recv_window: int = 10_000,
        timeout_sec: float = 20.0,
        transport: httpx.AsyncBaseTransport | None = None,
        sleep_fn: Callable[[float], Awaitable[None]] = asyncio.sleep,
        clock_ms_fn: Callable[[], int] | None = None,
    ) -> None:
        self._api_key = (api_key or "").strip()
        self._api_secret = (api_secret or "").strip()
        self._proxy_url = (proxy_url or "").strip() or None
        self._futures_base_url = futures_base_url.rstrip("/")
        self._spot_base_url = spot_base_url.rstrip("/")
        self._recv_window = recv_window
        self._timeout = httpx.Timeout(timeout_sec, connect=min(10.0, timeout_sec))
        self._transport = transport
        self._sleep = sleep_fn
        self._clock_ms = clock_ms_fn or (lambda: int(time.time() * 1000))
        self._time_offset_ms: int = 0
        self._time_calibrated: bool = False
        self._client: httpx.AsyncClient | None = None
        self._fx_cache: dict[tuple[str, int], Decimal | None] = {}

    @property
    def time_offset_ms(self) -> int:
        return self._time_offset_ms

    @property
    def proxy_configured(self) -> bool:
        return bool(self._proxy_url)

    def _secrets(self) -> tuple[str, ...]:
        items = [self._api_key, self._api_secret]
        if self._proxy_url:
            items.append(self._proxy_url)
        return tuple(s for s in items if s)

    def _get_client(self) -> httpx.AsyncClient:
        if self._client is None or self._client.is_closed:
            kwargs: dict[str, Any] = {
                "trust_env": False,
                "timeout": self._timeout,
            }
            if self._transport is not None:
                kwargs["transport"] = self._transport
            else:
                kwargs["proxy"] = self._proxy_url or None
            self._client = httpx.AsyncClient(**kwargs)
        return self._client

    async def close(self) -> None:
        if self._client is not None and not self._client.is_closed:
            await self._client.aclose()

    async def __aenter__(self) -> "BinanceReadOnlyClient":
        return self

    async def __aexit__(self, exc_type, exc, tb) -> None:
        await self.close()

    def _sign_query(self, params: list[tuple[str, str]]) -> str:
        if not self._api_key or not self._api_secret:
            raise BinanceReadOnlyError("Binance 只读 API Key / Secret 未配置")
        query = urlencode(params)
        signature = hmac.new(
            self._api_secret.encode("utf-8"),
            query.encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()
        return f"{query}&signature={signature}"

    async def _request_get(
        self,
        *,
        market: str,
        path: str,
        params: dict[str, Any] | None = None,
        signed: bool = False,
        max_retries: int = 3,
    ) -> Any:
        # 严格校验只读端点白名单
        if market == "futures":
            if path not in ALLOWED_FUTURES_GET_PATHS:
                raise BinanceReadOnlyError(f"Endpoint not in read-only whitelist: {path}")
            base_url = self._futures_base_url
        elif market == "spot":
            if path not in ALLOWED_SPOT_GET_PATHS:
                raise BinanceReadOnlyError(f"Spot endpoint not in read-only whitelist: {path}")
            if signed:
                raise BinanceReadOnlyError("Spot FX endpoint must never be signed")
            base_url = self._spot_base_url
        else:
            raise BinanceReadOnlyError(f"Unknown market kind: {market}")

        raw_params = dict(params or {})
        if path == "/fapi/v1/income" and "page" in raw_params:
            raise ValueError("Binance /fapi/v1/income removed 'page' parameter; must use time windowing")

        if signed and not self._time_calibrated:
            await self.sync_time_offset()

        last_err: Exception | None = None
        for attempt in range(max_retries):
            ordered: list[tuple[str, str]] = [
                (k, str(v)) for k, v in raw_params.items() if v is not None
            ]
            headers: dict[str, str] = {}
            if signed:
                ordered.append(("recvWindow", str(self._recv_window)))
                ordered.append(("timestamp", str(self._clock_ms() + self._time_offset_ms)))
                query_str = self._sign_query(ordered)
                headers["X-MBX-APIKEY"] = self._api_key
                url = f"{base_url}{path}?{query_str}"
                req_params = None
            else:
                url = f"{base_url}{path}"
                req_params = ordered or None

            try:
                resp = await self._get_client().get(url, params=req_params, headers=headers)
            except httpx.HTTPError as exc:
                safe_msg = redact_sensitive_text(str(exc), self._secrets())
                last_err = BinanceReadOnlyError(f"Binance 网络请求失败 ({path}): {safe_msg}")
                if attempt + 1 < max_retries:
                    await self._sleep(0.5 * (attempt + 1))
                    continue
                raise last_err from None

            if resp.status_code in (418, 429, 500, 502, 503, 504):
                retry_after = float(resp.headers.get("Retry-After") or (1.0 * (attempt + 1)))
                last_err = BinanceReadOnlyError(
                    f"Binance 限流或临时不可用 ({path}): HTTP {resp.status_code}",
                    status_code=resp.status_code,
                )
                if attempt + 1 < max_retries:
                    await self._sleep(min(retry_after, 5.0))
                    continue
                raise last_err

            try:
                payload = resp.json()
            except ValueError:
                safe_text = redact_sensitive_text(resp.text[:200], self._secrets())
                raise BinanceReadOnlyError(
                    f"Binance 响应非 JSON ({path}, HTTP {resp.status_code}): {safe_text}",
                    status_code=resp.status_code,
                ) from None

            if resp.status_code >= 400:
                b_code = payload.get("code") if isinstance(payload, dict) else None
                b_msg = payload.get("msg") if isinstance(payload, dict) else str(payload)[:200]
                # 时钟偏移 -1021：立即重新校准一次后重试
                if signed and b_code == -1021 and attempt + 1 < max_retries:
                    await self.sync_time_offset()
                    continue
                safe_msg = redact_sensitive_text(str(b_msg), self._secrets())
                raise BinanceReadOnlyError(
                    f"Binance API 错误 ({path}, HTTP {resp.status_code}, code={b_code}): {safe_msg}",
                    status_code=resp.status_code,
                    binance_code=b_code if isinstance(b_code, int) else None,
                )

            return payload

        assert last_err is not None
        raise last_err

    # ── 1) GET /fapi/v1/time ────────────────────────────────────────────────
    async def get_server_time(self) -> int:
        data = await self._request_get(market="futures", path="/fapi/v1/time", signed=False)
        return int(data["serverTime"])

    async def sync_time_offset(self) -> int:
        local_before = self._clock_ms()
        server_ms = await self.get_server_time()
        local_after = self._clock_ms()
        local_mid = (local_before + local_after) // 2
        self._time_offset_ms = server_ms - local_mid
        self._time_calibrated = True
        return self._time_offset_ms

    # ── 2) GET /fapi/v1/positionSide/dual ───────────────────────────────────
    async def get_position_mode(self) -> str:
        """返回 'hedge'（双向持仓）或 'one_way'（单向持仓）。"""
        data = await self._request_get(market="futures", path="/fapi/v1/positionSide/dual", signed=True)
        return "hedge" if bool(data.get("dualSidePosition")) else "one_way"

    # ── 3) GET /fapi/v2/balance ─────────────────────────────────────────────
    async def get_balance(self) -> list[dict[str, Any]]:
        data = await self._request_get(market="futures", path="/fapi/v2/balance", signed=True)
        return data if isinstance(data, list) else []

    # ── 4) GET /fapi/v2/account ─────────────────────────────────────────────
    async def get_account(self) -> dict[str, Any]:
        data = await self._request_get(market="futures", path="/fapi/v2/account", signed=True)
        return data if isinstance(data, dict) else {}

    # ── 5) GET /fapi/v2/positionRisk ────────────────────────────────────────
    async def get_position_risk(self, symbol: str | None = None) -> list[dict[str, Any]]:
        params = {"symbol": symbol.upper()} if symbol else None
        data = await self._request_get(
            market="futures",
            path="/fapi/v2/positionRisk",
            params=params,
            signed=True,
        )
        return data if isinstance(data, list) else []

    # ── 6) GET /fapi/v1/userTrades ──────────────────────────────────────────
    async def get_user_trades_page(
        self,
        *,
        symbol: str,
        start_time_ms: int | None = None,
        end_time_ms: int | None = None,
        from_id: int | None = None,
        limit: int = USER_TRADES_PAGE_LIMIT,
    ) -> list[dict[str, Any]]:
        """单页拉取成交；强制保证 fromId 与 startTime/endTime 互斥，时间窗 <= 7 天。"""
        if from_id is not None and (start_time_ms is not None or end_time_ms is not None):
            raise ValueError("Binance userTrades forbids combining fromId with startTime/endTime")
        if start_time_ms is not None and end_time_ms is not None:
            if end_time_ms < start_time_ms:
                return []
            if end_time_ms - start_time_ms > 7 * 86_400_000:
                raise ValueError("Binance userTrades startTime/endTime span must be <= 7 days")

        params: dict[str, Any] = {
            "symbol": symbol.upper(),
            "limit": min(max(1, limit), USER_TRADES_PAGE_LIMIT),
        }
        if from_id is not None:
            params["fromId"] = int(from_id)
        else:
            if start_time_ms is not None:
                params["startTime"] = int(start_time_ms)
            if end_time_ms is not None:
                params["endTime"] = int(end_time_ms)

        data = await self._request_get(
            market="futures",
            path="/fapi/v1/userTrades",
            params=params,
            signed=True,
        )
        return data if isinstance(data, list) else []

    async def fetch_user_trades_from_id(self, symbol: str, from_id: int) -> list[dict[str, Any]]:
        """增量按 fromId 顺序翻页（绝不传 startTime/endTime）。"""
        sym = symbol.upper()
        cursor_id = max(0, int(from_id))
        by_id: dict[int, dict[str, Any]] = {}
        while True:
            page = await self.get_user_trades_page(
                symbol=sym,
                from_id=cursor_id,
                limit=USER_TRADES_PAGE_LIMIT,
            )
            if not page:
                break
            max_id = cursor_id - 1
            for row in page:
                tid = int(row["id"])
                by_id[tid] = row
                if tid > max_id:
                    max_id = tid
            if len(page) < USER_TRADES_PAGE_LIMIT or max_id < cursor_id:
                break
            cursor_id = max_id + 1
            await self._sleep(0.02)
        return sorted(by_id.values(), key=lambda r: (int(r["time"]), int(r["id"])))

    async def fetch_user_trades_window(
        self,
        symbol: str,
        start_ms: int,
        end_ms: int,
    ) -> list[dict[str, Any]]:
        """按 <=7 天分片回补历史成交；若某分片满 1000 条则无缝切换 fromId 继续拉取至 end_ms。"""
        sym = symbol.upper()
        if end_ms < start_ms:
            return []
        by_id: dict[int, dict[str, Any]] = {}
        chunk_start = int(start_ms)
        target_end = int(end_ms)

        while chunk_start <= target_end:
            chunk_end = min(target_end, chunk_start + MAX_USER_TRADES_WINDOW_MS)
            page = await self.get_user_trades_page(
                symbol=sym,
                start_time_ms=chunk_start,
                end_time_ms=chunk_end,
                limit=USER_TRADES_PAGE_LIMIT,
            )
            for row in page:
                t_ms = int(row["time"])
                if start_ms <= t_ms <= target_end:
                    by_id[int(row["id"])] = row

            if len(page) >= USER_TRADES_PAGE_LIMIT:
                # 满页时切入 fromId（不带 startTime/endTime），一直拉完直至超出 target_end 或不足一页
                next_id = max(int(r["id"]) for r in page) + 1
                while True:
                    next_page = await self.get_user_trades_page(
                        symbol=sym,
                        from_id=next_id,
                        limit=USER_TRADES_PAGE_LIMIT,
                    )
                    if not next_page:
                        break
                    max_page_time = 0
                    max_page_id = next_id - 1
                    for row in next_page:
                        t_ms = int(row["time"])
                        tid = int(row["id"])
                        if t_ms > max_page_time:
                            max_page_time = t_ms
                        if tid > max_page_id:
                            max_page_id = tid
                        if start_ms <= t_ms <= target_end:
                            by_id[tid] = row
                    if (
                        len(next_page) < USER_TRADES_PAGE_LIMIT
                        or max_page_time > target_end
                        or max_page_id < next_id
                    ):
                        break
                    next_id = max_page_id + 1
                    await self._sleep(0.02)
                # fromId 已从第一批满页一直顺序拉完至 target_end，结束外层时间分片
                break

            chunk_start = chunk_end + 1
            await self._sleep(0.02)

        return sorted(by_id.values(), key=lambda r: (int(r["time"]), int(r["id"])))

    # ── 7) GET /fapi/v1/income ──────────────────────────────────────────────
    async def get_income_page(
        self,
        *,
        start_time_ms: int,
        end_time_ms: int,
        symbol: str | None = None,
        income_type: str | None = None,
        limit: int = INCOME_PAGE_LIMIT,
    ) -> list[dict[str, Any]]:
        """单页拉取现金流（严禁传已废弃的 page 参数）。"""
        params: dict[str, Any] = {
            "startTime": int(start_time_ms),
            "endTime": int(end_time_ms),
            "limit": min(max(1, limit), INCOME_PAGE_LIMIT),
        }
        if symbol:
            params["symbol"] = symbol.upper()
        if income_type:
            params["incomeType"] = income_type
        data = await self._request_get(
            market="futures",
            path="/fapi/v1/income",
            params=params,
            signed=True,
        )
        return data if isinstance(data, list) else []

    async def fetch_income_range(
        self,
        start_ms: int,
        end_ms: int,
        *,
        symbol: str | None = None,
        income_type: str | None = None,
    ) -> list[dict[str, Any]]:
        """递归时间二分 [a, m] / [m+1, b] 拉全所有现金流，满 1000 条绝不漏页。"""
        if end_ms < start_ms:
            return []
        collected: dict[tuple[str, str], dict[str, Any]] = {}

        async def _walk(a: int, b: int) -> None:
            rows = await self.get_income_page(
                start_time_ms=a,
                end_time_ms=b,
                symbol=symbol,
                income_type=income_type,
                limit=INCOME_PAGE_LIMIT,
            )
            if len(rows) >= INCOME_PAGE_LIMIT and a < b:
                mid = (a + b) // 2
                await _walk(a, mid)
                await _walk(mid + 1, b)
                return
            for idx, row in enumerate(rows):
                itype = str(row.get("incomeType") or "")
                tran_id = str(row.get("tranId") or f"synthetic-{row.get('time', 0)}-{idx}")
                collected[(itype, tran_id)] = row

        await _walk(int(start_ms), int(end_ms))
        return sorted(
            collected.values(),
            key=lambda r: (int(r.get("time") or 0), str(r.get("tranId") or ""), str(r.get("incomeType") or "")),
        )

    # ── 8 & 9) GET /fapi/v1/klines & /fapi/v1/markPriceKlines (无签名) ──────
    async def fetch_mark_price_klines(
        self,
        symbol: str,
        start_ms: int,
        end_ms: int,
        *,
        interval: str = "1m",
    ) -> list[list[Any]]:
        return await self._fetch_futures_kline_series(
            path="/fapi/v1/markPriceKlines",
            symbol=symbol,
            start_ms=start_ms,
            end_ms=end_ms,
            interval=interval,
        )

    async def fetch_futures_klines(
        self,
        symbol: str,
        start_ms: int,
        end_ms: int,
        *,
        interval: str = "1m",
    ) -> list[list[Any]]:
        return await self._fetch_futures_kline_series(
            path="/fapi/v1/klines",
            symbol=symbol,
            start_ms=start_ms,
            end_ms=end_ms,
            interval=interval,
        )

    async def _fetch_futures_kline_series(
        self,
        *,
        path: str,
        symbol: str,
        start_ms: int,
        end_ms: int,
        interval: str,
    ) -> list[list[Any]]:
        if end_ms < start_ms:
            return []
        sym = symbol.upper()
        cursor = int(start_ms)
        by_open: dict[int, list[Any]] = {}
        while cursor <= end_ms:
            rows = await self._request_get(
                market="futures",
                path=path,
                params={
                    "symbol": sym,
                    "interval": interval,
                    "startTime": cursor,
                    "endTime": int(end_ms),
                    "limit": MARK_KLINES_PAGE_LIMIT,
                },
                signed=False,
            )
            if not isinstance(rows, list) or not rows:
                break
            max_open = cursor
            for row in rows:
                if not isinstance(row, list) or len(row) < 7:
                    continue
                open_ts = int(row[0])
                by_open[open_ts] = row
                if open_ts > max_open:
                    max_open = open_ts
            if len(rows) < MARK_KLINES_PAGE_LIMIT or max_open + 1 <= cursor:
                break
            cursor = max_open + 1
            await self._sleep(0.02)
        return [by_open[ts] for ts in sorted(by_open)]

    # ── 10) GET https://data-api.binance.vision/api/v3/klines (无签名 FX) ───
    async def fetch_spot_klines(
        self,
        symbol: str,
        start_ms: int,
        end_ms: int,
        *,
        interval: str = "1m",
        limit: int = SPOT_KLINES_PAGE_LIMIT,
    ) -> list[list[Any]]:
        rows = await self._request_get(
            market="spot",
            path="/api/v3/klines",
            params={
                "symbol": symbol.upper(),
                "interval": interval,
                "startTime": int(start_ms),
                "endTime": int(end_ms),
                "limit": min(max(1, limit), SPOT_KLINES_PAGE_LIMIT),
            },
            signed=False,
        )
        return rows if isinstance(rows, list) else []

    async def fetch_asset_usdt_rate(self, asset: str, event_time_ms: int) -> Decimal | None:
        """查询非 USDT 结算币种（如 BNB）在对应分钟的现货 USDT 价格；失败安全降级返回 None。"""
        code = (asset or "").strip().upper()
        if not code:
            return None
        if code == "USDT":
            return Decimal("1")

        minute_ms = (int(event_time_ms) // 60_000) * 60_000
        cache_key = (code, minute_ms)
        if cache_key in self._fx_cache:
            return self._fx_cache[cache_key]

        try:
            rows = await self.fetch_spot_klines(
                symbol=f"{code}USDT",
                start_ms=minute_ms,
                end_ms=minute_ms + 60_000,
                interval="1m",
                limit=1,
            )
            if rows and isinstance(rows[0], list) and len(rows[0]) >= 5:
                rate = Decimal(str(rows[0][4]))
                if rate.is_finite() and rate > 0:
                    self._fx_cache[cache_key] = rate
                    return rate
        except Exception as exc:
            logger.warning(
                "Spot FX rate lookup failed for %s at %s: %s",
                code,
                minute_ms,
                redact_sensitive_text(str(exc), self._secrets()),
            )
        self._fx_cache[cache_key] = None
        return None
