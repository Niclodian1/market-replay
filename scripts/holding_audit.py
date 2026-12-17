"""Audit exported practice sessions without changing any journal or execution data."""

from __future__ import annotations

import argparse
import json
from collections import Counter, defaultdict
from pathlib import Path
from statistics import mean, median


def drawdown(path):
    high = path[0]
    worst = 0.0
    for value in path:
        high = max(high, value)
        worst = max(worst, 100 * (high - value) / high)
    return worst


def replay(session):
    """Reprice each position at each close. Recorded exit P&L includes gap/liq effects."""
    research = session["research"]
    bars = research["bars"]
    base = session["capital"]
    start = next(i for i, b in enumerate(bars) if b[0] == session["startTs"])
    curve = session["curve"]
    events = defaultdict(list)
    trades = defaultdict(list)
    for trade in session["trades"]:
        trades[trade["pid"]].append(trade)
    for ev in research["events"]:
        events[ev["step"]].append(ev)
    positions = {}
    for step, point in enumerate(curve):
        time, _, _, _, price = bars[start + step][:5]
        if point["step"] != step:
            raise ValueError("missing equity step")
        for ev in events[step]:
            if ev["barTime"] != time:
                raise ValueError("misaligned price")
            pid = ev["positionId"]
            if ev["action"] == "open":
                rows = trades[pid]
                row = rows[0]
                sign = 1 if row["side"] == "多" else -1
                risk = ev["capital"] * ev["leverage"] * sign * (1 - ev["initialStop"] / ev["price"])
                if not risk > 0 or abs(risk - row["r0"]) > 0.01 or pid in positions:
                    raise ValueError("initial stop or position id")
                positions[pid] = dict(
                    pid=pid,
                    sign=sign,
                    first=step,
                    risk=risk,
                    margin=ev["capital"],
                    qty=0,
                    cost=0,
                    realized=0,
                    path=[0.0] * step,
                    adds=False,
                    partial=len(rows) > 1,
                    breakout="突破" in str(row.get("tags")),
                    reason=rows[-1]["exit_reason"],
                )
            p = positions[pid]
            if ev["action"] in ("open", "add"):
                value = ev["capital"] * ev["leverage"]
                p["adds"] |= ev["action"] == "add"
                p["qty"] += value / ev["price"]
                p["cost"] += value
            elif ev["action"] == "exit":
                p["realized"] += ev["pnl"]
                p["qty"] *= 1 - ev["fraction"]
                p["cost"] *= 1 - ev["fraction"]
                if ev["fraction"] == 1:
                    p["last"] = step
        for p in positions.values():
            p["path"].append(p["realized"] + p["sign"] * (price * p["qty"] - p["cost"]))
    paths = list(positions.values())
    if len(paths) != len(trades) or any("last" not in p for p in paths):
        raise ValueError("incomplete positions")
    equity = [base + sum(p["path"][i] for p in paths) for i in range(len(curve))]
    error = max(abs(pt["eq"] - v) for pt, v in zip(curve, equity))
    if error > 0.10 or abs(equity[-1] - session["endCapital"]) > 0.10:
        raise ValueError(f"equity reconciliation error {error}")
    for p in paths:
        p["riskPct"] = 100 * p["risk"] / equity[p["first"]]
        p["R"] = p["realized"] / p["risk"]
        p["bestCloseR"] = max(p["path"]) / p["risk"]
        p["stack"] = any(q["first"] < p["first"] < q["last"] and q["sign"] == p["sign"] for q in paths)
    return paths, equity, error


def scaled_curve(paths, base, cap, combined=False):
    """One fixed multiplier per position, never upsize. No re-optimisation of exits."""
    weights = {}
    curve = []
    for i in range(len(paths[0]["path"])):
        equity = base + sum(p["path"][i] * weights.get(p["pid"], 0) for p in paths)
        reserved = sum(p["risk"] * weights[p["pid"]] for p in paths if p["first"] < i < p["last"])
        for p in paths:
            if p["first"] == i:
                budget = equity * cap - (reserved if combined else 0)
                w = min(1, max(0, budget / p["risk"]))
                weights[p["pid"]] = w
                reserved += p["risk"] * w
        curve.append(equity)
    return curve


