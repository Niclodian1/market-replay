"""飞书直连校验/脱敏 + /api/live/* 全部 7 个接口全链路测试。"""
from __future__ import annotations

import asyncio
import logging
import time
from decimal import Decimal
from urllib.parse import quote

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from app.api import live_api
from app.core.config import settings
from app.db.session import get_db
from app.live.binance_client import BinanceReadOnlyClient
from app.live.models import LiveBase
from app.live.notifier import FeishuDeliveryError, FeishuReviewNotifier


async def _no_sleep(_s: float) -> None:
    return None


def test_feishu_notifier_strict_code_zero_and_url_redaction(caplog) -> None:
    secret_url = "https://open.feishu.cn/open-apis/bot/v2/hook/SUPER-SECRET-TOKEN-999"

    async def run() -> None:
        # 1) HTTP 200 + code=0 -> 成功
        ok1 = FeishuReviewNotifier(
            secret_url,
            transport=httpx.MockTransport(lambda _r: httpx.Response(200, json={"code": 0, "msg": "ok"})),
        )
        await ok1.send_payload({"msg_type": "interactive", "card": {}})

        # 2) HTTP 200 + StatusCode=0 -> 成功
        ok2 = FeishuReviewNotifier(
            secret_url,
            transport=httpx.MockTransport(lambda _r: httpx.Response(200, json={"StatusCode": 0, "StatusMessage": "success"})),
        )
        await ok2.send_payload({"msg_type": "interactive", "card": {}})

        # 3) HTTP 200 + StatusCode=19024（旧逻辑假成功陷阱）-> 必须严格失败且绝不泄漏 URL/Token
        caplog.clear()
        with caplog.at_level(logging.WARNING):
            bad1 = FeishuReviewNotifier(
                secret_url,
                transport=httpx.MockTransport(
                    lambda _r: httpx.Response(
                        200,
                        json={"StatusCode": 19024, "StatusMessage": "Key Words Not Found"},
                    )
                ),
            )
            with pytest.raises(FeishuDeliveryError) as exc1:
                await bad1.send_payload({"msg_type": "interactive", "card": {}})
        assert "SUPER-SECRET-TOKEN-999" not in str(exc1.value)
        assert "SUPER-SECRET-TOKEN-999" not in caplog.text

        # 4) 网络异常同样绝不泄漏 URL/Token
        def raise_net(_req: httpx.Request) -> httpx.Response:
            raise httpx.ConnectError(f"failed connecting to {secret_url}")

        bad_net = FeishuReviewNotifier(secret_url, transport=httpx.MockTransport(raise_net))
        with pytest.raises(FeishuDeliveryError) as exc2:
            await bad_net.send_payload({"msg_type": "interactive", "card": {}})
        assert "SUPER-SECRET-TOKEN-999" not in str(exc2.value)

    asyncio.run(run())


