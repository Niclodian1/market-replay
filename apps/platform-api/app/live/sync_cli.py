"""Windows / macOS / Linux 跨平台实盘复盘命令行入口。

示例：
    python -m app.live.sync_cli --init-db
    python -m app.live.sync_cli --sync --days 90 --mode incremental
    python -m app.live.sync_cli --import-csv ./binance_trades.csv
    python -m app.live.sync_cli --send-feishu --days 1
    python -m app.live.sync_cli --export-md --days 7 --out review.md
"""
from __future__ import annotations

import argparse
import asyncio
import json
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from sqlalchemy import or_, select

from app.core.config import settings
from app.db.session import AsyncSessionLocal, engine
from app.live.models import LiveBase, LiveCycle, LiveCycleAnnotation, LiveCycleLeg
from app.live.notifier import FeishuReviewNotifier, export_review_markdown
from app.live.sync import (
    get_or_create_account,
    import_binance_csv,
    make_default_binance_client,
    sync_binance_account,
)


async def init_live_tables() -> None:
    """显式创建独立的 LiveBase 7 张表（绝不触碰研究库 Base.metadata）。"""
    async with engine.begin() as conn:
        await conn.run_sync(LiveBase.metadata.create_all)


def _date_window_ms(date_str: str, tz_name: str) -> tuple[int, int]:
    tz = ZoneInfo(tz_name)
    start_dt = datetime.strptime(date_str, "%Y-%m-%d").replace(tzinfo=tz)
    end_dt = start_dt + timedelta(days=1) - timedelta(milliseconds=1)
    return int(start_dt.astimezone(timezone.utc).timestamp() * 1000), int(
        end_dt.astimezone(timezone.utc).timestamp() * 1000
    )


async def _load_cycles_for_cli(
    *,
    date_str: str | None,
    days: int,
) -> tuple[list[LiveCycle], dict[str, list[LiveCycleLeg]], dict[str, LiveCycleAnnotation], str]:
    tz_name = settings.LIVE_RISK_DAY_TIMEZONE
    async with AsyncSessionLocal() as db:
        account = await get_or_create_account(db)
        stmt = select(LiveCycle).where(LiveCycle.account_id == account.id)
        if date_str:
            start_ms, end_ms = _date_window_ms(date_str, tz_name)
            stmt = stmt.where(
                or_(
                    LiveCycle.opened_at_ms.between(start_ms, end_ms),
                    LiveCycle.closed_at_ms.between(start_ms, end_ms),
                )
            )
            title = f"{date_str} 实盘交易复盘"
        elif days > 0:
            cutoff = int(time.time() * 1000) - days * 86_400_000
            stmt = stmt.where(
                or_(
                    LiveCycle.opened_at_ms >= cutoff,
                    LiveCycle.closed_at_ms >= cutoff,
                    LiveCycle.lifecycle == "OPEN",
                )
            )
            title = f"近 {days} 天实盘交易复盘"
        else:
            title = "全量实盘交易复盘"

        cycles = list((await db.execute(stmt.order_by(LiveCycle.opened_at_ms.asc()))).scalars().all())
        keys = [c.cycle_key for c in cycles]
        legs_by_cycle: dict[str, list[LiveCycleLeg]] = {}
        anns_by_key: dict[str, LiveCycleAnnotation] = {}
        if keys:
            legs_res = await db.execute(
                select(LiveCycleLeg)
                .where(LiveCycleLeg.cycle_key.in_(keys))
                .order_by(LiveCycleLeg.event_time_ms.asc(), LiveCycleLeg.leg_seq.asc())
            )
            for lg in legs_res.scalars().all():
                legs_by_cycle.setdefault(lg.cycle_key, []).append(lg)
            ann_res = await db.execute(
                select(LiveCycleAnnotation).where(LiveCycleAnnotation.cycle_key.in_(keys))
            )
            for ann in ann_res.scalars().all():
                anns_by_key[ann.cycle_key] = ann
        return cycles, legs_by_cycle, anns_by_key, title


