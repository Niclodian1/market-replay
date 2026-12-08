'use client'

import type { LiveSummary } from '@/lib/liveApi'
import { fmtPercent, fmtUsdt, parseDecimal, pnlTone } from '@/lib/liveFormat'

interface KpiCardsProps {
  summary: LiveSummary | undefined
  isLoading: boolean
}

function resolveWinRatePct(
  winRate: number | string | null | undefined,
  wins: number,
  losses: number,
): string {
  const parsed = parseDecimal(winRate)
  const closed = wins + losses
  if (parsed === null) {
    if (closed <= 0) return '—'
    return `${((wins / closed) * 100).toFixed(1)}%`
  }
  if (closed > 0) {
    const expectedRatio = wins / closed
    const diffAsRatio = Math.abs(parsed - expectedRatio)
    const diffAsPct = Math.abs(parsed / 100 - expectedRatio)
    const pct = diffAsRatio <= diffAsPct ? parsed * 100 : parsed
    return `${pct.toFixed(1)}%`
  }
  return fmtPercent(parsed, parsed <= 1 ? 'ratio' : 'percent', 1)
}

function fmtProfitFactor(pf: number | string | null | undefined): string {
  const num = parseDecimal(pf)
  if (num === null) return '—'
  if (num >= 999) return '∞'
  return num.toFixed(2)
}

