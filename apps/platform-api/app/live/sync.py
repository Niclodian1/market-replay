"""模块一同步编排器：水位增量同步、全账户币种发现、周期重放 UPSERT 与 CSV 导入。"""
from __future__ import annotations

import csv
import hashlib
import json
import logging
import time
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any, Iterable

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.live.accounting import (
    RawFillRecord,
    RawIncomeRecord,
    ReplayResult,
    compute_cycle_mfe_mae,
    replay_account_cycles,
)
from app.live.binance_client import BinanceReadOnlyClient, redact_sensitive_text
from app.live.db_types import decimal_to_str, parse_exact_decimal, quantize_decimal
from app.live.models import (
    LiveAccount,
    LiveCycle,
    LiveCycleLeg,
    LiveRawFill,
    LiveRawIncome,
    LiveSyncWatermark,
)

logger = logging.getLogger(__name__)

INCOME_OVERLAP_MS = 60_000


def parse_seed_symbols(raw: str | Iterable[str] | None) -> list[str]:
    if raw is None:
        raw = settings.LIVE_SEED_SYMBOLS
    if isinstance(raw, str):
        items = raw.split(",")
    else:
        items = list(raw)
    result: list[str] = []
    seen: set[str] = set()
    for item in items:
        sym = str(item).strip().upper()
        if sym and sym not in seen:
            seen.add(sym)
            result.append(sym)
    return result


async def get_or_create_account(
    db: AsyncSession,
    *,
    account_label: str | None = None,
    now_ms: int | None = None,
) -> LiveAccount:
    label = (account_label or settings.LIVE_ACCOUNT_LABEL).strip() or "binance-main"
    ts = int(time.time() * 1000) if now_ms is None else now_ms
    res = await db.execute(select(LiveAccount).where(LiveAccount.account_label == label))
    account = res.scalar_one_or_none()
    if account is None:
        account = LiveAccount(
            account_label=label,
            venue="binance_usdm",
            position_mode="unknown",
            sync_health="never_synced",
            created_at_ms=ts,
            updated_at_ms=ts,
        )
        db.add(account)
        await db.flush()
    return account


async def _get_watermark(
    db: AsyncSession,
    account_id: int,
    stream: str,
    symbol_or_scope: str,
) -> LiveSyncWatermark | None:
    res = await db.execute(
        select(LiveSyncWatermark).where(
            LiveSyncWatermark.account_id == account_id,
            LiveSyncWatermark.stream == stream,
            LiveSyncWatermark.symbol_or_scope == symbol_or_scope,
        )
    )
    return res.scalar_one_or_none()


async def _upsert_watermark(
    db: AsyncSession,
    *,
    account_id: int,
    stream: str,
    symbol_or_scope: str,
    last_trade_id: int | None = None,
    last_event_time_ms: int | None = None,
    backfill_floor_ms: int | None = None,
    now_ms: int,
) -> LiveSyncWatermark:
    wm = await _get_watermark(db, account_id, stream, symbol_or_scope)
    if wm is None:
        wm = LiveSyncWatermark(
            account_id=account_id,
            stream=stream,
            symbol_or_scope=symbol_or_scope,
            last_trade_id=last_trade_id,
            last_event_time_ms=last_event_time_ms,
            backfill_floor_ms=backfill_floor_ms,
            updated_at_ms=now_ms,
        )
        db.add(wm)
    else:
        if last_trade_id is not None:
            wm.last_trade_id = max(wm.last_trade_id or 0, last_trade_id)
        if last_event_time_ms is not None:
            wm.last_event_time_ms = max(wm.last_event_time_ms or 0, last_event_time_ms)
        if backfill_floor_ms is not None:
            wm.backfill_floor_ms = (
                min(wm.backfill_floor_ms, backfill_floor_ms)
                if wm.backfill_floor_ms is not None
                else backfill_floor_ms
            )
        wm.updated_at_ms = now_ms
    await db.flush()
    return wm


