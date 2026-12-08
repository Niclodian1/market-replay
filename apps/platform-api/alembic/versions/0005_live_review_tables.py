"""模块一实盘复盘 7 张核心表（显式 op.create_table，零 create_all，支持幂等重跑）

Revision ID: 0005_live_review_tables
Revises: 0004_event_notified
Create Date: 2026-12-08
"""
from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0005_live_review_tables"
down_revision: Union[str, None] = "0004_event_notified"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _pk_type() -> sa.types.TypeEngine:
    return sa.BigInteger().with_variant(sa.Integer(), "sqlite")


def _dec_type() -> sa.types.TypeEngine:
    return sa.Numeric(32, 12).with_variant(sa.String(64), "sqlite")


def upgrade() -> None:
    # 1) live_accounts
    op.create_table(
        "live_accounts",
        sa.Column("id", _pk_type(), primary_key=True, autoincrement=True),
        sa.Column("account_label", sa.String(64), nullable=False),
        sa.Column("venue", sa.String(32), nullable=False, server_default="binance_usdm"),
        sa.Column("position_mode", sa.String(16), nullable=False, server_default="unknown"),
        sa.Column("last_sync_at_ms", sa.BigInteger(), nullable=True),
        sa.Column("sync_health", sa.String(32), nullable=False, server_default="never_synced"),
        sa.Column("last_error", sa.Text(), nullable=True),
        sa.Column("last_balance_usdt", _dec_type(), nullable=True),
        sa.Column("last_equity_usdt", _dec_type(), nullable=True),
        sa.Column("last_reconciliation_diff_usdt", _dec_type(), nullable=True),
        sa.Column("last_unallocated_funding_usdt", _dec_type(), nullable=True),
        sa.Column("created_at_ms", sa.BigInteger(), nullable=False),
        sa.Column("updated_at_ms", sa.BigInteger(), nullable=False),
        if_not_exists=True,
    )
    op.create_index(
        "ix_live_accounts_account_label",
        "live_accounts",
        ["account_label"],
        unique=True,
        if_not_exists=True,
    )

    # 2) live_sync_watermarks
    op.create_table(
        "live_sync_watermarks",
        sa.Column("id", _pk_type(), primary_key=True, autoincrement=True),
        sa.Column(
            "account_id",
            _pk_type(),
            sa.ForeignKey("live_accounts.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("stream", sa.String(32), nullable=False),
        sa.Column("symbol_or_scope", sa.String(64), nullable=False),
        sa.Column("last_trade_id", sa.BigInteger(), nullable=True),
        sa.Column("last_event_time_ms", sa.BigInteger(), nullable=True),
        sa.Column("backfill_floor_ms", sa.BigInteger(), nullable=True),
        sa.Column("updated_at_ms", sa.BigInteger(), nullable=False),
        sa.UniqueConstraint("account_id", "stream", "symbol_or_scope", name="uq_live_watermark_scope"),
        if_not_exists=True,
    )
    op.create_index(
        "ix_live_sync_watermarks_account_id",
        "live_sync_watermarks",
        ["account_id"],
        if_not_exists=True,
    )

    # 3) live_raw_fills
    op.create_table(
        "live_raw_fills",
        sa.Column("id", _pk_type(), primary_key=True, autoincrement=True),
        sa.Column(
            "account_id",
            _pk_type(),
            sa.ForeignKey("live_accounts.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("symbol", sa.String(32), nullable=False),
        sa.Column("exchange_trade_id", sa.BigInteger(), nullable=False),
        sa.Column("exchange_order_id", sa.BigInteger(), nullable=True),
        sa.Column("position_side", sa.String(16), nullable=False),
        sa.Column("side", sa.String(8), nullable=False),
        sa.Column("price", _dec_type(), nullable=False),
        sa.Column("qty", _dec_type(), nullable=False),
        sa.Column("quote_qty", _dec_type(), nullable=True),
        sa.Column("realized_pnl", _dec_type(), nullable=False),
        sa.Column("commission", _dec_type(), nullable=False),
        sa.Column("commission_asset", sa.String(16), nullable=False),
        sa.Column("commission_usdt", _dec_type(), nullable=True),
        sa.Column("maker", sa.Boolean(), nullable=True),
        sa.Column("event_time_ms", sa.BigInteger(), nullable=False),
        sa.Column("source", sa.String(16), nullable=False, server_default="api"),
        sa.Column("raw_json", sa.Text(), nullable=False, server_default="{}"),
        sa.UniqueConstraint("account_id", "symbol", "exchange_trade_id", name="uq_live_raw_fill_trade"),
        if_not_exists=True,
    )
    op.create_index("ix_live_raw_fills_account_id", "live_raw_fills", ["account_id"], if_not_exists=True)
    op.create_index("ix_live_raw_fills_symbol", "live_raw_fills", ["symbol"], if_not_exists=True)
    op.create_index("ix_live_raw_fills_event_time_ms", "live_raw_fills", ["event_time_ms"], if_not_exists=True)
    op.create_index(
        "ix_live_raw_fills_acct_sym_time",
        "live_raw_fills",
        ["account_id", "symbol", "event_time_ms"],
        if_not_exists=True,
    )

    # 4) live_raw_income
    op.create_table(
        "live_raw_income",
        sa.Column("id", _pk_type(), primary_key=True, autoincrement=True),
        sa.Column(
            "account_id",
            _pk_type(),
            sa.ForeignKey("live_accounts.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("symbol", sa.String(32), nullable=False, server_default=""),
        sa.Column("income_type", sa.String(32), nullable=False),
        sa.Column("tran_id", sa.String(64), nullable=False),
        sa.Column("trade_id", sa.String(64), nullable=True),
        sa.Column("asset", sa.String(16), nullable=False),
        sa.Column("income", _dec_type(), nullable=False),
        sa.Column("income_usdt", _dec_type(), nullable=True),
        sa.Column("event_time_ms", sa.BigInteger(), nullable=False),
        sa.Column("info", sa.Text(), nullable=True),
        sa.Column("source", sa.String(16), nullable=False, server_default="api"),
        sa.Column("raw_json", sa.Text(), nullable=False, server_default="{}"),
        sa.UniqueConstraint("account_id", "income_type", "tran_id", name="uq_live_raw_income_tran"),
        if_not_exists=True,
    )
    op.create_index("ix_live_raw_income_account_id", "live_raw_income", ["account_id"], if_not_exists=True)
    op.create_index("ix_live_raw_income_symbol", "live_raw_income", ["symbol"], if_not_exists=True)
    op.create_index("ix_live_raw_income_income_type", "live_raw_income", ["income_type"], if_not_exists=True)
    op.create_index("ix_live_raw_income_event_time_ms", "live_raw_income", ["event_time_ms"], if_not_exists=True)
    op.create_index(
        "ix_live_raw_income_acct_type_time",
        "live_raw_income",
        ["account_id", "income_type", "event_time_ms"],
        if_not_exists=True,
    )

    # 5) live_cycles
    op.create_table(
        "live_cycles",
        sa.Column("id", _pk_type(), primary_key=True, autoincrement=True),
        sa.Column(
            "account_id",
            _pk_type(),
            sa.ForeignKey("live_accounts.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("cycle_key", sa.String(160), nullable=False),
        sa.Column("symbol", sa.String(32), nullable=False),
        sa.Column("position_side", sa.String(16), nullable=False),
        sa.Column("direction", sa.String(8), nullable=False),
        sa.Column("lifecycle", sa.String(16), nullable=False),
        sa.Column("origin_type", sa.String(24), nullable=False, server_default="clean_open"),
        sa.Column("opened_at_ms", sa.BigInteger(), nullable=False),
        sa.Column("closed_at_ms", sa.BigInteger(), nullable=True),
        sa.Column("duration_sec", sa.Integer(), nullable=True),
        sa.Column("open_gap_from_prev_account_close_sec", sa.Integer(), nullable=True),
        sa.Column("open_gap_from_prev_symbol_close_sec", sa.Integer(), nullable=True),
        sa.Column("entry_avg_price", _dec_type(), nullable=False),
        sa.Column("exit_avg_price", _dec_type(), nullable=True),
        sa.Column("peak_qty", _dec_type(), nullable=False),
        sa.Column("remaining_qty", _dec_type(), nullable=False),
        sa.Column("peak_notional_usdt", _dec_type(), nullable=False),
        sa.Column("leverage_snapshot", sa.Integer(), nullable=True),
        sa.Column("realized_gross_pnl_usdt", _dec_type(), nullable=False),
        sa.Column("confirmed_fees_usdt", _dec_type(), nullable=False),
        sa.Column("signed_funding_usdt", _dec_type(), nullable=False),
        sa.Column("net_pnl_usdt", _dec_type(), nullable=False),
        sa.Column("mfe_usdt", _dec_type(), nullable=True),
        sa.Column("mae_usdt", _dec_type(), nullable=True),
        sa.Column("mfe_source", sa.String(32), nullable=True),
        sa.Column("quality_flags_json", sa.Text(), nullable=False, server_default="[]"),
        sa.Column("updated_at_ms", sa.BigInteger(), nullable=False),
        if_not_exists=True,
    )
    op.create_index("ix_live_cycles_account_id", "live_cycles", ["account_id"], if_not_exists=True)
    op.create_index(
        "ix_live_cycles_cycle_key",
        "live_cycles",
        ["cycle_key"],
        unique=True,
        if_not_exists=True,
    )
    op.create_index("ix_live_cycles_symbol", "live_cycles", ["symbol"], if_not_exists=True)
    op.create_index("ix_live_cycles_opened_at_ms", "live_cycles", ["opened_at_ms"], if_not_exists=True)
    op.create_index("ix_live_cycles_closed_at_ms", "live_cycles", ["closed_at_ms"], if_not_exists=True)
    op.create_index(
        "ix_live_cycles_acct_opened",
        "live_cycles",
        ["account_id", "opened_at_ms"],
        if_not_exists=True,
    )

    # 6) live_cycle_legs
    op.create_table(
        "live_cycle_legs",
        sa.Column("id", _pk_type(), primary_key=True, autoincrement=True),
        sa.Column(
            "cycle_key",
            sa.String(160),
            sa.ForeignKey("live_cycles.cycle_key", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "raw_fill_id",
            _pk_type(),
            sa.ForeignKey("live_raw_fills.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("leg_seq", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("leg_role", sa.String(16), nullable=False),
        sa.Column("side", sa.String(8), nullable=False),
        sa.Column("qty", _dec_type(), nullable=False),
        sa.Column("price", _dec_type(), nullable=False),
        sa.Column("realized_pnl_usdt", _dec_type(), nullable=False),
        sa.Column("allocated_fee_native", _dec_type(), nullable=False),
        sa.Column("fee_asset", sa.String(16), nullable=False),
        sa.Column("allocated_fee_usdt", _dec_type(), nullable=True),
        sa.Column("fee_conversion_gap", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("event_time_ms", sa.BigInteger(), nullable=False),
        sa.UniqueConstraint("raw_fill_id", "leg_seq", name="uq_live_cycle_leg_fill_seq"),
        if_not_exists=True,
    )
    op.create_index("ix_live_cycle_legs_cycle_key", "live_cycle_legs", ["cycle_key"], if_not_exists=True)
    op.create_index("ix_live_cycle_legs_raw_fill_id", "live_cycle_legs", ["raw_fill_id"], if_not_exists=True)
    op.create_index("ix_live_cycle_legs_event_time_ms", "live_cycle_legs", ["event_time_ms"], if_not_exists=True)

    # 7) live_cycle_annotations (独立复盘表：不设级联删除外键，防止重算丢失笔记)
    op.create_table(
        "live_cycle_annotations",
        sa.Column("cycle_key", sa.String(160), primary_key=True),
        sa.Column("quality_quadrant", sa.String(16), nullable=True),
        sa.Column("tags_json", sa.Text(), nullable=False, server_default="[]"),
        sa.Column("planned_risk_usdt", _dec_type(), nullable=True),
        sa.Column("user_note", sa.Text(), nullable=False, server_default=""),
        sa.Column("is_mistake_flagged", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("annotated_at_ms", sa.BigInteger(), nullable=False),
        if_not_exists=True,
    )
    op.create_index(
        "ix_live_cycle_annotations_is_mistake_flagged",
        "live_cycle_annotations",
        ["is_mistake_flagged"],
        if_not_exists=True,
    )


def downgrade() -> None:
    op.drop_table("live_cycle_annotations", if_exists=True)
    op.drop_table("live_cycle_legs", if_exists=True)
    op.drop_table("live_cycles", if_exists=True)
    op.drop_table("live_raw_income", if_exists=True)
    op.drop_table("live_raw_fills", if_exists=True)
    op.drop_table("live_sync_watermarks", if_exists=True)
    op.drop_table("live_accounts", if_exists=True)
