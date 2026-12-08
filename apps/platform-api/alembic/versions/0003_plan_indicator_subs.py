"""监控计划订阅指标版本

Revision ID: 0003_plan_indicator_subs
Revises: 0002_indicator_layer
Create Date: 2026-10-22
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import context, op

revision = "0003_plan_indicator_subs"
down_revision = "0002_indicator_layer"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if context.is_offline_mode():
        op.add_column("monitor_plans", sa.Column("indicator_version_ids", sa.Text(), nullable=True))
        op.add_column("monitor_plans", sa.Column("indicator_cursor", sa.BigInteger(), nullable=True))
        return
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if not insp.has_table("monitor_plans"):
        return
    cols = {col["name"] for col in insp.get_columns("monitor_plans")}
    if "indicator_version_ids" not in cols:
        op.add_column("monitor_plans", sa.Column("indicator_version_ids", sa.Text(), nullable=True))
    if "indicator_cursor" not in cols:
        op.add_column("monitor_plans", sa.Column("indicator_cursor", sa.BigInteger(), nullable=True))


def downgrade() -> None:
    if context.is_offline_mode():
        op.drop_column("monitor_plans", "indicator_cursor")
        op.drop_column("monitor_plans", "indicator_version_ids")
        return
    bind = op.get_bind()
    insp = sa.inspect(bind)
    if not insp.has_table("monitor_plans"):
        return
    cols = {col["name"] for col in insp.get_columns("monitor_plans")}
    if "indicator_cursor" in cols:
        op.drop_column("monitor_plans", "indicator_cursor")
    if "indicator_version_ids" in cols:
        op.drop_column("monitor_plans", "indicator_version_ids")