def _extract_leverage_map(
    position_risks: Iterable[dict[str, Any]],
    account_info: dict[str, Any] | None = None,
) -> dict[tuple[str, str], int]:
    lev_map: dict[tuple[str, str], int] = {}
    if isinstance(account_info, dict):
        for pos in account_info.get("positions", []) or []:
            sym = str(pos.get("symbol") or "").upper()
            pside = str(pos.get("positionSide") or "BOTH").upper()
            try:
                lev = int(float(pos.get("leverage") or 0))
            except (TypeError, ValueError):
                lev = 0
            if sym and lev > 0:
                lev_map[(sym, pside)] = lev
                lev_map.setdefault((sym, "*"), lev)
    for row in position_risks:
        sym = str(row.get("symbol") or "").upper()
        pside = str(row.get("positionSide") or "BOTH").upper()
        try:
            lev = int(float(row.get("leverage") or 0))
        except (TypeError, ValueError):
            lev = 0
        if sym and lev > 0:
            lev_map[(sym, pside)] = lev
            lev_map[(sym, "*")] = lev
    return lev_map


def _extract_usdt_balance_and_equity(
    balances: Iterable[dict[str, Any]],
    account_info: dict[str, Any] | None = None,
) -> tuple[Decimal | None, Decimal | None]:
    balance_val: Decimal | None = None
    equity_val: Decimal | None = None
    for row in balances:
        if str(row.get("asset") or "").upper() == "USDT":
            try:
                balance_val = quantize_decimal(Decimal(str(row.get("balance") or "0")), 12)
            except Exception:
                pass
            break
    if isinstance(account_info, dict):
        if account_info.get("totalMarginBalance") is not None:
            try:
                equity_val = quantize_decimal(Decimal(str(account_info["totalMarginBalance"])), 12)
            except Exception:
                pass
        if balance_val is None and account_info.get("totalWalletBalance") is not None:
            try:
                balance_val = quantize_decimal(Decimal(str(account_info["totalWalletBalance"])), 12)
            except Exception:
                pass
    return balance_val, equity_val