export function KpiCards({ summary, isLoading }: KpiCardsProps) {
  const netTone = pnlTone(summary?.net_pnl_usdt)
  const netColor =
    netTone === 'up' ? 'var(--up)' : netTone === 'down' ? 'var(--down)' : 'var(--fg-0)'

  const feesNum = parseDecimal(summary?.total_fees_usdt) ?? 0
  const fundingNum = parseDecimal(summary?.total_funding_usdt) ?? 0
  // Fees are typically positive cost or negative outflow; compute net friction cleanly:
  // If fees are reported positive (>0), friction = -|fees| + funding; if negative, fees + funding.
  const signedFees = feesNum > 0 ? -feesNum : feesNum
  const combinedFriction =
    summary?.total_fees_usdt == null && summary?.total_funding_usdt == null
      ? null
      : signedFees + fundingNum

  const unallocFunding = parseDecimal(summary?.unallocated_funding_usdt)
  const reconDiff = parseDecimal(summary?.reconciliation_diff_usdt)
  const hasReconDiff = reconDiff !== null && Math.abs(reconDiff) >= 0.01

  const feeDragNum = parseDecimal(summary?.fee_drag_pct)
  const feeDragText = feeDragNum === null ? null : fmtPercent(feeDragNum, 'percent', 1)

  const skeleton = isLoading && !summary

  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(205px, 1fr))',
        gap: 10,
        marginBottom: 14,
      }}
    >
      {/* 1. 净盈亏 */}
      <div className="panel" style={{ padding: '11px 13px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <span className="stat-label">净盈亏 (USDT)</span>
          {hasReconDiff && (
            <span
              className="chip accent"
              style={{ height: 18, fontSize: 9.5, padding: '0 6px' }}
              title={`周期汇总与币安现金流差额：${fmtUsdt(reconDiff, { signed: true })}`}
            >
              差额 {fmtUsdt(reconDiff, { signed: true, suffix: '' })}
            </span>
          )}
        </div>
        <div className="stat-value" style={{ color: netColor, marginTop: 4, fontWeight: 700 }}>
          {skeleton ? '…' : fmtUsdt(summary?.net_pnl_usdt, { signed: true })}
        </div>
        <div
          className="mono"
          style={{ fontSize: 11, color: 'var(--fg-2)', marginTop: 6, display: 'flex', gap: 8, flexWrap: 'wrap' }}
        >
          <span>毛盈亏 {fmtUsdt(summary?.gross_realized_pnl_usdt, { signed: true, suffix: '' })}</span>
          <span>·</span>
          <span>
            已平 {summary?.closed_cycles ?? 0}
            {(summary?.open_cycles ?? 0) > 0 ? ` / 持仓 ${summary?.open_cycles}` : ''}
          </span>
        </div>
      </div>

      {/* 2. 胜率 & 盈亏因子 */}
      <div className="panel" style={{ padding: '11px 13px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <span className="stat-label">胜率 &amp; 盈亏因子</span>
          {summary && (
            <span className="chip" style={{ height: 18, fontSize: 9.5, padding: '0 6px' }}>
              PF {fmtProfitFactor(summary.profit_factor)}
            </span>
          )}
        </div>
        <div className="stat-value" style={{ marginTop: 4, fontWeight: 700 }}>
          {skeleton
            ? '…'
            : resolveWinRatePct(summary?.win_rate, summary?.wins ?? 0, summary?.losses ?? 0)}
        </div>
        <div className="mono" style={{ fontSize: 11, color: 'var(--fg-2)', marginTop: 6, display: 'flex', gap: 8 }}>
          <span style={{ color: 'var(--up)' }}>{summary?.wins ?? 0} 胜</span>
          <span>/</span>
          <span style={{ color: 'var(--down)' }}>{summary?.losses ?? 0} 负</span>
          <span>·</span>
          <span>共 {summary?.total_cycles ?? 0} 笔</span>
        </div>
      </div>

      {/* 3. 手续费 + 资金费损耗 */}
      <div className="panel" style={{ padding: '11px 13px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <span className="stat-label">手续费 + 资金费损耗</span>
          {feeDragText && (
            <span className="chip accent" style={{ height: 18, fontSize: 9.5, padding: '0 6px' }}>
              占比 {feeDragText}
            </span>
          )}
        </div>
        <div
          className="stat-value"
          style={{
            marginTop: 4,
            fontWeight: 700,
            color:
              combinedFriction !== null && combinedFriction < 0
                ? 'var(--down)'
                : combinedFriction !== null && combinedFriction > 0
                  ? 'var(--up)'
                  : 'var(--fg-0)',
          }}
        >
          {skeleton ? '…' : fmtUsdt(combinedFriction, { signed: true })}
        </div>
        <div
          className="mono"
          style={{ fontSize: 11, color: 'var(--fg-2)', marginTop: 6, display: 'flex', gap: 8, flexWrap: 'wrap' }}
        >
          <span>费 {fmtUsdt(signedFees, { signed: true, suffix: '' })}</span>
          <span>·</span>
          <span>资 {fmtUsdt(summary?.total_funding_usdt, { signed: true, suffix: '' })}</span>
          {unallocFunding !== null && Math.abs(unallocFunding) >= 0.01 && (
            <span title="双向同时持有期间未单独分摊的资金费" style={{ color: 'var(--accent)' }}>
              (未分摊 {fmtUsdt(unallocFunding, { signed: true, suffix: '' })})
            </span>
          )}
        </div>
      </div>

      {/* 4. 最大单笔盈亏 */}
      <div className="panel" style={{ padding: '11px 13px' }}>
        <span className="stat-label">最大单笔盈亏</span>
        <div
          className="mono"
          style={{
            marginTop: 5,
            display: 'flex',
            alignItems: 'baseline',
            gap: 10,
            flexWrap: 'wrap',
            fontSize: 15,
            fontWeight: 700,
          }}
        >
          <span style={{ color: 'var(--up)' }}>
            {skeleton ? '…' : fmtUsdt(summary?.max_win_usdt, { signed: true, suffix: '' })}
          </span>
          <span style={{ color: 'var(--fg-3)', fontSize: 12 }}>/</span>
          <span style={{ color: 'var(--down)' }}>
            {skeleton ? '…' : fmtUsdt(summary?.max_loss_usdt, { signed: true, suffix: '' })}
          </span>
        </div>
        <div className="mono" style={{ fontSize: 11, color: 'var(--fg-2)', marginTop: 7, display: 'flex', gap: 8 }}>
          <span>均盈 {fmtUsdt(summary?.avg_win_usdt, { signed: true, suffix: '' })}</span>
          <span>·</span>
          <span>均亏 {fmtUsdt(summary?.avg_loss_usdt, { signed: true, suffix: '' })}</span>
        </div>
      </div>

      {/* 5. 复盘进度 */}
      <div className="panel" style={{ padding: '11px 13px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <span className="stat-label">复盘进度 &amp; 纪律</span>
          {(summary?.short_gap_cycles ?? 0) > 0 && (
            <span
              className="chip down"
              style={{ height: 18, fontSize: 9.5, padding: '0 6px' }}
              title="开仓距上一笔平仓 ≤ 30 分钟的短间隔连单数"
            >
              ⚡ {summary?.short_gap_cycles} 笔连单
            </span>
          )}
        </div>
        <div
          className="stat-value"
          style={{
            marginTop: 4,
            fontWeight: 700,
            color:
              (summary?.unreviewed_cycles ?? 0) > 0
                ? 'var(--accent)'
                : (summary?.total_cycles ?? 0) > 0
                  ? 'var(--up)'
                  : 'var(--fg-0)',
          }}
        >
          {skeleton
            ? '…'
            : (summary?.unreviewed_cycles ?? 0) > 0
              ? `待复盘 ${summary?.unreviewed_cycles} 笔`
              : (summary?.total_cycles ?? 0) > 0
                ? '全部已复盘'
                : '暂无记录'}
        </div>
        <div className="mono" style={{ fontSize: 11, color: 'var(--fg-2)', marginTop: 6, display: 'flex', gap: 8 }}>
          <span style={{ color: (summary?.mistake_cycles ?? 0) > 0 ? 'var(--accent)' : 'var(--fg-2)' }}>
            ★ 错题 {summary?.mistake_cycles ?? 0}
          </span>
          <span>·</span>
          <span>&lt;30m 连单 {summary?.short_gap_cycles ?? 0}</span>
        </div>
      </div>
    </div>
  )
}
