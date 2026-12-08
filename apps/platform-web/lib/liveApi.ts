import axios from 'axios'
import { apiClient } from '@/lib/api'

// ============================================================
// Module 1: Live Review API Types & Client
// All USDT / price / qty / R values are Decimal strings from backend.
// ============================================================

export type LivePositionMode = 'hedge' | 'one_way' | 'unknown' | (string & {})
export type LiveDirection = 'LONG' | 'SHORT' | (string & {})
export type LiveLifecycle = 'OPEN' | 'CLOSED' | (string & {})
export type LiveQualityQuadrant = 'good_win' | 'good_loss' | 'bad_win' | 'bad_loss'
export type LivePrivacyMode = 'detailed' | 'minimal'
export type LiveSyncMode = 'incremental' | 'full_backfill'
export type LiveSortOrder = 'asc' | 'desc'

export interface LiveConfigStatus {
  binance_configured: boolean
  feishu_configured: boolean
  account_label: string
  position_mode: LivePositionMode | null
  proxy_configured: boolean
  risk_day_timezone: string
  last_sync_at_ms: number | null
  sync_health: string | null
}

export interface LiveSyncParams {
  days?: number
  mode?: LiveSyncMode
  compute_mfe?: boolean
}

export interface LiveReconciliation {
  cycles_net_pnl_usdt: string | null
  income_net_total_usdt: string | null
  diff_usdt: string | null
  matched: boolean
  open_positions_matched: boolean
  warnings: string[]
}

export interface LiveSyncResult {
  account_id: number | string
  position_mode: string
  symbols_synced: string[]
  new_fills: number
  new_income: number
  cycles_upserted: number
  mfe_updated: number
  reconciliation: LiveReconciliation
  synced_at_ms: number
}

export interface LiveSummaryParams {
  days?: number
  symbol?: string
}

export interface LiveSummary {
  days: number | null
  symbol: string | null
  total_cycles: number
  open_cycles: number
  closed_cycles: number
  wins: number
  losses: number
  win_rate: number | string | null
  net_pnl_usdt: string | null
  gross_realized_pnl_usdt: string | null
  total_fees_usdt: string | null
  total_funding_usdt: string | null
  fee_drag_pct: number | string | null
  max_win_usdt: string | null
  max_loss_usdt: string | null
  avg_win_usdt: string | null
  avg_loss_usdt: string | null
  profit_factor: number | string | null
  short_gap_cycles: number
  unreviewed_cycles: number
  mistake_cycles: number
  unallocated_funding_usdt: string | null
  reconciliation_diff_usdt: string | null
  last_sync_at_ms: number | null
}

export interface LiveCycleLeg {
  id: number
  leg_role: 'OPEN' | 'ADD' | 'REDUCE' | 'CLOSE' | (string & {})
  side: 'BUY' | 'SELL' | (string & {})
  qty: string | null
  price: string | null
  realized_pnl_usdt: string | null
  allocated_fee_native: string | null
  fee_asset: string | null
  allocated_fee_usdt: string | null
  fee_conversion_gap: boolean
  event_time_ms: number
}

export interface LiveCycleAnnotation {
  cycle_key: string
  quality_quadrant: LiveQualityQuadrant | null
  tags: string[]
  planned_risk_usdt: string | null
  r_multiple: string | null
  user_note: string | null
  is_mistake_flagged: boolean
  annotated_at_ms: number | null
}

export interface LiveAnnotationInput {
  quality_quadrant?: LiveQualityQuadrant | null
  tags?: string[]
  planned_risk_usdt?: string | null
  user_note?: string | null
  is_mistake_flagged?: boolean
}

export interface LiveCycle {
  cycle_key: string
  symbol: string
  position_side: 'LONG' | 'SHORT' | 'BOTH' | (string & {})
  direction: LiveDirection
  lifecycle: LiveLifecycle
  origin_type: string | null
  opened_at_ms: number
  closed_at_ms: number | null
  duration_sec: number | null
  open_gap_from_prev_account_close_sec: number | null
  open_gap_from_prev_symbol_close_sec: number | null
  entry_avg_price: string | null
  exit_avg_price: string | null
  peak_qty: string | null
  remaining_qty: string | null
  peak_notional_usdt: string | null
  leverage_snapshot: number | string | null
  realized_gross_pnl_usdt: string | null
  confirmed_fees_usdt: string | null
  signed_funding_usdt: string | null
  net_pnl_usdt: string | null
  mfe_usdt: string | null
  mae_usdt: string | null
  mfe_source: string | null
  quality_flags: string[]
  legs: LiveCycleLeg[]
  annotation: LiveCycleAnnotation | null
}