async def rebuild_cycles_for_account(
    db: AsyncSession,
    account: LiveAccount,
    *,
    leverage_map: dict[tuple[str, str], int] | None = None,
    live_position_risks: list[dict[str, Any]] | None = None,
    client: BinanceReadOnlyClient | None = None,
    compute_mfe: bool = True,
    now_ms: int | None = None,
) -> tuple[ReplayResult, int]:
    """基于本地原始成交/资金流重放周期，按 cycle_key 安全 UPSERT，绝不触碰 live_cycle_annotations。"""
    ts = int(time.time() * 1000) if now_ms is None else now_ms
    lev_lookup = leverage_map or {}

    fills_res = await db.execute(
        select(LiveRawFill)
        .where(LiveRawFill.account_id == account.id)
        .order_by(LiveRawFill.event_time_ms.asc(), LiveRawFill.exchange_trade_id.asc(), LiveRawFill.id.asc())
    )
    raw_fills = [
        RawFillRecord(
            raw_fill_id=row.id,
            symbol=row.symbol,
            exchange_trade_id=row.exchange_trade_id,
            position_side=row.position_side,
            side=row.side,
            price=row.price,
            qty=row.qty,
            realized_pnl=row.realized_pnl,
            commission=row.commission,
            commission_asset=row.commission_asset,
            commission_usdt=row.commission_usdt,
            event_time_ms=row.event_time_ms,
        )
        for row in fills_res.scalars().all()
    ]

    inc_res = await db.execute(
        select(LiveRawIncome)
        .where(LiveRawIncome.account_id == account.id)
        .order_by(LiveRawIncome.event_time_ms.asc(), LiveRawIncome.id.asc())
    )
    raw_incomes = [
        RawIncomeRecord(
            symbol=row.symbol,
            income_type=row.income_type,
            tran_id=row.tran_id,
            asset=row.asset,
            income=row.income,
            income_usdt=row.income_usdt,
            event_time_ms=row.event_time_ms,
        )
        for row in inc_res.scalars().all()
    ]

    replay = replay_account_cycles(
        account_label=account.account_label,
        fills=raw_fills,
        incomes=raw_incomes,
        live_position_risks=live_position_risks,
    )

    existing_res = await db.execute(
        select(LiveCycle).where(LiveCycle.account_id == account.id)
    )
    existing_by_key: dict[str, LiveCycle] = {row.cycle_key: row for row in existing_res.scalars().all()}

    mfe_updated = 0
    for cycle in replay.cycles:
        prev = existing_by_key.get(cycle.cycle_key)
        # 杠杆快照：OPEN 周期优先最新杠杆；CLOSED 周期保留已有快照或回退当前杠杆
        live_lev = (
            lev_lookup.get((cycle.symbol, cycle.position_side))
            or lev_lookup.get((cycle.symbol, "BOTH"))
            or lev_lookup.get((cycle.symbol, "*"))
        )
        if cycle.lifecycle == "OPEN":
            cycle.leverage_snapshot = live_lev or (prev.leverage_snapshot if prev else None)
        else:
            cycle.leverage_snapshot = (prev.leverage_snapshot if prev and prev.leverage_snapshot else live_lev)

        # MFE / MAE：已平仓且已算过 mark_1m 且关键边界未变则直接复用，避免重复拉 K 线
        can_reuse_mfe = (
            prev is not None
            and prev.lifecycle == "CLOSED"
            and cycle.lifecycle == "CLOSED"
            and prev.mfe_source == "mark_1m"
            and prev.closed_at_ms == cycle.closed_at_ms
            and prev.peak_qty == cycle.peak_qty
            and prev.mfe_usdt is not None
            and prev.mae_usdt is not None
        )
        if can_reuse_mfe and prev is not None:
            cycle.mfe_usdt = prev.mfe_usdt
            cycle.mae_usdt = prev.mae_usdt
            cycle.mfe_source = prev.mfe_source
        elif compute_mfe and client is not None and cycle.origin_type != "truncated_open":
            k_start = max(0, cycle.opened_at_ms - 60_000)
            k_end = (cycle.closed_at_ms if cycle.closed_at_ms is not None else ts) + 60_000
            try:
                klines = await client.fetch_mark_price_klines(
                    symbol=cycle.symbol,
                    start_ms=k_start,
                    end_ms=k_end,
                    interval="1m",
                )
                mfe_val, mae_val, mfe_src = compute_cycle_mfe_mae(cycle, klines, now_ms=ts)
                if mfe_src is not None:
                    cycle.mfe_usdt = mfe_val
                    cycle.mae_usdt = mae_val
                    cycle.mfe_source = mfe_src
                    mfe_updated += 1
                elif prev is not None and prev.mfe_usdt is not None:
                    cycle.mfe_usdt = prev.mfe_usdt
                    cycle.mae_usdt = prev.mae_usdt
                    cycle.mfe_source = prev.mfe_source
            except Exception as exc:
                logger.warning("Mark 1m klines fetch failed for %s: %s", cycle.symbol, exc)
                if prev is not None and prev.mfe_usdt is not None:
                    cycle.mfe_usdt = prev.mfe_usdt
                    cycle.mae_usdt = prev.mae_usdt
                    cycle.mfe_source = prev.mfe_source
        elif prev is not None and prev.mfe_usdt is not None:
            cycle.mfe_usdt = prev.mfe_usdt
            cycle.mae_usdt = prev.mae_usdt
            cycle.mfe_source = prev.mfe_source

    # 1) 先清理本账户旧 legs（重建明细腿，绝不触碰 live_cycle_annotations）
    if existing_by_key:
        await db.execute(
            delete(LiveCycleLeg).where(LiveCycleLeg.cycle_key.in_(list(existing_by_key.keys())))
        )

    # 2) 按 cycle_key UPSERT live_cycles
    new_keys = {c.cycle_key for c in replay.cycles}
    for cycle in replay.cycles:
        flags_str = json.dumps(cycle.quality_flags, ensure_ascii=False)
        existing = existing_by_key.get(cycle.cycle_key)
        if existing is None:
            db.add(
                LiveCycle(
                    account_id=account.id,
                    cycle_key=cycle.cycle_key,
                    symbol=cycle.symbol,
                    position_side=cycle.position_side,
                    direction=cycle.direction,
                    lifecycle=cycle.lifecycle,
                    origin_type=cycle.origin_type,
                    opened_at_ms=cycle.opened_at_ms,
                    closed_at_ms=cycle.closed_at_ms,
                    duration_sec=cycle.duration_sec,
                    open_gap_from_prev_account_close_sec=cycle.open_gap_from_prev_account_close_sec,
                    open_gap_from_prev_symbol_close_sec=cycle.open_gap_from_prev_symbol_close_sec,
                    entry_avg_price=cycle.entry_avg_price,
                    exit_avg_price=cycle.exit_avg_price,
                    peak_qty=cycle.peak_qty,
                    remaining_qty=cycle.remaining_qty,
                    peak_notional_usdt=cycle.peak_notional_usdt,
                    leverage_snapshot=cycle.leverage_snapshot,
                    realized_gross_pnl_usdt=cycle.realized_gross_pnl_usdt,
                    confirmed_fees_usdt=cycle.confirmed_fees_usdt,
                    signed_funding_usdt=cycle.signed_funding_usdt,
                    net_pnl_usdt=cycle.net_pnl_usdt,
                    mfe_usdt=cycle.mfe_usdt,
                    mae_usdt=cycle.mae_usdt,
                    mfe_source=cycle.mfe_source,
                    quality_flags_json=flags_str,
                    updated_at_ms=ts,
                )
            )
        else:
            existing.symbol = cycle.symbol
            existing.position_side = cycle.position_side
            existing.direction = cycle.direction
            existing.lifecycle = cycle.lifecycle
            existing.origin_type = cycle.origin_type
            existing.opened_at_ms = cycle.opened_at_ms
            existing.closed_at_ms = cycle.closed_at_ms
            existing.duration_sec = cycle.duration_sec
            existing.open_gap_from_prev_account_close_sec = cycle.open_gap_from_prev_account_close_sec
            existing.open_gap_from_prev_symbol_close_sec = cycle.open_gap_from_prev_symbol_close_sec
            existing.entry_avg_price = cycle.entry_avg_price
            existing.exit_avg_price = cycle.exit_avg_price
            existing.peak_qty = cycle.peak_qty
            existing.remaining_qty = cycle.remaining_qty
            existing.peak_notional_usdt = cycle.peak_notional_usdt
            existing.leverage_snapshot = cycle.leverage_snapshot
            existing.realized_gross_pnl_usdt = cycle.realized_gross_pnl_usdt
            existing.confirmed_fees_usdt = cycle.confirmed_fees_usdt
            existing.signed_funding_usdt = cycle.signed_funding_usdt
            existing.net_pnl_usdt = cycle.net_pnl_usdt
            existing.mfe_usdt = cycle.mfe_usdt
            existing.mae_usdt = cycle.mae_usdt
            existing.mfe_source = cycle.mfe_source
            existing.quality_flags_json = flags_str
            existing.updated_at_ms = ts

    # 3) 删除不再存在的孤立周期（live_cycle_annotations 无级联外键，绝不丢失）
    stale_keys = [k for k in existing_by_key if k not in new_keys]
    if stale_keys:
        await db.execute(
            delete(LiveCycle).where(
                LiveCycle.account_id == account.id,
                LiveCycle.cycle_key.in_(stale_keys),
            )
        )

    await db.flush()

    # 4) 插入全部明细腿
    for cycle in replay.cycles:
        for leg in cycle.legs:
            db.add(
                LiveCycleLeg(
                    cycle_key=cycle.cycle_key,
                    raw_fill_id=leg.raw_fill_id,
                    leg_seq=leg.leg_seq,
                    leg_role=leg.leg_role,
                    side=leg.side,
                    qty=leg.qty,
                    price=leg.price,
                    realized_pnl_usdt=leg.realized_pnl_usdt,
                    allocated_fee_native=leg.allocated_fee_native,
                    fee_asset=leg.fee_asset,
                    allocated_fee_usdt=leg.allocated_fee_usdt,
                    fee_conversion_gap=leg.fee_conversion_gap,
                    event_time_ms=leg.event_time_ms,
                )
            )
    await db.flush()

    account.last_reconciliation_diff_usdt = replay.reconciliation.diff_usdt
    account.last_unallocated_funding_usdt = replay.reconciliation.unallocated_funding_usdt
    account.updated_at_ms = ts
    return replay, mfe_updated