async def _run(args: argparse.Namespace) -> int:
    if args.init_db:
        await init_live_tables()
        print("LiveBase 7 tables ensured.")

    if args.import_csv:
        async with AsyncSessionLocal() as db:
            res = await import_binance_csv(db, args.import_csv)
            print(json.dumps(res, ensure_ascii=False, indent=2))

    if args.sync:
        client = make_default_binance_client()
        try:
            async with AsyncSessionLocal() as db:
                res = await sync_binance_account(
                    db,
                    client=client,
                    days=args.days,
                    mode=args.mode,
                    compute_mfe=not args.no_mfe,
                )
                print(json.dumps(res, ensure_ascii=False, indent=2))
        finally:
            await client.close()

    if args.export_md:
        cycles, legs_by_cycle, anns_by_key, title = await _load_cycles_for_cli(
            date_str=args.date,
            days=args.days,
        )
        md = export_review_markdown(
            cycles,
            legs_by_cycle,
            anns_by_key,
            title=title,
            timezone_name=settings.LIVE_RISK_DAY_TIMEZONE,
            include_ai_prompt=not args.no_ai_prompt,
        )
        if args.out:
            Path(args.out).write_text(md, encoding="utf-8")
            print(f"Exported {len(cycles)} cycles -> {args.out}")
        else:
            print(md)

    if args.send_feishu:
        if not settings.LIVE_FEISHU_WEBHOOK_URL:
            print("Error: LIVE_FEISHU_WEBHOOK_URL is not configured", file=sys.stderr)
            return 2
        feishu_days = args.feishu_days if args.feishu_days is not None else 1
        cycles, _legs, anns_by_key, title = await _load_cycles_for_cli(
            date_str=args.date,
            days=feishu_days,
        )
        notifier = FeishuReviewNotifier(settings.LIVE_FEISHU_WEBHOOK_URL)
        result = await notifier.send_review_digest(
            cycles,
            anns_by_key,
            title=title,
            timezone_name=settings.LIVE_RISK_DAY_TIMEZONE,
            privacy_mode=args.privacy or settings.LIVE_NOTIFY_PRIVACY_MODE,
        )
        print(json.dumps(result, ensure_ascii=False, indent=2))

    await engine.dispose()
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Market Replay Module 1 Live Sync & Review CLI")
    parser.add_argument("--init-db", action="store_true", help="Create LiveBase 7 tables explicitly")
    parser.add_argument("--sync", action="store_true", help="Sync Binance read-only history")
    parser.add_argument("--days", type=int, default=90, help="Lookback days for sync/export (default: 90)")
    parser.add_argument(
        "--mode",
        choices=("incremental", "full_backfill"),
        default="incremental",
        help="Sync mode (default: incremental)",
    )
    parser.add_argument("--no-mfe", action="store_true", help="Skip 1m mark kline MFE/MAE calculation")
    parser.add_argument("--import-csv", default=None, help="Import Binance futures trade history CSV")
    parser.add_argument("--send-feishu", action="store_true", help="Send Feishu review digest card")
    parser.add_argument("--feishu-days", type=int, default=None, help="Days window for Feishu digest (default: 1)")
    parser.add_argument("--date", default=None, help="Specific review date YYYY-MM-DD in LIVE_RISK_DAY_TIMEZONE")
    parser.add_argument("--privacy", choices=("detailed", "minimal"), default=None, help="Feishu privacy mode")
    parser.add_argument("--export-md", action="store_true", help="Export chronological review Markdown")
    parser.add_argument("--no-ai-prompt", action="store_true", help="Omit AI review prompt from Markdown")
    parser.add_argument("--out", default=None, help="Output file path for --export-md")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if not (args.init_db or args.sync or args.import_csv or args.send_feishu or args.export_md):
        parser.print_help()
        return 1
    return asyncio.run(_run(args))


if __name__ == "__main__":
    sys.exit(main())
