"""测试 LiveBase 与旧 Base 隔离、ExactDecimal 类型、Alembic 0003/0004 幂等及 0005 升降级、Day-0 脚本。"""
from __future__ import annotations

import json
from decimal import Decimal
from pathlib import Path

import httpx
import pytest
import sqlalchemy as sa
from alembic import command
from alembic.config import Config
from sqlalchemy.dialects import postgresql, sqlite

import app.models as research_models
from app.db.base import Base
from app.live.db_types import ExactDecimal, parse_exact_decimal
from app.live.models import LIVE_TABLE_NAMES, LiveAccount, LiveBase
from scripts import live_day0_rescue_public as day0


PLATFORM_API_DIR = Path(__file__).resolve().parents[1]


def test_live_base_strictly_isolated_from_research_base() -> None:
    research_tables = set(Base.metadata.tables.keys())
    live_tables = set(LiveBase.metadata.tables.keys())

    assert live_tables == set(LIVE_TABLE_NAMES)
    assert len(live_tables) == 7
    assert research_tables.isdisjoint(live_tables)
    assert all(not name.startswith("live_") for name in research_tables)
    assert all(not cls_name.startswith("Live") for cls_name in research_models.__all__)


def test_exact_decimal_type_validation_and_dialect_mapping() -> None:
    col_type = ExactDecimal()
    pg_impl = col_type.load_dialect_impl(postgresql.dialect())
    sq_impl = col_type.load_dialect_impl(sqlite.dialect())

    assert isinstance(pg_impl, sa.Numeric)
    assert pg_impl.precision == 32 and pg_impl.scale == 12
    assert isinstance(sq_impl, sa.String)
    assert sq_impl.length == 64

    # 精确值与 SQLite 字符串绑定往返
    precise = Decimal("98765.123456789012")
    bound_sq = col_type.process_bind_param(precise, sqlite.dialect())
    assert bound_sq == "98765.123456789012"
    assert col_type.process_result_value(bound_sq, sqlite.dialect()) == precise

    # 科学计数法与尾零规范化
    assert col_type.process_bind_param(Decimal("100.0000"), sqlite.dialect()) == "100"
    assert col_type.process_bind_param(Decimal("1E-8"), sqlite.dialect()) == "0.00000001"
    assert col_type.process_bind_param(Decimal("-0.00"), sqlite.dialect()) == "0"

    # 拒绝非有限值、超精度、float 与 bool
    with pytest.raises(ValueError):
        parse_exact_decimal(Decimal("NaN"))
    with pytest.raises(ValueError):
        parse_exact_decimal(Decimal("Infinity"))
    with pytest.raises(ValueError):
        parse_exact_decimal(Decimal("0.1234567890123"))  # 13 decimals > 12
    with pytest.raises(ValueError):
        parse_exact_decimal(Decimal("123456789012345678901"))  # 21 int digits > 20
    with pytest.raises(TypeError):
        parse_exact_decimal(1.23)  # raw float disallowed
    with pytest.raises(TypeError):
        parse_exact_decimal(True)  # bool disallowed


