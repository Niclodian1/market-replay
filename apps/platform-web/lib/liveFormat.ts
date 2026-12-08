// Pure formatting, classification, and calculation helpers for Module 1 Live Review.
// Intentionally dependency-free so node --test can run unit tests directly.

export type LiveQuadrantKey = 'good_win' | 'good_loss' | 'bad_win' | 'bad_loss'

export interface QuadrantMeta {
  key: LiveQuadrantKey
  label: string
  hint: string
  tone: 'up' | 'info' | 'accent' | 'down'
}

export const QUADRANT_OPTIONS: readonly QuadrantMeta[] = [
  { key: 'good_win', label: '好单赚', hint: '按系统执行且盈利', tone: 'up' },
  { key: 'good_loss', label: '好单损', hint: '按规则执行但正常止损', tone: 'info' },
  { key: 'bad_win', label: '坏单赚', hint: '违纪或扛单侥幸盈利', tone: 'accent' },
  { key: 'bad_loss', label: '坏单损', hint: '违纪或情绪单导致亏损', tone: 'down' },
] as const

export const QUADRANT_MAP: Record<LiveQuadrantKey, QuadrantMeta> = {
  good_win: QUADRANT_OPTIONS[0],
  good_loss: QUADRANT_OPTIONS[1],
  bad_win: QUADRANT_OPTIONS[2],
  bad_loss: QUADRANT_OPTIONS[3],
}

export const QUICK_REVIEW_TAGS: readonly string[] = [
  '顺势',
  '逆势',
  '追高/摸顶',
  '未等收线',
  '情绪单',
  '重仓',
  '拿不住',
  '严格止损',
  '没看订单流',
  '好执行',
] as const

export const SHORT_GAP_THRESHOLD_SEC = 1800
export const CRITICAL_GAP_THRESHOLD_SEC = 300

export function parseDecimal(val: string | number | null | undefined): number | null {
  if (val === null || val === undefined) return null
  if (typeof val === 'number') return Number.isFinite(val) ? val : null
  const trimmed = val.trim()
  if (!trimmed) return null
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) ? parsed : null
}

export function fmtUsdt(
  val: string | number | null | undefined,
  opts?: { signed?: boolean; suffix?: string; maxDecimals?: number },
): string {
  const num = parseDecimal(val)
  if (num === null) return '—'
  const signed = opts?.signed ?? false
  const suffix = opts?.suffix ?? ' U'
  const abs = Math.abs(num)
  const decimals =
    opts?.maxDecimals !== undefined
      ? opts.maxDecimals
      : abs > 0 && abs < 0.01
        ? 4
        : 2
  const sign = num > 0 ? (signed ? '+' : '') : num < 0 ? '-' : ''
  const formatted = abs.toLocaleString('en-US', {
    minimumFractionDigits: Math.min(2, decimals),
    maximumFractionDigits: decimals,
  })
  return `${sign}${formatted}${suffix}`
}

export function fmtNotional(val: string | number | null | undefined): string {
  const num = parseDecimal(val)
  if (num === null) return '—'
  const abs = Math.abs(num)
  if (abs >= 1000) {
    return `$${abs.toLocaleString('en-US', { maximumFractionDigits: 0 })}`
  }
  return `$${abs.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`
}

export function fmtPrice(val: string | number | null | undefined): string {
  const num = parseDecimal(val)
  if (num === null) return '—'
  const abs = Math.abs(num)
  if (abs >= 10000) {
    return num.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 2 })
  }
  if (abs >= 100) {
    return num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  }
  if (abs >= 1) {
    return num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })
  }
  return num.toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 6 })
}

export function fmtQty(val: string | number | null | undefined): string {
  const num = parseDecimal(val)
  if (num === null) return '—'
  if (num === 0) return '0'
  const abs = Math.abs(num)
  const digits = abs >= 100 ? 2 : abs >= 1 ? 4 : 6
  return Number(num.toFixed(digits)).toString()
}

