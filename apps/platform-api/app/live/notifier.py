"""飞书复盘摘要推送器（直连，不走币安代理）与时间正序 Markdown 导出器。"""
from __future__ import annotations

import json
import logging
import time
from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
from typing import Any, Iterable
from zoneinfo import ZoneInfo

import httpx

from app.live.db_types import decimal_to_str, normalize_decimal

logger = logging.getLogger(__name__)

ZERO = Decimal("0")
SHORT_GAP_THRESHOLD_SEC = 1800

QUADRANT_LABELS: dict[str, str] = {
    "good_win": "好单赚",
    "good_loss": "好单损",
    "bad_win": "坏单赚",
    "bad_loss": "坏单损",
}


class FeishuDeliveryError(RuntimeError):
    """脱敏后的飞书投递失败异常（绝不暴露 Webhook URL 或 Token）。"""


def format_ts(ms: int | None, tz_name: str = "Asia/Shanghai", *, with_date: bool = True) -> str:
    if ms is None:
        return "持仓中"
    tz = ZoneInfo(tz_name)
    dt = datetime.fromtimestamp(ms / 1000.0, tz=timezone.utc).astimezone(tz)
    return dt.strftime("%Y-%m-%d %H:%M:%S" if with_date else "%H:%M:%S")


def format_duration(sec: int | None) -> str:
    if sec is None:
        return "持仓中"
    total = max(0, int(sec))
    h, rem = divmod(total, 3600)
    m, s = divmod(rem, 60)
    if h > 0:
        return f"{h}h{m}m{s}s" if s else f"{h}h{m}m"
    if m > 0:
        return f"{m}m{s}s"
    return f"{s}s"


def _fmt_usdt(val: Decimal | None, *, signed: bool = False) -> str:
    if val is None:
        return "--"
    q = normalize_decimal(val.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))
    s = format(q, "f")
    if signed and q > 0:
        return f"+{s} U"
    return f"{s} U"


def _parse_json_list(raw: str | list[str] | None) -> list[str]:
    if raw is None:
        return []
    if isinstance(raw, list):
        return [str(x) for x in raw]
    try:
        parsed = json.loads(raw)
        return [str(x) for x in parsed] if isinstance(parsed, list) else []
    except Exception:
        return []


def compute_r_multiple(net_pnl_usdt: Decimal, planned_risk_usdt: Decimal | None) -> str | None:
    if planned_risk_usdt is None or planned_risk_usdt <= 0:
        return None
    r_val = (net_pnl_usdt / planned_risk_usdt).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    return decimal_to_str(r_val)


def is_annotation_reviewed(ann: Any | None) -> bool:
    if ann is None:
        return False
    tags = _parse_json_list(getattr(ann, "tags_json", None))
    note = (getattr(ann, "user_note", "") or "").strip()
    quad = getattr(ann, "quality_quadrant", None)
    mistake = bool(getattr(ann, "is_mistake_flagged", False))
    risk = getattr(ann, "planned_risk_usdt", None)
    return bool(quad or tags or note or mistake or risk is not None)