export interface LiveCyclesParams {
  days?: number
  symbol?: string
  only_mistakes?: boolean
  sort?: LiveSortOrder
}

export interface LiveCyclesResponse {
  total: number
  items: LiveCycle[]
}

export interface LiveExportMarkdownPayload {
  date?: string
  days?: number
  cycle_keys?: string[]
  include_ai_prompt?: boolean
}

export interface LiveExportMarkdownResponse {
  title: string
  cycle_count: number
  markdown: string
}

export interface LiveFeishuDigestPayload {
  date?: string
  days?: number
  privacy_mode?: LivePrivacyMode
}

export interface LiveFeishuDigestResponse {
  ok: boolean
  sent_at_ms: number | null
  cycle_count: number
  title: string
  preview_text: string
}

// ============================================================
// API Calls
// ============================================================

export const getLiveConfigStatus = (): Promise<LiveConfigStatus> =>
  apiClient.get<LiveConfigStatus>('/api/live/config-status').then((r) => r.data)

export const triggerLiveSync = (params?: LiveSyncParams): Promise<LiveSyncResult> =>
  apiClient
    .post<LiveSyncResult>('/api/live/sync', params ?? {}, { timeout: 180_000 })
    .then((r) => r.data)

export const getLiveSummary = (params?: LiveSummaryParams): Promise<LiveSummary> => {
  const query: Record<string, string | number> = {}
  if (params?.days !== undefined) query.days = params.days
  if (params?.symbol && params.symbol.trim()) query.symbol = params.symbol.trim().toUpperCase()
  return apiClient
    .get<LiveSummary>('/api/live/summary', { params: query })
    .then((r) => r.data)
}

export const getLiveCycles = (params?: LiveCyclesParams): Promise<LiveCyclesResponse> => {
  const query: Record<string, string | number | boolean> = {}
  if (params?.days !== undefined) query.days = params.days
  if (params?.symbol && params.symbol.trim()) query.symbol = params.symbol.trim().toUpperCase()
  if (params?.only_mistakes !== undefined) query.only_mistakes = params.only_mistakes
  if (params?.sort) query.sort = params.sort
  return apiClient
    .get<LiveCyclesResponse>('/api/live/cycles', { params: query })
    .then((r) => r.data)
}

export const updateCycleAnnotation = (
  cycleKey: string,
  payload: LiveAnnotationInput,
): Promise<LiveCycleAnnotation> =>
  apiClient
    .patch<LiveCycleAnnotation>(
      `/api/live/cycles/${encodeURIComponent(cycleKey)}/annotation`,
      payload,
    )
    .then((r) => r.data)

export const exportLiveReviewMarkdown = (
  payload: LiveExportMarkdownPayload,
): Promise<LiveExportMarkdownResponse> =>
  apiClient
    .post<LiveExportMarkdownResponse>('/api/live/review/export-markdown', payload, {
      timeout: 30_000,
    })
    .then((r) => r.data)

export const sendFeishuDigest = (
  payload: LiveFeishuDigestPayload,
): Promise<LiveFeishuDigestResponse> =>
  apiClient
    .post<LiveFeishuDigestResponse>('/api/live/feishu/send-digest', payload, {
      timeout: 30_000,
    })
    .then((r) => r.data)

/** Extract human-readable error message from Axios / FastAPI error responses. */
export function extractLiveApiError(err: unknown, fallback = '请求失败，请稍后重试'): string {
  if (axios.isAxiosError(err)) {
    const data = err.response?.data as
      | { detail?: string | Array<{ msg?: string; loc?: unknown[] }>; message?: string }
      | undefined
    if (typeof data?.detail === 'string' && data.detail.trim()) {
      return data.detail
    }
    if (Array.isArray(data?.detail) && data.detail.length > 0) {
      return data.detail.map((d) => d.msg || JSON.stringify(d)).join('; ')
    }
    if (typeof data?.message === 'string' && data.message.trim()) {
      return data.message
    }
    if (err.code === 'ECONNABORTED') {
      return '请求超时，请检查代理或稍后重试'
    }
    if (!err.response) {
      return '无法连接到后端服务，请确认 platform-api 已启动'
    }
    return `接口错误 (HTTP ${err.response.status})`
  }
  if (err instanceof Error && err.message) {
    return err.message
  }
  return fallback
}
