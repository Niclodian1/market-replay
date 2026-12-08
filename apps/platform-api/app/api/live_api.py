"""模块一实盘复盘 API（/api/live/*，共 7 个轻量接口）。"""
from __future__ import annotations

import json
import math
import time
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Any, Literal, Optional
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Body, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.exc import OperationalError, ProgrammingError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.db.session import get_db
from app.live.binance_client import BinanceReadOnlyClient, BinanceReadOnlyError
from app.live.db_types import decimal_to_str, parse_exact_decimal
from app.live.models import LiveAccount, LiveCycle, LiveCycleAnnotation, LiveCycleLeg
from app.live.notifier import (
    FeishuDeliveryError,
    FeishuReviewNotifier,
    compute_r_multiple,
    export_review_markdown,
    summarize_cycles_metrics,
)
from app.live.sync import (
    make_default_binance_client,
    redact_sync_error,
    sync_binance_account,
)

router = APIRouter()

_MISSING_TABLE_MSG = "实盘复盘数据表尚未初始化，请先执行 alembic upgrade head 或 python -m app.live.sync_cli --init-db"


# ── 请求 Schema ─────────────────────────────────────────────────────────────


class LiveSyncRequest(BaseModel):
    days: int = Field(default=90, ge=1, le=90)
    mode: Literal["incremental", "full_backfill"] = "incremental"
    compute_mfe: bool = True


class LiveAnnotationUpdate(BaseModel):
    quality_quadrant: Optional[Literal["good_win", "good_loss", "bad_win", "bad_loss"]] = None
    tags: Optional[list[str]] = None
    planned_risk_usdt: Optional[str | Decimal | int | float] = None
    user_note: Optional[str] = None
    is_mistake_flagged: Optional[bool] = None


class LiveExportMarkdownRequest(BaseModel):
    date: Optional[str] = None
    days: Optional[int] = Field(default=None, ge=0, le=3650)
    cycle_keys: Optional[list[str]] = None
    include_ai_prompt: bool = True


class LiveFeishuDigestRequest(BaseModel):
    date: Optional[str] = None
    days: int = Field(default=1, ge=0, le=3650)
    privacy_mode: Optional[Literal["detailed", "minimal"]] = None


# ── 可注入依赖（便于单测 mock）───────────────────────────────────────────────


def get_binance_client() -> BinanceReadOnlyClient:
    return make_default_binance_client()


def get_feishu_notifier() -> FeishuReviewNotifier:
    return FeishuReviewNotifier(settings.LIVE_FEISHU_WEBHOOK_URL or "")


# ── 内部工具 ────────────────────────────────────────────────────────────────


def _is_missing_table_error(exc: Exception) -> bool:
    if not isinstance(exc, (OperationalError, ProgrammingError)):
        return False
    msg = str(exc).lower()
    return (
        "no such table" in msg
        or "does not exist" in msg
        or "undefinedtable" in msg
        or "relation \"live_" in msg
    )


def _date_window_ms(date_str: str, tz_name: str) -> tuple[int, int]:
    try:
        tz = ZoneInfo(tz_name)
        start_dt = datetime.strptime(date_str.strip(), "%Y-%m-%d").replace(tzinfo=tz)
    except ValueError:
        raise HTTPException(status_code=422, detail="date 必须为 YYYY-MM-DD 格式") from None
    end_dt = start_dt + timedelta(days=1) - timedelta(milliseconds=1)
    return int(start_dt.astimezone(timezone.utc).timestamp() * 1000), int(
        end_dt.astimezone(timezone.utc).timestamp() * 1000
    )


def _parse_json_list(raw: str | None) -> list[str]:
    if not raw:
        return []
    try:
        val = json.loads(raw)
        return [str(x) for x in val] if isinstance(val, list) else []
    except Exception:
        return []


