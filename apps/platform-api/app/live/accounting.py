"""纯 Decimal 双向持仓（Hedge Mode）与单向持仓（One-way Mode）会计聚合引擎。

核心不变量：
- 全链路使用 Decimal（零 float 参与金额/数量/均价/盈亏计算）；
- Hedge 模式按 (symbol, position_side) 将 LONG 与 SHORT 完全独立分桶，同币对冲互不污染；
- One-way 模式跨零翻转采用精确整数原生刻度 floor 拆分手续费，保证零负腿且严格守恒；
- 非 USDT 佣金（如 BNB）缺少换汇价时安全保留原币并标 fee_conversion_gap，不崩溃；
- FUNDING_FEE 按历史持仓区间归属，双向同时持仓无分向证据时归入未分摊池，绝不胡乱拆分；
- 开仓间隔严格在开仓时刻（causal at OPEN）计算，自动暴露情绪连单链条；
- 自动核对 Σ 周期净盈亏 + 未分摊资金费 == Σ income(REALIZED_PNL + COMMISSION + FUNDING_FEE)。
"""
from __future__ import annotations

from dataclasses import dataclass, field
from decimal import Decimal
from fractions import Fraction
from typing import Any, Iterable

from app.live.db_types import normalize_decimal, quantize_decimal

ZERO = Decimal("0")
RECONCILE_TOLERANCE_USDT = Decimal("0.01")
QTY_TOLERANCE = Decimal("0.00000001")
ECONOMIC_INCOME_TYPES: frozenset[str] = frozenset({"REALIZED_PNL", "COMMISSION", "FUNDING_FEE"})


@dataclass(frozen=True)
class RawFillRecord:
    raw_fill_id: int
    symbol: str
    exchange_trade_id: int
    position_side: str  # "LONG" | "SHORT" | "BOTH"
    side: str  # "BUY" | "SELL"
    price: Decimal
    qty: Decimal
    realized_pnl: Decimal
    commission: Decimal
    commission_asset: str
    commission_usdt: Decimal | None
    event_time_ms: int


@dataclass(frozen=True)
class RawIncomeRecord:
    symbol: str
    income_type: str
    tran_id: str
    asset: str
    income: Decimal
    income_usdt: Decimal | None
    event_time_ms: int


@dataclass
class ComputedLeg:
    cycle_key: str
    raw_fill_id: int
    leg_seq: int
    leg_role: str  # "OPEN" | "ADD" | "REDUCE" | "CLOSE"
    side: str  # "BUY" | "SELL"
    qty: Decimal
    price: Decimal
    realized_pnl_usdt: Decimal
    allocated_fee_native: Decimal
    fee_asset: str
    allocated_fee_usdt: Decimal | None
    fee_conversion_gap: bool
    event_time_ms: int


@dataclass
class ComputedCycle:
    cycle_key: str
    symbol: str
    position_side: str  # "LONG" | "SHORT" | "BOTH"
    direction: str  # "LONG" | "SHORT"
    lifecycle: str  # "OPEN" | "CLOSED"
    origin_type: str  # "clean_open" | "truncated_open" | "flip_open"
    opened_at_ms: int
    closed_at_ms: int | None
    duration_sec: int | None
    open_gap_from_prev_account_close_sec: int | None
    open_gap_from_prev_symbol_close_sec: int | None
    entry_avg_price: Decimal
    exit_avg_price: Decimal | None
    peak_qty: Decimal
    remaining_qty: Decimal
    peak_notional_usdt: Decimal
    leverage_snapshot: int | None
    realized_gross_pnl_usdt: Decimal
    confirmed_fees_usdt: Decimal
    signed_funding_usdt: Decimal
    net_pnl_usdt: Decimal
    mfe_usdt: Decimal | None = None
    mae_usdt: Decimal | None = None
    mfe_source: str | None = None
    quality_flags: list[str] = field(default_factory=list)
    legs: list[ComputedLeg] = field(default_factory=list)


@dataclass
class ReconciliationSummary:
    cycles_net_pnl_usdt: Decimal
    income_net_total_usdt: Decimal
    unallocated_funding_usdt: Decimal
    diff_usdt: Decimal
    matched: bool
    open_positions_matched: bool
    warnings: list[str] = field(default_factory=list)


@dataclass
class ReplayResult:
    cycles: list[ComputedCycle]
    reconciliation: ReconciliationSummary