def _make_alembic_cfg(db_path: Path) -> Config:
    cfg = Config(str(PLATFORM_API_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(PLATFORM_API_DIR / "alembic"))
    cfg.set_main_option("sqlalchemy.url", f"sqlite:///{db_path}")
    return cfg


def test_alembic_0003_0004_idempotent_and_0005_upgrade_downgrade_roundtrip(tmp_path: Path) -> None:
    """场景 A：monitor_plans 与 indicator_events 已有新列（如 0001 baseline 已建齐），
    验证 0003/0004 幂等不报重复列/索引错，且 0005 建表/回滚/重升全链路通过。
    """
    db_path = tmp_path / "alembic_idempotent.sqlite3"
    engine = sa.create_engine(f"sqlite:///{db_path}")
    try:
        # 模拟 0001/0002 已建出含新列的 monitor_plans 与 indicator_events（避开 m3_shadow_events 的 PG 专属正则约束）
        Base.metadata.create_all(
            bind=engine,
            tables=[
                Base.metadata.tables["notification_channels"],
                Base.metadata.tables["monitor_plans"],
                Base.metadata.tables["indicator_events"],
            ],
        )
    finally:
        engine.dispose()

    cfg = _make_alembic_cfg(db_path)
    command.stamp(cfg, "0002_indicator_layer")
    # 0003 与 0004 遇到已存在的列与索引必须幂等通过，0005 显式建出 7 张 live_* 表
    command.upgrade(cfg, "head")

    engine = sa.create_engine(f"sqlite:///{db_path}")
    try:
        insp = sa.inspect(engine)
        tables = set(insp.get_table_names())
        assert set(LIVE_TABLE_NAMES).issubset(tables)
        assert "monitor_plans" in tables
        assert "indicator_events" in tables

        # 验证关键唯一约束与列
        wm_uqs = {uq["name"] for uq in insp.get_unique_constraints("live_sync_watermarks")}
        assert "uq_live_watermark_scope" in wm_uqs
        fill_uqs = {uq["name"] for uq in insp.get_unique_constraints("live_raw_fills")}
        assert "uq_live_raw_fill_trade" in fill_uqs
        inc_uqs = {uq["name"] for uq in insp.get_unique_constraints("live_raw_income")}
        assert "uq_live_raw_income_tran" in inc_uqs
        leg_uqs = {uq["name"] for uq in insp.get_unique_constraints("live_cycle_legs")}
        assert "uq_live_cycle_leg_fill_seq" in leg_uqs

        # 验证 live_cycle_annotations 独立主键且无级联删除外键
        assert insp.get_foreign_keys("live_cycle_annotations") == []
        ann_pk = insp.get_pk_constraint("live_cycle_annotations")["constrained_columns"]
        assert ann_pk == ["cycle_key"]

        # 验证能通过 ORM 写入/读出 ExactDecimal
        with sa.orm.Session(engine) as sess:
            acct = LiveAccount(
                account_label="test-main",
                venue="binance_usdm",
                position_mode="hedge",
                sync_health="ok",
                last_balance_usdt=Decimal("1234.56789012"),
                created_at_ms=1765000000000,
                updated_at_ms=1765000000000,
            )
            sess.add(acct)
            sess.commit()
            loaded = sess.query(LiveAccount).filter_by(account_label="test-main").one()
            assert loaded.last_balance_usdt == Decimal("1234.56789012")
    finally:
        engine.dispose()

    # 回滚 0005：7 张表干净移除，研究表不受影响
    command.downgrade(cfg, "0004_event_notified")
    engine2 = sa.create_engine(f"sqlite:///{db_path}")
    try:
        tables_after_down = set(sa.inspect(engine2).get_table_names())
        assert set(LIVE_TABLE_NAMES).isdisjoint(tables_after_down)
        assert "monitor_plans" in tables_after_down
        assert "indicator_events" in tables_after_down
    finally:
        engine2.dispose()

    # 再次升级至 head 依然成功
    command.upgrade(cfg, "head")
    engine3 = sa.create_engine(f"sqlite:///{db_path}")
    try:
        assert set(LIVE_TABLE_NAMES).issubset(set(sa.inspect(engine3).get_table_names()))
    finally:
        engine3.dispose()


def test_alembic_0003_0004_adds_missing_columns_on_legacy_schema(tmp_path: Path) -> None:
    """场景 B：旧库缺少 0003/0004 列时，upgrade 正确补齐列与索引，downgrade 正确回滚。"""
    db_path = tmp_path / "alembic_legacy.sqlite3"
    engine = sa.create_engine(f"sqlite:///{db_path}")
    try:
        with engine.begin() as conn:
            conn.execute(sa.text("CREATE TABLE monitor_plans (id INTEGER PRIMARY KEY)"))
            conn.execute(sa.text("CREATE TABLE indicator_events (id INTEGER PRIMARY KEY)"))
    finally:
        engine.dispose()

    cfg = _make_alembic_cfg(db_path)
    command.stamp(cfg, "0002_indicator_layer")
    command.upgrade(cfg, "head")

    engine = sa.create_engine(f"sqlite:///{db_path}")
    try:
        insp = sa.inspect(engine)
        mp_cols = {c["name"] for c in insp.get_columns("monitor_plans")}
        ie_cols = {c["name"] for c in insp.get_columns("indicator_events")}
        ie_idxs = {idx["name"] for idx in insp.get_indexes("indicator_events")}
        assert {"indicator_version_ids", "indicator_cursor"} <= mp_cols
        assert "notified_at" in ie_cols
        assert "ix_indicator_events_notified_at" in ie_idxs
        assert set(LIVE_TABLE_NAMES).issubset(set(insp.get_table_names()))
    finally:
        engine.dispose()

    command.downgrade(cfg, "0002_indicator_layer")
    engine2 = sa.create_engine(f"sqlite:///{db_path}")
    try:
        insp2 = sa.inspect(engine2)
        assert "notified_at" not in {c["name"] for c in insp2.get_columns("indicator_events")}
        assert "indicator_cursor" not in {c["name"] for c in insp2.get_columns("monitor_plans")}
        assert set(LIVE_TABLE_NAMES).isdisjoint(set(insp2.get_table_names()))
    finally:
        engine2.dispose()


def test_alembic_0005_idempotent_after_livebase_create_all(tmp_path: Path) -> None:
    """模拟 DB_AUTO_DDL=true（main.py 或 sync_cli --init-db 先跑过 LiveBase.metadata.create_all），
    随后从 0004_event_notified 执行 alembic upgrade head，必须幂等通过零报错。
    """
    db_path = tmp_path / "alembic_auto_ddl_then_0005.sqlite3"
    engine = sa.create_engine(f"sqlite:///{db_path}")
    try:
        LiveBase.metadata.create_all(bind=engine)
    finally:
        engine.dispose()

    cfg = _make_alembic_cfg(db_path)
    command.stamp(cfg, "0004_event_notified")
    command.upgrade(cfg, "head")

    engine2 = sa.create_engine(f"sqlite:///{db_path}")
    try:
        insp = sa.inspect(engine2)
        assert set(LIVE_TABLE_NAMES).issubset(set(insp.get_table_names()))
        # 验证无多余重复约束（与 LiveBase 1:1 对齐）
        acct_uqs = insp.get_unique_constraints("live_accounts")
        cyc_uqs = insp.get_unique_constraints("live_cycles")
        assert acct_uqs == []
        assert cyc_uqs == []
        acct_idx = {idx["name"]: idx["unique"] for idx in insp.get_indexes("live_accounts")}
        cyc_idx = {idx["name"]: idx["unique"] for idx in insp.get_indexes("live_cycles")}
        assert acct_idx.get("ix_live_accounts_account_label") in (1, True)
        assert cyc_idx.get("ix_live_cycles_cycle_key") in (1, True)
    finally:
        engine2.dispose()


def test_alembic_offline_head_sql_full_0001_to_0005(capsys) -> None:
    """验证离线模式 alembic upgrade head --sql（0001..0005 全链路）在 PG 方言下不报 MockConnection 错。"""
    cfg = Config(str(PLATFORM_API_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(PLATFORM_API_DIR / "alembic"))
    cfg.set_main_option("sqlalchemy.url", "postgresql+psycopg2://user:pass@localhost/db")
    command.upgrade(cfg, "head", sql=True)
    sql_out = capsys.readouterr().out
    assert "ALTER TABLE monitor_plans ADD COLUMN indicator_version_ids" in sql_out
    assert "ALTER TABLE indicator_events ADD COLUMN notified_at" in sql_out
    assert "NUMERIC(32, 12)" in sql_out
    for table_name in LIVE_TABLE_NAMES:
        assert f"CREATE TABLE IF NOT EXISTS {table_name}" in sql_out


def test_alembic_0005_offline_postgresql_ddl_uses_numeric_32_12(capsys) -> None:
    """验证 0005 在 PostgreSQL 方言下显式生成 7 张表与 NUMERIC(32, 12)。"""
    cfg = Config(str(PLATFORM_API_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(PLATFORM_API_DIR / "alembic"))
    cfg.set_main_option("sqlalchemy.url", "postgresql+psycopg2://user:pass@localhost/db")
    command.upgrade(cfg, "0004_event_notified:0005_live_review_tables", sql=True)
    sql_out = capsys.readouterr().out
    assert "NUMERIC(32, 12)" in sql_out
    for table_name in LIVE_TABLE_NAMES:
        assert f"CREATE TABLE IF NOT EXISTS {table_name}" in sql_out


def test_day0_public_rescue_manifest_semantics_and_resume(tmp_path: Path) -> None:
    calls: list[str] = []
    start_ms = day0.parse_iso_utc_ms("2026-12-01T00:00:00Z")

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        path = request.url.path
        if path in ("/api/v3/klines", "/fapi/v1/klines"):
            row = [
                start_ms, "95000", "95100", "94900", "95050", "12.5",
                start_ms + 59999, "1187500", 120, "6.5", "617500", "0",
            ]
            return httpx.Response(200, json=[row])
        if path.startswith("/futures/data/"):
            return httpx.Response(
                200,
                json=[{"symbol": "BTCUSDT", "timestamp": start_ms + 300_000, "value": "1.23"}],
            )
        if path == "/fapi/v1/fundingRate":
            return httpx.Response(
                200,
                json=[{"symbol": "BTCUSDT", "fundingTime": start_ms + 28_800_000, "fundingRate": "0.0001"}],
            )
        return httpx.Response(404, json={})

    client = httpx.Client(transport=httpx.MockTransport(handler))
    try:
        manifest = day0.run_rescue(
            out_dir=tmp_path,
            symbols=["BTCUSDT"],
            start_iso="2026-12-01T00:00:00Z",
            end_iso="2026-12-02T00:00:00Z",
            client=client,
            sleep_fn=lambda _s: None,
        )
        assert len(calls) > 0
        assert manifest["timestamp_semantics"]["openInterestHist"] == "bucket_end"
        assert manifest["timestamp_semantics"]["globalLongShortAccountRatio"] == "bucket_end"
        assert manifest["timestamp_semantics"]["topLongShortAccountRatio"] == "bucket_end"
        assert manifest["timestamp_semantics"]["topLongShortPositionRatio"] == "bucket_end"
        assert manifest["timestamp_semantics"]["takerlongshortRatio"] == "bucket_start"

        # 校验落盘文件 SHA-256 与行数
        oi_entry = manifest["files"]["BTCUSDT/openInterestHist_5m.ndjson"]
        taker_entry = manifest["files"]["BTCUSDT/takerlongshortRatio_5m.ndjson"]
        assert oi_entry["timestamp_semantics"] == "bucket_end"
        assert taker_entry["timestamp_semantics"] == "bucket_start"
        assert oi_entry["sha256"] == day0.sha256_file(tmp_path / "BTCUSDT/openInterestHist_5m.ndjson")
        spot_lines = (tmp_path / "BTCUSDT/spot_klines_1m.ndjson").read_text(encoding="utf-8").strip().splitlines()
        assert len(json.loads(spot_lines[0])) == 12

        # 第二次断点续跑：全部跳过，零新增 HTTP 请求
        prev_calls = len(calls)
        day0.run_rescue(
            out_dir=tmp_path,
            symbols=["BTCUSDT"],
            start_iso="2026-12-01T00:00:00Z",
            end_iso="2026-12-02T00:00:00Z",
            client=client,
            sleep_fn=lambda _s: None,
        )
        assert len(calls) == prev_calls
    finally:
        client.close()