def _serialize_annotation(
    ann: LiveCycleAnnotation,
    cycle_net_pnl: Decimal | None,
) -> dict[str, Any]:
    r_mult = (
        compute_r_multiple(cycle_net_pnl, ann.planned_risk_usdt)
        if cycle_net_pnl is not None
        else None
    )
    return {
        "cycle_key": ann.cycle_key,
        "quality_quadrant": ann.quality_quadrant,
        "tags": _parse_json_list(ann.tags_json),
        "planned_risk_usdt": decimal_to_str(ann.planned_risk_usdt),
        "r_multiple": r_mult,
        "user_note": ann.user_note,
        "is_mistake_flagged": bool(ann.is_mistake_flagged),
        "annotated_at_ms": ann.annotated_at_ms,
    }


def _serialize_leg(leg: LiveCycleLeg) -> dict[str, Any]:
    return {
        "id": leg.id,
        "leg_role": leg.leg_role,
        "side": leg.side,
        "qty": decimal_to_str(leg.qty),
        "price": decimal_to_str(leg.price),
        "realized_pnl_usdt": decimal_to_str(leg.realized_pnl_usdt),
        "allocated_fee_native": decimal_to_str(leg.allocated_fee_native),
        "fee_asset": leg.fee_asset,
        "allocated_fee_usdt": decimal_to_str(leg.allocated_fee_usdt),
        "fee_conversion_gap": bool(leg.fee_conversion_gap),
        "event_time_ms": leg.event_time_ms,
    }


def _serialize_cycle(
    cycle: LiveCycle,
    legs: list[LiveCycleLeg],
    ann: LiveCycleAnnotation | None,
) -> dict[str, Any]:
    return {
        "cycle_key": cycle.cycle_key,
        "symbol": cycle.symbol,
        "position_side": cycle.position_side,
        "direction": cycle.direction,
        "lifecycle": cycle.lifecycle,
        "origin_type": cycle.origin_type,
        "opened_at_ms": cycle.opened_at_ms,
        "closed_at_ms": cycle.closed_at_ms,
        "duration_sec": cycle.duration_sec,
        "open_gap_from_prev_account_close_sec": cycle.open_gap_from_prev_account_close_sec,
        "open_gap_from_prev_symbol_close_sec": cycle.open_gap_from_prev_symbol_close_sec,
        "entry_avg_price": decimal_to_str(cycle.entry_avg_price),
        "exit_avg_price": decimal_to_str(cycle.exit_avg_price),
        "peak_qty": decimal_to_str(cycle.peak_qty),
        "remaining_qty": decimal_to_str(cycle.remaining_qty),
        "peak_notional_usdt": decimal_to_str(cycle.peak_notional_usdt),
        "leverage_snapshot": cycle.leverage_snapshot,
        "realized_gross_pnl_usdt": decimal_to_str(cycle.realized_gross_pnl_usdt),
        "confirmed_fees_usdt": decimal_to_str(cycle.confirmed_fees_usdt),
        "signed_funding_usdt": decimal_to_str(cycle.signed_funding_usdt),
        "net_pnl_usdt": decimal_to_str(cycle.net_pnl_usdt),
        "mfe_usdt": decimal_to_str(cycle.mfe_usdt),
        "mae_usdt": decimal_to_str(cycle.mae_usdt),
        "mfe_source": cycle.mfe_source,
        "quality_flags": _parse_json_list(cycle.quality_flags_json),
        "legs": [_serialize_leg(lg) for lg in legs],
        "annotation": _serialize_annotation(ann, cycle.net_pnl_usdt) if ann is not None else None,
    }


async def _find_account(db: AsyncSession) -> LiveAccount | None:
    label = settings.LIVE_ACCOUNT_LABEL.strip() or "binance-main"
    res = await db.execute(select(LiveAccount).where(LiveAccount.account_label == label))
    return res.scalar_one_or_none()