def split_fee_integer_floor(
    total_fee: Decimal,
    part_qty: Decimal,
    total_qty: Decimal,
) -> tuple[Decimal, Decimal]:
    """按精确整数原生最小刻度 floor 拆分跨零翻转手续费，保证两腿均不反向且严格守恒。"""
    fee = normalize_decimal(total_fee)
    if fee == 0 or total_qty <= 0 or part_qty <= 0:
        return ZERO, fee
    if part_qty >= total_qty:
        return fee, ZERO

    sign = -1 if fee < 0 else 1
    abs_fee = abs(fee)
    exp = abs_fee.as_tuple().exponent
    assert isinstance(exp, int)
    quantum_exp = max(-12, min(exp, -8))
    quantum = Decimal(1).scaleb(quantum_exp)
    total_units = int((abs_fee / quantum).to_integral_exact())

    ratio = Fraction(part_qty) / Fraction(total_qty)
    first_units = (total_units * ratio.numerator) // ratio.denominator
    first_units = max(0, min(total_units, first_units))
    second_units = total_units - first_units

    first = normalize_decimal(Decimal(first_units) * quantum * sign)
    second = normalize_decimal(Decimal(second_units) * quantum * sign)
    return first, second


def _resolve_fill_fee_usdt(fill: RawFillRecord) -> tuple[Decimal | None, bool]:
    asset = (fill.commission_asset or "").strip().upper()
    if asset == "USDT":
        val = fill.commission_usdt if fill.commission_usdt is not None else fill.commission
        return quantize_decimal(val, 12), False
    if fill.commission == 0:
        return ZERO, False
    if fill.commission_usdt is not None:
        return quantize_decimal(fill.commission_usdt, 12), False
    return None, True


def _resolve_income_usdt(inc: RawIncomeRecord) -> Decimal | None:
    if (inc.asset or "").strip().upper() == "USDT":
        return quantize_decimal(inc.income, 12)
    if inc.income == 0:
        return ZERO
    if inc.income_usdt is not None:
        return quantize_decimal(inc.income_usdt, 12)
    return None


