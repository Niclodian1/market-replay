"""Binance 只读客户端分页、income 1000 条二分、币种自动发现、MFE 重建与 CSV 导入测试。"""
from __future__ import annotations

import asyncio
from decimal import Decimal
from pathlib import Path

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from app.live.binance_client import BinanceReadOnlyClient, BinanceReadOnlyError
from app.live.models import LiveBase, LiveCycle, LiveRawFill, LiveSyncWatermark
from app.live.sync import import_binance_csv, sync_binance_account


async def _no_sleep(_sec: float) -> None:
    return None


def test_income_1000_recursive_split_and_zero_page_param() -> None:
    async def run() -> None:
        # 构造 1500 条跨越 1500ms 的流水，每次查询最多返回 1000 条 -> 必须触发二分切分
        all_rows = [
            {
                "symbol": "BTCUSDT",
                "incomeType": "COMMISSION",
                "income": "-0.01",
                "asset": "USDT",
                "time": 1_765_000_000_000 + i,
                "tranId": f"tran-{i}",
            }
            for i in range(1500)
        ]
        seen_queries: list[dict[str, str]] = []

        def handler(request: httpx.Request) -> httpx.Response:
            assert request.method == "GET"
            q = dict(request.url.params)
            if request.url.path == "/fapi/v1/time":
                return httpx.Response(200, json={"serverTime": 1_765_000_010_000})
            if request.url.path == "/fapi/v1/income":
                # 严禁传已废弃的 page 参数
                assert "page" not in q
                seen_queries.append(q)
                a = int(q["startTime"])
                b = int(q["endTime"])
                limit = int(q.get("limit", "1000"))
                matched = [r for r in all_rows if a <= r["time"] <= b][:limit]
                return httpx.Response(200, json=matched)
            return httpx.Response(404, json={})

        client = BinanceReadOnlyClient(
            api_key="test-key-1234",
            api_secret="test-secret-5678",
            transport=httpx.MockTransport(handler),
            sleep_fn=_no_sleep,
        )
        try:
            rows = await client.fetch_income_range(1_765_000_000_000, 1_765_000_001_499)
            assert len(rows) == 1500
            assert len({r["tranId"] for r in rows}) == 1500
            # 1 次根查询返回 1000 条 + 2 次子区间查询（各 750 条）= 3 次
            assert len(seen_queries) == 3
        finally:
            await client.close()

    asyncio.run(run())


def test_user_trades_7day_window_and_from_id_mutual_exclusion() -> None:
    async def run() -> None:
        req_log: list[dict[str, str]] = []

        def handler(request: httpx.Request) -> httpx.Response:
            q = dict(request.url.params)
            if request.url.path == "/fapi/v1/time":
                return httpx.Response(200, json={"serverTime": 1_765_200_000_000})
            if request.url.path == "/fapi/v1/userTrades":
                # 严格断言 fromId 与 startTime/endTime 互斥
                if "fromId" in q:
                    assert "startTime" not in q and "endTime" not in q
                else:
                    assert int(q["endTime"]) - int(q["startTime"]) <= 7 * 86_400_000
                req_log.append(q)
                return httpx.Response(200, json=[])
            return httpx.Response(404, json={})

        client = BinanceReadOnlyClient(
            api_key="k-12345",
            api_secret="s-67890",
            transport=httpx.MockTransport(handler),
            sleep_fn=_no_sleep,
        )
        try:
            # 显式混用必须抛出 ValueError
            with pytest.raises(ValueError):
                await client.get_user_trades_page(
                    symbol="BTCUSDT",
                    start_time_ms=1000,
                    end_time_ms=2000,
                    from_id=10,
                )

            # 20 天回补自动切分为 3 个 <=7 天分片
            t_end = 1_765_200_000_000
            t_start = t_end - 20 * 86_400_000
            await client.fetch_user_trades_window("BTCUSDT", t_start, t_end)
            assert len(req_log) == 3

            # 增量 fromId 查询只传 fromId
            req_log.clear()
            await client.fetch_user_trades_from_id("BTCUSDT", from_id=500)
            assert len(req_log) == 1
            assert req_log[0]["fromId"] == "500"
            assert "startTime" not in req_log[0] and "endTime" not in req_log[0]
        finally:
            await client.close()

    asyncio.run(run())