async def sync_binance_account(
    db: AsyncSession,
    *,
    client: BinanceReadOnlyClient,
    account_label: str | None = None,
    seed_symbols: Iterable[str] | None = None,
    days: int = 90,
    mode: str = "incremental",
    compute_mfe: bool = True,
    now_ms: int | None = None,
) -> dict[str, Any]:
    """执行一次完整的币安只读增量/历史回补同步。"""
    ts = int(time.time() * 1000) if now_ms is None else now_ms
    days_clamped = max(1, min(int(days), 90))
    window_start_ms = ts - days_clamped * 86_400_000

    account = await get_or_create_account(db, account_label=account_label, now_ms=ts)

    # 1) 校准时钟 + 获取账户模式/余额/持仓风险
    await client.sync_time_offset()
    position_mode = await client.get_position_mode()
    balances = await client.get_balance()
    account_info = await client.get_account()
    position_risks = await client.get_position_risk()

    balance_usdt, equity_usdt = _extract_usdt_balance_and_equity(balances, account_info)
    leverage_map = _extract_leverage_map(position_risks, account_info)

    # 2) 拉取全账户 income（自动发现所有交易过的币种）
    inc_wm = await _get_watermark(db, account.id, "income", "ALL")
    if mode == "incremental" and inc_wm is not None and inc_wm.last_event_time_ms is not None:
        inc_start = max(window_start_ms, inc_wm.last_event_time_ms - INCOME_OVERLAP_MS)
    else:
        inc_start = window_start_ms

    income_rows = await client.fetch_income_range(inc_start, ts)

    existing_inc_res = await db.execute(
        select(LiveRawIncome.income_type, LiveRawIncome.tran_id).where(
            LiveRawIncome.account_id == account.id
        )
    )
    existing_inc_keys: set[tuple[str, str]] = {(r[0], r[1]) for r in existing_inc_res.all()}

    new_income = 0
    max_inc_time = inc_wm.last_event_time_ms if inc_wm else None
    for idx, row in enumerate(income_rows):
        itype = str(row.get("incomeType") or "").strip()
        tran_id = str(row.get("tranId") or f"synthetic-{row.get('time', 0)}-{idx}").strip()
        if not itype or (itype, tran_id) in existing_inc_keys:
            continue
        asset = str(row.get("asset") or "USDT").strip().upper()
        evt_ms = int(row.get("time") or 0)
        inc_dec = quantize_decimal(Decimal(str(row.get("income") or "0")), 12)
        if asset == "USDT":
            inc_usdt: Decimal | None = inc_dec
        elif inc_dec == 0:
            inc_usdt = Decimal("0")
        else:
            rate = await client.fetch_asset_usdt_rate(asset, evt_ms)
            inc_usdt = quantize_decimal(inc_dec * rate, 12) if rate is not None else None

        db.add(
            LiveRawIncome(
                account_id=account.id,
                symbol=str(row.get("symbol") or "").strip().upper(),
                income_type=itype,
                tran_id=tran_id,
                trade_id=str(row.get("tradeId")) if row.get("tradeId") not in (None, "") else None,
                asset=asset,
                income=inc_dec,
                income_usdt=inc_usdt,
                event_time_ms=evt_ms,
                info=str(row.get("info")) if row.get("info") is not None else None,
                source="api",
                raw_json=json.dumps(row, ensure_ascii=False, separators=(",", ":")),
            )
        )
        existing_inc_keys.add((itype, tran_id))
        new_income += 1
        if max_inc_time is None or evt_ms > max_inc_time:
            max_inc_time = evt_ms

    await _upsert_watermark(
        db,
        account_id=account.id,
        stream="income",
        symbol_or_scope="ALL",
        last_event_time_ms=max_inc_time or ts,
        backfill_floor_ms=inc_start,
        now_ms=ts,
    )

    # 3) 自动汇总全部交易过的币种：种子币种 ∪ 全账户 income 发现币种 ∪ 已有 fills 币种 ∪ 当前持仓币种
    discovered: set[str] = set(parse_seed_symbols(seed_symbols))
    for row in income_rows:
        sym = str(row.get("symbol") or "").strip().upper()
        if sym:
            discovered.add(sym)

    db_inc_syms = await db.execute(
        select(LiveRawIncome.symbol)
        .where(LiveRawIncome.account_id == account.id, LiveRawIncome.symbol != "")
        .distinct()
    )
    for (sym,) in db_inc_syms.all():
        if sym:
            discovered.add(sym.upper())

    db_fill_syms = await db.execute(
        select(LiveRawFill.symbol).where(LiveRawFill.account_id == account.id).distinct()
    )
    for (sym,) in db_fill_syms.all():
        if sym:
            discovered.add(sym.upper())

    for pos in position_risks:
        sym = str(pos.get("symbol") or "").strip().upper()
        try:
            amt = Decimal(str(pos.get("positionAmt") or "0"))
        except Exception:
            amt = Decimal("0")
        if sym and amt != 0:
            discovered.add(sym)

    symbols_synced = sorted(discovered)

    # 4) 按币种拉取 userTrades（增量严格走 fromId；回补走 <=7 天切片）
    new_fills = 0
    for sym in symbols_synced:
        wm = await _get_watermark(db, account.id, "user_trades", sym)
        if mode == "incremental" and wm is not None and wm.last_trade_id is not None:
            trades = await client.fetch_user_trades_from_id(sym, wm.last_trade_id + 1)
            floor_ms = wm.backfill_floor_ms
        else:
            trades = await client.fetch_user_trades_window(sym, window_start_ms, ts)
            floor_ms = window_start_ms

        existing_ids_res = await db.execute(
            select(LiveRawFill.exchange_trade_id).where(
                LiveRawFill.account_id == account.id,
                LiveRawFill.symbol == sym,
            )
        )
        existing_trade_ids: set[int] = {int(r[0]) for r in existing_ids_res.all()}

        max_tid = wm.last_trade_id if wm else None
        max_time = wm.last_event_time_ms if wm else None

        for row in trades:
            tid = int(row["id"])
            evt_ms = int(row["time"])
            if max_tid is None or tid > max_tid:
                max_tid = tid
            if max_time is None or evt_ms > max_time:
                max_time = evt_ms
            if tid in existing_trade_ids:
                continue

            price = quantize_decimal(Decimal(str(row["price"])), 12)
            qty = quantize_decimal(Decimal(str(row["qty"])), 12)
            quote_qty = (
                quantize_decimal(Decimal(str(row["quoteQty"])), 12)
                if row.get("quoteQty") is not None
                else quantize_decimal(price * qty, 12)
            )
            rpnl = quantize_decimal(Decimal(str(row.get("realizedPnl") or "0")), 12)
            comm = quantize_decimal(Decimal(str(row.get("commission") or "0")), 12)
            comm_asset = str(row.get("commissionAsset") or "USDT").strip().upper()
            if comm_asset == "USDT":
                comm_usdt: Decimal | None = comm
            elif comm == 0:
                comm_usdt = Decimal("0")
            else:
                rate = await client.fetch_asset_usdt_rate(comm_asset, evt_ms)
                comm_usdt = quantize_decimal(comm * rate, 12) if rate is not None else None

            pos_side = str(row.get("positionSide") or "BOTH").strip().upper()
            side = str(row.get("side") or "").strip().upper()

            db.add(
                LiveRawFill(
                    account_id=account.id,
                    symbol=sym,
                    exchange_trade_id=tid,
                    exchange_order_id=int(row["orderId"]) if row.get("orderId") is not None else None,
                    position_side=pos_side,
                    side=side,
                    price=price,
                    qty=qty,
                    quote_qty=quote_qty,
                    realized_pnl=rpnl,
                    commission=comm,
                    commission_asset=comm_asset,
                    commission_usdt=comm_usdt,
                    maker=bool(row["maker"]) if row.get("maker") is not None else None,
                    event_time_ms=evt_ms,
                    source="api",
                    raw_json=json.dumps(row, ensure_ascii=False, separators=(",", ":")),
                )
            )
            existing_trade_ids.add(tid)
            new_fills += 1

        if max_tid is not None or wm is None:
            await _upsert_watermark(
                db,
                account_id=account.id,
                stream="user_trades",
                symbol_or_scope=sym,
                last_trade_id=max_tid,
                last_event_time_ms=max_time,
                backfill_floor_ms=floor_ms,
                now_ms=ts,
            )

    await db.flush()

    # 5) 聚合周期 + 补算 1m Mark K 线 MFE/MAE + 对账
    replay, mfe_updated = await rebuild_cycles_for_account(
        db,
        account,
        leverage_map=leverage_map,
        live_position_risks=position_risks,
        client=client,
        compute_mfe=compute_mfe,
        now_ms=ts,
    )

    # 6) 更新账户健康状态
    recon = replay.reconciliation
    account.position_mode = position_mode
    account.last_sync_at_ms = ts
    account.sync_health = "ok" if (recon.matched and recon.open_positions_matched) else "degraded"
    account.last_error = None
    account.last_balance_usdt = balance_usdt
    account.last_equity_usdt = equity_usdt
    account.updated_at_ms = ts

    await db.commit()

    return {
        "account_id": account.id,
        "position_mode": position_mode,
        "symbols_synced": symbols_synced,
        "new_fills": new_fills,
        "new_income": new_income,
        "cycles_upserted": len(replay.cycles),
        "mfe_updated": mfe_updated,
        "reconciliation": {
            "cycles_net_pnl_usdt": decimal_to_str(recon.cycles_net_pnl_usdt),
            "income_net_total_usdt": decimal_to_str(recon.income_net_total_usdt),
            "diff_usdt": decimal_to_str(recon.diff_usdt),
            "matched": recon.matched,
            "open_positions_matched": recon.open_positions_matched,
            "warnings": recon.warnings,
        },
        "synced_at_ms": ts,
    }