def summarize_cycles_metrics(
    cycles: Iterable[Any],
    annotations_by_key: dict[str, Any],
) -> dict[str, Any]:
    """统一计算周期汇总指标，供 API /api/live/summary、Markdown 导出与飞书卡片共用。"""
    items = list(cycles)
    total_cycles = len(items)
    open_cycles = sum(1 for c in items if c.lifecycle == "OPEN")
    closed_list = [c for c in items if c.lifecycle == "CLOSED"]
    closed_cycles = len(closed_list)

    wins_list = [c.net_pnl_usdt for c in closed_list if c.net_pnl_usdt > 0]
    losses_list = [c.net_pnl_usdt for c in closed_list if c.net_pnl_usdt < 0]
    wins = len(wins_list)
    losses = len(losses_list)
    win_rate = round(wins / closed_cycles, 4) if closed_cycles > 0 else None

    net_pnl = sum((c.net_pnl_usdt for c in items), ZERO)
    gross_pnl = sum((c.realized_gross_pnl_usdt for c in items), ZERO)
    total_fees = sum((c.confirmed_fees_usdt for c in items), ZERO)
    total_funding = sum((c.signed_funding_usdt for c in items), ZERO)

    # 费用与资金费净损耗占已实现毛波动之和的百分比
    cost_usdt = total_fees + (abs(total_funding) if total_funding < 0 else ZERO)
    abs_gross_sum = sum((abs(c.realized_gross_pnl_usdt) for c in closed_list), ZERO)
    fee_drag_pct = (
        round(float((cost_usdt / abs_gross_sum) * Decimal("100")), 2)
        if abs_gross_sum > 0
        else None
    )

    max_win = max(wins_list) if wins_list else None
    max_loss = min(losses_list) if losses_list else None
    avg_win = (
        (sum(wins_list, ZERO) / Decimal(len(wins_list))).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        if wins_list
        else None
    )
    avg_loss = (
        (sum(losses_list, ZERO) / Decimal(len(losses_list))).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        if losses_list
        else None
    )

    sum_wins = sum(wins_list, ZERO)
    sum_losses_abs = abs(sum(losses_list, ZERO))
    profit_factor = round(float(sum_wins / sum_losses_abs), 2) if sum_losses_abs > 0 else None

    short_gap_cycles = sum(
        1
        for c in items
        if c.open_gap_from_prev_account_close_sec is not None
        and c.open_gap_from_prev_account_close_sec <= SHORT_GAP_THRESHOLD_SEC
    )
    unreviewed_cycles = sum(
        1 for c in items if not is_annotation_reviewed(annotations_by_key.get(c.cycle_key))
    )
    mistake_cycles = sum(
        1
        for c in items
        if annotations_by_key.get(c.cycle_key) is not None
        and bool(annotations_by_key[c.cycle_key].is_mistake_flagged)
    )

    return {
        "total_cycles": total_cycles,
        "open_cycles": open_cycles,
        "closed_cycles": closed_cycles,
        "wins": wins,
        "losses": losses,
        "win_rate": win_rate,
        "net_pnl_usdt": net_pnl,
        "gross_realized_pnl_usdt": gross_pnl,
        "total_fees_usdt": total_fees,
        "total_funding_usdt": total_funding,
        "fee_drag_pct": fee_drag_pct,
        "max_win_usdt": max_win,
        "max_loss_usdt": max_loss,
        "avg_win_usdt": avg_win,
        "avg_loss_usdt": avg_loss,
        "profit_factor": profit_factor,
        "short_gap_cycles": short_gap_cycles,
        "unreviewed_cycles": unreviewed_cycles,
        "mistake_cycles": mistake_cycles,
    }