async def _query_cycles_bundle(
    db: AsyncSession,
    *,
    account: LiveAccount | None,
    days: int | None = 30,
    date_str: str | None = None,
    symbol: str | None = None,
    cycle_keys: list[str] | None = None,
    only_mistakes: bool = False,
    sort: Literal["asc", "desc"] = "asc",
) -> tuple[list[LiveCycle], dict[str, list[LiveCycleLeg]], dict[str, LiveCycleAnnotation]]:
    # 先校验 date_str 格式，即便空库（account is None）也返回 422
    date_window: tuple[int, int] | None = None
    if cycle_keys is None and date_str and date_str.strip():
        date_window = _date_window_ms(date_str, settings.LIVE_RISK_DAY_TIMEZONE)

    if account is None:
        return [], {}, {}

    if cycle_keys is not None and len(cycle_keys) == 0:
        return [], {}, {}

    stmt = select(LiveCycle).where(LiveCycle.account_id == account.id)
    if cycle_keys is not None:
        stmt = stmt.where(LiveCycle.cycle_key.in_(cycle_keys))
    else:
        if symbol and symbol.strip():
            stmt = stmt.where(LiveCycle.symbol == symbol.strip().upper())
        if date_window is not None:
            start_ms, end_ms = date_window
            stmt = stmt.where(
                or_(
                    LiveCycle.opened_at_ms.between(start_ms, end_ms),
                    LiveCycle.closed_at_ms.between(start_ms, end_ms),
                )
            )
        elif days is not None and days > 0:
            cutoff_ms = int(time.time() * 1000) - days * 86_400_000
            stmt = stmt.where(
                or_(
                    LiveCycle.opened_at_ms >= cutoff_ms,
                    LiveCycle.closed_at_ms >= cutoff_ms,
                    LiveCycle.lifecycle == "OPEN",
                )
            )

    if sort == "desc":
        stmt = stmt.order_by(LiveCycle.opened_at_ms.desc(), LiveCycle.id.desc())
    else:
        stmt = stmt.order_by(LiveCycle.opened_at_ms.asc(), LiveCycle.id.asc())

    cycles = list((await db.execute(stmt)).scalars().all())
    if not cycles:
        return [], {}, {}

    keys = [c.cycle_key for c in cycles]
    ann_res = await db.execute(
        select(LiveCycleAnnotation).where(LiveCycleAnnotation.cycle_key.in_(keys))
    )
    anns_by_key: dict[str, LiveCycleAnnotation] = {a.cycle_key: a for a in ann_res.scalars().all()}

    if only_mistakes:
        cycles = [
            c
            for c in cycles
            if c.cycle_key in anns_by_key and bool(anns_by_key[c.cycle_key].is_mistake_flagged)
        ]
        keys = [c.cycle_key for c in cycles]

    legs_by_cycle: dict[str, list[LiveCycleLeg]] = {}
    if keys:
        legs_res = await db.execute(
            select(LiveCycleLeg)
            .where(LiveCycleLeg.cycle_key.in_(keys))
            .order_by(LiveCycleLeg.event_time_ms.asc(), LiveCycleLeg.leg_seq.asc(), LiveCycleLeg.id.asc())
        )
        for lg in legs_res.scalars().all():
            legs_by_cycle.setdefault(lg.cycle_key, []).append(lg)

    return cycles, legs_by_cycle, anns_by_key


# ── 1) GET /api/live/config-status ──────────────────────────────────────────


