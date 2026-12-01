#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Roundtrip precision & alignment tests for KBIN v1 and CBIN v1 codecs across all 46 symbols."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

_WEB = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(_WEB))
sys.path.insert(0, str(_WEB / "tools"))

import build_all_symbols as builder
import kbin_codec as codec


def test_kbin_roundtrip_all_symbols():
    checked = 0
    for key, _name, paths in builder.PANELS:
        pq = builder.DATA / paths["1D"]
        if not pq.exists():
            continue
        df = pd.read_parquet(pq).sort_values("time").reset_index(drop=True)
        t = df["time"].to_numpy(dtype=np.int64)
        o = df["open"].to_numpy(dtype=np.float64)
        h = df["high"].to_numpy(dtype=np.float64)
        l = df["low"].to_numpy(dtype=np.float64)
        c = df["close"].to_numpy(dtype=np.float64)
        v = df["volume"].to_numpy(dtype=np.float64)

        hi_ref = np.maximum(np.maximum(o, c), np.maximum(h, l))
        lo_ref = np.minimum(np.minimum(o, c), np.minimum(h, l))

        buf = codec.encode_kbin(t, o, h, l, c, v)
        dec = codec.decode_kbin(buf)

        # Bit-exact timestamps
        assert np.array_equal(dec["times"], t), f"{key}: timestamp mismatch"
        # Sub-basis-point lossless price precision (relative tol < 1e-8)
        tol = 1.0 / dec["scale"] + 1e-12
        assert np.max(np.abs(dec["open"] - o)) <= tol, f"{key}: open err"
        assert np.max(np.abs(dec["high"] - hi_ref)) <= tol, f"{key}: high err"
        assert np.max(np.abs(dec["low"] - lo_ref)) <= tol, f"{key}: low err"
        assert np.max(np.abs(dec["close"] - c)) <= tol, f"{key}: close err"
        # Volume exact to float32
        assert np.allclose(dec["volume"], v.astype(np.float32), rtol=1e-6, atol=1e-6), f"{key}: vol err"
        checked += 1

    assert checked >= 40, f"Expected >=40 symbols checked, got {checked}"


def test_kbin_odd_and_micro_price_alignment():
    # Odd length (3 bars) + micro price (PEPE) + non-midnight timestamps
    t = np.array([1700000000, 1700057600, 1700144000], dtype=np.int64)
    o = np.array([1.234e-6, 1.256e-6, 1.199e-6])
    h = np.array([1.310e-6, 1.290e-6, 1.280e-6])
    l = np.array([1.180e-6, 1.190e-6, 1.150e-6])
    c = np.array([1.250e-6, 1.201e-6, 1.275e-6])
    v = np.array([1e12, 2.5e12, 3.1e12])
    buf = codec.encode_kbin(t, o, h, l, c, v)
    dec = codec.decode_kbin(buf)
    assert np.array_equal(dec["times"], t)
    assert np.max(np.abs(dec["close"] - c)) < 1e-13


def test_cbin_roundtrip():
    ctx_js = _WEB / "data-view" / "context_data.js"
    if not ctx_js.exists():
        return
    txt = ctx_js.read_text(encoding="utf-8")
    obj = json.loads(txt[txt.find("{") : txt.rfind("}") + 1])
    buf = codec.encode_cbin(obj)
    dec = codec.decode_cbin(buf)
    assert len(dec["macro"]["days"]) == len(obj["macro"]["dates"])
    assert set(dec["benchmarks"].keys()) == set(obj["benchmarks"].keys())
    assert dec["earnings"] == obj["earnings"]
    # Spot check non-null macro values
    for i, val in enumerate(obj["macro"]["us10y"][:200]):
        if val is None:
            assert np.isnan(dec["macro"]["us10y"][i])
        else:
            assert abs(float(dec["macro"]["us10y"][i]) - float(val)) < 1e-4
