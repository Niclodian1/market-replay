'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  exportLiveReviewMarkdown,
  extractLiveApiError,
  getLiveConfigStatus,
  getLiveCycles,
  getLiveSummary,
  sendFeishuDigest,
  triggerLiveSync,
  updateCycleAnnotation,
  type LiveAnnotationInput,
  type LiveExportMarkdownResponse,
  type LiveFeishuDigestResponse,
  type LivePrivacyMode,
  type LiveSortOrder,
  type LiveSyncMode,
  type LiveSyncResult,
} from '@/lib/liveApi'
import { fmtDateTime, fmtSyncHealth, fmtUsdt } from '@/lib/liveFormat'
import { holdingExport } from '@/lib/holdingExport'
import { SetupBanner } from '@/components/live/SetupBanner'
import { KpiCards } from '@/components/live/KpiCards'
import { CycleRow } from '@/components/live/CycleRow'
import { MarkdownModal } from '@/components/live/MarkdownModal'

type RangeOption = '1' | '7' | '30' | '90' | 'all'

const RANGE_OPTIONS: { key: RangeOption; label: string; days: number }[] = [
  { key: '1', label: '今日 1天', days: 1 },
  { key: '7', label: '近7天', days: 7 },
  { key: '30', label: '近30天', days: 30 },
  { key: '90', label: '近90天', days: 90 },
  { key: 'all', label: '全部', days: 3650 },
]

interface FeedbackBanner {
  tone: 'up' | 'down' | 'accent' | 'info'
  title: string
  detail?: string
  actionLabel?: string
  onAction?: () => void
}

function formatPositionMode(mode: string | null | undefined): string {
  if (!mode) return '待检测'
  const lower = mode.toLowerCase()
  if (lower === 'unknown') return '待检测'
  if (lower === 'hedge') return '双向持仓 Hedge'
  if (lower === 'one_way' || lower === 'oneway') return '单向持仓 One-way'
  return mode
}