@router.get("/config-status")
async def get_live_config_status(db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    binance_ok = bool(settings.BINANCE_READONLY_API_KEY.strip() and settings.BINANCE_READONLY_API_SECRET.strip())
    feishu_ok = bool((settings.LIVE_FEISHU_WEBHOOK_URL or "").strip())
    proxy_ok = bool((settings.BINANCE_PROXY_URL or "").strip())

    position_mode = "unknown"
    last_sync_at_ms: int | None = None
    sync_health = "never_synced"

    try:
        account = await _find_account(db)
        if account is not None:
            position_mode = account.position_mode
            last_sync_at_ms = account.last_sync_at_ms
            sync_health = account.sync_health
    except Exception as exc:
        if not _is_missing_table_error(exc):
            raise

    return {
        "binance_configured": binance_ok,
        "feishu_configured": feishu_ok,
        "account_label": settings.LIVE_ACCOUNT_LABEL,
        "position_mode": position_mode,
        "proxy_configured": proxy_ok,
        "risk_day_timezone": settings.LIVE_RISK_DAY_TIMEZONE,
        "last_sync_at_ms": last_sync_at_ms,
        "sync_health": sync_health,
    }


# ── 2) POST /api/live/sync ──────────────────────────────────────────────────


@router.post("/sync")
async def trigger_live_sync(
    payload: LiveSyncRequest = Body(default_factory=LiveSyncRequest),
    db: AsyncSession = Depends(get_db),
    client: BinanceReadOnlyClient = Depends(get_binance_client),
) -> dict[str, Any]:
    if not client._api_key or not client._api_secret:
        raise HTTPException(
            status_code=400,
            detail="未配置 BINANCE_READONLY_API_KEY / BINANCE_READONLY_API_SECRET，请先在 .env 中填入只读 API 密钥",
        )
    try:
        try:
            return await sync_binance_account(
                db,
                client=client,
                days=payload.days,
                mode=payload.mode,
                compute_mfe=payload.compute_mfe,
            )
        finally:
            await client.close()
    except BinanceReadOnlyError as exc:
        await db.rollback()
        raise HTTPException(status_code=502, detail=str(exc)) from None
    except Exception as exc:
        await db.rollback()
        if _is_missing_table_error(exc):
            raise HTTPException(status_code=503, detail=_MISSING_TABLE_MSG) from None
        raise HTTPException(status_code=500, detail=f"同步失败: {redact_sync_error(exc)}") from None


# ── 3) GET /api/live/summary ────────────────────────────────────────────────


@router.get("/summary")
async def get_live_summary(
    days: Optional[int] = Query(default=30, ge=0, le=3650),
    symbol: Optional[str] = Query(default=None),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    norm_symbol = symbol.strip().upper() if symbol and symbol.strip() else None
    try:
        account = await _find_account(db)
        cycles, _legs, anns_by_key = await _query_cycles_bundle(
            db,
            account=account,
            days=days,
            symbol=norm_symbol,
            sort="asc",
        )
    except Exception as exc:
        if _is_missing_table_error(exc):
            raise HTTPException(status_code=503, detail=_MISSING_TABLE_MSG) from None
        raise

    m = summarize_cycles_metrics(cycles, anns_by_key)
    unalloc = (
        account.last_unallocated_funding_usdt
        if account is not None and account.last_unallocated_funding_usdt is not None
        else Decimal("0")
    )
    recon_diff = account.last_reconciliation_diff_usdt if account is not None else None
    last_sync = account.last_sync_at_ms if account is not None else None

    return {
        "days": days,
        "symbol": norm_symbol,
        "total_cycles": m["total_cycles"],
        "open_cycles": m["open_cycles"],
        "closed_cycles": m["closed_cycles"],
        "wins": m["wins"],
        "losses": m["losses"],
        "win_rate": m["win_rate"],
        "net_pnl_usdt": decimal_to_str(m["net_pnl_usdt"]),
        "gross_realized_pnl_usdt": decimal_to_str(m["gross_realized_pnl_usdt"]),
        "total_fees_usdt": decimal_to_str(m["total_fees_usdt"]),
        "total_funding_usdt": decimal_to_str(m["total_funding_usdt"]),
        "fee_drag_pct": m["fee_drag_pct"],
        "max_win_usdt": decimal_to_str(m["max_win_usdt"]),
        "max_loss_usdt": decimal_to_str(m["max_loss_usdt"]),
        "avg_win_usdt": decimal_to_str(m["avg_win_usdt"]),
        "avg_loss_usdt": decimal_to_str(m["avg_loss_usdt"]),
        "profit_factor": m["profit_factor"],
        "short_gap_cycles": m["short_gap_cycles"],
        "unreviewed_cycles": m["unreviewed_cycles"],
        "mistake_cycles": m["mistake_cycles"],
        "unallocated_funding_usdt": decimal_to_str(unalloc),
        "reconciliation_diff_usdt": decimal_to_str(recon_diff),
        "last_sync_at_ms": last_sync,
    }


# ── 4) GET /api/live/cycles ─────────────────────────────────────────────────


@router.get("/cycles")
async def list_live_cycles(
    days: Optional[int] = Query(default=30, ge=0, le=3650),
    symbol: Optional[str] = Query(default=None),
    only_mistakes: bool = Query(default=False),
    sort: Literal["asc", "desc"] = Query(default="asc"),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    norm_symbol = symbol.strip().upper() if symbol and symbol.strip() else None
    try:
        account = await _find_account(db)
        cycles, legs_by_cycle, anns_by_key = await _query_cycles_bundle(
            db,
            account=account,
            days=days,
            symbol=norm_symbol,
            only_mistakes=only_mistakes,
            sort=sort,
        )
    except Exception as exc:
        if _is_missing_table_error(exc):
            raise HTTPException(status_code=503, detail=_MISSING_TABLE_MSG) from None
        raise

    items = [
        _serialize_cycle(c, legs_by_cycle.get(c.cycle_key, []), anns_by_key.get(c.cycle_key))
        for c in cycles
    ]
    return {"total": len(items), "items": items}


# ── 5) PATCH /api/live/cycles/{cycle_key:path}/annotation ───────────────────


@router.patch("/cycles/{cycle_key:path}/annotation")
async def update_cycle_annotation(
    cycle_key: str,
    payload: LiveAnnotationUpdate,
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    try:
        cyc_res = await db.execute(select(LiveCycle).where(LiveCycle.cycle_key == cycle_key))
        cycle = cyc_res.scalar_one_or_none()
    except Exception as exc:
        if _is_missing_table_error(exc):
            raise HTTPException(status_code=503, detail=_MISSING_TABLE_MSG) from None
        raise

    if cycle is None:
        raise HTTPException(status_code=404, detail=f"未找到交易周期: {cycle_key}")

    ann_res = await db.execute(
        select(LiveCycleAnnotation).where(LiveCycleAnnotation.cycle_key == cycle_key)
    )
    ann = ann_res.scalar_one_or_none()
    now_ms = int(time.time() * 1000)

    if ann is None:
        ann = LiveCycleAnnotation(
            cycle_key=cycle_key,
            quality_quadrant=None,
            tags_json="[]",
            planned_risk_usdt=None,
            user_note="",
            is_mistake_flagged=False,
            annotated_at_ms=now_ms,
        )
        db.add(ann)

    provided = payload.model_fields_set
    if "quality_quadrant" in provided:
        ann.quality_quadrant = payload.quality_quadrant
    if "tags" in provided:
        cleaned_tags: list[str] = []
        seen: set[str] = set()
        for raw_tag in payload.tags or []:
            t = str(raw_tag).strip()
            if t and t not in seen:
                seen.add(t)
                cleaned_tags.append(t)
        ann.tags_json = json.dumps(cleaned_tags, ensure_ascii=False)
    if "planned_risk_usdt" in provided:
        if payload.planned_risk_usdt is None or (
            isinstance(payload.planned_risk_usdt, str) and not payload.planned_risk_usdt.strip()
        ):
            ann.planned_risk_usdt = None
        else:
            raw_risk = payload.planned_risk_usdt
            if isinstance(raw_risk, float):
                if not math.isfinite(raw_risk):
                    raise HTTPException(status_code=422, detail="planned_risk_usdt 必须为有限数字")
                raw_risk = str(raw_risk)
            try:
                risk_val = parse_exact_decimal(raw_risk)
            except (TypeError, ValueError) as exc:
                raise HTTPException(status_code=422, detail=f"planned_risk_usdt 无效: {exc}") from None
            if risk_val <= 0:
                raise HTTPException(status_code=422, detail="planned_risk_usdt 必须大于 0")
            ann.planned_risk_usdt = risk_val
    if "user_note" in provided:
        ann.user_note = (payload.user_note or "").strip()
    if "is_mistake_flagged" in provided and payload.is_mistake_flagged is not None:
        ann.is_mistake_flagged = bool(payload.is_mistake_flagged)

    ann.annotated_at_ms = now_ms
    await db.commit()
    return _serialize_annotation(ann, cycle.net_pnl_usdt)


# ── 6) POST /api/live/review/export-markdown ────────────────────────────────


@router.post("/review/export-markdown")
async def export_live_review_markdown(
    payload: LiveExportMarkdownRequest = Body(default_factory=LiveExportMarkdownRequest),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    try:
        account = await _find_account(db)
        days = payload.days if payload.days is not None else 30
        cycles, legs_by_cycle, anns_by_key = await _query_cycles_bundle(
            db,
            account=account,
            days=days,
            date_str=payload.date,
            cycle_keys=payload.cycle_keys,
            sort="asc",
        )
    except HTTPException:
        raise
    except Exception as exc:
        if _is_missing_table_error(exc):
            raise HTTPException(status_code=503, detail=_MISSING_TABLE_MSG) from None
        raise

    if payload.cycle_keys is not None:
        title = f"选中交易复盘（共 {len(cycles)} 笔）"
    elif payload.date:
        title = f"{payload.date} 实盘交易复盘"
    elif days == 0 or days >= 3650:
        title = "全量实盘交易复盘"
    else:
        title = f"近 {days} 天实盘交易复盘"

    md = export_review_markdown(
        cycles,
        legs_by_cycle,
        anns_by_key,
        title=title,
        timezone_name=settings.LIVE_RISK_DAY_TIMEZONE,
        include_ai_prompt=payload.include_ai_prompt,
    )
    return {
        "title": title,
        "cycle_count": len(cycles),
        "markdown": md,
    }


# ── 7) POST /api/live/feishu/send-digest ────────────────────────────────────


@router.post("/feishu/send-digest")
async def send_live_feishu_digest(
    payload: LiveFeishuDigestRequest = Body(default_factory=LiveFeishuDigestRequest),
    db: AsyncSession = Depends(get_db),
    notifier: FeishuReviewNotifier = Depends(get_feishu_notifier),
) -> dict[str, Any]:
    if not notifier._webhook_url:
        raise HTTPException(
            status_code=400,
            detail="未配置 LIVE_FEISHU_WEBHOOK_URL，请先在 .env 中填入飞书私密群自定义机器人 Webhook",
        )

    try:
        account = await _find_account(db)
        cycles, _legs, anns_by_key = await _query_cycles_bundle(
            db,
            account=account,
            days=payload.days,
            date_str=payload.date,
            sort="asc",
        )
    except HTTPException:
        raise
    except Exception as exc:
        if _is_missing_table_error(exc):
            raise HTTPException(status_code=503, detail=_MISSING_TABLE_MSG) from None
        raise

    if payload.date:
        title = f"{payload.date} 实盘复盘摘要"
    elif payload.days == 0 or payload.days >= 3650:
        title = "全量实盘复盘摘要"
    elif payload.days == 1:
        title = "今日实盘复盘摘要"
    else:
        title = f"近 {payload.days} 天实盘复盘摘要"

    privacy_mode = payload.privacy_mode or settings.LIVE_NOTIFY_PRIVACY_MODE
    try:
        result = await notifier.send_review_digest(
            cycles,
            anns_by_key,
            title=title,
            timezone_name=settings.LIVE_RISK_DAY_TIMEZONE,
            privacy_mode=privacy_mode,
        )
    except FeishuDeliveryError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from None

    return result
