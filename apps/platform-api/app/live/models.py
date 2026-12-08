"""模块一实盘复盘独立表模型（完全隔离的 LiveBase，绝不混入 app.models）。

严格定义 7 张核心表：
1. live_accounts
2. live_sync_watermarks
3. live_raw_fills
4. live_raw_income
5. live_cycles
6. live_cycle_legs
7. live_cycle_annotations
"""
from __future__ import annotations

from decimal import Decimal
from typing import Optional

from sqlalchemy import (
    BigInteger,
    Boolean,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from app.live.db_types import ExactDecimal


class LiveBase(DeclarativeBase):
    """实盘复盘子系统独立元数据基类（不注册到研究库 Base.metadata）。"""


# PostgreSQL 使用 BIGINT，SQLite 单测使用 INTEGER 以支持自增主键
PK = BigInteger().with_variant(Integer, "sqlite")
FK = BigInteger().with_variant(Integer, "sqlite")


class LiveAccount(LiveBase):
    """1) 实盘只读账户元数据与同步健康状态。"""

    __tablename__ = "live_accounts"

    id: Mapped[int] = mapped_column(PK, primary_key=True, autoincrement=True)
    account_label: Mapped[str] = mapped_column(String(64), nullable=False, unique=True, index=True)
    venue: Mapped[str] = mapped_column(String(32), nullable=False, default="binance_usdm")
    # "hedge" | "one_way" | "unknown"
    position_mode: Mapped[str] = mapped_column(String(16), nullable=False, default="unknown")
    last_sync_at_ms: Mapped[Optional[int]] = mapped_column(BigInteger, nullable=True)
    # "never_synced" | "ok" | "degraded" | "error"
    sync_health: Mapped[str] = mapped_column(String(32), nullable=False, default="never_synced")
    last_error: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    last_balance_usdt: Mapped[Optional[Decimal]] = mapped_column(ExactDecimal(), nullable=True)
    last_equity_usdt: Mapped[Optional[Decimal]] = mapped_column(ExactDecimal(), nullable=True)
    last_reconciliation_diff_usdt: Mapped[Optional[Decimal]] = mapped_column(ExactDecimal(), nullable=True)
    last_unallocated_funding_usdt: Mapped[Optional[Decimal]] = mapped_column(ExactDecimal(), nullable=True)
    created_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)
    updated_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)