export default function LiveReviewPage() {
  const queryClient = useQueryClient()

  // Filter & view state
  const [range, setRange] = useState<RangeOption>('30')
  const [symbolInput, setSymbolInput] = useState('')
  const [debouncedSymbol, setDebouncedSymbol] = useState('')
  const [onlyMistakes, setOnlyMistakes] = useState(false)
  const [sort, setSort] = useState<LiveSortOrder>('asc')
  const [feishuPrivacy, setFeishuPrivacy] = useState<LivePrivacyMode>('detailed')

  // Expanded timeline rows
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({})

  // Feedback toast/banner + markdown modal + feishu preview
  const [banner, setBanner] = useState<FeedbackBanner | null>(null)
  const [syncResult, setSyncResult] = useState<LiveSyncResult | null>(null)
  const [markdownModal, setMarkdownModal] = useState<{
    data: LiveExportMarkdownResponse
    clipboardFailed: boolean
  } | null>(null)
  const [lastFeishuResult, setLastFeishuResult] = useState<LiveFeishuDigestResponse | null>(null)
  const [showFeishuPreview, setShowFeishuPreview] = useState(false)

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSymbol(symbolInput.trim().toUpperCase())
    }, 260)
    return () => clearTimeout(timer)
  }, [symbolInput])

  const selectedDays = useMemo(() => {
    const found = RANGE_OPTIONS.find((r) => r.key === range)
    return found ? found.days : 30
  }, [range])

  // Queries
  const configQ = useQuery({
    queryKey: ['live', 'config-status'],
    queryFn: getLiveConfigStatus,
    staleTime: 60_000,
    retry: 1,
  })

  const summaryQ = useQuery({
    queryKey: ['live', 'summary', selectedDays, debouncedSymbol],
    queryFn: () =>
      getLiveSummary({
        days: selectedDays,
        symbol: debouncedSymbol || undefined,
      }),
    staleTime: 15_000,
    retry: 1,
  })

  const cyclesQ = useQuery({
    queryKey: ['live', 'cycles', selectedDays, debouncedSymbol, onlyMistakes, sort],
    queryFn: () =>
      getLiveCycles({
        days: selectedDays,
        symbol: debouncedSymbol || undefined,
        only_mistakes: onlyMistakes,
        sort,
      }),
    staleTime: 15_000,
    retry: 1,
  })

  const timeZone = configQ.data?.risk_day_timezone || 'Asia/Shanghai'
  const cycles = useMemo(() => cyclesQ.data?.items ?? [], [cyclesQ.data?.items])

  function downloadHoldingCases() {
    const data = holdingExport(cycles)
    const n = data.cases.length
    if (!n) {
      setBanner({ tone: 'accent', title: '筛选范围内没有资料完整的 USDT 已平仓交易' })
      return
    }
    const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }))
    const a = document.createElement('a')
    a.href = url
    a.download = 'holding-live-' + Date.now() + '.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    setBanner({
      tone: 'up', title: `已导出 ${n} 个已平仓案例，跳过 ${cycles.length - n} 个未平仓或资料不全的周期`,
      detail: '到本地练习站的「战绩 → 持仓复盘库」导入 JSON。文件含成交与备注，请私密保存。',
    })
  }

  // Mutations
  const syncMutation = useMutation({
    mutationFn: (mode: LiveSyncMode) =>
      triggerLiveSync({
        days: mode === 'full_backfill' ? 90 : Math.min(90, Math.max(selectedDays, 7)),
        mode,
        compute_mfe: true,
      }),
    onSuccess: (res) => {
      setSyncResult(res)
      setBanner(null)
      void queryClient.invalidateQueries({ queryKey: ['live'] })
    },
    onError: (err) => {
      setBanner({
        tone: 'down',
        title: '同步币安失败',
        detail: extractLiveApiError(err, '同步失败，请检查币安只读 Key 与代理配置'),
      })
    },
  })

  const exportMutation = useMutation({
    mutationFn: async (): Promise<LiveExportMarkdownResponse> => {
      const hasSubsetFilter = Boolean(debouncedSymbol || onlyMistakes)
      if (hasSubsetFilter) {
        if (cycles.length === 0) {
          return { title: '', cycle_count: 0, markdown: '' }
        }
        return exportLiveReviewMarkdown({
          cycle_keys: cycles.map((c) => c.cycle_key),
          include_ai_prompt: true,
        })
      }
      return exportLiveReviewMarkdown({
        days: selectedDays,
        include_ai_prompt: true,
      })
    },
    onSuccess: async (res) => {
      if (!res.markdown || res.cycle_count === 0) {
        setBanner({
          tone: 'accent',
          title: '当前范围内没有可导出的交易',
          detail: '请先同步币安历史成交或放宽时间/筛选范围。',
        })
        return
      }
      try {
        await navigator.clipboard.writeText(res.markdown)
        setBanner({
          tone: 'up',
          title: `已复制 ${res.cycle_count} 笔交易的 AI 复盘 Markdown（按时间正序）`,
          detail: '可直接粘贴发送给 AI 进行深度复盘分析。',
          actionLabel: '查看 / 预览',
          onAction: () => setMarkdownModal({ data: res, clipboardFailed: false }),
        })
      } catch {
        setMarkdownModal({ data: res, clipboardFailed: true })
      }
    },
    onError: (err) => {
      setBanner({
        tone: 'down',
        title: '导出 AI 复盘 Markdown 失败',
        detail: extractLiveApiError(err),
      })
    },
  })

  const feishuMutation = useMutation({
    mutationFn: () =>
      sendFeishuDigest({
        days: selectedDays,
        privacy_mode: feishuPrivacy,
      }),
    onSuccess: (res) => {
      setLastFeishuResult(res)
      setShowFeishuPreview(false)
      setBanner({
        tone: res.ok ? 'up' : 'down',
        title: res.ok
          ? `已推送复盘卡片到飞书（${res.cycle_count} 笔交易 · ${feishuPrivacy === 'minimal' ? '脱敏模式' : '详细模式'}）`
          : '飞书推送未成功',
        detail: res.title || undefined,
        actionLabel: res.preview_text ? '查看推送预览' : undefined,
        onAction: res.preview_text ? () => setShowFeishuPreview((v) => !v) : undefined,
      })
    },
    onError: (err) => {
      setBanner({
        tone: 'down',
        title: '推送飞书失败',
        detail: extractLiveApiError(err, '请检查 LIVE_FEISHU_WEBHOOK_URL 配置'),
      })
    },
  })

  const handleSaveAnnotation = useCallback(
    async (cycleKey: string, payload: LiveAnnotationInput) => {
      try {
        await updateCycleAnnotation(cycleKey, payload)
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['live', 'cycles'] }),
          queryClient.invalidateQueries({ queryKey: ['live', 'summary'] }),
        ])
      } catch (err) {
        throw new Error(extractLiveApiError(err, '保存复盘失败'))
      }
    },
    [queryClient],
  )

  const toggleExpand = (cycleKey: string) => {
    setExpandedKeys((prev) => ({ ...prev, [cycleKey]: !prev[cycleKey] }))
  }

  const allExpanded = cycles.length > 0 && cycles.every((c) => expandedKeys[c.cycle_key])
  const toggleExpandAll = () => {
    if (allExpanded) {
      setExpandedKeys({})
    } else {
      const next: Record<string, boolean> = {}
      for (const c of cycles) next[c.cycle_key] = true
      setExpandedKeys(next)
    }
  }

  const lastSyncMs = configQ.data?.last_sync_at_ms ?? summaryQ.data?.last_sync_at_ms ?? null
  const primaryError = cyclesQ.error || summaryQ.error

  return (
    <div className="page">
      <div className="page-inner" style={{ maxWidth: 1440, margin: '0 auto' }}>
        {/* Header Row */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
            marginBottom: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div>
              <div className="section-title">BINANCE USD-M LIVE REVIEW</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 2, flexWrap: 'wrap' }}>
                <h1 style={{ margin: 0, fontSize: 19, fontWeight: 700, color: 'var(--fg-0)' }}>
                  实盘复盘
                </h1>
                {configQ.data && (
                  <>
                    <span className="chip">{configQ.data.account_label || 'binance-main'}</span>
                    <span className="chip info">{formatPositionMode(configQ.data.position_mode)}</span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div
            className="mono"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              fontSize: 11,
              color: 'var(--fg-2)',
              flexWrap: 'wrap',
            }}
          >
            {lastSyncMs && <span>上次同步 {fmtDateTime(lastSyncMs, timeZone)}</span>}
            {configQ.data?.sync_health && (() => {
              const healthMeta = fmtSyncHealth(configQ.data.sync_health)
              return (
                <span className={`chip ${healthMeta.tone === 'neutral' ? '' : healthMeta.tone}`}>
                  {healthMeta.label}
                </span>
              )
            })()}
          </div>
        </div>

        {/* Setup Banner (only shown when Binance or Feishu not configured) */}
        {configQ.data && <SetupBanner config={configQ.data} />}

        {/* Top Action Bar */}
        <div
          className="panel"
          style={{
            padding: '10px 12px',
            marginBottom: 12,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexWrap: 'wrap',
          }}
        >
          {/* Left: Range + Filters + Sort */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <div className="tweak-segment" style={{ minWidth: 310 }}>
              {RANGE_OPTIONS.map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  className={range === opt.key ? 'on' : ''}
                  onClick={() => setRange(opt.key)}
                  style={{ padding: '0 9px', whiteSpace: 'nowrap' }}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div style={{ position: 'relative', width: 138 }}>
              <svg
                style={{
                  position: 'absolute',
                  left: 8,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  width: 12,
                  height: 12,
                  color: 'var(--fg-3)',
                  pointerEvents: 'none',
                }}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="11" cy="11" r="7" />
                <path d="M20 20l-3.5-3.5" />
              </svg>
              <input
                className="mr-input mono"
                style={{ paddingLeft: 26, paddingRight: symbolInput ? 22 : 8, fontSize: 11.5 }}
                placeholder="筛选币种…"
                value={symbolInput}
                onChange={(e) => setSymbolInput(e.target.value.toUpperCase())}
              />
              {symbolInput && (
                <button
                  type="button"
                  aria-label="清除币种筛选"
                  onClick={() => setSymbolInput('')}
                  style={{
                    position: 'absolute',
                    right: 5,
                    top: '50%',
                    transform: 'translateY(-50%)',
                    background: 'transparent',
                    border: 0,
                    color: 'var(--fg-3)',
                    fontSize: 13,
                    lineHeight: 1,
                    padding: '0 3px',
                  }}
                >
                  ×
                </button>
              )}
            </div>

            <button
              type="button"
              className="btn"
              onClick={() => setOnlyMistakes((v) => !v)}
              style={{
                background: onlyMistakes ? 'var(--accent-dim)' : 'var(--bg-2)',
                borderColor: onlyMistakes ? 'var(--accent)' : 'var(--line-1)',
                color: onlyMistakes ? 'var(--accent)' : 'var(--fg-1)',
                fontWeight: onlyMistakes ? 600 : 500,
              }}
            >
              {onlyMistakes ? '★ 只看错题本' : '☆ 只看错题本'}
              {(summaryQ.data?.mistake_cycles ?? 0) > 0 && (
                <span className="mono" style={{ fontSize: 10.5, opacity: 0.9 }}>
                  ({summaryQ.data?.mistake_cycles})
                </span>
              )}
            </button>

            <div className="tweak-segment">
              <button
                type="button"
                className={sort === 'asc' ? 'on' : ''}
                onClick={() => setSort('asc')}
                style={{ padding: '0 9px', whiteSpace: 'nowrap' }}
                title="按真实开仓时间正序排列，最容易看出情绪连单链条"
              >
                正序 ↑
              </button>
              <button
                type="button"
                className={sort === 'desc' ? 'on' : ''}
                onClick={() => setSort('desc')}
                style={{ padding: '0 9px', whiteSpace: 'nowrap' }}
                title="按开仓时间倒序，最新交易置顶"
              >
                倒序 ↓
              </button>
            </div>
          </div>

          {/* Right: Primary Workflow Buttons */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <button
                type="button"
                className="btn primary"
                disabled={syncMutation.isPending}
                onClick={() => syncMutation.mutate('incremental')}
                title="增量同步币安合约成交、资金费与 1m K 线 MFE/MAE"
              >
                {syncMutation.isPending ? '同步中…' : '🔄 同步币安'}
              </button>
              <button
                type="button"
                className="btn small"
                disabled={syncMutation.isPending}
                onClick={() => syncMutation.mutate('full_backfill')}
                title="全量回补近 90 天币安合约历史并重新对账"
                style={{ height: 28, color: 'var(--fg-2)' }}
              >
                全量90天
              </button>
            </div>

            <button type="button" className="btn" disabled={cyclesQ.isFetching || !cycles.length}
              onClick={downloadHoldingCases} title="仅导出当前筛选下的已平仓 USDT 合约，包含成交和复盘备注">
              导出持仓案例
            </button>
            <button
              type="button"
              className="btn"
              disabled={exportMutation.isPending}
              onClick={() => exportMutation.mutate()}
              title="按真实开仓时间正序生成 Markdown + 标准 AI 复盘提示词并复制到剪贴板"
            >
              {exportMutation.isPending ? '生成中…' : '📋 一键复制给 AI 复盘'}
            </button>

            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <button
                type="button"
                className="btn"
                disabled={feishuMutation.isPending}
                onClick={() => feishuMutation.mutate()}
                title="推送当前时间范围的复盘汇总卡片到飞书私密群"
              >
                {feishuMutation.isPending ? '推送中…' : '📨 推送复盘到飞书'}
              </button>
              <button
                type="button"
                className="btn small ghost"
                onClick={() =>
                  setFeishuPrivacy((p) => (p === 'detailed' ? 'minimal' : 'detailed'))
                }
                title="切换飞书推送隐私模式：详细（含金额） / 脱敏（隐藏金额）"
                style={{
                  height: 28,
                  color: feishuPrivacy === 'minimal' ? 'var(--accent)' : 'var(--fg-2)',
                  border: '1px solid var(--line-1)',
                }}
              >
                {feishuPrivacy === 'minimal' ? '脱敏' : '详细'}
              </button>
            </div>
          </div>
        </div>

        {/* Sync Result Toast/Banner */}
        {syncResult && (
          <div
            className="panel fade-in"
            style={{
              padding: '9px 12px',
              marginBottom: 12,
              borderColor: syncResult.reconciliation.matched ? 'var(--up)' : 'var(--accent)',
              background: syncResult.reconciliation.matched ? 'var(--up-bg)' : 'var(--accent-dim)',
              display: 'flex',
              alignItems: 'flex-start',
              justifyContent: 'space-between',
              gap: 10,
            }}
          >
            <div style={{ fontSize: 12, color: 'var(--fg-0)', lineHeight: 1.6 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontWeight: 600 }}>
                <span>
                  {syncResult.reconciliation.matched ? '✅ 同步完成且账目核对吻合' : '⚠️ 同步完成（存在对账提示）'}
                </span>
                <span className="mono" style={{ fontSize: 11.5, fontWeight: 500 }}>
                  新增成交 {syncResult.new_fills} · 新增现金流 {syncResult.new_income} · 更新周期{' '}
                  {syncResult.cycles_upserted} · MFE 补算 {syncResult.mfe_updated}
                </span>
              </div>
              <div className="mono" style={{ fontSize: 11, color: 'var(--fg-1)', marginTop: 2 }}>
                币种: {syncResult.symbols_synced.length > 0 ? syncResult.symbols_synced.join(', ') : '无新增'} · 周期净盈亏{' '}
                {fmtUsdt(syncResult.reconciliation.cycles_net_pnl_usdt, { signed: true })} vs 流水合计{' '}
                {fmtUsdt(syncResult.reconciliation.income_net_total_usdt, { signed: true })} · 差额{' '}
                {fmtUsdt(syncResult.reconciliation.diff_usdt, { signed: true })} · 持仓核对{' '}
                {syncResult.reconciliation.open_positions_matched ? '一致' : '有偏差'}
              </div>
              {syncResult.reconciliation.warnings.length > 0 && (
                <div style={{ fontSize: 11.5, color: 'var(--accent)', marginTop: 4 }}>
                  提示：{syncResult.reconciliation.warnings.join('；')}
                </div>
              )}
            </div>
            <button
              type="button"
              className="btn small ghost"
              onClick={() => setSyncResult(null)}
              style={{ flexShrink: 0 }}
            >
              关闭
            </button>
          </div>
        )}

        {/* Generic Action Feedback Banner */}
        {banner && (
          <div
            className="panel fade-in"
            style={{
              padding: '9px 12px',
              marginBottom: 12,
              borderColor:
                banner.tone === 'up'
                  ? 'var(--up)'
                  : banner.tone === 'down'
                    ? 'var(--down)'
                    : banner.tone === 'accent'
                      ? 'var(--accent)'
                      : 'var(--info)',
              background:
                banner.tone === 'up'
                  ? 'var(--up-bg)'
                  : banner.tone === 'down'
                    ? 'var(--down-bg)'
                    : banner.tone === 'accent'
                      ? 'var(--accent-dim)'
                      : 'var(--info-bg)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ fontSize: 12, color: 'var(--fg-0)' }}>
              <span style={{ fontWeight: 600 }}>{banner.title}</span>
              {banner.detail && (
                <span style={{ color: 'var(--fg-1)', marginLeft: 8 }}>{banner.detail}</span>
              )}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {banner.actionLabel && banner.onAction && (
                <button type="button" className="btn small" onClick={banner.onAction}>
                  {banner.actionLabel}
                </button>
              )}
              <button
                type="button"
                className="btn small ghost"
                onClick={() => {
                  setBanner(null)
                  setShowFeishuPreview(false)
                }}
              >
                关闭
              </button>
            </div>
          </div>
        )}

        {/* Optional Feishu Preview Box */}
        {showFeishuPreview && lastFeishuResult?.preview_text && (
          <div className="panel fade-in" style={{ marginBottom: 12, overflow: 'hidden' }}>
            <div className="panel-header">
              <span>飞书卡片内容预览 · {lastFeishuResult.title}</span>
              <button
                type="button"
                className="btn small ghost"
                onClick={() => setShowFeishuPreview(false)}
              >
                收起
              </button>
            </div>
            <pre
              className="mono"
              style={{
                margin: 0,
                padding: '10px 12px',
                fontSize: 11.5,
                color: 'var(--fg-1)',
                whiteSpace: 'pre-wrap',
                lineHeight: 1.55,
                maxHeight: 260,
                overflow: 'auto',
              }}
            >
              {lastFeishuResult.preview_text}
            </pre>
          </div>
        )}

        {/* 5 Summary KPI Cards */}
        <KpiCards summary={summaryQ.data} isLoading={summaryQ.isLoading} />

        {/* Timeline Section Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            marginBottom: 8,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="section-title">
              交易时间轴 ({cyclesQ.data ? `${cyclesQ.data.total} 笔` : '…'})
            </span>
            <span className="mono" style={{ fontSize: 11, color: 'var(--fg-3)' }}>
              {sort === 'asc' ? '按真实开仓时间正序 · 情绪连单链一目了然' : '按开仓时间倒序 · 最新置顶'}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {cycles.length > 0 && (
              <button type="button" className="btn small ghost" onClick={toggleExpandAll}>
                {allExpanded ? '全部收起 ▲' : '全部展开 ▼'}
              </button>
            )}
          </div>
        </div>

        {/* Loading State */}
        {cyclesQ.isLoading && (
          <div
            className="panel"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              height: 200,
              gap: 12,
              color: 'var(--fg-2)',
            }}
          >
            <div
              style={{
                width: 22,
                height: 22,
                border: '2px solid var(--accent)',
                borderTopColor: 'transparent',
                borderRadius: '50%',
                animation: 'spin 0.7s linear infinite',
              }}
            />
            <span className="mono" style={{ fontSize: 12 }}>
              加载实盘周期…
            </span>
          </div>
        )}

        {/* Error State */}
        {!cyclesQ.isLoading && primaryError && (
          <div
            className="panel"
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '36px 20px',
              gap: 8,
              textAlign: 'center',
            }}
          >
            <div style={{ color: 'var(--down)', fontSize: 13.5, fontWeight: 600 }}>
              加载实盘复盘数据失败
            </div>
            <div style={{ color: 'var(--fg-2)', fontSize: 12, maxWidth: 520 }}>
              {extractLiveApiError(primaryError)}
            </div>
            <button
              type="button"
              className="btn small"
              style={{ marginTop: 6 }}
              onClick={() => void queryClient.invalidateQueries({ queryKey: ['live'] })}
            >
              重试
            </button>
          </div>
        )}

        {/* Empty State */}
        {!cyclesQ.isLoading && !primaryError && cycles.length === 0 && (
          <div
            className="panel"
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '44px 20px',
              gap: 10,
              textAlign: 'center',
            }}
          >
            <svg
              style={{ width: 34, height: 34, color: 'var(--fg-3)' }}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2" />
              <rect x="9" y="3" width="6" height="4" rx="1" />
              <path d="M9 14l2 2 4-4" />
            </svg>
            <div style={{ fontSize: 13.5, color: 'var(--fg-1)', fontWeight: 600 }}>
              {debouncedSymbol || onlyMistakes
                ? '当前筛选条件下没有匹配的交易周期'
                : '当前时间范围内还没有实盘交易记录'}
            </div>
            <div style={{ fontSize: 12, color: 'var(--fg-2)', maxWidth: 440, lineHeight: 1.6 }}>
              {debouncedSymbol || onlyMistakes
                ? '可以清除币种筛选、关闭「只看错题本」或切换更大的时间范围。'
                : '点击右上角「🔄 同步币安」自动拉取近 90 天合约成交、手续费、资金费并重建持仓周期。'}
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
              {(debouncedSymbol || onlyMistakes) && (
                <button
                  type="button"
                  className="btn small"
                  onClick={() => {
                    setSymbolInput('')
                    setOnlyMistakes(false)
                  }}
                >
                  清除筛选
                </button>
              )}
              {range !== 'all' && (
                <button
                  type="button"
                  className="btn small"
                  onClick={() => setRange('all')}
                >
                  查看全部历史
                </button>
              )}
              {!debouncedSymbol && !onlyMistakes && (
                <button
                  type="button"
                  className="btn primary small"
                  disabled={syncMutation.isPending}
                  onClick={() => syncMutation.mutate('incremental')}
                >
                  🔄 立即同步币安
                </button>
              )}
            </div>
          </div>
        )}

        {/* Chronological Timeline Rows */}
        {!cyclesQ.isLoading && !primaryError && cycles.length > 0 && (
          <div>
            {cycles.map((cycle, idx) => {
              const seqNum = sort === 'asc' ? idx + 1 : cycles.length - idx
              return (
                <CycleRow
                  key={cycle.cycle_key}
                  cycle={cycle}
                  sequenceNumber={seqNum}
                  timeZone={timeZone}
                  expanded={Boolean(expandedKeys[cycle.cycle_key])}
                  onToggleExpand={() => toggleExpand(cycle.cycle_key)}
                  onSaveAnnotation={handleSaveAnnotation}
                />
              )
            })}
          </div>
        )}
      </div>

      {/* Markdown Export Preview / Clipboard Fallback Modal */}
      {markdownModal && (
        <MarkdownModal
          title={markdownModal.data.title}
          cycleCount={markdownModal.data.cycle_count}
          markdown={markdownModal.data.markdown}
          clipboardFailed={markdownModal.clipboardFailed}
          onClose={() => setMarkdownModal(null)}
        />
      )}

      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  )
}