def export_review_markdown(
    cycles: Iterable[Any],
    legs_by_cycle: dict[str, list[Any]],
    annotations_by_key: dict[str, Any],
    *,
    title: str,
    timezone_name: str = "Asia/Shanghai",
    include_ai_prompt: bool = True,
) -> str:
    """按真实开仓时间严格正序（ASC）导出可一键发给 AI 深度复盘的 Markdown。"""
    ordered = sorted(cycles, key=lambda c: (c.opened_at_ms, c.cycle_key))
    metrics = summarize_cycles_metrics(ordered, annotations_by_key)

    win_rate_str = f"{metrics['win_rate'] * 100:.1f}%" if metrics["win_rate"] is not None else "--"
    fee_drag_str = f"{metrics['fee_drag_pct']:.2f}%" if metrics["fee_drag_pct"] is not None else "--"

    lines: list[str] = [
        f"# {title}",
        "",
        f"> 时区：`{timezone_name}` · 严格按真实开仓时间正序排列（共 {metrics['total_cycles']} 笔）",
        "",
        "## 汇总指标",
        "",
        "| 指标 | 数值 |",
        "|---|---|",
        f"| 总笔数（已平/持仓） | {metrics['total_cycles']} ({metrics['closed_cycles']} / {metrics['open_cycles']}) |",
        f"| 胜率（胜 / 负） | {win_rate_str} ({metrics['wins']} / {metrics['losses']}) |",
        f"| 净盈亏 | {_fmt_usdt(metrics['net_pnl_usdt'], signed=True)} |",
        f"| 已实现毛盈亏 | {_fmt_usdt(metrics['gross_realized_pnl_usdt'], signed=True)} |",
        f"| 确认手续费 | {_fmt_usdt(metrics['total_fees_usdt'])} |",
        f"| 资金费（净） | {_fmt_usdt(metrics['total_funding_usdt'], signed=True)} |",
        f"| 费用损耗占比 | {fee_drag_str} |",
        f"| 短间隔连单（≤30m） | {metrics['short_gap_cycles']} 笔 |",
        f"| 错题本 / 未复盘 | {metrics['mistake_cycles']} / {metrics['unreviewed_cycles']} 笔 |",
        "",
        "## 逐笔交易时间轴（真实开仓正序）",
        "",
    ]

    if not ordered:
        lines.append("_所选范围内暂无成交记录。_")
        lines.append("")

    for idx, c in enumerate(ordered, start=1):
        open_str = format_ts(c.opened_at_ms, timezone_name)
        close_str = format_ts(c.closed_at_ms, timezone_name) if c.closed_at_ms else "持仓中"
        dur_str = format_duration(c.duration_sec)
        lev_str = f"{c.leverage_snapshot}x" if c.leverage_snapshot else "未知杠杆"
        lines.append(
            f"### #{idx} {c.symbol} {c.direction}（{c.position_side} · {lev_str} · {c.lifecycle}）"
        )
        lines.append(f"- **时间**：`{open_str}` → `{close_str}`（持仓 `{dur_str}`）")
        if c.open_gap_from_prev_account_close_sec is not None:
            gap_str = format_duration(c.open_gap_from_prev_account_close_sec)
            warn_tag = " ⚡ **[短间隔防上头预警]**" if c.open_gap_from_prev_account_close_sec <= SHORT_GAP_THRESHOLD_SEC else ""
            lines.append(f"- **距上一笔全账户平仓间隔**：`{gap_str}`{warn_tag}")
        lines.append(
            f"- **仓位与价格**：开仓均价 `{decimal_to_str(c.entry_avg_price)}` · "
            f"平仓均价 `{decimal_to_str(c.exit_avg_price) or '--'}` · "
            f"峰值数量 `{decimal_to_str(c.peak_qty)}` · 峰值名义价值 `{_fmt_usdt(c.peak_notional_usdt)}`"
        )
        mfe_part = _fmt_usdt(c.mfe_usdt, signed=True) if c.mfe_usdt is not None else "--"
        mae_part = _fmt_usdt(c.mae_usdt, signed=True) if c.mae_usdt is not None else "--"
        lines.append(
            f"- **盈亏与浮盈回吐**：净盈亏 **`{_fmt_usdt(c.net_pnl_usdt, signed=True)}`** "
            f"（毛盈亏 `{_fmt_usdt(c.realized_gross_pnl_usdt, signed=True)}` / "
            f"手续费 `{_fmt_usdt(c.confirmed_fees_usdt)}` / "
            f"资金费 `{_fmt_usdt(c.signed_funding_usdt, signed=True)}`） · "
            f"期间最高浮盈 MFE `{mfe_part}` / 最大浮亏 MAE `{mae_part}`"
        )
        flags = _parse_json_list(getattr(c, "quality_flags_json", None))
        if flags:
            lines.append(f"- **数据质量标记**：`{', '.join(flags)}`")

        ann = annotations_by_key.get(c.cycle_key)
        if ann is not None and is_annotation_reviewed(ann):
            quad = QUADRANT_LABELS.get(ann.quality_quadrant or "", "未定性")
            tags = _parse_json_list(ann.tags_json)
            r_mult = compute_r_multiple(c.net_pnl_usdt, ann.planned_risk_usdt)
            mistake_txt = "⭐ 已加入错题本" if ann.is_mistake_flagged else ""
            meta_parts = [f"定性：`{quad}`"]
            if tags:
                meta_parts.append(f"标签：`{', '.join(tags)}`")
            if ann.planned_risk_usdt is not None:
                meta_parts.append(f"计划风险：`{_fmt_usdt(ann.planned_risk_usdt)}`（`{r_mult}R`）")
            if mistake_txt:
                meta_parts.append(mistake_txt)
            lines.append(f"- **人工复盘**：{' · '.join(meta_parts)}")
            if (ann.user_note or "").strip():
                lines.append(f"  - 笔记：{ann.user_note.strip()}")

        legs = sorted(legs_by_cycle.get(c.cycle_key, []), key=lambda lg: (lg.event_time_ms, lg.leg_seq))
        if legs:
            lines.append("")
            lines.append("| 时间 | 动作 | 方向 | 数量 | 成交价 | 已实现盈亏 | 手续费 |")
            lines.append("|---|---|---|---|---|---|---|")
            for lg in legs:
                fee_txt = (
                    f"{decimal_to_str(lg.allocated_fee_usdt)} U"
                    if lg.allocated_fee_usdt is not None
                    else f"{decimal_to_str(lg.allocated_fee_native)} {lg.fee_asset} (缺换汇)"
                )
                lines.append(
                    f"| {format_ts(lg.event_time_ms, timezone_name, with_date=False)} "
                    f"| {lg.leg_role} | {lg.side} | {decimal_to_str(lg.qty)} "
                    f"| {decimal_to_str(lg.price)} | {decimal_to_str(lg.realized_pnl_usdt)} | {fee_txt} |"
                )
        lines.append("")

    if include_ai_prompt:
        lines.extend(
            [
                "---",
                "## 标准 AI 复盘提示词",
                "",
                "请严格按以上**真实开仓时间正序**记录，帮我做一次不留情面、可直接执行的复盘：",
                "1. **情绪连单诊断**：重点核查所有「距上一笔平仓 ≤30 分钟」的交易，指出是否存在止损/回吐后的报复性反手或追单多米诺效应；",
                "2. **浮盈回吐与止盈止损**：对比每笔交易的最高浮盈 `MFE` 与最终 `净盈亏`，找出最大回吐原因并给出下次可落地的保护规则；",
                "3. **错题归因与成本控制**：分析手续费+资金费损耗占比是否过高（是否存在高频磨损），结合我的复盘标签归纳核心错误模式；",
                "4. **明日硬约束**：给我提炼**不超过 3 条**可在下一笔开仓前 10 秒内逐项打勾执行的硬规则。",
                "",
            ]
        )

    return "\n".join(lines).strip() + "\n"