class LiveSyncWatermark(LiveBase):
    """2) 分流同步水位表，保障断点续拉绝不漏单。"""

    __tablename__ = "live_sync_watermarks"
    __table_args__ = (
        UniqueConstraint("account_id", "stream", "symbol_or_scope", name="uq_live_watermark_scope"),
    )

    id: Mapped[int] = mapped_column(PK, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(
        FK, ForeignKey("live_accounts.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # "user_trades" | "income" | "mark_klines"
    stream: Mapped[str] = mapped_column(String(32), nullable=False)
    symbol_or_scope: Mapped[str] = mapped_column(String(64), nullable=False)
    last_trade_id: Mapped[Optional[int]] = mapped_column(BigInteger, nullable=True)
    last_event_time_ms: Mapped[Optional[int]] = mapped_column(BigInteger, nullable=True)
    backfill_floor_ms: Mapped[Optional[int]] = mapped_column(BigInteger, nullable=True)
    updated_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)


class LiveRawFill(LiveBase):
    """3) 币安原始成交追加表（按 account_id + symbol + exchange_trade_id 幂等去重）。"""

    __tablename__ = "live_raw_fills"
    __table_args__ = (
        UniqueConstraint("account_id", "symbol", "exchange_trade_id", name="uq_live_raw_fill_trade"),
        Index("ix_live_raw_fills_acct_sym_time", "account_id", "symbol", "event_time_ms"),
    )

    id: Mapped[int] = mapped_column(PK, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(
        FK, ForeignKey("live_accounts.id", ondelete="CASCADE"), nullable=False, index=True
    )
    symbol: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    exchange_trade_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    exchange_order_id: Mapped[Optional[int]] = mapped_column(BigInteger, nullable=True)
    # "LONG" | "SHORT" | "BOTH"
    position_side: Mapped[str] = mapped_column(String(16), nullable=False)
    # "BUY" | "SELL"
    side: Mapped[str] = mapped_column(String(8), nullable=False)
    price: Mapped[Decimal] = mapped_column(ExactDecimal(), nullable=False)
    qty: Mapped[Decimal] = mapped_column(ExactDecimal(), nullable=False)
    quote_qty: Mapped[Optional[Decimal]] = mapped_column(ExactDecimal(), nullable=True)
    realized_pnl: Mapped[Decimal] = mapped_column(ExactDecimal(), nullable=False)
    commission: Mapped[Decimal] = mapped_column(ExactDecimal(), nullable=False)
    commission_asset: Mapped[str] = mapped_column(String(16), nullable=False)
    commission_usdt: Mapped[Optional[Decimal]] = mapped_column(ExactDecimal(), nullable=True)
    maker: Mapped[Optional[bool]] = mapped_column(Boolean, nullable=True)
    event_time_ms: Mapped[int] = mapped_column(BigInteger, nullable=False, index=True)
    # "api" | "csv"
    source: Mapped[str] = mapped_column(String(16), nullable=False, default="api")
    raw_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")


class LiveRawIncome(LiveBase):
    """4) 币安原始现金流追加表（全账户拉取以自动发现所有交易过的币种）。"""

    __tablename__ = "live_raw_income"
    __table_args__ = (
        UniqueConstraint("account_id", "income_type", "tran_id", name="uq_live_raw_income_tran"),
        Index("ix_live_raw_income_acct_type_time", "account_id", "income_type", "event_time_ms"),
    )

    id: Mapped[int] = mapped_column(PK, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(
        FK, ForeignKey("live_accounts.id", ondelete="CASCADE"), nullable=False, index=True
    )
    symbol: Mapped[str] = mapped_column(String(32), nullable=False, default="", index=True)
    income_type: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    tran_id: Mapped[str] = mapped_column(String(64), nullable=False)
    trade_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    asset: Mapped[str] = mapped_column(String(16), nullable=False)
    income: Mapped[Decimal] = mapped_column(ExactDecimal(), nullable=False)
    income_usdt: Mapped[Optional[Decimal]] = mapped_column(ExactDecimal(), nullable=True)
    event_time_ms: Mapped[int] = mapped_column(BigInteger, nullable=False, index=True)
    info: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    source: Mapped[str] = mapped_column(String(16), nullable=False, default="api")
    raw_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")


class LiveCycle(LiveBase):
    """5) 按自然键 cycle_key 聚合的完整持仓周期（Hedge 模式按 LONG/SHORT 分桶）。"""

    __tablename__ = "live_cycles"
    __table_args__ = (
        Index("ix_live_cycles_acct_opened", "account_id", "opened_at_ms"),
    )

    id: Mapped[int] = mapped_column(PK, primary_key=True, autoincrement=True)
    account_id: Mapped[int] = mapped_column(
        FK, ForeignKey("live_accounts.id", ondelete="CASCADE"), nullable=False, index=True
    )
    cycle_key: Mapped[str] = mapped_column(String(160), nullable=False, unique=True, index=True)
    symbol: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    # "LONG" | "SHORT" | "BOTH"
    position_side: Mapped[str] = mapped_column(String(16), nullable=False)
    # "LONG" | "SHORT"
    direction: Mapped[str] = mapped_column(String(8), nullable=False)
    # "OPEN" | "CLOSED"
    lifecycle: Mapped[str] = mapped_column(String(16), nullable=False)
    # "clean_open" | "truncated_open" | "flip_open"
    origin_type: Mapped[str] = mapped_column(String(24), nullable=False, default="clean_open")
    opened_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False, index=True)
    closed_at_ms: Mapped[Optional[int]] = mapped_column(BigInteger, nullable=True, index=True)
    duration_sec: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    open_gap_from_prev_account_close_sec: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    open_gap_from_prev_symbol_close_sec: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    entry_avg_price: Mapped[Decimal] = mapped_column(ExactDecimal(), nullable=False)
    exit_avg_price: Mapped[Optional[Decimal]] = mapped_column(ExactDecimal(), nullable=True)
    peak_qty: Mapped[Decimal] = mapped_column(ExactDecimal(), nullable=False)
    remaining_qty: Mapped[Decimal] = mapped_column(ExactDecimal(), nullable=False)
    peak_notional_usdt: Mapped[Decimal] = mapped_column(ExactDecimal(), nullable=False)
    leverage_snapshot: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    realized_gross_pnl_usdt: Mapped[Decimal] = mapped_column(ExactDecimal(), nullable=False)
    confirmed_fees_usdt: Mapped[Decimal] = mapped_column(ExactDecimal(), nullable=False)
    signed_funding_usdt: Mapped[Decimal] = mapped_column(ExactDecimal(), nullable=False)
    net_pnl_usdt: Mapped[Decimal] = mapped_column(ExactDecimal(), nullable=False)
    mfe_usdt: Mapped[Optional[Decimal]] = mapped_column(ExactDecimal(), nullable=True)
    mae_usdt: Mapped[Optional[Decimal]] = mapped_column(ExactDecimal(), nullable=True)
    # "mark_1m" | "fills_only" | None
    mfe_source: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    quality_flags_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    updated_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)


class LiveCycleLeg(LiveBase):
    """6) 持仓周期内的每次开/加/减/平仓成交明细腿。"""

    __tablename__ = "live_cycle_legs"
    __table_args__ = (
        UniqueConstraint("raw_fill_id", "leg_seq", name="uq_live_cycle_leg_fill_seq"),
    )

    id: Mapped[int] = mapped_column(PK, primary_key=True, autoincrement=True)
    cycle_key: Mapped[str] = mapped_column(
        String(160), ForeignKey("live_cycles.cycle_key", ondelete="CASCADE"), nullable=False, index=True
    )
    raw_fill_id: Mapped[int] = mapped_column(
        FK, ForeignKey("live_raw_fills.id", ondelete="CASCADE"), nullable=False, index=True
    )
    leg_seq: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # "OPEN" | "ADD" | "REDUCE" | "CLOSE"
    leg_role: Mapped[str] = mapped_column(String(16), nullable=False)
    # "BUY" | "SELL"
    side: Mapped[str] = mapped_column(String(8), nullable=False)
    qty: Mapped[Decimal] = mapped_column(ExactDecimal(), nullable=False)
    price: Mapped[Decimal] = mapped_column(ExactDecimal(), nullable=False)
    realized_pnl_usdt: Mapped[Decimal] = mapped_column(ExactDecimal(), nullable=False)
    allocated_fee_native: Mapped[Decimal] = mapped_column(ExactDecimal(), nullable=False)
    fee_asset: Mapped[str] = mapped_column(String(16), nullable=False)
    allocated_fee_usdt: Mapped[Optional[Decimal]] = mapped_column(ExactDecimal(), nullable=True)
    fee_conversion_gap: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    event_time_ms: Mapped[int] = mapped_column(BigInteger, nullable=False, index=True)


class LiveCycleAnnotation(LiveBase):
    """7) 用户独立复盘标注表（无级联删除外键，任意重算同步均永不丢失用户笔记）。"""

    __tablename__ = "live_cycle_annotations"

    cycle_key: Mapped[str] = mapped_column(String(160), primary_key=True)
    # "good_win" | "good_loss" | "bad_win" | "bad_loss"
    quality_quadrant: Mapped[Optional[str]] = mapped_column(String(16), nullable=True)
    tags_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    planned_risk_usdt: Mapped[Optional[Decimal]] = mapped_column(ExactDecimal(), nullable=True)
    user_note: Mapped[str] = mapped_column(Text, nullable=False, default="")
    is_mistake_flagged: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, index=True)
    annotated_at_ms: Mapped[int] = mapped_column(BigInteger, nullable=False)


LIVE_TABLE_NAMES: tuple[str, ...] = (
    "live_accounts",
    "live_sync_watermarks",
    "live_raw_fills",
    "live_raw_income",
    "live_cycles",
    "live_cycle_legs",
    "live_cycle_annotations",
)