def _pick_csv_col(row: dict[str, str], candidates: tuple[str, ...]) -> str:
    lower_map = {k.strip().lower(): (v or "").strip() for k, v in row.items() if k is not None}
    for key in candidates:
        val = lower_map.get(key.lower())
        if val is not None and val != "":
            return val
    return ""


def _parse_csv_time_ms(text: str) -> int:
    raw = text.strip()
    if raw.isdigit():
        val = int(raw)
        return val if val > 10_000_000_000 else val * 1000
    cleaned = raw.replace("Z", "+00:00")
    try:
        dt = datetime.fromisoformat(cleaned)
    except ValueError:
        for fmt in ("%Y-%m-%d %H:%M:%S", "%Y/%m/%d %H:%M:%S", "%Y-%m-%d %H:%M:%S.%f"):
            try:
                dt = datetime.strptime(raw, fmt)
                break
            except ValueError:
                continue
        else:
            raise ValueError(f"无法解析 CSV 时间戳: {raw!r}")
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.astimezone(timezone.utc).timestamp() * 1000)


async def import_binance_csv(
    db: AsyncSession,
    csv_path: str | Path,
    *,
    account_label: str | None = None,
) -> dict[str, Any]:
    """导入币安官网导出的历史合约成交 CSV（补录 3 个月以上历史账单，幂等去重）。"""
    path = Path(csv_path).expanduser().resolve()
    if not path.exists():
        raise FileNotFoundError(f"CSV file not found: {path}")

    ts = int(time.time() * 1000)
    account = await get_or_create_account(db, account_label=account_label, now_ms=ts)

    existing_res = await db.execute(
        select(LiveRawFill.symbol, LiveRawFill.exchange_trade_id).where(
            LiveRawFill.account_id == account.id
        )
    )
    existing_keys: set[tuple[str, int]] = {(r[0], int(r[1])) for r in existing_res.all()}

    inserted = 0
    skipped = 0
    symbols_seen: set[str] = set()

    with path.open("r", encoding="utf-8-sig", newline="") as fh:
        reader = csv.DictReader(fh)
        for row_idx, row in enumerate(reader):
            sym = _pick_csv_col(row, ("symbol", "合约", "交易对")).upper()
            side_raw = _pick_csv_col(row, ("side", "方向")).upper()
            time_raw = _pick_csv_col(row, ("date(utc)", "time", "时间", "日期(utc)"))
            if not sym or not side_raw or not time_raw:
                skipped += 1
                continue

            if side_raw in ("买入", "BUY"):
                side = "BUY"
            elif side_raw in ("卖出", "SELL"):
                side = "SELL"
            else:
                skipped += 1
                continue

            pos_raw = _pick_csv_col(row, ("position side", "positionside", "持仓方向")).upper()
            if pos_raw in ("LONG", "做多", "多"):
                pos_side = "LONG"
            elif pos_raw in ("SHORT", "做空", "空"):
                pos_side = "SHORT"
            else:
                pos_side = "BOTH"

            evt_ms = _parse_csv_time_ms(time_raw)
            try:
                price = parse_exact_decimal(_pick_csv_col(row, ("price", "价格", "成交均价")) or "0")
                qty = parse_exact_decimal(_pick_csv_col(row, ("quantity", "qty", "数量", "成交数量")) or "0")
                rpnl = parse_exact_decimal(
                    _pick_csv_col(row, ("realized profit", "realizedpnl", "已实现盈亏")) or "0"
                )
                fee = parse_exact_decimal(_pick_csv_col(row, ("fee", "commission", "手续费")) or "0")
            except (ValueError, InvalidOperation):
                skipped += 1
                continue

            fee_asset = (_pick_csv_col(row, ("fee coin", "commissionasset", "手续费结算币种")) or "USDT").upper()
            fee_usdt = fee if fee_asset == "USDT" else (Decimal("0") if fee == 0 else None)

            tid_raw = _pick_csv_col(row, ("trade id", "tradeid", "id", "成交id"))
            if tid_raw and tid_raw.isdigit():
                tid = int(tid_raw)
            else:
                # 确定性负数 ID，保障同一 CSV 重复导入幂等且不与正数 API tradeId 冲突
                sig = f"{sym}|{evt_ms}|{side}|{pos_side}|{price}|{qty}|{rpnl}|{fee}|{row_idx}"
                digest = hashlib.sha256(sig.encode("utf-8")).digest()
                tid = -(int.from_bytes(digest[:7], "big") or 1)

            if (sym, tid) in existing_keys:
                skipped += 1
                continue

            db.add(
                LiveRawFill(
                    account_id=account.id,
                    symbol=sym,
                    exchange_trade_id=tid,
                    exchange_order_id=None,
                    position_side=pos_side,
                    side=side,
                    price=price,
                    qty=qty,
                    quote_qty=quantize_decimal(price * qty, 12),
                    realized_pnl=rpnl,
                    commission=fee,
                    commission_asset=fee_asset,
                    commission_usdt=fee_usdt,
                    maker=None,
                    event_time_ms=evt_ms,
                    source="csv",
                    raw_json=json.dumps(row, ensure_ascii=False, separators=(",", ":")),
                )
            )
            existing_keys.add((sym, tid))
            symbols_seen.add(sym)
            inserted += 1

    await db.flush()
    replay, _ = await rebuild_cycles_for_account(db, account, compute_mfe=False, now_ms=ts)
    await db.commit()
    return {
        "account_id": account.id,
        "inserted_fills": inserted,
        "skipped_rows": skipped,
        "symbols": sorted(symbols_seen),
        "cycles_upserted": len(replay.cycles),
    }


def make_default_binance_client() -> BinanceReadOnlyClient:
    return BinanceReadOnlyClient(
        api_key=settings.BINANCE_READONLY_API_KEY,
        api_secret=settings.BINANCE_READONLY_API_SECRET,
        proxy_url=settings.BINANCE_PROXY_URL,
    )


def redact_sync_error(exc: Exception) -> str:
    secrets = tuple(
        s
        for s in (
            settings.BINANCE_READONLY_API_KEY,
            settings.BINANCE_READONLY_API_SECRET,
            settings.BINANCE_PROXY_URL or "",
            settings.LIVE_FEISHU_WEBHOOK_URL or "",
        )
        if s
    )
    return redact_sensitive_text(str(exc), secrets)