def test_secret_redaction_and_readonly_whitelist_enforcement() -> None:
    async def run() -> None:
        secret = "SUPER_SECRET_KEY_XYZ"
        api_key = "API_KEY_SECRET_ABC"

        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path == "/fapi/v1/time":
                return httpx.Response(200, json={"serverTime": 1_765_200_000_000})
            return httpx.Response(
                401,
                json={"code": -2015, "msg": f"Invalid key {api_key} signature=deadbeef {secret}"},
            )

        client = BinanceReadOnlyClient(
            api_key=api_key,
            api_secret=secret,
            transport=httpx.MockTransport(handler),
            sleep_fn=_no_sleep,
        )
        try:
            with pytest.raises(BinanceReadOnlyError) as exc_info:
                await client.get_balance()
            err_text = str(exc_info.value)
            assert secret not in err_text
            assert api_key not in err_text
            assert "deadbeef" not in err_text

            # 非白名单下单端点物理拒绝
            with pytest.raises(BinanceReadOnlyError):
                await client._request_get(market="futures", path="/fapi/v1/order", signed=True)
        finally:
            await client.close()

    asyncio.run(run())


def test_full_sync_discovers_non_seed_symbol_bnb_fx_mfe_and_incremental_idempotency() -> None:
    async def run() -> None:
        t0 = 1_765_500_000_000
        t_close = t0 + 120_000
        mark_kline_calls = 0
        trade_symbols_requested: list[str] = []

        def handler(request: httpx.Request) -> httpx.Response:
            nonlocal mark_kline_calls
            path = request.url.path
            q = dict(request.url.params)
            if path == "/fapi/v1/time":
                return httpx.Response(200, json={"serverTime": t_close + 60_000})
            if path == "/fapi/v1/positionSide/dual":
                return httpx.Response(200, json={"dualSidePosition": True})
            if path == "/fapi/v2/balance":
                return httpx.Response(200, json=[{"asset": "USDT", "balance": "5000.00"}])
            if path == "/fapi/v2/account":
                return httpx.Response(
                    200,
                    json={
                        "totalMarginBalance": "5020.00",
                        "positions": [{"symbol": "PEPEUSDT", "positionSide": "LONG", "leverage": "5"}],
                    },
                )
            if path == "/fapi/v2/positionRisk":
                return httpx.Response(
                    200,
                    json=[{"symbol": "PEPEUSDT", "positionSide": "LONG", "positionAmt": "0", "leverage": "5"}],
                )
            if path == "/fapi/v1/income":
                # 发现非种子币种 PEPEUSDT！
                return httpx.Response(
                    200,
                    json=[
                        {
                            "symbol": "PEPEUSDT", "incomeType": "COMMISSION", "income": "-0.001",
                            "asset": "BNB", "time": t0, "tranId": "inc-c1",
                        },
                        {
                            "symbol": "PEPEUSDT", "incomeType": "COMMISSION", "income": "-0.001",
                            "asset": "BNB", "time": t_close, "tranId": "inc-c2",
                        },
                        {
                            "symbol": "PEPEUSDT", "incomeType": "REALIZED_PNL", "income": "20",
                            "asset": "USDT", "time": t_close, "tranId": "inc-r1",
                        },
                    ],
                )
            if path == "/fapi/v1/userTrades":
                sym = q["symbol"]
                trade_symbols_requested.append(sym)
                if sym == "PEPEUSDT":
                    if "fromId" in q and int(q["fromId"]) > 1002:
                        return httpx.Response(200, json=[])
                    return httpx.Response(
                        200,
                        json=[
                            {
                                "id": 1001, "orderId": 9001, "symbol": "PEPEUSDT",
                                "positionSide": "LONG", "side": "BUY",
                                "price": "0.01", "qty": "10000", "quoteQty": "100",
                                "realizedPnl": "0", "commission": "0.001", "commissionAsset": "BNB",
                                "maker": False, "time": t0,
                            },
                            {
                                "id": 1002, "orderId": 9002, "symbol": "PEPEUSDT",
                                "positionSide": "LONG", "side": "SELL",
                                "price": "0.012", "qty": "10000", "quoteQty": "120",
                                "realizedPnl": "20", "commission": "0.001", "commissionAsset": "BNB",
                                "maker": False, "time": t_close,
                            },
                        ],
                    )
                return httpx.Response(200, json=[])
            if path == "/api/v3/klines":
                # 公开无签名现货 BNBUSDT 换汇价 = 600 USDT
                assert "X-MBX-APIKEY" not in request.headers
                assert q["symbol"] == "BNBUSDT"
                return httpx.Response(
                    200,
                    json=[[t0, "600", "600", "600", "600", "10", t0 + 59999]],
                )
            if path == "/fapi/v1/markPriceKlines":
                assert "X-MBX-APIKEY" not in request.headers
                mark_kline_calls += 1
                bar0 = (t0 // 60_000) * 60_000
                return httpx.Response(
                    200,
                    json=[
                        [bar0, "0.01", "0.014", "0.0095", "0.013", "0", bar0 + 59_999],
                        [bar0 + 60_000, "0.013", "0.0135", "0.011", "0.012", "0", bar0 + 119_999],
                    ],
                )
            return httpx.Response(404, json={})

        engine = create_async_engine(
            "sqlite+aiosqlite://",
            poolclass=StaticPool,
            connect_args={"check_same_thread": False},
        )
        async with engine.begin() as conn:
            await conn.run_sync(LiveBase.metadata.create_all)
        factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

        client = BinanceReadOnlyClient(
            api_key="test-key",
            api_secret="test-secret",
            transport=httpx.MockTransport(handler),
            sleep_fn=_no_sleep,
            clock_ms_fn=lambda: t_close + 60_000,
        )
        try:
            async with factory() as db:
                res1 = await sync_binance_account(
                    db,
                    client=client,
                    account_label="binance-main",
                    seed_symbols=["BTCUSDT"],
                    days=7,
                    mode="full_backfill",
                    compute_mfe=True,
                    now_ms=t_close + 60_000,
                )
                assert res1["position_mode"] == "hedge"
                assert "PEPEUSDT" in res1["symbols_synced"]
                assert "PEPEUSDT" in trade_symbols_requested
                assert res1["new_fills"] == 2
                assert res1["new_income"] == 3
                assert res1["cycles_upserted"] == 1
                assert res1["mfe_updated"] == 1
                # BNB fee = 0.001 * 600 = 0.6 * 2 = 1.2 U; gross 20 - 1.2 = 18.8 U
                assert res1["reconciliation"]["matched"] is True
                assert res1["reconciliation"]["diff_usdt"] == "0"
                assert res1["reconciliation"]["cycles_net_pnl_usdt"] == "18.8"

                cycle = (await db.execute(select(LiveCycle))).scalar_one()
                assert cycle.symbol == "PEPEUSDT"
                assert cycle.leverage_snapshot == 5
                # MFE: (0.014 - 0.01) * 10000 = +40; MAE: (0.0095 - 0.01) * 10000 = -5
                assert cycle.mfe_usdt == Decimal("40")
                assert cycle.mae_usdt == Decimal("-5")
                assert cycle.mfe_source == "mark_1m"

                # 水位持久化检查
                wm = (
                    await db.execute(
                        select(LiveSyncWatermark).where(
                            LiveSyncWatermark.stream == "user_trades",
                            LiveSyncWatermark.symbol_or_scope == "PEPEUSDT",
                        )
                    )
                ).scalar_one()
                assert wm.last_trade_id == 1002

                # 第二次增量同步：0 新增，且已平仓 MFE 复用缓存不再重复拉 Mark K 线
                prev_mark_calls = mark_kline_calls
                res2 = await sync_binance_account(
                    db,
                    client=client,
                    account_label="binance-main",
                    seed_symbols=["BTCUSDT"],
                    days=7,
                    mode="incremental",
                    compute_mfe=True,
                    now_ms=t_close + 120_000,
                )
                assert res2["new_fills"] == 0
                assert res2["new_income"] == 0
                assert res2["mfe_updated"] == 0
                assert mark_kline_calls == prev_mark_calls
        finally:
            await client.close()
            await engine.dispose()

    asyncio.run(run())


def test_import_binance_csv_is_idempotent(tmp_path: Path) -> None:
    csv_file = tmp_path / "binance_history.csv"
    csv_file.write_text(
        "Date(UTC),Symbol,Side,Position Side,Price,Quantity,Realized Profit,Fee,Fee Coin\n"
        "2026-06-01 10:00:00,BTCUSDT,BUY,LONG,80000,0.1,0,3.2,USDT\n"
        "2026-06-01 11:00:00,BTCUSDT,SELL,LONG,81000,0.1,100,3.24,USDT\n",
        encoding="utf-8",
    )

    async def run() -> None:
        engine = create_async_engine(
            "sqlite+aiosqlite://",
            poolclass=StaticPool,
            connect_args={"check_same_thread": False},
        )
        async with engine.begin() as conn:
            await conn.run_sync(LiveBase.metadata.create_all)
        factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
        try:
            async with factory() as db:
                r1 = await import_binance_csv(db, csv_file, account_label="csv-acct")
                assert r1["inserted_fills"] == 2
                assert r1["cycles_upserted"] == 1

                # 重复导入同一份 CSV 零新增
                r2 = await import_binance_csv(db, csv_file, account_label="csv-acct")
                assert r2["inserted_fills"] == 0
                assert r2["skipped_rows"] == 2

                fills = (await db.execute(select(LiveRawFill))).scalars().all()
                assert len(fills) == 2
                cyc = (await db.execute(select(LiveCycle))).scalar_one()
                assert cyc.net_pnl_usdt == Decimal("93.56")
        finally:
            await engine.dispose()

    asyncio.run(run())
