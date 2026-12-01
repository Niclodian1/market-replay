#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Numba-accelerated numeric kernels for chanlun_core (100% parity with pure Python).

Gracefully falls back to pure-Python path when numba is unavailable.
"""
from __future__ import annotations

import numpy as np

try:
    from numba import njit
    HAS_NUMBA = True
except ImportError:  # pragma: no cover
    HAS_NUMBA = False

    def njit(*args, **kwargs):
        def _wrap(fn):
            return fn
        return _wrap


@njit(cache=True)
def _merge_feature_nb(p_hi, p_lo, p_hi_src, p_lo_src, m, seg_dir):
    """In-place feature-sequence inclusion merge; returns new stack length m."""
    while m >= 2:
        c_hi = p_hi[m - 1]
        c_lo = p_lo[m - 1]
        l_hi = p_hi[m - 2]
        l_lo = p_lo[m - 2]
        if (c_hi >= l_hi and c_lo <= l_lo) or (l_hi >= c_hi and l_lo <= c_lo):
            if seg_dir == 1:
                nhi = l_hi if l_hi >= c_hi else c_hi
                nlo = l_lo if l_lo >= c_lo else c_lo
            else:
                nhi = l_hi if l_hi <= c_hi else c_hi
                nlo = l_lo if l_lo <= c_lo else c_lo
            nhi_src = p_hi_src[m - 2] if l_hi >= c_hi else p_hi_src[m - 1]
            nlo_src = p_lo_src[m - 2] if l_lo <= c_lo else p_lo_src[m - 1]
            p_hi[m - 2] = nhi
            p_lo[m - 2] = nlo
            p_hi_src[m - 2] = nhi_src
            p_lo_src[m - 2] = nlo_src
            m -= 1
        else:
            break
    return m


@njit(cache=True)
def _feature_fractal_nb(a_hi, a_lo, b_hi, b_lo, c_hi, c_lo, seg_dir):
    if seg_dir == 1:
        return b_hi > a_hi and b_hi > c_hi and b_lo > a_lo and b_lo > c_lo
    return b_lo < a_lo and b_lo < c_lo and b_hi < a_hi and b_hi < c_hi


@njit(cache=True)
def _reverse_confirmed_nb(dirs, highs, lows, n, src, seg_dir, r_hi, r_lo, r_hi_src, r_lo_src):
    new_dir = -seg_dir
    rm = 0
    k = src + 1
    while k < n:
        if dirs[k] == seg_dir:
            r_hi[rm] = highs[k]
            r_lo[rm] = lows[k]
            r_hi_src[rm] = k
            r_lo_src[rm] = k
            rm += 1
            rm = _merge_feature_nb(r_hi, r_lo, r_hi_src, r_lo_src, rm, new_dir)
            if rm >= 3:
                if _feature_fractal_nb(
                    r_hi[rm - 3], r_lo[rm - 3],
                    r_hi[rm - 2], r_lo[rm - 2],
                    r_hi[rm - 1], r_lo[rm - 1],
                    new_dir,
                ):
                    return True
        k += 1
    return False


@njit(cache=True)
def build_segments_kernel(dirs, highs, lows, n):
    """Exact feature-sequence segment partitioning on flat contiguous arrays.

    Returns (seg_starts, seg_ends, seg_highs, seg_lows, seg_count).
    Zero Python dict allocations; bit-for-bit identical to build_segments().
    """
    out_s = np.empty(n, dtype=np.int32)
    out_e = np.empty(n, dtype=np.int32)
    out_hi = np.empty(n, dtype=np.float64)
    out_lo = np.empty(n, dtype=np.float64)
    if n == 0:
        return out_s[:0], out_e[:0], out_hi[:0], out_lo[:0], 0

    p_hi = np.empty(n, dtype=np.float64)
    p_lo = np.empty(n, dtype=np.float64)
    p_hi_src = np.empty(n, dtype=np.int32)
    p_lo_src = np.empty(n, dtype=np.int32)
    r_hi = np.empty(n, dtype=np.float64)
    r_lo = np.empty(n, dtype=np.float64)
    r_hi_src = np.empty(n, dtype=np.int32)
    r_lo_src = np.empty(n, dtype=np.int32)

    cnt = 0
    seg_start = 0
    while seg_start < n:
        seg_dir = dirs[seg_start]
        pm = 0
        seg_end = -1
        j = seg_start
        while j < n:
            if dirs[j] == seg_dir:
                j += 1
                continue
            p_hi[pm] = highs[j]
            p_lo[pm] = lows[j]
            p_hi_src[pm] = j
            p_lo_src[pm] = j
            pm += 1
            pm = _merge_feature_nb(p_hi, p_lo, p_hi_src, p_lo_src, pm, seg_dir)
            if pm >= 3:
                a_hi, a_lo = p_hi[pm - 3], p_lo[pm - 3]
                b_hi, b_lo = p_hi[pm - 2], p_lo[pm - 2]
                c_hi, c_lo = p_hi[pm - 1], p_lo[pm - 1]
                if _feature_fractal_nb(a_hi, a_lo, b_hi, b_lo, c_hi, c_lo, seg_dir):
                    has_gap = (a_lo > b_hi) or (b_lo > a_hi)
                    src = p_hi_src[pm - 2] if seg_dir == 1 else p_lo_src[pm - 2]
                    if not has_gap:
                        seg_end = src - 1
                        break
                    elif _reverse_confirmed_nb(
                        dirs, highs, lows, n, src, seg_dir, r_hi, r_lo, r_hi_src, r_lo_src
                    ):
                        seg_end = src - 1
                        break
            j += 1
        if seg_end < 0:
            seg_end = n - 1
        # Compute high/low across [seg_start..seg_end]
        mx = highs[seg_start]
        mn = lows[seg_start]
        for k in range(seg_start + 1, seg_end + 1):
            if highs[k] > mx:
                mx = highs[k]
            if lows[k] < mn:
                mn = lows[k]
        out_s[cnt] = seg_start
        out_e[cnt] = seg_end
        out_hi[cnt] = mx
        out_lo[cnt] = mn
        cnt += 1
        if seg_end == n - 1:
            break
        seg_start = seg_end + 1

    return out_s[:cnt], out_e[:cnt], out_hi[:cnt], out_lo[:cnt], cnt