/**
 * Formats a ratio (0..1) or percentage value as `XX.X%`.
 * If `assumeRatio` is true, multiplies by 100 when |v| <= 1.0001 (unless already pct).
 * Prefer explicit `mode`: 'ratio' (0.65 -> 65.0%) or 'percent' (65.0 -> 65.0%).
 */
export function fmtPercent(
  val: string | number | null | undefined,
  mode: 'ratio' | 'percent' = 'percent',
  digits = 1,
): string {
  const num = parseDecimal(val)
  if (num === null) return '—'
  const pct = mode === 'ratio' ? num * 100 : num
  return `${pct.toFixed(digits)}%`
}

export function fmtDuration(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return '—'
  const s = Math.max(0, Math.round(sec))
  if (s < 60) return `${s}s`
  const mins = Math.floor(s / 60)
  const remSec = s % 60
  if (mins < 60) {
    return remSec > 0 ? `${mins}m${String(remSec).padStart(2, '0')}s` : `${mins}m`
  }
  const hrs = Math.floor(mins / 60)
  const remMin = mins % 60
  if (hrs < 24) {
    return remMin > 0 ? `${hrs}h${String(remMin).padStart(2, '0')}m` : `${hrs}h`
  }
  const days = Math.floor(hrs / 24)
  const remHr = hrs % 24
  return remHr > 0 ? `${days}d${remHr}h` : `${days}d`
}

export function isShortGap(gapSec: number | null | undefined): boolean {
  return gapSec !== null && gapSec !== undefined && Number.isFinite(gapSec) && gapSec >= 0 && gapSec <= SHORT_GAP_THRESHOLD_SEC
}

export function shortGapSeverity(gapSec: number | null | undefined): 'critical' | 'warn' | null {
  if (!isShortGap(gapSec)) return null
  return (gapSec as number) <= CRITICAL_GAP_THRESHOLD_SEC ? 'critical' : 'warn'
}

export function computeRMultiple(
  netPnlUsdt: string | number | null | undefined,
  plannedRiskUsdt: string | number | null | undefined,
): string | null {
  const pnl = parseDecimal(netPnlUsdt)
  const risk = parseDecimal(plannedRiskUsdt)
  if (pnl === null || risk === null || risk <= 0) return null
  return (pnl / risk).toFixed(2)
}

export function fmtRMultiple(val: string | number | null | undefined): string {
  const num = parseDecimal(val)
  if (num === null) return '—'
  return `${num > 0 ? '+' : ''}${num.toFixed(2)}R`
}

export interface GivebackInfo {
  givebackUsdt: number
  givebackPct: number
  severe: boolean
}

export function computeGivebackInfo(
  mfeUsdt: string | number | null | undefined,
  netPnlUsdt: string | number | null | undefined,
): GivebackInfo | null {
  const mfe = parseDecimal(mfeUsdt)
  const net = parseDecimal(netPnlUsdt)
  if (mfe === null || net === null || mfe <= 0) return null
  const givebackUsdt = mfe - net
  if (givebackUsdt <= 0) return null
  const givebackPct = (givebackUsdt / mfe) * 100
  const severe = mfe >= 10 && (net <= 0 || givebackPct >= 50)
  return { givebackUsdt, givebackPct, severe }
}

function getDatePartsInTz(ms: number, timeZone: string): {
  year: string
  month: string
  day: string
  hour: string
  minute: string
  second: string
} {
  try {
    const formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    })
    const parts = formatter.formatToParts(new Date(ms))
    const map: Record<string, string> = {}
    for (const p of parts) {
      map[p.type] = p.value
    }
    return {
      year: map.year ?? '0000',
      month: map.month ?? '00',
      day: map.day ?? '00',
      hour: map.hour === '24' ? '00' : (map.hour ?? '00'),
      minute: map.minute ?? '00',
      second: map.second ?? '00',
    }
  } catch {
    const d = new Date(ms)
    return {
      year: String(d.getUTCFullYear()),
      month: String(d.getUTCMonth() + 1).padStart(2, '0'),
      day: String(d.getUTCDate()).padStart(2, '0'),
      hour: String(d.getUTCHours()).padStart(2, '0'),
      minute: String(d.getUTCMinutes()).padStart(2, '0'),
      second: String(d.getUTCSeconds()).padStart(2, '0'),
    }
  }
}

