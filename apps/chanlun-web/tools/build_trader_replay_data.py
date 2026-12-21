#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Zero-dependency converter: Trader Excel workbook (.xlsx) -> compact Trader Replay JSON (+ .gz / .br).

Supports all 6 data sheets in 加密交易员开平仓记录_2026-12-21.xlsx:
  1) 熬鹰_已平仓121笔 + 熬鹰_当前持仓 -> dataset `aoying_2026`
  2) 老恶魔_已平仓15笔 + 老恶魔_逐腿明细41条 -> dataset `laoemo_2026`
  3) bit浪浪_2026实盘信号91笔 -> dataset `bll_2026`
  4) bit浪浪_官方交割单4807笔 -> dataset `bll_hist`

Usage:
  python3 apps/chanlun-web/tools/build_trader_replay_data.py <input.xlsx> [--out <output.json>]
"""
from __future__ import annotations

import argparse
import gzip
import json
import math
import re
import xml.etree.ElementTree as ET
import zipfile
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
APP_DIR = HERE.parent
DEFAULT_OUT = APP_DIR / "data-traders" / "traders-2026-12-21.json"

TZ_BJT = timezone(timedelta(hours=8))
EXCEL_EPOCH_BJT = datetime(1899, 12, 30, tzinfo=TZ_BJT)
MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
NS = {"main": MAIN_NS}


def _col_index(cell_ref: str) -> int:
    col_str = "".join(ch for ch in cell_ref if ch.isalpha())
    idx = 0
    for ch in col_str:
        idx = idx * 26 + (ord(ch.upper()) - ord("A") + 1)
    return max(0, idx - 1)


def _excel_serial_to_epoch_utc(val: float) -> int:
    # Round to nearest second so Excel float representation (e.g. .99999s) never shifts by -1s
    sec_offset = int(round(val * 86400.0))
    dt = EXCEL_EPOCH_BJT + timedelta(seconds=sec_offset)
    return int(dt.timestamp())


def _parse_bjt_time(val) -> int | None:
    if val is None or val == "":
        return None
    if isinstance(val, (int, float)):
        if val > 1e9:
            return int(val // 1000 if val > 1e12 else val)
        if 20000 <= val <= 80000:
            return _excel_serial_to_epoch_utc(float(val))
        return None
    s = str(val).strip()
    if not s:
        return None
    # Numeric Excel serial passed as string
    if re.fullmatch(r"\d+(\.\d+)?", s):
        f = float(s)
        if 20000 <= f <= 80000:
            return _excel_serial_to_epoch_utc(f)
    # String formats: YYYY-MM-DD HH:MM(:SS)
    s_norm = s.replace("/", "-").replace("T", " ")
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d"):
        try:
            dt = datetime.strptime(s_norm[:19], fmt).replace(tzinfo=TZ_BJT)
            return int(dt.timestamp())
        except ValueError:
            continue
    return None


def _num(val) -> float | None:
    if val is None or val == "":
        return None
    try:
        f = float(str(val).replace(",", "").replace("%", "").strip())
        return f if math.isfinite(f) else None
    except ValueError:
        return None


def _round_opt(val: float | None, digits: int = 6) -> float | None:
    if val is None:
        return None
    if abs(val) < 1e-3 and val != 0:
        return float(f"{val:.8g}")
    return round(val, digits)


def _side(val) -> int:
    s = str(val or "").strip().lower()
    if s in ("多", "long", "buy", "1", "+1", "做多"):
        return 1
    if s in ("空", "short", "sell", "-1", "做空"):
        return -1
    return 1


def read_xlsx_sheets(xlsx_path: Path) -> dict[str, list[list]]:
    out: dict[str, list[list]] = {}
    with zipfile.ZipFile(xlsx_path, "r") as z:
        names = set(z.namelist())
        sst: list[str] = []
        if "xl/sharedStrings.xml" in names:
            sroot = ET.fromstring(z.read("xl/sharedStrings.xml"))
            for si in sroot.findall("main:si", NS):
                sst.append("".join(t.text or "" for t in si.iter(f"{{{MAIN_NS}}}t")))

        styles: dict[int, str] = {}
        cell_xfs: list[int] = []
        if "xl/styles.xml" in names:
            st_root = ET.fromstring(z.read("xl/styles.xml"))
            for nf in st_root.findall(".//main:numFmts/main:numFmt", NS):
                styles[int(nf.attrib["numFmtId"])] = nf.attrib.get("formatCode", "")
            for xf in st_root.findall(".//main:cellXfs/main:xf", NS):
                cell_xfs.append(int(xf.attrib.get("numFmtId", 0)))

        wb = ET.fromstring(z.read("xl/workbook.xml"))
        rels = ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))
        rel_map = {r.attrib["Id"]: r.attrib["Target"] for r in rels}

        for sh in wb.findall(".//main:sheets/main:sheet", NS):
            name = sh.attrib["name"]
            rid = sh.attrib[f"{{{REL_NS}}}id"]
            target = ("xl/" + rel_map[rid].lstrip("/")).replace("xl/xl/", "xl/")
            sxml = ET.fromstring(z.read(target))
            rows: list[list] = []
            for row in sxml.findall(".//main:sheetData/main:row", NS):
                rvals: list = []
                for c in row.findall("main:c", NS):
                    idx = _col_index(c.attrib.get("r", ""))
                    while len(rvals) < idx:
                        rvals.append(None)
                    t = c.attrib.get("t")
                    s_attr = c.attrib.get("s")
                    s_idx = int(s_attr) if s_attr is not None else None
                    v = c.find("main:v", NS)
                    if t == "s" and v is not None and v.text is not None:
                        val = sst[int(v.text)]
                    elif t == "inlineStr":
                        is_el = c.find("main:is", NS)
                        val = "".join(el.text or "" for el in is_el.iter(f"{{{MAIN_NS}}}t")) if is_el is not None else ""
                    elif v is not None and v.text is not None:
                        raw = v.text
                        is_dt = False
                        if s_idx is not None and s_idx < len(cell_xfs):
                            nfid = cell_xfs[s_idx]
                            fmt = styles.get(nfid, "").lower()
                            if nfid in (14, 15, 16, 17, 22) or any(k in fmt for k in ("yy", "mm", "dd", "hh")):
                                is_dt = True
                        if is_dt:
                            try:
                                val = _excel_serial_to_epoch_utc(float(raw))
                            except ValueError:
                                val = raw
                        else:
                            val = raw
                    else:
                        val = None
                    rvals.append(val)
                rows.append(rvals)
            out[name] = rows
    return out


def _get(row: list, idx: int | None):
    if idx is None or idx >= len(row):
        return None
    return row[idx]


def _compact(rec: dict) -> dict:
    out = {}
    for k, v in rec.items():
        if v is None:
            continue
        if v == "" or v == [] or v is False:
            continue
        out[k] = v
    return out


def _annotate_concurrency(trades: list[dict]) -> None:
    """Count how many other positions in the same dataset overlap in time."""
    by_ds: dict[str, list[dict]] = defaultdict(list)
    for tr in trades:
        by_ds[tr["ds"]].append(tr)
    for ds_trades in by_ds.values():
        intervals = []
        for idx, tr in enumerate(ds_trades):
            o = tr["openSec"]
            c = tr.get("closeSec") or o
            lo, hi = (o, c) if o <= c else (c, o)
            intervals.append((lo, hi, idx))
        intervals.sort(key=lambda x: x[0])
        active: list[tuple[int, int]] = []  # (hi, idx)
        counts = [0] * len(ds_trades)
        for lo, hi, idx in intervals:
            active = [(ahi, aidx) for (ahi, aidx) in active if ahi > lo]
            for _, aidx in active:
                counts[aidx] += 1
                counts[idx] += 1
            active.append((hi, idx))
        for idx, cnt in enumerate(counts):
            if cnt > 0:
                ds_trades[idx]["concurrent"] = cnt


def build_dataset(xlsx_path: Path) -> dict:
    sheets = read_xlsx_sheets(xlsx_path)
    trades: list[dict] = []

    # 1) 熬鹰_已平仓121笔 + 熬鹰_当前持仓
    aoying_count = 0
    if "熬鹰_已平仓121笔" in sheets:
        rows = sheets["熬鹰_已平仓121笔"]
        for r in rows[1:]:
            if not r or _get(r, 1) is None:
                continue
            seq = int(float(_get(r, 0)))
            o_sec = _parse_bjt_time(_get(r, 5))
            c_sec = _parse_bjt_time(_get(r, 6))
            if o_sec is None or c_sec is None:
                continue
            hold_h = _num(_get(r, 7))
            anomalies = []
            if c_sec < o_sec:
                anomalies.append("inverted_time")
            elif c_sec == o_sec:
                anomalies.append("zero_duration")
            trades.append(_compact({
                "id": f"aoying_2026#{seq}",
                "ds": "aoying_2026",
                "trader": "熬鹰资本",
                "seq": seq,
                "sym": str(_get(r, 1)).strip(),
                "cat": str(_get(r, 2) or "").strip() or None,
                "ex": "binance",
                "side": _side(_get(r, 3)),
                "lev": _round_opt(_num(_get(r, 4)), 2),
                "openSec": o_sec,
                "closeSec": c_sec,
                "openPx": _round_opt(_num(_get(r, 8)), 8),
                "closePx": _round_opt(_num(_get(r, 9)), 8),
                "qty": _round_opt(_num(_get(r, 10)), 6),
                "notional": _round_opt(_num(_get(r, 11)), 2),
                "margin": _round_opt(_num(_get(r, 12)), 2),
                "pnl": _round_opt(_num(_get(r, 13)), 2),
                "roi": _round_opt(_num(_get(r, 14)), 2),
                "holdMin": _round_opt(hold_h * 60.0 if hold_h is not None else (c_sec - o_sec) / 60.0, 2),
                "anomalies": anomalies,
            }))
            aoying_count += 1

    if "熬鹰_当前持仓" in sheets:
        rows = sheets["熬鹰_当前持仓"]
        # Row 4 (index 3) is position summary; rows 7.. (index 6..) are LIMIT entries
        pos_row = rows[3] if len(rows) > 3 else None
        legs = []
        for r in rows[6:]:
            if not r or _get(r, 0) is None:
                continue
            ts = _parse_bjt_time(_get(r, 0))
            if ts is None:
                continue
            legs.append(_compact({
                "no": len(legs) + 1,
                "sec": ts,
                "act": "open",
                "actLabel": f"限价开仓 ({_get(r, 3) or 'LIMIT'})",
                "qty": _round_opt(_num(_get(r, 1)), 6),
                "px": _round_opt(_num(_get(r, 2)), 8),
            }))
        if pos_row and _get(pos_row, 3):
            snap_sec = _parse_bjt_time(_get(pos_row, 1))
            open_sec = legs[0]["sec"] if legs else snap_sec
            trades.append(_compact({
                "id": "aoying_2026#open-1",
                "ds": "aoying_2026",
                "trader": "熬鹰资本",
                "seq": aoying_count + 1,
                "sym": str(_get(pos_row, 3)).strip(),
                "cat": "加密货币",
                "ex": "binance",
                "side": _side(_get(pos_row, 4)),
                "openSec": open_sec,
                "closeSec": snap_sec,
                "openPx": _round_opt(_num(_get(pos_row, 6)), 6),
                "closePx": _round_opt(_num(_get(pos_row, 8)), 6),
                "qty": _round_opt(_num(_get(pos_row, 5)), 6),
                "notional": _round_opt(_num(_get(pos_row, 7)), 2),
                "pnl": _round_opt(_num(_get(pos_row, 9)), 2),
                "isOpen": True,
                "legs": legs,
                "note": str(_get(pos_row, 11) or "").strip() or None,
                "anomalies": ["open_position"],
            }))
            aoying_count += 1

    # 2) 老恶魔_已平仓15笔 + 老恶魔_逐腿明细41条
    laoemo_legs: dict[tuple[int, str], list[dict]] = defaultdict(list)
    if "老恶魔_逐腿明细41条" in sheets:
        for r in sheets["老恶魔_逐腿明细41条"][1:]:
            if not r or _get(r, 0) is None:
                continue
            seq = int(float(_get(r, 0)))
            site_id = str(_get(r, 1) or "").strip()
            ts = _parse_bjt_time(_get(r, 7))
            if ts is None:
                continue
            act_txt = str(_get(r, 8) or "").strip()
            act = "close" if ("平" in act_txt or "减" in act_txt) else "open"
            laoemo_legs[(seq, site_id)].append(_compact({
                "no": int(float(_get(r, 6))) if _get(r, 6) is not None else len(laoemo_legs[(seq, site_id)]) + 1,
                "sec": ts,
                "act": act,
                "actLabel": act_txt or ("平仓/减仓" if act == "close" else "开仓/加仓"),
                "qty": _round_opt(_num(_get(r, 9)), 6),
                "px": _round_opt(_num(_get(r, 10)), 8),
            }))

    laoemo_count = 0
    if "老恶魔_已平仓15笔" in sheets:
        for r in sheets["老恶魔_已平仓15笔"][1:]:
            if not r or _get(r, 0) is None:
                continue
            seq = int(float(_get(r, 0)))
            site_id = str(_get(r, 1) or "").strip()
            o_sec = _parse_bjt_time(_get(r, 2))
            c_sec = _parse_bjt_time(_get(r, 3))
            if o_sec is None or c_sec is None:
                continue
            legs = sorted(laoemo_legs.get((seq, site_id), []), key=lambda x: (x["sec"], x.get("no", 0)))
            conf = str(_get(r, 4) or "").strip() or None
            leg_comp = str(_get(r, 22) or "").strip() or None
            margin_wan = _num(_get(r, 18))
            notional_wan = _num(_get(r, 19))
            anomalies = []
            if c_sec < o_sec:
                anomalies.append("inverted_time")
            elif c_sec == o_sec:
                anomalies.append("zero_duration")
            if conf and conf not in ("精确",):
                anomalies.append(f"close_conf:{conf}")
            trades.append(_compact({
                "id": f"laoemo_2026#{seq}",
                "ds": "laoemo_2026",
                "trader": "老恶魔",
                "seq": seq,
                "extId": site_id,
                "sym": str(_get(r, 5)).strip(),
                "cat": "加密货币",
                "ex": "okx",
                "side": _side(_get(r, 6)),
                "lev": _round_opt(_num(_get(r, 7)), 2),
                "openSec": o_sec,
                "closeSec": c_sec,
                "openPx": _round_opt(_num(_get(r, 9)), 8),
                "closePx": _round_opt(_num(_get(r, 10)), 8),
                "qty": _round_opt(_num(_get(r, 8)), 6),
                "notional": _round_opt(notional_wan * 10000.0 if notional_wan is not None else None, 2),
                "margin": _round_opt(margin_wan * 10000.0 if margin_wan is not None else None, 2),
                "pnl": _round_opt(_num(_get(r, 13)), 2),
                "roi": _round_opt(_num(_get(r, 11)), 2),
                "fee": _round_opt(_num(_get(r, 17)), 2),
                "holdMin": _round_opt((c_sec - o_sec) / 60.0, 2),
                "holdLabel": str(_get(r, 21) or "").strip() or None,
                "closeConf": conf,
                "legComp": leg_comp,
                "legs": legs,
                "note": str(_get(r, 24) or "").strip() or None,
                "anomalies": anomalies,
            }))
            laoemo_count += 1

    # 3) bit浪浪_2026实盘信号91笔
    bll26_count = 0
    if "bit浪浪_2026实盘信号91笔" in sheets:
        for r in sheets["bit浪浪_2026实盘信号91笔"][1:]:
            if not r or _get(r, 0) is None:
                continue
            seq = int(float(_get(r, 0)))
            o_sec = _parse_bjt_time(_get(r, 5))
            c_sec = _parse_bjt_time(_get(r, 6))
            if o_sec is None or c_sec is None:
                continue
            hold_min = _num(_get(r, 7))
            anomalies = []
            if c_sec < o_sec:
                anomalies.append("inverted_time")
            elif c_sec == o_sec:
                anomalies.append("zero_duration")
            trades.append(_compact({
                "id": f"bll_2026#{seq}",
                "ds": "bll_2026",
                "trader": "bit浪浪",
                "seq": seq,
                "extId": str(_get(r, 1) or "").strip() or None,
                "sym": str(_get(r, 2)).strip(),
                "cat": "加密货币",
                "ex": "okx",
                "side": _side(_get(r, 3)),
                "lev": _round_opt(_num(_get(r, 4)), 2),
                "openSec": o_sec,
                "closeSec": c_sec,
                "openPx": _round_opt(_num(_get(r, 8)), 10),
                "closePx": _round_opt(_num(_get(r, 9)), 10),
                "initStop": _round_opt(_num(_get(r, 10)), 10),
                "finalStop": _round_opt(_num(_get(r, 11)), 10),
                "margin": _round_opt(_num(_get(r, 12)), 4),
                "notional": _round_opt(_num(_get(r, 13)), 4),
                "pnl": _round_opt(_num(_get(r, 14)), 4),
                "roi": _round_opt(_num(_get(r, 15)), 2),
                "holdMin": _round_opt(hold_min if hold_min is not None else (c_sec - o_sec) / 60.0, 2),
                "exitCode": str(_get(r, 16) or "").strip() or None,
                "exitReason": str(_get(r, 17) or "").strip() or None,
                "anomalies": anomalies,
            }))
            bll26_count += 1

    # 4) bit浪浪_官方交割单4807笔
    bll_hist_count = 0
    if "bit浪浪_官方交割单4807笔" in sheets:
        for r in sheets["bit浪浪_官方交割单4807笔"][1:]:
            if not r or _get(r, 0) is None:
                continue
            seq = int(float(_get(r, 0)))
            o_sec = _parse_bjt_time(_get(r, 1))
            c_sec = _parse_bjt_time(_get(r, 2))
            if o_sec is None or c_sec is None:
                continue
            hold_min = _num(_get(r, 11))
            anomalies = []
            if c_sec < o_sec:
                anomalies.append("inverted_time")
            elif (hold_min is not None and hold_min == 0) or c_sec == o_sec:
                anomalies.append("zero_duration")
            trades.append(_compact({
                "id": f"bll_hist#{seq}",
                "ds": "bll_hist",
                "trader": "bit浪浪",
                "seq": seq,
                "sym": str(_get(r, 3)).strip(),
                "cat": "加密货币",
                "ex": "okx",
                "side": _side(_get(r, 4)),
                "lev": _round_opt(_num(_get(r, 5)), 2),
                "openSec": o_sec,
                "closeSec": c_sec,
                "openPx": _round_opt(_num(_get(r, 6)), 10),
                "closePx": _round_opt(_num(_get(r, 7)), 10),
                "margin": _round_opt(_num(_get(r, 8)), 2),
                "pnl": _round_opt(_num(_get(r, 9)), 2),
                "roi": _round_opt(_num(_get(r, 10)), 2),
                "holdMin": _round_opt(hold_min if hold_min is not None else (c_sec - o_sec) / 60.0, 2),
                "anomalies": anomalies,
            }))
            bll_hist_count += 1

    _annotate_concurrency(trades)

    return {
        "version": 1,
        "generatedAt": "2026-12-21",
        "sourceFile": xlsx_path.name,
        "datasets": [
            {
                "id": "aoying_2026",
                "trader": "熬鹰资本",
                "label": "熬鹰资本",
                "badge": f"{aoying_count - 1}+1",
                "exchange": "binance",
                "period": "2026-07-31 ~ 2026-12-21",
                "note": "币安带单账户公开数据（第三方重建，含 1 笔未平仓 ETH 空单及 2 笔 LIMIT 挂单）；盈利高度集中在单笔 ETH 空单。",
                "tradeCount": aoying_count,
            },
            {
                "id": "laoemo_2026",
                "trader": "老恶魔",
                "label": "老恶魔",
                "badge": str(laoemo_count),
                "exchange": "okx",
                "period": "2026-10-30 ~ 2026-12-05",
                "note": "币coin 第 7 实盘第三方归档重建，含 41 条逐腿开/加/减/平明细；部分平仓时间为推断，请结合可信度徽章参考。",
                "tradeCount": laoemo_count,
            },
            {
                "id": "bll_2026",
                "trader": "bit浪浪",
                "label": "bit浪浪·26实盘",
                "badge": str(bll26_count),
                "exchange": "okx",
                "period": "2026-11-06 ~ 2026-12-18",
                "note": "官网公开 API 的 OKX 实盘信号（小额策略执行口径），自带初始止损价、最终止损价与平仓原因。",
                "tradeCount": bll26_count,
            },
            {
                "id": "bll_hist",
                "trader": "bit浪浪",
                "label": "bit浪浪·交割单",
                "badge": str(bll_hist_count),
                "exchange": "okx",
                "period": "2022-05-24 ~ 2024-06-20",
                "note": "官网导出交割单（时间精确到分钟，498 笔 0 分钟同分单，7 笔原始平仓早于开仓异常）；部分早期老币已下架。",
                "tradeCount": bll_hist_count,
            },
        ],
        "trades": trades,
    }


def write_dataset(data: dict, out_path: Path) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    out_path.write_bytes(raw)
    gz = gzip.compress(raw, compresslevel=9)
    out_path.with_suffix(out_path.suffix + ".gz").write_bytes(gz)
    br_sz = None
    try:
        import brotli  # type: ignore

        br = brotli.compress(raw, quality=11)
        out_path.with_suffix(out_path.suffix + ".br").write_bytes(br)
        br_sz = len(br)
    except ImportError:
        pass
    msg = f"Wrote {out_path} ({len(data['trades'])} trades): raw={len(raw)/1024:.1f}KB, gz={len(gz)/1024:.1f}KB"
    if br_sz is not None:
        msg += f", br={br_sz/1024:.1f}KB"
    print(msg)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("xlsx", type=Path, help="Path to 加密交易员开平仓记录 .xlsx")
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT, help="Output JSON path")
    args = ap.parse_args()
    data = build_dataset(args.xlsx)
    write_dataset(data, args.out)


if __name__ == "__main__":
    main()