@dataclass
class _ActiveCycleBuilder:
    cycle_key: str
    symbol: str
    position_side: str
    direction: str
    origin_type: str
    opened_at_ms: int
    open_qty: Decimal = ZERO
    peak_qty: Decimal = ZERO
    peak_notional: Decimal = ZERO
    entry_qty_sum: Decimal = ZERO
    entry_notional_sum: Decimal = ZERO
    exit_qty_sum: Decimal = ZERO
    exit_notional_sum: Decimal = ZERO
    realized_gross_pnl: Decimal = ZERO
    confirmed_fees: Decimal = ZERO
    closed_at_ms: int | None = None
    flags: set[str] = field(default_factory=set)
    legs: list[ComputedLeg] = field(default_factory=list)

    def current_entry_avg(self) -> Decimal:
        if self.entry_qty_sum > 0:
            return quantize_decimal(self.entry_notional_sum / self.entry_qty_sum, 12)
        if self.legs:
            return quantize_decimal(self.legs[0].price, 12)
        return ZERO

    def add_leg(
        self,
        *,
        raw_fill_id: int,
        leg_seq: int,
        leg_role: str,
        side: str,
        qty: Decimal,
        price: Decimal,
        realized_pnl_usdt: Decimal,
        allocated_fee_native: Decimal,
        fee_asset: str,
        allocated_fee_usdt: Decimal | None,
        fee_conversion_gap: bool,
        event_time_ms: int,
    ) -> None:
        qty_q = quantize_decimal(qty, 12)
        price_q = quantize_decimal(price, 12)
        rpnl_q = quantize_decimal(realized_pnl_usdt, 12)
        fee_nat_q = quantize_decimal(allocated_fee_native, 12)
        fee_u_q = quantize_decimal(allocated_fee_usdt, 12) if allocated_fee_usdt is not None else None

        leg = ComputedLeg(
            cycle_key=self.cycle_key,
            raw_fill_id=raw_fill_id,
            leg_seq=leg_seq,
            leg_role=leg_role,
            side=side,
            qty=qty_q,
            price=price_q,
            realized_pnl_usdt=rpnl_q,
            allocated_fee_native=fee_nat_q,
            fee_asset=fee_asset,
            allocated_fee_usdt=fee_u_q,
            fee_conversion_gap=fee_conversion_gap,
            event_time_ms=event_time_ms,
        )
        self.legs.append(leg)

        if leg_role in ("OPEN", "ADD"):
            self.open_qty = normalize_decimal(self.open_qty + qty_q)
            self.entry_qty_sum = normalize_decimal(self.entry_qty_sum + qty_q)
            self.entry_notional_sum = normalize_decimal(self.entry_notional_sum + qty_q * price_q)
            if self.open_qty > self.peak_qty:
                self.peak_qty = self.open_qty
            cur_notional = quantize_decimal(self.open_qty * self.current_entry_avg(), 12)
            if cur_notional > self.peak_notional:
                self.peak_notional = cur_notional
        else:
            self.exit_qty_sum = normalize_decimal(self.exit_qty_sum + qty_q)
            self.exit_notional_sum = normalize_decimal(self.exit_notional_sum + qty_q * price_q)
            if self.open_qty >= qty_q:
                self.open_qty = normalize_decimal(self.open_qty - qty_q)
            else:
                self.open_qty = ZERO
                self.flags.add("truncated_history_open")
            if self.peak_qty < self.exit_qty_sum:
                self.peak_qty = self.exit_qty_sum
            est_notional = quantize_decimal(self.peak_qty * self.current_entry_avg(), 12)
            if est_notional > self.peak_notional:
                self.peak_notional = est_notional

        self.realized_gross_pnl = quantize_decimal(self.realized_gross_pnl + rpnl_q, 12)
        if fee_u_q is not None:
            self.confirmed_fees = quantize_decimal(self.confirmed_fees + fee_u_q, 12)
        if fee_conversion_gap:
            self.flags.add("fee_conversion_gap")
        if leg_role == "CLOSE":
            self.closed_at_ms = event_time_ms

    def finalize(self) -> ComputedCycle:
        is_closed = self.closed_at_ms is not None and self.open_qty == 0
        lifecycle = "CLOSED" if is_closed else "OPEN"
        duration_sec = (
            max(0, (self.closed_at_ms - self.opened_at_ms) // 1000)
            if is_closed and self.closed_at_ms is not None
            else None
        )
        # 若为截断历史（仅有平仓腿无开仓腿），尝试用 realized_pnl 反推开仓均价
        if self.entry_qty_sum > 0:
            entry_avg = quantize_decimal(self.entry_notional_sum / self.entry_qty_sum, 12)
        elif self.exit_qty_sum > 0:
            exit_avg_tmp = self.exit_notional_sum / self.exit_qty_sum
            if self.direction == "LONG":
                est = exit_avg_tmp - (self.realized_gross_pnl / self.exit_qty_sum)
            else:
                est = exit_avg_tmp + (self.realized_gross_pnl / self.exit_qty_sum)
            entry_avg = quantize_decimal(est if est > 0 else exit_avg_tmp, 12)
        else:
            entry_avg = ZERO

        exit_avg = (
            quantize_decimal(self.exit_notional_sum / self.exit_qty_sum, 12)
            if self.exit_qty_sum > 0
            else None
        )
        peak_notional = self.peak_notional
        if peak_notional == 0 and self.peak_qty > 0 and entry_avg > 0:
            peak_notional = quantize_decimal(self.peak_qty * entry_avg, 12)

        net_pnl = quantize_decimal(self.realized_gross_pnl - self.confirmed_fees, 12)
        return ComputedCycle(
            cycle_key=self.cycle_key,
            symbol=self.symbol,
            position_side=self.position_side,
            direction=self.direction,
            lifecycle=lifecycle,
            origin_type=self.origin_type,
            opened_at_ms=self.opened_at_ms,
            closed_at_ms=self.closed_at_ms if is_closed else None,
            duration_sec=duration_sec,
            open_gap_from_prev_account_close_sec=None,
            open_gap_from_prev_symbol_close_sec=None,
            entry_avg_price=entry_avg,
            exit_avg_price=exit_avg,
            peak_qty=quantize_decimal(self.peak_qty, 12),
            remaining_qty=quantize_decimal(self.open_qty, 12),
            peak_notional_usdt=quantize_decimal(peak_notional, 12),
            leverage_snapshot=None,
            realized_gross_pnl_usdt=quantize_decimal(self.realized_gross_pnl, 12),
            confirmed_fees_usdt=quantize_decimal(self.confirmed_fees, 12),
            signed_funding_usdt=ZERO,
            net_pnl_usdt=net_pnl,
            quality_flags=sorted(self.flags),
            legs=list(self.legs),
        )


def _make_cycle_key(
    account_label: str,
    symbol: str,
    position_side: str,
    opened_at_ms: int,
    exchange_trade_id: int,
    leg_seq: int = 0,
) -> str:
    return f"{account_label}:{symbol}:{position_side}:{opened_at_ms}:{exchange_trade_id}:{leg_seq}"


def replay_account_cycles(
    *,
    account_label: str,
    fills: Iterable[RawFillRecord],
    incomes: Iterable[RawIncomeRecord] = (),
    live_position_risks: Iterable[dict[str, Any]] | None = None,
) -> ReplayResult:
    """将原始成交与资金流重放为完整的持仓周期与对账结论。"""
    sorted_fills = sorted(
        fills,
        key=lambda f: (f.event_time_ms, f.exchange_trade_id, f.raw_fill_id),
    )

    # 分桶状态机：(symbol, bucket_side) -> active builder
    active_buckets: dict[tuple[str, str], _ActiveCycleBuilder] = {}
    # One-way 模式记录带符号仓位：>0 LONG, <0 SHORT
    oneway_signed_qty: dict[str, Decimal] = {}
    finished_builders: list[_ActiveCycleBuilder] = []

    for fill in sorted_fills:
        sym = fill.symbol.upper()
        pos_side = (fill.position_side or "BOTH").upper()
        if pos_side not in ("LONG", "SHORT", "BOTH"):
            pos_side = "BOTH"
        side = fill.side.upper()
        fee_usdt, fee_gap = _resolve_fill_fee_usdt(fill)
        fee_asset = (fill.commission_asset or "USDT").upper()

        if pos_side in ("LONG", "SHORT"):
            # ── Hedge Mode 独立分桶 ──
            bucket_key = (sym, pos_side)
            is_opening_side = (pos_side == "LONG" and side == "BUY") or (
                pos_side == "SHORT" and side == "SELL"
            )
            active = active_buckets.get(bucket_key)

            if is_opening_side:
                if active is None:
                    ckey = _make_cycle_key(
                        account_label, sym, pos_side, fill.event_time_ms, fill.exchange_trade_id, 0
                    )
                    active = _ActiveCycleBuilder(
                        cycle_key=ckey,
                        symbol=sym,
                        position_side=pos_side,
                        direction=pos_side,
                        origin_type="clean_open",
                        opened_at_ms=fill.event_time_ms,
                    )
                    active_buckets[bucket_key] = active
                    role = "OPEN"
                else:
                    role = "ADD"
                active.add_leg(
                    raw_fill_id=fill.raw_fill_id,
                    leg_seq=0,
                    leg_role=role,
                    side=side,
                    qty=fill.qty,
                    price=fill.price,
                    realized_pnl_usdt=fill.realized_pnl,
                    allocated_fee_native=fill.commission,
                    fee_asset=fee_asset,
                    allocated_fee_usdt=fee_usdt,
                    fee_conversion_gap=fee_gap,
                    event_time_ms=fill.event_time_ms,
                )
            else:
                # 减仓或平仓
                if active is None:
                    # 窗口前已开仓（截断历史），单独建一个已平仓截断周期不丢账
                    ckey = _make_cycle_key(
                        account_label, sym, pos_side, fill.event_time_ms, fill.exchange_trade_id, 0
                    )
                    trunc = _ActiveCycleBuilder(
                        cycle_key=ckey,
                        symbol=sym,
                        position_side=pos_side,
                        direction=pos_side,
                        origin_type="truncated_open",
                        opened_at_ms=fill.event_time_ms,
                        flags={"truncated_history_open"},
                    )
                    trunc.add_leg(
                        raw_fill_id=fill.raw_fill_id,
                        leg_seq=0,
                        leg_role="CLOSE",
                        side=side,
                        qty=fill.qty,
                        price=fill.price,
                        realized_pnl_usdt=fill.realized_pnl,
                        allocated_fee_native=fill.commission,
                        fee_asset=fee_asset,
                        allocated_fee_usdt=fee_usdt,
                        fee_conversion_gap=fee_gap,
                        event_time_ms=fill.event_time_ms,
                    )
                    finished_builders.append(trunc)
                else:
                    if fill.qty < active.open_qty:
                        role = "REDUCE"
                    else:
                        role = "CLOSE"
                        if fill.qty > active.open_qty:
                            active.origin_type = "truncated_open"
                            active.flags.add("truncated_history_open")
                    active.add_leg(
                        raw_fill_id=fill.raw_fill_id,
                        leg_seq=0,
                        leg_role=role,
                        side=side,
                        qty=fill.qty,
                        price=fill.price,
                        realized_pnl_usdt=fill.realized_pnl,
                        allocated_fee_native=fill.commission,
                        fee_asset=fee_asset,
                        allocated_fee_usdt=fee_usdt,
                        fee_conversion_gap=fee_gap,
                        event_time_ms=fill.event_time_ms,
                    )
                    if role == "CLOSE":
                        finished_builders.append(active)
                        del active_buckets[bucket_key]
        else:
            # ── One-way Mode ("BOTH") ──
            bucket_key = (sym, "BOTH")
            cur_signed = oneway_signed_qty.get(sym, ZERO)
            delta = fill.qty if side == "BUY" else -fill.qty
            active = active_buckets.get(bucket_key)

            if cur_signed == 0:
                direction = "LONG" if delta > 0 else "SHORT"
                ckey = _make_cycle_key(
                    account_label, sym, "BOTH", fill.event_time_ms, fill.exchange_trade_id, 0
                )
                active = _ActiveCycleBuilder(
                    cycle_key=ckey,
                    symbol=sym,
                    position_side="BOTH",
                    direction=direction,
                    origin_type="clean_open",
                    opened_at_ms=fill.event_time_ms,
                )
                active.add_leg(
                    raw_fill_id=fill.raw_fill_id,
                    leg_seq=0,
                    leg_role="OPEN",
                    side=side,
                    qty=fill.qty,
                    price=fill.price,
                    realized_pnl_usdt=fill.realized_pnl,
                    allocated_fee_native=fill.commission,
                    fee_asset=fee_asset,
                    allocated_fee_usdt=fee_usdt,
                    fee_conversion_gap=fee_gap,
                    event_time_ms=fill.event_time_ms,
                )
                active_buckets[bucket_key] = active
                oneway_signed_qty[sym] = normalize_decimal(delta)
            elif (cur_signed > 0 and delta > 0) or (cur_signed < 0 and delta < 0):
                assert active is not None
                active.add_leg(
                    raw_fill_id=fill.raw_fill_id,
                    leg_seq=0,
                    leg_role="ADD",
                    side=side,
                    qty=fill.qty,
                    price=fill.price,
                    realized_pnl_usdt=fill.realized_pnl,
                    allocated_fee_native=fill.commission,
                    fee_asset=fee_asset,
                    allocated_fee_usdt=fee_usdt,
                    fee_conversion_gap=fee_gap,
                    event_time_ms=fill.event_time_ms,
                )
                oneway_signed_qty[sym] = normalize_decimal(cur_signed + delta)
            else:
                # 反向成交：减仓 / 平仓 / 跨零翻转
                assert active is not None
                abs_open = abs(cur_signed)
                abs_delta = abs(delta)
                if abs_delta < abs_open:
                    active.add_leg(
                        raw_fill_id=fill.raw_fill_id,
                        leg_seq=0,
                        leg_role="REDUCE",
                        side=side,
                        qty=fill.qty,
                        price=fill.price,
                        realized_pnl_usdt=fill.realized_pnl,
                        allocated_fee_native=fill.commission,
                        fee_asset=fee_asset,
                        allocated_fee_usdt=fee_usdt,
                        fee_conversion_gap=fee_gap,
                        event_time_ms=fill.event_time_ms,
                    )
                    oneway_signed_qty[sym] = normalize_decimal(cur_signed + delta)
                elif abs_delta == abs_open:
                    active.add_leg(
                        raw_fill_id=fill.raw_fill_id,
                        leg_seq=0,
                        leg_role="CLOSE",
                        side=side,
                        qty=fill.qty,
                        price=fill.price,
                        realized_pnl_usdt=fill.realized_pnl,
                        allocated_fee_native=fill.commission,
                        fee_asset=fee_asset,
                        allocated_fee_usdt=fee_usdt,
                        fee_conversion_gap=fee_gap,
                        event_time_ms=fill.event_time_ms,
                    )
                    finished_builders.append(active)
                    del active_buckets[bucket_key]
                    oneway_signed_qty[sym] = ZERO
                else:
                    # 跨零翻转：leg_seq=0 平掉旧仓，leg_seq=1 开新反向仓
                    close_qty = abs_open
                    open_qty = normalize_decimal(abs_delta - abs_open)
                    close_fee_nat, open_fee_nat = split_fee_integer_floor(
                        fill.commission, close_qty, fill.qty
                    )
                    if fee_usdt is not None:
                        close_fee_u, open_fee_u = split_fee_integer_floor(
                            fee_usdt, close_qty, fill.qty
                        )
                    else:
                        close_fee_u, open_fee_u = None, None

                    active.add_leg(
                        raw_fill_id=fill.raw_fill_id,
                        leg_seq=0,
                        leg_role="CLOSE",
                        side=side,
                        qty=close_qty,
                        price=fill.price,
                        realized_pnl_usdt=fill.realized_pnl,
                        allocated_fee_native=close_fee_nat,
                        fee_asset=fee_asset,
                        allocated_fee_usdt=close_fee_u,
                        fee_conversion_gap=fee_gap,
                        event_time_ms=fill.event_time_ms,
                    )
                    finished_builders.append(active)

                    new_dir = "LONG" if delta > 0 else "SHORT"
                    new_ckey = _make_cycle_key(
                        account_label, sym, "BOTH", fill.event_time_ms, fill.exchange_trade_id, 1
                    )
                    new_active = _ActiveCycleBuilder(
                        cycle_key=new_ckey,
                        symbol=sym,
                        position_side="BOTH",
                        direction=new_dir,
                        origin_type="flip_open",
                        opened_at_ms=fill.event_time_ms,
                    )
                    new_active.add_leg(
                        raw_fill_id=fill.raw_fill_id,
                        leg_seq=1,
                        leg_role="OPEN",
                        side=side,
                        qty=open_qty,
                        price=fill.price,
                        realized_pnl_usdt=ZERO,
                        allocated_fee_native=open_fee_nat,
                        fee_asset=fee_asset,
                        allocated_fee_usdt=open_fee_u,
                        fee_conversion_gap=fee_gap,
                        event_time_ms=fill.event_time_ms,
                    )
                    active_buckets[bucket_key] = new_active
                    oneway_signed_qty[sym] = normalize_decimal(cur_signed + delta)

    # 汇总所有已完成和当前未平仓的周期
    all_builders = finished_builders + list(active_buckets.values())
    cycles = [b.finalize() for b in all_builders]
    cycles.sort(key=lambda c: (c.opened_at_ms, c.cycle_key))

    # ── 分配 FUNDING_FEE（按历史持仓区间，双向同时持仓时进未分摊池） ──
    income_list = list(incomes)
    unallocated_funding = ZERO
    warnings: list[str] = []

    for inc in income_list:
        if inc.income_type != "FUNDING_FEE":
            continue
        amt_usdt = _resolve_income_usdt(inc)
        if amt_usdt is None:
            warnings.append(f"资金费 {inc.tran_id} ({inc.asset}) 缺少 USDT 换汇价，未计入对账")
            continue
        inc_sym = inc.symbol.upper()
        t_ms = inc.event_time_ms
        candidates = [
            c
            for c in cycles
            if c.symbol == inc_sym
            and c.opened_at_ms <= t_ms
            and (c.closed_at_ms is None or t_ms <= c.closed_at_ms)
        ]
        if len(candidates) == 1:
            target = candidates[0]
            target.signed_funding_usdt = quantize_decimal(target.signed_funding_usdt + amt_usdt, 12)
            target.net_pnl_usdt = quantize_decimal(
                target.realized_gross_pnl_usdt - target.confirmed_fees_usdt + target.signed_funding_usdt,
                12,
            )
        elif len(candidates) > 1:
            unallocated_funding = quantize_decimal(unallocated_funding + amt_usdt, 12)
            for c in candidates:
                if "ambiguous_hedge_funding" not in c.quality_flags:
                    c.quality_flags.append("ambiguous_hedge_funding")
                    c.quality_flags.sort()
        else:
            unallocated_funding = quantize_decimal(unallocated_funding + amt_usdt, 12)

    if unallocated_funding != 0:
        warnings.append(
            f"存在 {unallocated_funding} USDT 未定向归属资金费（双向同时持仓或早于回补窗口），已单列展示"
        )

    # ── 严格按开仓时刻（causal at OPEN）计算跨品种与同品种平仓间隔 ──
    closed_all: list[tuple[int, str, str]] = [
        (c.closed_at_ms, c.symbol, c.cycle_key)
        for c in cycles
        if c.closed_at_ms is not None
    ]
    for cycle in cycles:
        prev_acct = [
            ts for ts, _sym, ckey in closed_all if ckey != cycle.cycle_key and ts <= cycle.opened_at_ms
        ]
        if prev_acct:
            cycle.open_gap_from_prev_account_close_sec = max(
                0, (cycle.opened_at_ms - max(prev_acct)) // 1000
            )
        prev_sym = [
            ts
            for ts, sym, ckey in closed_all
            if ckey != cycle.cycle_key and sym == cycle.symbol and ts <= cycle.opened_at_ms
        ]
        if prev_sym:
            cycle.open_gap_from_prev_symbol_close_sec = max(
                0, (cycle.opened_at_ms - max(prev_sym)) // 1000
            )

    # ── 对账：Σ cycle 净盈亏 + 未分摊资金费 == Σ income(REALIZED_PNL + COMMISSION + FUNDING_FEE) ──
    cycles_net_total = quantize_decimal(sum((c.net_pnl_usdt for c in cycles), ZERO), 12)
    income_net_total = ZERO
    income_fx_gaps = 0
    for inc in income_list:
        if inc.income_type not in ECONOMIC_INCOME_TYPES:
            continue
        amt = _resolve_income_usdt(inc)
        if amt is None:
            income_fx_gaps += 1
            continue
        income_net_total = quantize_decimal(income_net_total + amt, 12)

    if income_fx_gaps > 0:
        warnings.append(f"有 {income_fx_gaps} 条非 USDT 现金流缺少换汇价，对账可能存在小幅差额")

    if any("fee_conversion_gap" in c.quality_flags for c in cycles):
        warnings.append("部分非 USDT 手续费（如 BNB）缺少同刻 USDT 换汇价，已保留原币并标 fee_conversion_gap")

    diff_usdt = quantize_decimal((cycles_net_total + unallocated_funding) - income_net_total, 12)
    matched = abs(diff_usdt) <= RECONCILE_TOLERANCE_USDT
    if not matched and income_list:
        warnings.append(
            f"周期净盈亏+未分摊资金费 ({cycles_net_total + unallocated_funding} U) 与 income 汇总 ({income_net_total} U) 差额 {diff_usdt} U"
        )

    # ── 核对当前未平仓数量（若传入 positionRisk） ──
    open_positions_matched = True
    if live_position_risks is not None:
        open_positions_matched = _verify_open_positions(cycles, live_position_risks, warnings)

    return ReplayResult(
        cycles=cycles,
        reconciliation=ReconciliationSummary(
            cycles_net_pnl_usdt=cycles_net_total,
            income_net_total_usdt=income_net_total,
            unallocated_funding_usdt=unallocated_funding,
            diff_usdt=diff_usdt,
            matched=matched,
            open_positions_matched=open_positions_matched,
            warnings=warnings,
        ),
    )


def _verify_open_positions(
    cycles: list[ComputedCycle],
    live_position_risks: Iterable[dict[str, Any]],
    warnings: list[str],
) -> bool:
    """将当前 OPEN 周期与币安 /fapi/v2/positionRisk 实时持仓逐一核对。"""
    expected: dict[tuple[str, str], Decimal] = {}
    for row in live_position_risks:
        sym = str(row.get("symbol") or "").upper()
        pos_side = str(row.get("positionSide") or "BOTH").upper()
        try:
            amt = Decimal(str(row.get("positionAmt") or "0"))
        except Exception:
            continue
        if amt == 0:
            continue
        expected[(sym, pos_side)] = normalize_decimal(amt)

    actual: dict[tuple[str, str], Decimal] = {}
    for c in cycles:
        if c.lifecycle != "OPEN" or c.remaining_qty == 0:
            continue
        key = (c.symbol, c.position_side)
        if c.position_side == "SHORT":
            signed = -c.remaining_qty
        elif c.position_side == "LONG":
            signed = c.remaining_qty
        else:
            signed = c.remaining_qty if c.direction == "LONG" else -c.remaining_qty
        actual[key] = normalize_decimal(actual.get(key, ZERO) + signed)

    matched = True
    for key in sorted(set(expected) | set(actual)):
        exp_amt = expected.get(key, ZERO)
        act_amt = actual.get(key, ZERO)
        if abs(exp_amt - act_amt) > QTY_TOLERANCE:
            matched = False
            warnings.append(
                f"当前持仓核对不一致 {key[0]}({key[1]}): 币安={exp_amt}, 本地重放={act_amt}"
            )
    return matched


def compute_cycle_mfe_mae(
    cycle: ComputedCycle,
    mark_klines_1m: Iterable[list[Any]],
    *,
    now_ms: int | None = None,
) -> tuple[Decimal | None, Decimal | None, str | None]:
    """基于 1m Mark K 线重建持仓周期内最高浮盈 MFE 与最大浮亏 MAE（纯 Decimal）。

    支持分批加减仓：沿时间轴逐分钟重放仓位均价与已实现盈亏，计算
    `cum_realized_gross + unrealized_at_mark_extreme`。
    """
    effective_end_ms = cycle.closed_at_ms if cycle.closed_at_ms is not None else now_ms
    bars: list[tuple[int, int, Decimal, Decimal]] = []
    for row in mark_klines_1m:
        if not isinstance(row, list) or len(row) < 7:
            continue
        try:
            b_open = int(row[0])
            b_high = Decimal(str(row[2]))
            b_low = Decimal(str(row[3]))
            b_close = int(row[6])
        except Exception:
            continue
        if b_close < cycle.opened_at_ms:
            continue
        if effective_end_ms is not None and b_open > effective_end_ms:
            continue
        bars.append((b_open, b_close, b_high, b_low))

    if not bars:
        return None, None, None

    bars.sort(key=lambda item: item[0])
    legs_sorted = sorted(cycle.legs, key=lambda lg: (lg.event_time_ms, lg.leg_seq, lg.raw_fill_id))

    leg_idx = 0
    open_qty = ZERO
    avg_entry = cycle.entry_avg_price
    cum_realized = ZERO

    mfe: Decimal | None = None
    mae: Decimal | None = None

    def _apply_leg(leg: ComputedLeg) -> None:
        nonlocal open_qty, avg_entry, cum_realized
        if leg.leg_role in ("OPEN", "ADD"):
            new_qty = open_qty + leg.qty
            if new_qty > 0:
                avg_entry = (open_qty * avg_entry + leg.qty * leg.price) / new_qty
            open_qty = new_qty
        else:
            open_qty = max(ZERO, open_qty - leg.qty)
            cum_realized += leg.realized_pnl_usdt

    def _record_excursion(qty_val: Decimal, entry_val: Decimal, realized_val: Decimal, hi: Decimal, lo: Decimal) -> None:
        nonlocal mfe, mae
        if qty_val <= 0:
            return
        if cycle.direction == "LONG":
            fav = realized_val + (hi - entry_val) * qty_val
            adv = realized_val + (lo - entry_val) * qty_val
        else:
            fav = realized_val + (entry_val - lo) * qty_val
            adv = realized_val + (entry_val - hi) * qty_val
        mfe = fav if mfe is None else max(mfe, fav)
        mae = adv if mae is None else min(mae, adv)

    for b_open, b_close, b_high, b_low in bars:
        # 先应用所有严格早于本根 K 线的成交腿
        while leg_idx < len(legs_sorted) and legs_sorted[leg_idx].event_time_ms < b_open:
            _apply_leg(legs_sorted[leg_idx])
            leg_idx += 1

        # 若本根 K 线开盘时已有持仓，先评估本根 K 线高低点
        if open_qty > 0:
            _record_excursion(open_qty, avg_entry, cum_realized, b_high, b_low)

        # 再应用落在本根 K 线内的成交腿，若中途有持仓（例如同分钟内开平仓）同样评估
        while leg_idx < len(legs_sorted) and legs_sorted[leg_idx].event_time_ms <= b_close:
            leg = legs_sorted[leg_idx]
            prev_qty, prev_entry, prev_realized = open_qty, avg_entry, cum_realized
            _apply_leg(leg)
            if open_qty > 0:
                _record_excursion(open_qty, avg_entry, cum_realized, b_high, b_low)
            elif prev_qty > 0:
                _record_excursion(prev_qty, prev_entry, prev_realized, b_high, b_low)
            leg_idx += 1

    if mfe is None or mae is None:
        return None, None, None
    return quantize_decimal(mfe, 8), quantize_decimal(mae, 8), "mark_1m"
