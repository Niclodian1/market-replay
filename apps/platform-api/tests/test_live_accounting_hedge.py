"""双向持仓（Hedge）与单向持仓（One-way）纯 Decimal 会计引擎测试。"""
from __future__ import annotations

import asyncio
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from app.live.accounting import (
    RawFillRecord,
    RawIncomeRecord,
    compute_cycle_mfe_mae,
    replay_account_cycles,
    split_fee_integer_floor,
)
from app.live.models import (
    LiveAccount,
    LiveBase,
    LiveCycleAnnotation,
    LiveRawFill,
)
from app.live.sync import rebuild_cycles_for_account


def _fill(
    raw_id: int,
    symbol: str,
    tid: int,
    pos_side: str,
    side: str,
    price: str,
    qty: str,
    rpnl: str,
    comm: str,
    event_ms: int,
    comm_asset: str = "USDT",
    comm_usdt: str | None = None,
) -> RawFillRecord:
    return RawFillRecord(
        raw_fill_id=raw_id,
        symbol=symbol,
        exchange_trade_id=tid,
        position_side=pos_side,
        side=side,
        price=Decimal(price),
        qty=Decimal(qty),
        realized_pnl=Decimal(rpnl),
        commission=Decimal(comm),
        commission_asset=comm_asset,
        commission_usdt=Decimal(comm_usdt) if comm_usdt is not None else None,
        event_time_ms=event_ms,
    )


def _inc(
    symbol: str,
    itype: str,
    tran_id: str,
    income: str,
    event_ms: int,
    asset: str = "USDT",
    income_usdt: str | None = None,
) -> RawIncomeRecord:
    return RawIncomeRecord(
        symbol=symbol,
        income_type=itype,
        tran_id=tran_id,
        asset=asset,
        income=Decimal(income),
        income_usdt=Decimal(income_usdt) if income_usdt is not None else None,
        event_time_ms=event_ms,
    )


def test_hedge_simultaneous_long_and_short_with_adds_reduces_and_reconciliation() -> None:
    t0 = 1_765_100_000_000
    fills = [
        # BTC LONG 开仓 0.1 @ 100000
        _fill(1, "BTCUSDT", 101, "LONG", "BUY", "100000", "0.1", "0", "4", t0),
        # 同时开 BTC SHORT 0.2 @ 101000（对冲不干扰 LONG）
        _fill(2, "BTCUSDT", 102, "SHORT", "SELL", "101000", "0.2", "0", "8", t0 + 60_000),
        # BTC LONG 加仓 0.1 @ 102000 -> entry avg = 101000, peak_qty = 0.2
        _fill(3, "BTCUSDT", 103, "LONG", "BUY", "102000", "0.1", "0", "4.08", t0 + 120_000),
        # BTC LONG 部分减仓 0.05 @ 103000 -> realized = +100
        _fill(4, "BTCUSDT", 104, "LONG", "SELL", "103000", "0.05", "100", "2.06", t0 + 180_000),
        # BTC SHORT 完全平仓 0.2 @ 100500 -> realized = +100
        _fill(5, "BTCUSDT", 105, "SHORT", "BUY", "100500", "0.2", "100", "8.04", t0 + 240_000),
        # BTC LONG 剩余 0.15 @ 104000 全平 -> realized = +450
        _fill(6, "BTCUSDT", 106, "LONG", "SELL", "104000", "0.15", "450", "6.24", t0 + 360_000),
    ]
    incomes = [
        # 手续费合计 = -(4+8+4.08+2.06+8.04+6.24) = -32.42
        _inc("BTCUSDT", "COMMISSION", "c1", "-4", t0),
        _inc("BTCUSDT", "COMMISSION", "c2", "-8", t0 + 60_000),
        _inc("BTCUSDT", "COMMISSION", "c3", "-4.08", t0 + 120_000),
        _inc("BTCUSDT", "COMMISSION", "c4", "-2.06", t0 + 180_000),
        _inc("BTCUSDT", "COMMISSION", "c5", "-8.04", t0 + 240_000),
        _inc("BTCUSDT", "COMMISSION", "c6", "-6.24", t0 + 360_000),
        _inc("BTCUSDT", "REALIZED_PNL", "p1", "100", t0 + 180_000),
        _inc("BTCUSDT", "REALIZED_PNL", "p2", "100", t0 + 240_000),
        _inc("BTCUSDT", "REALIZED_PNL", "p3", "450", t0 + 360_000),
        # 在 SHORT 已平仓、仅剩 LONG 持仓时的资金费（唯一归属到 LONG）
        _inc("BTCUSDT", "FUNDING_FEE", "f1", "-1.5", t0 + 300_000),
    ]

    result = replay_account_cycles(
        account_label="main",
        fills=fills,
        incomes=incomes,
        live_position_risks=[],
    )

    assert len(result.cycles) == 2
    long_c = next(c for c in result.cycles if c.position_side == "LONG")
    short_c = next(c for c in result.cycles if c.position_side == "SHORT")

    assert long_c.lifecycle == "CLOSED"
    assert long_c.entry_avg_price == Decimal("101000")
    assert long_c.peak_qty == Decimal("0.2")
    assert long_c.remaining_qty == Decimal("0")
    assert long_c.realized_gross_pnl_usdt == Decimal("550")
    assert long_c.confirmed_fees_usdt == Decimal("16.38")
    assert long_c.signed_funding_usdt == Decimal("-1.5")
    assert long_c.net_pnl_usdt == Decimal("532.12")
    assert [lg.leg_role for lg in long_c.legs] == ["OPEN", "ADD", "REDUCE", "CLOSE"]

    assert short_c.lifecycle == "CLOSED"
    assert short_c.entry_avg_price == Decimal("101000")
    assert short_c.exit_avg_price == Decimal("100500")
    assert short_c.realized_gross_pnl_usdt == Decimal("100")
    assert short_c.confirmed_fees_usdt == Decimal("16.04")
    assert short_c.signed_funding_usdt == Decimal("0")
    assert short_c.net_pnl_usdt == Decimal("83.96")

    recon = result.reconciliation
    assert recon.matched is True
    assert recon.open_positions_matched is True
    assert recon.diff_usdt == Decimal("0")
    assert recon.unallocated_funding_usdt == Decimal("0")
    assert recon.cycles_net_pnl_usdt == Decimal("616.08")
    assert recon.income_net_total_usdt == Decimal("616.08")


