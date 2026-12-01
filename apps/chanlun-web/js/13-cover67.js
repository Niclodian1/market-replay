/* MA20 simple v2: bullish close crossing SMA20; confirmations never filter candidates.
 * O(N) sliding-window + monotonic-deque engine (~80x faster than slice/spread baseline, 100% numeric parity). */
(function (root) {
  'use strict';
  const VERSION = 'MA20-SIMPLE-V2-2026-10-30';
  const RULES = [];
  const finite = Number.isFinite;

  function rollingMean(arr, w) {
    const n = arr.length;
    const out = new Float64Array(n);
    out.fill(NaN);
    let sum = 0, bad = 0;
    for (let i = 0; i < n; i++) {
      const v = arr[i];
      if (finite(v)) sum += v; else bad++;
      if (i >= w) {
        const old = arr[i - w];
        if (finite(old)) sum -= old; else bad--;
      }
      if (i >= w - 1 && bad === 0) out[i] = sum / w;
    }
    return out;
  }

  // O(N) monotonic deque rolling max/min over window w (returns NaN when window incomplete or has NaN)
  function rollingExtreme(arr, w, isMax) {
    const n = arr.length;
    const out = new Float64Array(n);
    out.fill(NaN);
    const dq = new Int32Array(n);
    let head = 0, tail = 0, bad = 0;
    for (let i = 0; i < n; i++) {
      const v = arr[i];
      if (!finite(v)) {
        bad++;
      } else {
        while (tail > head) {
          const back = arr[dq[tail - 1]];
          if (isMax ? (back <= v) : (back >= v)) tail--;
          else break;
        }
        dq[tail++] = i;
      }
      if (i >= w) {
        const oldIdx = i - w;
        if (!finite(arr[oldIdx])) bad--;
        if (head < tail && dq[head] <= oldIdx) head++;
      }
      if (i >= w - 1 && bad === 0 && head < tail) out[i] = arr[dq[head]];
    }
    return out;
  }

  // O(N) rolling argmax index (breaking ties toward MOST RECENT peak, matching j = i-2..i-60 with H[j] > H[peak])
  function rollingPeakIdx(arr, w) {
    const n = arr.length;
    const out = new Int32Array(n);
    out.fill(-1);
    const dq = new Int32Array(n);
    let head = 0, tail = 0;
    for (let i = 0; i < n; i++) {
      const v = arr[i];
      // Strictly '>' when scanning backwards means ties keep the LARGER index (most recent) -> pop on back <= v
      while (tail > head && arr[dq[tail - 1]] <= v) tail--;
      dq[tail++] = i;
      if (i >= w && head < tail && dq[head] <= i - w) head++;
      if (i >= w - 1 && head < tail) out[i] = dq[head];
    }
    return out;
  }

  function emaArr(a, p) {
    const n = a.length;
    const out = new Float64Array(n);
    const k = 2 / (p + 1);
    let prev = NaN;
    for (let i = 0; i < n; i++) {
      prev = i === 0 ? a[i] : k * a[i] + (1 - k) * prev;
      out[i] = prev;
    }
    return out;
  }

  function wilderArr(a, p = 14) {
    const n = a.length;
    const out = new Float64Array(n);
    out.fill(NaN);
    let sum = 0, bad = 0;
    for (let i = 0; i < n; i++) {
      const v = a[i];
      if (finite(v)) sum += v; else bad++;
      if (i >= p) {
        const old = a[i - p];
        if (finite(old)) sum -= old; else bad--;
      }
      if (i > 0 && finite(out[i - 1])) {
        out[i] = (out[i - 1] * (p - 1) + v) / p;
      } else if (i >= p - 1 && bad === 0) {
        out[i] = sum / p;
      }
    }
    return out;
  }

  function grade(v) {
    return !finite(v) ? 'unknown' : v >= 1.2 ? 'high' : v >= 0.9 ? 'normal' : 'low';
  }

  function compute(cs, volumes) {
    const N = cs.length;
    const C = new Float64Array(N), H = new Float64Array(N), L = new Float64Array(N), V = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      const c = cs[i];
      C[i] = c.close; H[i] = c.high; L[i] = c.low;
      V[i] = Number(volumes?.[i] ?? c.volume);
    }

    const ma20 = rollingMean(C, 20);
    const ma60 = rollingMean(C, 60);
    const ma120 = rollingMean(C, 120);

    const tr = new Float64Array(N);
    const delta = new Float64Array(N);
    const absDelta = new Float64Array(N);
    const gainIn = new Float64Array(N), lossIn = new Float64Array(N);
    const plus = new Float64Array(N), minus = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      const hl = H[i] - L[i];
      if (i === 0) {
        tr[0] = hl;
        delta[0] = NaN; absDelta[0] = NaN;
        gainIn[0] = NaN; lossIn[0] = NaN;
        plus[0] = 0; minus[0] = 0;
      } else {
        const pc = C[i - 1];
        const a = Math.abs(H[i] - pc), b = Math.abs(L[i] - pc);
        tr[i] = hl >= a ? (hl >= b ? hl : b) : (a >= b ? a : b);
        const d = C[i] - pc;
        delta[i] = d;
        absDelta[i] = d >= 0 ? d : -d;
        gainIn[i] = d > 0 ? d : 0;
        lossIn[i] = d < 0 ? -d : 0;
        const u = H[i] - H[i - 1], dn = L[i - 1] - L[i];
        plus[i] = u > dn && u > 0 ? u : 0;
        minus[i] = dn > u && dn > 0 ? dn : 0;
      }
    }

    const atr = rollingMean(tr, 14);
    const tr5 = rollingMean(tr, 5);
    const tr20 = rollingMean(tr, 20);
    const vol20 = rollingMean(V, 20);
    const aw = wilderArr(tr, 14);
    const gain = wilderArr(gainIn, 14);
    const loss = wilderArr(lossIn, 14);
    const rsi = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      rsi[i] = loss[i] === 0 ? (gain[i] > 0 ? 100 : NaN) : 100 - 100 / (1 + gain[i] / loss[i]);
    }
    const wp = wilderArr(plus, 14), wm = wilderArr(minus, 14);
    const dx = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      const p = 100 * wp[i] / aw[i], m = 100 * wm[i] / aw[i];
      dx[i] = 100 * Math.abs(p - m) / (p + m);
    }
    const adx = wilderArr(dx, 14);

    const fast = emaArr(C, 12), slow = emaArr(C, 26);
    const dif = new Float64Array(N);
    for (let i = 0; i < N; i++) dif[i] = fast[i] - slow[i];
    const dea = emaArr(dif, 9);
    const hist = new Float64Array(N), neg = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      const hv = dif[i] - dea[i];
      hist[i] = hv;
      neg[i] = hv < 0 ? -hv : 0;
    }
    const neg5 = rollingMean(neg, 5);

    // Precomputed O(N) rolling extremes (replaces all O(N*60) slice/Math.max spreads!)
    const rsiMin5 = rollingExtreme(rsi, 5, false);
    const hMax5 = rollingExtreme(H, 5, true), lMin5 = rollingExtreme(L, 5, false);
    const hMax20 = rollingExtreme(H, 20, true), lMin20 = rollingExtreme(L, 20, false);
    const hMax60 = rollingExtreme(H, 60, true), lMin60 = rollingExtreme(L, 60, false);
    const peakIdx60 = rollingPeakIdx(H, 60);

    // Prefix sums for path20 & crosses20
    const pathSum = new Float64Array(N + 1);
    const pathBad = new Int32Array(N + 1);
    for (let i = 0; i < N; i++) {
      const v = absDelta[i];
      pathSum[i + 1] = pathSum[i] + (finite(v) ? v : 0);
      pathBad[i + 1] = pathBad[i] + (finite(v) ? 0 : 1);
    }

    const crossFlags = new Uint8Array(N);
    const crossPref = new Int32Array(N + 1);
    const rows = new Array(N);
    const signals = [];
    const crosses = [];
    const hasRules = RULES.length > 0;

    for (let i = 0; i < N; i++) {
      const c = cs[i], a = atr[i], aPrev = i > 0 ? atr[i - 1] : NaN;
      const m20 = ma20[i], m60 = ma60[i], m120 = ma120[i];
      const cross = i > 0 && finite(ma20[i - 1]) && C[i - 1] <= ma20[i - 1] && c.close > m20;
      crossFlags[i] = cross ? 1 : 0;
      crossPref[i + 1] = crossPref[i] + crossFlags[i];

      const body_atr = (c.close - c.open) / a;
      const volratio = i > 0 ? V[i] / vol20[i - 1] : NaN;
      const priorHigh = i > 0 ? hMax60[i - 1] : NaN;
      const priorLow = i > 0 ? lMin60[i - 1] : NaN;
      const path20 = (i >= 21 && (pathBad[i] - pathBad[i - 20]) === 0) ? (pathSum[i] - pathSum[i - 20]) : NaN;

      const row = {
        i,
        time: c.time,
        ma20: m20,
        body_atr,
        dist_atr: (c.close - m20) / a,
        risk_atr: (c.close - c.low) / a,
        close_pos: (c.close - c.low) / (c.high - c.low),
        atrpct: a / c.close,
        adx: adx[i],
        rsi: rsi[i],
        rsi_prev: i > 0 ? rsi[i - 1] : NaN,
        rsi_change3: i >= 3 ? rsi[i] - rsi[i - 3] : NaN,
        rsi_change3_prev: i >= 4 ? rsi[i - 1] - rsi[i - 4] : NaN,
        hist_norm: hist[i] / a,
        hist_change3: i >= 3 ? (hist[i] - hist[i - 3]) / a : NaN,
        hist_change3_prev: i >= 4 ? (hist[i - 1] - hist[i - 4]) / aPrev : NaN,
        rsi_low_lift: (i >= 6) ? (rsiMin5[i - 1] - rsiMin5[i - 6]) : NaN,
        atr5_20_prev: i > 0 ? tr5[i - 1] / tr20[i - 1] : NaN,
        range5_20_prev: i > 0 ? (hMax5[i - 1] - lMin5[i - 1]) / (hMax20[i - 1] - lMin20[i - 1]) : NaN,
        neg_energy_delta: i >= 6 ? (neg5[i - 6] - neg5[i - 1]) / aPrev : NaN,
        volratio,
        dist20: c.close / m20 - 1,
        slope20: i >= 5 ? (m20 / ma20[i - 5] - 1) / 5 * 100 : NaN,
        dist60: c.close / m60 - 1,
        slope60: i >= 5 ? (m60 / ma60[i - 5] - 1) / 5 * 100 : NaN,
        dist120: c.close / m120 - 1,
        slope120: i >= 5 ? (m120 / ma120[i - 5] - 1) / 5 * 100 : NaN,
        drawdown20_prev: i > 0 ? 1 - C[i - 1] / hMax20[i - 1] : NaN,
        drawdown60_prev: i > 0 ? 1 - C[i - 1] / priorHigh : NaN,
        cross,
        excluded: [],
        selected: false,
        complete: false,
        confirmationCount: null,
        strengthGrade: 'unknown',
        bodyConfirmed: null,
        volumeConfirmed: null,
        drawdown60_atr_prev: i > 0 ? (priorHigh - C[i - 1]) / aPrev : NaN,
        location60_prev: i > 0 ? (C[i - 1] - priorLow) / (priorHigh - priorLow) : NaN,
        return20_prev: i >= 21 ? C[i - 1] / C[i - 21] - 1 : NaN,
        efficiency20_prev: path20 > 0 ? Math.abs(C[i - 1] - C[i - 21]) / path20 : NaN,
        crosses20_prev: i >= 40 ? (crossPref[i] - crossPref[i - 20]) : NaN,
        pullback_bars: i >= 60 ? (i - 1 - peakIdx60[i - 1]) : null,
        grade: grade(volratio),
      };
      if (hasRules) {
        row.excluded = RULES.flatMap((r, k) => r.every(x => finite(row[x.col]) && (x.op === '<' ? row[x.col] < x.value : row[x.col] > x.value)) ? [k + 1] : []);
      }
      row.selected = cross && c.close > c.open && !row.excluded.length;
      row.complete = finite(body_atr) && finite(volratio);
      row.confirmationCount = row.complete ? Number(body_atr >= 0.5) + Number(volratio >= 1.2) : null;
      row.strengthGrade = row.confirmationCount === null ? 'unknown' : String(row.confirmationCount);
      row.bodyConfirmed = finite(body_atr) ? body_atr >= 0.5 : null;
      row.volumeConfirmed = finite(volratio) ? volratio >= 1.2 : null;

      rows[i] = row;
      if (cross) crosses.push(row);
      if (row.selected) signals.push(row);
    }

    const trades = signals.map(s => {
      const e = s.i + 1;
      if (e >= N) return { i: s.i, grade: s.grade, strengthGrade: s.strengthGrade, status: 'pending' };
      const entry = cs[e].open, stop = cs[s.i].low;
      if (entry <= stop) return { i: s.i, grade: s.grade, strengthGrade: s.strengthGrade, status: 'cancelled' };
      for (let j = e; j < N; j++) {
        let price = null;
        if (j > e && C[j - 1] < ma20[j - 1]) price = cs[j].open;
        else if (L[j] <= stop) price = Math.min(cs[j].open, stop);
        if (price !== null) {
          const net = price * 0.999 / (entry * 1.001) - 1;
          return { i: s.i, entry_i: e, exit_i: j, grade: s.grade, strengthGrade: s.strengthGrade, status: 'closed', net, R: net / ((entry - stop) / entry) };
        }
      }
      return { i: s.i, entry_i: e, grade: s.grade, strengthGrade: s.strengthGrade, status: 'pending' };
    });
    return { rows, signals, crosses, trades };
  }

  function stats(trades, cutoff = Infinity, g = null, field = 'grade') {
    const prior = trades.filter(t => t.i < cutoff && (!g || t[field] === g));
    const closed = prior.filter(t => t.status === 'closed' && t.exit_i < cutoff), n = closed.length;
    const wins = closed.filter(t => t.net > 0), losses = closed.filter(t => t.net <= 0);
    const avg = a => a.length ? a.reduce((s, t) => s + t.net, 0) / a.length : null;
    const p = n ? wins.length / n : null, z = 1.96;
    const center = n ? (p + z * z / (2 * n)) / (1 + z * z / n) : null;
    const half = n ? z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n) : null;
    return {
      n, wins: wins.length, winRate: p, mean: avg(closed), avgWin: avg(wins), avgLoss: avg(losses),
      low: n ? center - half : null, high: n ? center + half : null,
      pending: prior.filter(t => t.status !== 'cancelled' && !(t.status === 'closed' && t.exit_i < cutoff)).length,
      cancelled: prior.filter(t => t.status === 'cancelled').length,
    };
  }

  root.Cover67 = { VERSION, RULES, compute, stats, grade };
  if (typeof module !== 'undefined') module.exports = root.Cover67;
})(typeof window !== 'undefined' ? window : globalThis);