export function fmtDateTime(ms: number | null | undefined, timeZone = 'Asia/Shanghai'): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—'
  const p = getDatePartsInTz(ms, timeZone)
  return `${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`
}

export function fmtTimeRange(
  openedAtMs: number,
  closedAtMs: number | null | undefined,
  timeZone = 'Asia/Shanghai',
): string {
  const open = getDatePartsInTz(openedAtMs, timeZone)
  const openStr = `${open.month}-${open.day} ${open.hour}:${open.minute}:${open.second}`
  if (closedAtMs === null || closedAtMs === undefined || !Number.isFinite(closedAtMs)) {
    return `${openStr} → 持仓中`
  }
  const close = getDatePartsInTz(closedAtMs, timeZone)
  const sameDay = open.year === close.year && open.month === close.month && open.day === close.day
  const closeStr = sameDay
    ? `${close.hour}:${close.minute}:${close.second}`
    : `${close.month}-${close.day} ${close.hour}:${close.minute}:${close.second}`
  return `${openStr} → ${closeStr}`
}

export function fmtLegRole(role: string): { label: string; tone: 'up' | 'down' | 'info' | 'accent' | 'neutral' } {
  switch (role.toUpperCase()) {
    case 'OPEN':
      return { label: '开仓', tone: 'info' }
    case 'ADD':
      return { label: '加仓', tone: 'accent' }
    case 'REDUCE':
      return { label: '减仓', tone: 'neutral' }
    case 'CLOSE':
      return { label: '平仓', tone: 'up' }
    default:
      return { label: role, tone: 'neutral' }
  }
}

export function fmtQualityFlag(flag: string): string {
  const map: Record<string, string> = {
    fee_conversion_gap: '非USDT手续费缺汇率',
    truncated_history_open: '回溯窗口前已开仓',
    ambiguous_hedge_funding: '双向同持资金费未分摊',
    unallocated_funding: '含未分摊资金费',
    inherited_open: '窗口前已开仓',
    partial_history: '历史记录不完整',
    mfe_unavailable: '缺1m K线无法算MFE',
    open_position_mismatch: '未平仓位与币安不一致',
    reconciliation_mismatch: '盈亏对账存在差额',
  }
  return map[flag] ?? flag
}

export function fmtOriginType(origin: string | null | undefined): string {
  if (!origin) return '常规周期'
  const map: Record<string, string> = {
    clean_open: '完整周期',
    truncated_open: '窗口前已开仓',
    flip_open: '反手开仓',
  }
  return map[origin] ?? origin
}

export function fmtMfeSource(source: string | null | undefined): string {
  if (!source) return '—'
  const map: Record<string, string> = {
    mark_1m: '1m 标记K线',
    fills_only: '仅成交价估算',
  }
  return map[source] ?? source
}

export function fmtSyncHealth(health: string | null | undefined): {
  label: string
  tone: 'up' | 'down' | 'accent' | 'neutral'
} {
  switch ((health ?? '').toLowerCase()) {
    case 'ok':
    case 'healthy':
      return { label: '同步正常', tone: 'up' }
    case 'degraded':
      return { label: '同步降级', tone: 'accent' }
    case 'error':
      return { label: '同步异常', tone: 'down' }
    case 'never_synced':
      return { label: '尚未同步', tone: 'neutral' }
    default:
      return { label: health || '未知', tone: 'neutral' }
  }
}

export function pnlTone(val: string | number | null | undefined): 'up' | 'down' | 'neutral' {
  const num = parseDecimal(val)
  if (num === null || num === 0) return 'neutral'
  return num > 0 ? 'up' : 'down'
}