def test_ambiguous_simultaneous_hedge_funding_goes_to_unallocated_bucket() -> None:
    t0 = 1_765_100_000_000
    fills = [
        _fill(1, "ETHUSDT", 1, "LONG", "BUY", "3000", "1", "0", "1", t0),
        _fill(2, "ETHUSDT", 2, "SHORT", "SELL", "3010", "1", "0", "1", t0 + 10_000),
        _fill(3, "ETHUSDT", 3, "LONG", "SELL", "3020", "1", "20", "1", t0 + 120_000),
        _fill(4, "ETHUSDT", 4, "SHORT", "BUY", "3020", "1", "-10", "1", t0 + 130_000),
    ]
    incomes = [
        _inc("ETHUSDT", "COMMISSION", "c1", "-1", t0),
        _inc("ETHUSDT", "COMMISSION", "c2", "-1", t0 + 10_000),
        _inc("ETHUSDT", "COMMISSION", "c3", "-1", t0 + 120_000),
        _inc("ETHUSDT", "COMMISSION", "c4", "-1", t0 + 130_000),
        _inc("ETHUSDT", "REALIZED_PNL", "r1", "20", t0 + 120_000),
        _inc("ETHUSDT", "REALIZED_PNL", "r2", "-10", t0 + 130_000),
        # 双向同时持仓期间的资金费 -> 不可猜测拆分，归入未分摊池
        _inc("ETHUSDT", "FUNDING_FEE", "f_ambig", "-2.5", t0 + 60_000),
    ]

    result = replay_account_cycles(account_label="main", fills=fills, incomes=incomes)
    for c in result.cycles:
        assert c.signed_funding_usdt == Decimal("0")
        assert "ambiguous_hedge_funding" in c.quality_flags
    assert result.reconciliation.unallocated_funding_usdt == Decimal("-2.5")
    assert result.reconciliation.diff_usdt == Decimal("0")
    assert result.reconciliation.matched is True