def analyze(sessions, tf="1D"):
    usable = [s for s in sessions if s["cond"] in ("完成", "爆仓")]
    clean = [s for s in usable if s["tf"] == tf and s.get("research") and s.get("curve") and s["trades"]]
    runs = []
    rows = []
    scenarios = defaultdict(list)
    for s in clean:
        paths, eq, error = replay(s)
        base = s["capital"]
        peak = eq.index(max(eq))
        # Preserve all existing positions at peak as one group, even if they later add.
        existing = sum(p["path"][peak] - p["realized"] for p in paths if p["first"] <= peak)
        later = -sum(p["realized"] for p in paths if p["first"] > peak)
        if abs(existing + later - (eq[peak] - eq[-1])) > 0.01:
            raise ValueError("peak split")
        run = dict(
            id=s["id"],
            symbol=s["sym"],
            cohort=s["research"]["cohort"],
            error=error,
            secondsPerStep=s["durSec"] / s["steps"],
            dd=drawdown(eq),
            peak=100 * (eq[peak] / base - 1),
            end=100 * (eq[-1] / base - 1),
            peakStep=peak,
            existingLoss=100 * existing / base,
            laterLoss=100 * later / base,
        )
        for name, cap, combined in (
            ("original", None, False),
            ("single2", 0.02, False),
            ("combined2", 0.02, True),
            ("single1", 0.01, False),
        ):
            c = scaled_curve(paths, base, cap, combined) if cap else eq
            metrics = dict(dd=drawdown(c), end=100 * (c[-1] / base - 1), peak=100 * (max(c) / base - 1))
            run[name] = metrics
            scenarios[name].append(metrics)
        runs.append(run)
        for p in paths:
            row = {k: v for k, v in p.items() if k not in ("qty", "path", "cost")}
            if not p["adds"] and not p["partial"]:
                # Isolate the effect of reducing once. Only credit a close BEFORE the exit.
                trigger = next((i for i in range(p["first"] + 1, p["last"]) if p["path"][i] >= 1.5 * p["risk"]), None)
                if trigger is not None:
                    bars = s["research"]["bars"]
                    start = next(i for i, b in enumerate(bars) if b[0] == s["startTs"])
                    entry = bars[start + p["first"]][4]
                    open_px = bars[start + trigger + 1][1]
                    trade = next(t for t in s["trades"] if t["pid"] == p["pid"])
                    stop = trade.get("stop")
                    gap_stop = (
                        trigger + 1 == p["last"]
                        and p["reason"] in ("触发止损", "单笔爆仓")
                        and (not stop or p["sign"] * (open_px - stop) <= 0 or p["reason"] == "单笔爆仓")
                    )
                    open_r = (open_px - entry) / (entry - trade["initial_stop"])
                    row["halfDeltaR"] = 0 if gap_stop else 0.5 * (open_r - p["R"])
            rows.append(dict(session=s["id"], symbol=s["sym"], **row))

    def summary(x):
        return dict(n=len(x), mean=mean(x), median=median(x), worst=min(x), max=max(x)) if x else None

    def scenario(items):
        return dict(
            end=summary([r["end"] for r in items]),
            dd=summary([r["dd"] for r in items]),
            lost=sum(r["end"] < 0 for r in items),
            dd30=sum(r["dd"] >= 30 for r in items),
            more20=sum(r["peak"] >= 20 for r in items),
            reversal=sum(r["peak"] >= 20 and r["end"] < 0 for r in items),
        )

    hit = [r for r in rows if "halfDeltaR" in r]
    large = [r for r in runs if r["peak"] >= 20]
    summary_data = dict(
        allSessions=len(sessions),
        closedSessions=len(usable),
        exits=sum(len(s["trades"]) for s in usable),
        closed=sum(not t["partial"] for s in usable for t in s["trades"]),
        oldMismatch=sum(abs(sum(t["pnl_u"] for t in s["trades"]) - s["pnl"]) > 0.1 for s in usable),
        clean=len(runs),
        positions=len(rows),
        cohorts=Counter(r["cohort"] for r in runs),
        maxError=max((r["error"] for r in runs), default=None),
        secondsPerStep=summary([r["secondsPerStep"] for r in runs]),
        risk=summary([p["riskPct"] for p in rows]),
        above2=sum(p["riskPct"] > 2 for p in rows),
        stopBeyondMargin=sum(p["risk"] >= p["margin"] for p in rows),
        stack=sum(p["stack"] for p in rows),
        adds=sum(p["adds"] for p in rows),
        partial=sum(p["partial"] for p in rows),
        scenarios={k: scenario(v) for k, v in scenarios.items()},
        existingLoss=sum(r["existingLoss"] for r in large),
        laterLoss=sum(r["laterLoss"] for r in large),
        existingDominant=sum(r["existingLoss"] > r["laterLoss"] for r in large),
        halfRemainingLosses=sum(r["R"] + r["halfDeltaR"] <= 0 for r in hit),
        halfSettledBySession=sum(r["reason"] == "练习结束结算" for r in hit),
        halfDeltaR=summary([r["halfDeltaR"] for r in hit]),
        flipped=sum(r["R"] <= 0 for r in hit),
        halfImproves=sum(r["halfDeltaR"] > 0 for r in hit),
        halfBreakouts=summary([r["halfDeltaR"] for r in hit if r["breakout"]]),
    )
    return dict(summary=summary_data, runs=runs, positions=rows)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--timeframe", default="1D")
    args = parser.parse_args()
    report = analyze(json.loads(args.archive.read_text())["sessions"], args.timeframe)
    if args.output:
        args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2))
    print(json.dumps(report["summary"], ensure_ascii=False, indent=2))