def test_live_api_full_lifecycle_all_7_endpoints(monkeypatch) -> None:
    monkeypatch.setattr(settings, "BINANCE_READONLY_API_KEY", "mock-key")
    monkeypatch.setattr(settings, "BINANCE_READONLY_API_SECRET", "mock-secret")
    monkeypatch.setattr(settings, "BINANCE_PROXY_URL", "http://127.0.0.1:7890")
    monkeypatch.setattr(settings, "LIVE_FEISHU_WEBHOOK_URL", "https://open.feishu.cn/open-apis/bot/v2/hook/TOKEN-XYZ")
    monkeypatch.setattr(settings, "LIVE_ACCOUNT_LABEL", "binance-main")
    monkeypatch.setattr(settings, "LIVE_RISK_DAY_TIMEZONE", "Asia/Shanghai")
    monkeypatch.setattr(settings, "LIVE_SEED_SYMBOLS", "ETHUSDT,SOLUSDT")

    now_ms = int(time.time() * 1000)
    t1_open = now_ms - 3_600_000
    t1_close = now_ms - 3_000_000
    t2_open = t1_close + 101_000  # 101 秒短间隔连单！
    t2_close = t2_open + 600_000

    feishu_sent_payloads: list[dict] = []

    def binance_handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        q = dict(request.url.params)
        if path == "/fapi/v1/time":
            return httpx.Response(200, json={"serverTime": now_ms})
        if path == "/fapi/v1/positionSide/dual":
            return httpx.Response(200, json={"dualSidePosition": True})
        if path == "/fapi/v2/balance":
            return httpx.Response(200, json=[{"asset": "USDT", "balance": "2000"}])
        if path == "/fapi/v2/account":
            return httpx.Response(
                200,
                json={
                    "totalMarginBalance": "2000",
                    "positions": [
                        {"symbol": "ETHUSDT", "positionSide": "SHORT", "leverage": "10"},
                        {"symbol": "SOLUSDT", "positionSide": "LONG", "leverage": "10"},
                    ],
                },
            )
        if path == "/fapi/v2/positionRisk":
            return httpx.Response(200, json=[])
        if path == "/fapi/v1/income":
            return httpx.Response(
                200,
                json=[
                    {"symbol": "ETHUSDT", "incomeType": "COMMISSION", "income": "-1", "asset": "USDT", "time": t1_open, "tranId": "c1"},
                    {"symbol": "ETHUSDT", "incomeType": "COMMISSION", "income": "-1", "asset": "USDT", "time": t1_close, "tranId": "c2"},
                    {"symbol": "ETHUSDT", "incomeType": "REALIZED_PNL", "income": "100", "asset": "USDT", "time": t1_close, "tranId": "r1"},
                    {"symbol": "SOLUSDT", "incomeType": "COMMISSION", "income": "-0.5", "asset": "USDT", "time": t2_open, "tranId": "c3"},
                    {"symbol": "SOLUSDT", "incomeType": "COMMISSION", "income": "-0.5", "asset": "USDT", "time": t2_close, "tranId": "c4"},
                    {"symbol": "SOLUSDT", "incomeType": "REALIZED_PNL", "income": "-40", "asset": "USDT", "time": t2_close, "tranId": "r2"},
                ],
            )
        if path == "/fapi/v1/userTrades":
            sym = q["symbol"]
            if sym == "ETHUSDT":
                return httpx.Response(
                    200,
                    json=[
                        {"id": 1, "orderId": 11, "symbol": "ETHUSDT", "positionSide": "SHORT", "side": "SELL", "price": "3000", "qty": "1", "quoteQty": "3000", "realizedPnl": "0", "commission": "1", "commissionAsset": "USDT", "time": t1_open},
                        {"id": 2, "orderId": 12, "symbol": "ETHUSDT", "positionSide": "SHORT", "side": "BUY", "price": "2900", "qty": "1", "quoteQty": "2900", "realizedPnl": "100", "commission": "1", "commissionAsset": "USDT", "time": t1_close},
                    ],
                )
            if sym == "SOLUSDT":
                return httpx.Response(
                    200,
                    json=[
                        {"id": 3, "orderId": 13, "symbol": "SOLUSDT", "positionSide": "LONG", "side": "BUY", "price": "200", "qty": "4", "quoteQty": "800", "realizedPnl": "0", "commission": "0.5", "commissionAsset": "USDT", "time": t2_open},
                        {"id": 4, "orderId": 14, "symbol": "SOLUSDT", "positionSide": "LONG", "side": "SELL", "price": "190", "qty": "4", "quoteQty": "760", "realizedPnl": "-40", "commission": "0.5", "commissionAsset": "USDT", "time": t2_close},
                    ],
                )
            return httpx.Response(200, json=[])
        if path == "/fapi/v1/markPriceKlines":
            sym = q["symbol"]
            if sym == "ETHUSDT":
                b0 = (t1_open // 60_000) * 60_000
                return httpx.Response(200, json=[[b0, "3000", "3020", "2850", "2900", "0", b0 + 59_999]])
            b0 = (t2_open // 60_000) * 60_000
            return httpx.Response(200, json=[[b0, "200", "205", "188", "190", "0", b0 + 59_999]])
        return httpx.Response(404, json={})

    def feishu_handler(request: httpx.Request) -> httpx.Response:
        feishu_sent_payloads.append(request.read())
        return httpx.Response(200, json={"code": 0, "msg": "ok"})

    async def run() -> None:
        engine = create_async_engine(
            "sqlite+aiosqlite://",
            poolclass=StaticPool,
            connect_args={"check_same_thread": False},
        )
        factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

        app = FastAPI()
        app.include_router(live_api.router, prefix="/api/live")

        async def _override_db():
            async with factory() as sess:
                yield sess

        def _override_binance():
            return BinanceReadOnlyClient(
                api_key="mock-key",
                api_secret="mock-secret",
                transport=httpx.MockTransport(binance_handler),
                sleep_fn=_no_sleep,
                clock_ms_fn=lambda: now_ms,
            )

        def _override_feishu():
            return FeishuReviewNotifier(
                "https://open.feishu.cn/open-apis/bot/v2/hook/TOKEN-XYZ",
                transport=httpx.MockTransport(feishu_handler),
            )

        app.dependency_overrides[get_db] = _override_db
        app.dependency_overrides[live_api.get_binance_client] = _override_binance
        app.dependency_overrides[live_api.get_feishu_notifier] = _override_feishu

        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as http:
            # 0) 未建表时 config-status 优雅返回，summary 返回 503 提示迁移
            r_cfg_empty = await http.get("/api/live/config-status")
            assert r_cfg_empty.status_code == 200
            assert r_cfg_empty.json()["sync_health"] == "never_synced"
            r_sum_503 = await http.get("/api/live/summary")
            assert r_sum_503.status_code == 503

            # 建表后全链路跑通
            async with engine.begin() as conn:
                await conn.run_sync(LiveBase.metadata.create_all)

            # 空库（尚无 LiveAccount）时非法 date 仍必须返回 422
            r_bad_date_empty = await http.post("/api/live/review/export-markdown", json={"date": "not-a-date"})
            assert r_bad_date_empty.status_code == 422

            # 1) POST /api/live/sync
            r_sync = await http.post("/api/live/sync", json={"days": 30, "mode": "full_backfill", "compute_mfe": True})
            assert r_sync.status_code == 200, r_sync.text
            sync_data = r_sync.json()
            assert sync_data["position_mode"] == "hedge"
            assert sync_data["new_fills"] == 4
            assert sync_data["cycles_upserted"] == 2
            assert sync_data["mfe_updated"] == 2
            assert sync_data["reconciliation"]["matched"] is True
            assert sync_data["reconciliation"]["diff_usdt"] == "0"

            # 2) GET /api/live/config-status
            r_cfg = await http.get("/api/live/config-status")
            assert r_cfg.status_code == 200
            cfg = r_cfg.json()
            assert cfg["binance_configured"] is True
            assert cfg["feishu_configured"] is True
            assert cfg["position_mode"] == "hedge"
            assert cfg["sync_health"] == "ok"

            # 3) GET /api/live/cycles (默认正序 ASC)
            r_cyc = await http.get("/api/live/cycles?days=30&sort=asc")
            assert r_cyc.status_code == 200
            cyc_data = r_cyc.json()
            assert cyc_data["total"] == 2
            eth_item, sol_item = cyc_data["items"][0], cyc_data["items"][1]
            assert eth_item["symbol"] == "ETHUSDT" and eth_item["net_pnl_usdt"] == "98"
            assert sol_item["symbol"] == "SOLUSDT" and sol_item["net_pnl_usdt"] == "-41"
            assert sol_item["open_gap_from_prev_account_close_sec"] == 101
            assert len(eth_item["legs"]) == 2
            assert eth_item["mfe_usdt"] == "150"  # (3000-2850)*1

            # 4) PATCH /api/live/cycles/{cycle_key:path}/annotation（URL 编码 cycle_key）
            sol_key_enc = quote(sol_item["cycle_key"], safe="")
            r_ann = await http.patch(
                f"/api/live/cycles/{sol_key_enc}/annotation",
                json={
                    "quality_quadrant": "bad_loss",
                    "tags": ["情绪单", "追高/摸顶"],
                    "planned_risk_usdt": "20",
                    "user_note": "平完 ETH 仅隔 1m41s 就追多 SOL",
                    "is_mistake_flagged": True,
                },
            )
            assert r_ann.status_code == 200, r_ann.text
            ann_data = r_ann.json()
            assert ann_data["quality_quadrant"] == "bad_loss"
            assert ann_data["tags"] == ["情绪单", "追高/摸顶"]
            assert ann_data["planned_risk_usdt"] == "20"
            # -41 / 20 = -2.05R
            assert ann_data["r_multiple"] == "-2.05"
            assert ann_data["is_mistake_flagged"] is True

            # only_mistakes=true 过滤
            r_mistakes = await http.get("/api/live/cycles?days=30&only_mistakes=true")
            assert r_mistakes.json()["total"] == 1
            assert r_mistakes.json()["items"][0]["symbol"] == "SOLUSDT"

            # 5) GET /api/live/summary（全部 USDT 字段为字符串）
            r_sum = await http.get("/api/live/summary?days=30")
            assert r_sum.status_code == 200
            s = r_sum.json()
            assert s["total_cycles"] == 2
            assert s["wins"] == 1 and s["losses"] == 1
            assert s["win_rate"] == 0.5
            assert s["net_pnl_usdt"] == "57"  # 98 - 41
            assert s["gross_realized_pnl_usdt"] == "60"
            assert s["total_fees_usdt"] == "3"
            assert s["short_gap_cycles"] == 1
            assert s["mistake_cycles"] == 1
            assert s["unreviewed_cycles"] == 1
            assert isinstance(s["net_pnl_usdt"], str)

            # 6) POST /api/live/review/export-markdown（严格 ASC 正序 + AI 复盘提示词）
            r_md = await http.post("/api/live/review/export-markdown", json={"days": 30, "include_ai_prompt": True})
            assert r_md.status_code == 200
            md_data = r_md.json()
            assert md_data["cycle_count"] == 2
            md_text = md_data["markdown"]
            assert md_text.index("ETHUSDT") < md_text.index("SOLUSDT")
            assert "1m41s" in md_text
            assert "标准 AI 复盘提示词" in md_text
            assert "-2.05R" in md_text

            # 显式传入 cycle_keys=[] 必须返回 0 笔，绝不回落到 days=30
            r_md_empty = await http.post("/api/live/review/export-markdown", json={"cycle_keys": [], "days": 30})
            assert r_md_empty.status_code == 200
            assert r_md_empty.json()["cycle_count"] == 0

            # 7) POST /api/live/feishu/send-digest（detailed 与 minimal 隐私模式）
            r_fs1 = await http.post("/api/live/feishu/send-digest", json={"days": 1, "privacy_mode": "detailed"})
            assert r_fs1.status_code == 200, r_fs1.text
            fs1 = r_fs1.json()
            assert fs1["ok"] is True
            assert fs1["cycle_count"] == 2
            assert "+57 U" in fs1["preview_text"]

            r_fs2 = await http.post("/api/live/feishu/send-digest", json={"days": 3650, "privacy_mode": "minimal"})
            assert r_fs2.status_code == 200
            fs2 = r_fs2.json()
            assert fs2["title"] == "全量实盘复盘摘要"
            assert "金额已隐藏" in fs2["preview_text"]
            assert "+57 U" not in fs2["preview_text"]
            assert len(feishu_sent_payloads) == 2

        await engine.dispose()

    asyncio.run(run())