def test_oneway_cross_zero_flip_integer_floor_fee_split_and_no_negative_legs() -> None:
    # 极端最小刻度边界校验
    f1, f2 = split_fee_integer_floor(Decimal("0.00000001"), Decimal("1"), Decimal("3"))
    assert f1 >= 0 and f2 >= 0 and f1 + f2 == Decimal("0.00000001")

    g1, g2 = split_fee_integer_floor(Decimal("1"), Decimal("1"), Decimal("3"))
    assert g1 == Decimal("0.33333333")
    assert g2 == Decimal("0.66666667")
    assert g1 + g2 == Decimal("1")

    t0 = 1_765_200_000_000
    fills = [
        _fill(1, "SOLUSDT", 1, "BOTH", "BUY", "200", "1", "0", "0.1", t0),
        # 卖出 3 SOL：1 平多 + 2 反手开空，手续费 1 USDT 按整数 floor 严格分摊
        _fill(2, "SOLUSDT", 2, "BOTH", "SELL", "210", "3", "10", "1", t0 + 60_000),
    ]
    res = replay_account_cycles(account_label="main", fills=fills)
    assert len(res.cycles) == 2
    closed_long, open_short = res.cycles[0], res.cycles[1]

    assert closed_long.direction == "LONG" and closed_long.lifecycle == "CLOSED"
    assert open_short.direction == "SHORT" and open_short.lifecycle == "OPEN"
    assert open_short.origin_type == "flip_open"
    assert open_short.remaining_qty == Decimal("2")
    assert open_short.open_gap_from_prev_account_close_sec == 0

    close_leg = closed_long.legs[-1]
    open_leg = open_short.legs[0]
    assert close_leg.leg_seq == 0 and open_leg.leg_seq == 1
    assert close_leg.realized_pnl_usdt == Decimal("10")
    assert open_leg.realized_pnl_usdt == Decimal("0")
    assert close_leg.allocated_fee_usdt == Decimal("0.33333333")
    assert open_leg.allocated_fee_usdt == Decimal("0.66666667")
    assert close_leg.allocated_fee_usdt >= 0 and open_leg.allocated_fee_usdt >= 0
    assert close_leg.allocated_fee_usdt + open_leg.allocated_fee_usdt == Decimal("1")


def test_bnb_fee_none_graceful_degradation_and_101s_cross_symbol_gap() -> None:
    # 复现 12-7 真实痛点：16:27:42 平 ETH 空单 -> 16:29:23 开 SOL 多单（间隔 101 秒）
    t_eth_open = 1_765_095_000_000
    t_eth_close = 1_765_096_062_000  # 16:27:42
    t_sol_open = t_eth_close + 101_000  # 16:29:23 (+101s)
    t_sol_close = t_sol_open + 300_000

    fills = [
        _fill(1, "ETHUSDT", 1, "SHORT", "SELL", "3100", "1", "0", "0.002", t_eth_open, comm_asset="BNB", comm_usdt=None),
        _fill(2, "ETHUSDT", 2, "SHORT", "BUY", "3080", "1", "20", "0.002", t_eth_close, comm_asset="BNB", comm_usdt=None),
        _fill(3, "SOLUSDT", 3, "LONG", "BUY", "200", "5", "0", "0.4", t_sol_open),
        _fill(4, "SOLUSDT", 4, "LONG", "SELL", "195", "5", "-25", "0.39", t_sol_close),
    ]
    res = replay_account_cycles(account_label="main", fills=fills)
    eth_c = next(c for c in res.cycles if c.symbol == "ETHUSDT")
    sol_c = next(c for c in res.cycles if c.symbol == "SOLUSDT")

    # BNB 缺换汇价时安全降级不崩溃
    assert "fee_conversion_gap" in eth_c.quality_flags
    assert eth_c.confirmed_fees_usdt == Decimal("0")
    assert all(lg.fee_conversion_gap and lg.allocated_fee_usdt is None and lg.fee_asset == "BNB" for lg in eth_c.legs)

    # 101 秒跨品种平仓间隔精确暴露
    assert eth_c.open_gap_from_prev_account_close_sec is None
    assert sol_c.open_gap_from_prev_account_close_sec == 101
    assert sol_c.open_gap_from_prev_symbol_close_sec is None