class FeishuReviewNotifier:
    """飞书私密复盘卡片推送器（强制直连 trust_env=False，严格校验 code==0 / StatusCode==0）。"""

    def __init__(
        self,
        webhook_url: str,
        *,
        timeout_sec: float = 15.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._webhook_url = (webhook_url or "").strip()
        self._timeout = httpx.Timeout(timeout_sec, connect=min(10.0, timeout_sec))
        self._transport = transport

    def build_digest_card(
        self,
        cycles: Iterable[Any],
        annotations_by_key: dict[str, Any],
        *,
        title: str,
        timezone_name: str = "Asia/Shanghai",
        privacy_mode: str = "detailed",
    ) -> tuple[dict[str, Any], str]:
        ordered = sorted(cycles, key=lambda c: (c.opened_at_ms, c.cycle_key))
        metrics = summarize_cycles_metrics(ordered, annotations_by_key)
        minimal = (privacy_mode or "detailed").strip().lower() == "minimal"

        win_rate_txt = f"{metrics['win_rate'] * 100:.1f}%" if metrics["win_rate"] is not None else "--"
        if minimal:
            pnl_txt = "盈利 (金额已隐藏)" if metrics["net_pnl_usdt"] > 0 else (
                "亏损 (金额已隐藏)" if metrics["net_pnl_usdt"] < 0 else "持平 (金额已隐藏)"
            )
            fee_txt = "已隐藏"
        else:
            pnl_txt = _fmt_usdt(metrics["net_pnl_usdt"], signed=True)
            fee_drag = f" ({metrics['fee_drag_pct']:.1f}%)" if metrics["fee_drag_pct"] is not None else ""
            fee_txt = (
                f"手续费 {_fmt_usdt(metrics['total_fees_usdt'])} / "
                f"资金费 {_fmt_usdt(metrics['total_funding_usdt'], signed=True)}{fee_drag}"
            )

        summary_lines = [
            f"**总笔数**：{metrics['total_cycles']} 笔（已平 {metrics['closed_cycles']} · 持仓 {metrics['open_cycles']}）",
            f"**胜率**：{win_rate_txt}（{metrics['wins']} 胜 / {metrics['losses']} 负）",
            f"**净盈亏**：{pnl_txt}",
            f"**费用损耗**：{fee_txt}",
            f"**行为体检**：≤30m 短间隔连单 **{metrics['short_gap_cycles']}** 笔 · 错题 **{metrics['mistake_cycles']}** 笔 · 未写复盘 **{metrics['unreviewed_cycles']}** 笔",
        ]

        trade_lines: list[str] = []
        for idx, c in enumerate(ordered[:15], start=1):
            t_open = format_ts(c.opened_at_ms, timezone_name, with_date=False)
            dur = format_duration(c.duration_sec)
            gap_note = ""
            if (
                c.open_gap_from_prev_account_close_sec is not None
                and c.open_gap_from_prev_account_close_sec <= SHORT_GAP_THRESHOLD_SEC
            ):
                gap_note = f" ⚡距上笔 {format_duration(c.open_gap_from_prev_account_close_sec)}"
            if minimal:
                outcome = "盈" if c.net_pnl_usdt > 0 else ("亏" if c.net_pnl_usdt < 0 else "平")
                pnl_item = f"{outcome} (***)"
            else:
                mfe_hint = f" · MFE {_fmt_usdt(c.mfe_usdt, signed=True)}" if c.mfe_usdt is not None else ""
                pnl_item = f"{_fmt_usdt(c.net_pnl_usdt, signed=True)}{mfe_hint}"
            trade_lines.append(
                f"{idx}. `{t_open}` **{c.symbol}** {c.direction} ({dur}) → {pnl_item}{gap_note}"
            )
        if len(ordered) > 15:
            trade_lines.append(f"…其余 {len(ordered) - 15} 笔请打开本机 `/live` 查看完整时间轴")
        if not ordered:
            trade_lines.append("本区间暂无实盘成交记录。")

        body_md = "\n".join(summary_lines) + "\n\n**时间正序明细**\n" + "\n".join(trade_lines)

        if metrics["total_cycles"] == 0:
            template_color = "blue"
        elif metrics["net_pnl_usdt"] >= 0:
            template_color = "green"
        else:
            template_color = "red"

        card = {
            "config": {"wide_screen_mode": True},
            "header": {
                "template": template_color,
                "title": {"tag": "plain_text", "content": f"📊 {title}"},
            },
            "elements": [
                {"tag": "div", "text": {"tag": "lark_md", "content": body_md}},
                {
                    "tag": "note",
                    "elements": [
                        {
                            "tag": "plain_text",
                            "content": f"Market Replay 实盘复盘 · 打开 http://localhost:3000/live 完善复盘笔记（未复盘 {metrics['unreviewed_cycles']} 笔）",
                        }
                    ],
                },
            ],
        }
        payload = {"msg_type": "interactive", "card": card}
        return payload, body_md

    async def send_payload(self, payload: dict[str, Any]) -> None:
        if not self._webhook_url:
            raise FeishuDeliveryError("未配置 LIVE_FEISHU_WEBHOOK_URL")

        client_kwargs: dict[str, Any] = {
            "trust_env": False,
            "timeout": self._timeout,
        }
        if self._transport is not None:
            client_kwargs["transport"] = self._transport

        try:
            async with httpx.AsyncClient(**client_kwargs) as client:
                resp = await client.post(self._webhook_url, json=payload)
        except httpx.HTTPError as exc:
            # 严禁暴露 webhook URL 或 token
            logger.error("Feishu direct post network error: %s", type(exc).__name__)
            raise FeishuDeliveryError(f"飞书直连网络错误: {type(exc).__name__}") from None

        try:
            body = resp.json()
        except ValueError:
            body = None

        is_ok = (
            resp.status_code == 200
            and isinstance(body, dict)
            and (body.get("code") == 0 or body.get("StatusCode") == 0)
        )
        if not is_ok:
            err_code = None
            err_msg = "non-zero response"
            if isinstance(body, dict):
                err_code = body.get("code") if "code" in body else body.get("StatusCode")
                err_msg = str(body.get("msg") or body.get("StatusMessage") or err_msg)[:120]
            logger.warning(
                "Feishu webhook rejected message: http=%s code=%s msg=%s",
                resp.status_code,
                err_code,
                err_msg,
            )
            raise FeishuDeliveryError(
                f"飞书推送被拒绝 (HTTP {resp.status_code}, code={err_code}): {err_msg}"
            )

    async def send_review_digest(
        self,
        cycles: Iterable[Any],
        annotations_by_key: dict[str, Any],
        *,
        title: str,
        timezone_name: str = "Asia/Shanghai",
        privacy_mode: str = "detailed",
    ) -> dict[str, Any]:
        cycle_list = list(cycles)
        payload, preview_text = self.build_digest_card(
            cycle_list,
            annotations_by_key,
            title=title,
            timezone_name=timezone_name,
            privacy_mode=privacy_mode,
        )
        await self.send_payload(payload)
        return {
            "ok": True,
            "sent_at_ms": int(time.time() * 1000),
            "cycle_count": len(cycle_list),
            "title": title,
            "preview_text": preview_text,
        }
