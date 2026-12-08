from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text

from app.core.config import settings
from app.api.router import api_router
from app.api.deprecation import install as install_deprecation_middleware
from app.db.session import engine
from app.db.base import Base

# 必须在 create_all 之前导入所有 model，否则表不会被创建
import app.models  # noqa: F401

from app.tasks.alert_scheduler import start_scheduler, stop_scheduler
from app.providers.hyperliquid import get_hyperliquid_provider
from app.providers.binance import close_binance_providers
from app.core.hyperliquid_stream import hyperliquid_stream


@asynccontextmanager
async def lifespan(application: FastAPI):
    # schema 管理二选一：DB_AUTO_DDL=true 走下方自动建表（默认，兼容现状）；
    # =false 时完全交给 alembic（见 docs/runbooks/DATABASE_MIGRATIONS.md）
    if settings.DB_AUTO_DDL:
        # 启动时自动建表（开发阶段使用，生产环境换 alembic）
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        # 模块一实盘复盘独立 LiveBase（与 Base.metadata 完全隔离；DB_AUTO_DDL=false 时走 alembic 0005）
        from app.live.models import LiveBase

        async with engine.begin() as conn:
            await conn.run_sync(LiveBase.metadata.create_all)
        # 为已存在的表补充新列（兼容旧数据库，IF NOT EXISTS 保证幂等）。
        # monitor_plans.timeframe 暂时保留，旧计划会在读取时自动转成单元素数组。
        for ddl in [
            "ALTER TABLE alerts ADD COLUMN IF NOT EXISTS ma_period INTEGER",
            "ALTER TABLE alerts ADD COLUMN IF NOT EXISTS repeating BOOLEAN NOT NULL DEFAULT FALSE",
            "ALTER TABLE alerts ADD COLUMN IF NOT EXISTS last_triggered_signal_time BIGINT",
            "ALTER TABLE monitor_plans ADD COLUMN IF NOT EXISTS timeframes TEXT",
            "ALTER TABLE monitor_plans ADD COLUMN IF NOT EXISTS indicator_version_ids TEXT",
            "ALTER TABLE monitor_plans ADD COLUMN IF NOT EXISTS indicator_cursor BIGINT",
            "ALTER TABLE indicator_events ADD COLUMN IF NOT EXISTS notified_at BIGINT",
        ]:
            async with engine.connect() as conn:
                await conn.execute(text(ddl))
                await conn.commit()
    start_scheduler()
    hyperliquid_stream.start()
    yield
    stop_scheduler()
    await hyperliquid_stream.stop()
    await get_hyperliquid_provider().close()
    await close_binance_providers()
    await engine.dispose()


app = FastAPI(
    title="Market Replay API",
    description="行情复盘助手后端接口",
    version="1.0.0",
    lifespan=lifespan,
)

install_deprecation_middleware(app)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(api_router, prefix="/api")