def test_mfe_mae_from_1m_mark_klines_long_and_short() -> None:
    t0 = 1_765_300_020_000  # 00:00:20
    fills = [
        _fill(1, "BTCUSDT", 1, "LONG", "BUY", "100000", "0.5", "0", "20", t0),
        _fill(2, "BTCUSDT", 2, "LONG", "SELL", "100500", "0.5", "250", "20.1", t0 + 120_000),
    ]
    cycle = replay_account_cycles(account_label="main", fills=fills).cycles[0]
    bar0 = (t0 // 60_000) * 60_000
    klines = [
        [bar0, "100000", "101000", "99600", "100800", "0", bar0 + 59_999],
        [bar0 + 60_000, "100800", "103000", "100200", "102000", "0", bar0 + 119_999],
        [bar0 + 120_000, "102000", "102100", "100400", "100500", "0", bar0 + 179_999],
    ]
    mfe, mae, src = compute_cycle_mfe_mae(cycle, klines)
    assert src == "mark_1m"
    # peak high 103000 -> (103000-100000)*0.5 = +1500; trough low 99600 -> -200
    assert mfe == Decimal("1500")
    assert mae == Decimal("-200")


def test_upsert_rebuild_preserves_user_annotations() -> None:
    async def run() -> None:
        engine = create_async_engine(
            "sqlite+aiosqlite://",
            poolclass=StaticPool,
            connect_args={"check_same_thread": False},
        )
        async with engine.begin() as conn:
            await conn.run_sync(LiveBase.metadata.create_all)

        factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
        t0 = 1_765_400_000_000
        async with factory() as db:
            acct = LiveAccount(
                account_label="binance-main",
                venue="binance_usdm",
                position_mode="hedge",
                sync_health="ok",
                created_at_ms=t0,
                updated_at_ms=t0,
            )
            db.add(acct)
            await db.flush()

            db.add_all([
                LiveRawFill(
                    account_id=acct.id, symbol="SOLUSDT", exchange_trade_id=10,
                    position_side="LONG", side="BUY", price=Decimal("200"), qty=Decimal("2"),
                    realized_pnl=Decimal("0"), commission=Decimal("0.2"), commission_asset="USDT",
                    commission_usdt=Decimal("0.2"), event_time_ms=t0, source="api", raw_json="{}",
                ),
                LiveRawFill(
                    account_id=acct.id, symbol="SOLUSDT", exchange_trade_id=11,
                    position_side="LONG", side="SELL", price=Decimal("210"), qty=Decimal("2"),
                    realized_pnl=Decimal("20"), commission=Decimal("0.21"), commission_asset="USDT",
                    commission_usdt=Decimal("0.21"), event_time_ms=t0 + 60_000, source="api", raw_json="{}",
                ),
            ])
            await db.flush()

            replay1, _ = await rebuild_cycles_for_account(db, acct, compute_mfe=False, now_ms=t0 + 120_000)
            ckey = replay1.cycles[0].cycle_key

            # 用户写下复盘笔记与错题标记
            db.add(
                LiveCycleAnnotation(
                    cycle_key=ckey,
                    quality_quadrant="bad_win",
                    tags_json='["情绪单","重仓"]',
                    planned_risk_usdt=Decimal("10"),
                    user_note="虽然赚了但属于逆势重仓，记为错题",
                    is_mistake_flagged=True,
                    annotated_at_ms=t0 + 180_000,
                )
            )
            await db.commit()

            # 后续新增成交并重新完整重算 UPSERT
            db.add(
                LiveRawFill(
                    account_id=acct.id, symbol="BTCUSDT", exchange_trade_id=20,
                    position_side="SHORT", side="SELL", price=Decimal("95000"), qty=Decimal("0.1"),
                    realized_pnl=Decimal("0"), commission=Decimal("3.8"), commission_asset="USDT",
                    commission_usdt=Decimal("3.8"), event_time_ms=t0 + 240_000, source="api", raw_json="{}",
                )
            )
            await db.flush()
            replay2, _ = await rebuild_cycles_for_account(db, acct, compute_mfe=False, now_ms=t0 + 300_000)
            await db.commit()

            assert len(replay2.cycles) == 2
            ann = (
                await db.execute(select(LiveCycleAnnotation).where(LiveCycleAnnotation.cycle_key == ckey))
            ).scalar_one()
            assert ann.user_note == "虽然赚了但属于逆势重仓，记为错题"
            assert ann.is_mistake_flagged is True
            assert ann.planned_risk_usdt == Decimal("10")
        await engine.dispose()

    asyncio.run(run())
