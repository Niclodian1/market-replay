'use client'

import { useEffect, useMemo, useState } from 'react'
import type { LiveAnnotationInput, LiveCycle, LiveQualityQuadrant } from '@/lib/liveApi'
import {
  QUADRANT_MAP,
  QUADRANT_OPTIONS,
  QUICK_REVIEW_TAGS,
  computeGivebackInfo,
  computeRMultiple,
  fmtDateTime,
  fmtDuration,
  fmtLegRole,
  fmtMfeSource,
  fmtNotional,
  fmtOriginType,
  fmtPrice,
  fmtQty,
  fmtQualityFlag,
  fmtRMultiple,
  fmtTimeRange,
  fmtUsdt,
  parseDecimal,
  pnlTone,
  shortGapSeverity,
} from '@/lib/liveFormat'

interface CycleRowProps {
  cycle: LiveCycle
  sequenceNumber: number
  timeZone: string
  expanded: boolean
  onToggleExpand: () => void
  onSaveAnnotation: (cycleKey: string, payload: LiveAnnotationInput) => Promise<void>
}

function quadrantChipClass(tone: 'up' | 'info' | 'accent' | 'down'): string {
  return `chip ${tone}`
}

export function CycleRow({
  cycle,
  sequenceNumber,
  timeZone,
  expanded,
  onToggleExpand,
  onSaveAnnotation,
}: CycleRowProps) {
  const ann = cycle.annotation

  const [quadrant, setQuadrant] = useState<LiveQualityQuadrant | null>(ann?.quality_quadrant ?? null)
  const [tags, setTags] = useState<string[]>(ann?.tags ?? [])
  const [customTagInput, setCustomTagInput] = useState('')
  const [plannedRisk, setPlannedRisk] = useState<string>(ann?.planned_risk_usdt ?? '')
  const [userNote, setUserNote] = useState<string>(ann?.user_note ?? '')
  const [isMistake, setIsMistake] = useState<boolean>(ann?.is_mistake_flagged ?? false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [justSavedAt, setJustSavedAt] = useState<number | null>(null)

  // Sync local form state when backend annotation updates (e.g. after save or re-sync)
  const annSignature = JSON.stringify({
    q: ann?.quality_quadrant ?? null,
    t: ann?.tags ?? [],
    r: ann?.planned_risk_usdt ?? '',
    n: ann?.user_note ?? '',
    m: ann?.is_mistake_flagged ?? false,
    a: ann?.annotated_at_ms ?? null,
  })

  useEffect(() => {
    setQuadrant(ann?.quality_quadrant ?? null)
    setTags(ann?.tags ?? [])
    setPlannedRisk(ann?.planned_risk_usdt ?? '')
    setUserNote(ann?.user_note ?? '')
    setIsMistake(ann?.is_mistake_flagged ?? false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [annSignature])

  const isDirty = useMemo(() => {
    const origQ = ann?.quality_quadrant ?? null
    const origTags = ann?.tags ?? []
    const origRisk = (ann?.planned_risk_usdt ?? '').trim()
    const origNote = (ann?.user_note ?? '').trim()
    const origMistake = ann?.is_mistake_flagged ?? false

    if (quadrant !== origQ) return true
    if (isMistake !== origMistake) return true
    if (plannedRisk.trim() !== origRisk) return true
    if (userNote.trim() !== origNote) return true
    if (tags.length !== origTags.length) return true
    return tags.some((t, i) => t !== origTags[i])
  }, [ann, quadrant, tags, plannedRisk, userNote, isMistake])

  const isLong = cycle.direction.toUpperCase() === 'LONG'
  const isOpen = cycle.lifecycle.toLowerCase() === 'open'
  const netTone = pnlTone(cycle.net_pnl_usdt)
  const borderColor = isOpen
    ? 'var(--accent)'
    : netTone === 'up'
      ? 'var(--up)'
      : netTone === 'down'
        ? 'var(--down)'
        : 'var(--line-2)'

  const gapSec = cycle.open_gap_from_prev_account_close_sec
  const gapSeverity = shortGapSeverity(gapSec)
  const giveback = computeGivebackInfo(cycle.mfe_usdt, cycle.net_pnl_usdt)

  const liveR = useMemo(
    () => computeRMultiple(cycle.net_pnl_usdt, plannedRisk),
    [cycle.net_pnl_usdt, plannedRisk],
  )
  const displayR = plannedRisk.trim() ? liveR : ann?.r_multiple ?? null

  const allTagOptions = useMemo(() => {
    const seen = new Set<string>(QUICK_REVIEW_TAGS)
    const extras = tags.filter((t) => !seen.has(t))
    return [...QUICK_REVIEW_TAGS, ...extras]
  }, [tags])

  const toggleTag = (tag: string) => {
    setTags((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]))
    setSaveError(null)
  }

  const addCustomTag = () => {
    const cleaned = customTagInput.trim()
    if (!cleaned) return
    if (!tags.includes(cleaned)) {
      setTags((prev) => [...prev, cleaned])
    }
    setCustomTagInput('')
    setSaveError(null)
  }

  const handleSave = async () => {
    const trimmedRisk = plannedRisk.trim()
    if (trimmedRisk) {
      const n = parseDecimal(trimmedRisk)
      if (n === null || n <= 0) {
        setSaveError('计划亏损必须为大于 0 的数字（或留空）')
        return
      }
    }
    setSaving(true)
    setSaveError(null)
    try {
      await onSaveAnnotation(cycle.cycle_key, {
        quality_quadrant: quadrant,
        tags,
        planned_risk_usdt: trimmedRisk || null,
        user_note: userNote.trim() || null,
        is_mistake_flagged: isMistake,
      })
      setJustSavedAt(Date.now())
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  const feesNum = parseDecimal(cycle.confirmed_fees_usdt)
  const signedFeeDisplay = feesNum !== null ? (feesNum > 0 ? -feesNum : feesNum) : null
  const fundingNum = parseDecimal(cycle.signed_funding_usdt)

  const hasReviewed = Boolean(
    ann &&
      (ann.quality_quadrant ||
        ann.tags.length > 0 ||
        (ann.user_note && ann.user_note.trim()) ||
        ann.is_mistake_flagged ||
        ann.planned_risk_usdt),
  )

  const savedQuadrantMeta = ann?.quality_quadrant ? QUADRANT_MAP[ann.quality_quadrant] : null
  const leverageNum = parseDecimal(cycle.leverage_snapshot)

  return (
    <div
      className="panel"
      style={{
        marginBottom: 8,
        overflow: 'hidden',
        borderLeft: `3px solid ${borderColor}`,
        borderColor: expanded ? 'var(--line-2)' : 'var(--line-1)',
        borderLeftColor: borderColor,
      }}
    >
      {/* Collapsed Summary Row */}
      <div
        role="button"
        tabIndex={0}
        onClick={onToggleExpand}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            onToggleExpand()
          }
        }}
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(200px, 1.4fr) minmax(175px, 1.15fr) minmax(165px, 1.05fr) minmax(160px, 1fr) auto',
          alignItems: 'center',
          gap: 12,
          padding: '10px 14px',
          cursor: 'pointer',
          background: expanded ? 'var(--bg-2)' : 'transparent',
          transition: 'background .12s',
        }}
        onMouseEnter={(e) => {
          if (!expanded) e.currentTarget.style.background = 'var(--bg-2)'
        }}
        onMouseLeave={(e) => {
          if (!expanded) e.currentTarget.style.background = 'transparent'
        }}
      >
        {/* Col 1: Sequence, Symbol, Direction, Leverage, Short-Gap Warning */}
        <div style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span
              className="mono"
              style={{ fontSize: 11, color: 'var(--fg-3)', minWidth: 24, fontWeight: 600 }}
            >
              #{sequenceNumber}
            </span>
            <span className="mono" style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--fg-0)' }}>
              {cycle.symbol}
            </span>
            <span className={`chip ${isLong ? 'up' : 'down'}`} style={{ height: 20, fontWeight: 700 }}>
              {isLong ? 'LONG 多' : 'SHORT 空'}
            </span>
            {leverageNum !== null && leverageNum > 0 && (
              <span className="chip" style={{ height: 20, fontSize: 10 }}>
                {Math.round(leverageNum)}x
              </span>
            )}
            {isOpen ? (
              <span className="chip accent" style={{ height: 20, fontSize: 10 }}>
                <span className="pulse" />
                持仓中
              </span>
            ) : (
              <span className="chip" style={{ height: 20, fontSize: 10, color: 'var(--fg-2)' }}>
                已平仓
              </span>
            )}
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              marginTop: 5,
              flexWrap: 'wrap',
            }}
          >
            {gapSeverity && gapSec !== null && (
              <span
                className={`chip ${gapSeverity === 'critical' ? 'down' : 'accent'}`}
                style={{
                  height: 20,
                  fontSize: 10.5,
                  fontWeight: 700,
                  borderColor:
                    gapSeverity === 'critical' ? 'var(--down)' : 'var(--accent-line)',
                }}
                title={
                  `距全账户上一笔平仓仅 ${fmtDuration(gapSec)}` +
                  (cycle.open_gap_from_prev_symbol_close_sec != null
                    ? ` · 同品种间隔 ${fmtDuration(cycle.open_gap_from_prev_symbol_close_sec)}`
                    : '')
                }
              >
                ⚡ 距上笔 {fmtDuration(gapSec)}
              </span>
            )}
            {cycle.legs.length > 2 && (
              <span className="mono" style={{ fontSize: 10.5, color: 'var(--fg-2)' }}>
                {cycle.legs.length} 笔成交
              </span>
            )}
            {cycle.quality_flags.length > 0 && (
              <span
                className="chip accent"
                style={{ height: 18, fontSize: 9.5, padding: '0 5px' }}
                title={cycle.quality_flags.map(fmtQualityFlag).join('；')}
              >
                ⚠ {cycle.quality_flags.length} 项提示
              </span>
            )}
          </div>
        </div>

        {/* Col 2: Real Open -> Close Time, Duration, Peak Notional */}
        <div style={{ minWidth: 0 }}>
          <div className="mono" style={{ fontSize: 11.5, color: 'var(--fg-0)', whiteSpace: 'nowrap' }}>
            {fmtTimeRange(cycle.opened_at_ms, cycle.closed_at_ms, timeZone)}
          </div>
          <div
            className="mono"
            style={{
              fontSize: 11,
              color: 'var(--fg-2)',
              marginTop: 4,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              flexWrap: 'wrap',
            }}
          >
            <span>持仓 {fmtDuration(cycle.duration_sec)}</span>
            <span>·</span>
            <span>峰值 {fmtNotional(cycle.peak_notional_usdt)}</span>
          </div>
          <div className="mono" style={{ fontSize: 10.5, color: 'var(--fg-3)', marginTop: 2 }}>
            {fmtPrice(cycle.entry_avg_price)} → {isOpen ? '未平' : fmtPrice(cycle.exit_avg_price)}
          </div>
        </div>

        {/* Col 3: MFE -> Net PnL + Giveback + Fees */}
        <div style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
            <span
              className="mono"
              style={{
                fontSize: 14.5,
                fontWeight: 700,
                color:
                  netTone === 'up'
                    ? 'var(--up)'
                    : netTone === 'down'
                      ? 'var(--down)'
                      : 'var(--fg-0)',
              }}
            >
              {fmtUsdt(cycle.net_pnl_usdt, { signed: true })}
            </span>
            {displayR && (
              <span
                className={`chip ${pnlTone(displayR) === 'up' ? 'up' : pnlTone(displayR) === 'down' ? 'down' : ''}`}
                style={{ height: 18, fontSize: 10, padding: '0 6px' }}
              >
                {fmtRMultiple(displayR)}
              </span>
            )}
          </div>

          <div
            className="mono"
            style={{
              fontSize: 11,
              color: 'var(--fg-2)',
              marginTop: 4,
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              flexWrap: 'wrap',
            }}
          >
            <span>
              MFE{' '}
              <span style={{ color: parseDecimal(cycle.mfe_usdt) && parseDecimal(cycle.mfe_usdt)! > 0 ? 'var(--up)' : 'var(--fg-2)' }}>
                {fmtUsdt(cycle.mfe_usdt, { signed: true, suffix: '' })}
              </span>
            </span>
            {giveback?.severe && (
              <span
                className="chip down"
                style={{ height: 18, fontSize: 9.5, padding: '0 5px', fontWeight: 700 }}
                title={`期间最高浮盈 ${fmtUsdt(cycle.mfe_usdt, { signed: true })}，最终净盈亏 ${fmtUsdt(cycle.net_pnl_usdt, { signed: true })}，回吐 ${fmtUsdt(giveback.givebackUsdt)}`}
              >
                回吐 {Math.min(999, Math.round(giveback.givebackPct))}%
              </span>
            )}
          </div>

          <div className="mono" style={{ fontSize: 10.5, color: 'var(--fg-3)', marginTop: 2 }}>
            费 {fmtUsdt(signedFeeDisplay, { signed: true, suffix: '' })}
            {fundingNum !== null && Math.abs(fundingNum) >= 0.001
              ? ` · 资 ${fmtUsdt(fundingNum, { signed: true, suffix: '' })}`
              : ''}
          </div>
        </div>

        {/* Col 4: Annotation Badges (Quadrant, Mistake, Tags, Note preview) */}
        <div style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
            {savedQuadrantMeta ? (
              <span className={quadrantChipClass(savedQuadrantMeta.tone)} style={{ height: 20, fontWeight: 600 }}>
                {savedQuadrantMeta.label}
              </span>
            ) : !hasReviewed ? (
              <span className="chip" style={{ height: 20, color: 'var(--fg-3)', borderStyle: 'dashed' }}>
                待复盘
              </span>
            ) : null}

            {ann?.is_mistake_flagged && (
              <span className="chip accent" style={{ height: 20, fontWeight: 700 }}>
                ★ 错题
              </span>
            )}

            {(ann?.tags ?? []).slice(0, 3).map((tag) => (
              <span key={tag} className="chip" style={{ height: 20, fontSize: 10, textTransform: 'none' }}>
                {tag}
              </span>
            ))}
            {(ann?.tags.length ?? 0) > 3 && (
              <span className="mono" style={{ fontSize: 10, color: 'var(--fg-3)' }}>
                +{(ann?.tags.length ?? 0) - 3}
              </span>
            )}
          </div>

          {ann?.user_note && (
            <div
              style={{
                fontSize: 11.5,
                color: 'var(--fg-1)',
                marginTop: 5,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={ann.user_note}
            >
              {ann.user_note}
            </div>
          )}
        </div>

        {/* Col 5: Chevron */}
        <div style={{ color: 'var(--fg-2)', fontSize: 11, paddingLeft: 4 }}>
          {expanded ? '▲' : '▼'}
        </div>
      </div>

      {/* Expanded Detail: 2 Clean Panels */}
      {expanded && (
        <div
          className="fade-in"
          style={{
            borderTop: '1px solid var(--line-1)',
            padding: 14,
            background: 'var(--bg-0)',
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))',
            gap: 14,
          }}
        >
          {/* Left Panel: Legs Table + Quality Flags */}
          <div className="panel" style={{ overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
            <div className="panel-header">
              <span>成交明细 ({cycle.legs.length} 腿)</span>
              <span className="mono" style={{ fontSize: 10, color: 'var(--fg-3)', letterSpacing: 0 }}>
                {cycle.position_side} · {fmtOriginType(cycle.origin_type)}
              </span>
            </div>

            <div style={{ overflowX: 'auto', flex: 1 }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5 }}>
                <thead>
                  <tr
                    style={{
                      borderBottom: '1px solid var(--line-1)',
                      color: 'var(--fg-2)',
                      textAlign: 'left',
                      fontSize: 10.5,
                    }}
                  >
                    <th style={{ padding: '7px 10px' }}>动作</th>
                    <th style={{ padding: '7px 8px' }}>时间</th>
                    <th style={{ padding: '7px 8px' }}>方向</th>
                    <th style={{ padding: '7px 8px', textAlign: 'right' }}>数量</th>
                    <th style={{ padding: '7px 8px', textAlign: 'right' }}>价格</th>
                    <th style={{ padding: '7px 8px', textAlign: 'right' }}>已实现盈亏</th>
                    <th style={{ padding: '7px 10px', textAlign: 'right' }}>手续费</th>
                  </tr>
                </thead>
                <tbody>
                  {cycle.legs.map((leg) => {
                    const roleMeta = fmtLegRole(leg.leg_role)
                    const legPnlTone = pnlTone(leg.realized_pnl_usdt)
                    const isBuy = leg.side.toUpperCase() === 'BUY'
                    const hasNonUsdtFee = leg.fee_asset && leg.fee_asset.toUpperCase() !== 'USDT'
                    return (
                      <tr
                        key={`${leg.id}-${leg.event_time_ms}`}
                        style={{ borderBottom: '1px solid var(--line-1)' }}
                      >
                        <td style={{ padding: '6px 10px', whiteSpace: 'nowrap' }}>
                          <span
                            className={`chip ${roleMeta.tone === 'neutral' ? '' : roleMeta.tone}`}
                            style={{ height: 18, fontSize: 10, padding: '0 6px' }}
                          >
                            {roleMeta.label}
                          </span>
                        </td>
                        <td className="mono" style={{ padding: '6px 8px', color: 'var(--fg-2)', whiteSpace: 'nowrap' }}>
                          {fmtDateTime(leg.event_time_ms, timeZone)}
                        </td>
                        <td
                          className="mono"
                          style={{
                            padding: '6px 8px',
                            color: isBuy ? 'var(--up)' : 'var(--down)',
                            fontWeight: 600,
                          }}
                        >
                          {leg.side}
                        </td>
                        <td className="mono" style={{ padding: '6px 8px', textAlign: 'right', color: 'var(--fg-0)' }}>
                          {fmtQty(leg.qty)}
                        </td>
                        <td className="mono" style={{ padding: '6px 8px', textAlign: 'right', color: 'var(--fg-0)' }}>
                          {fmtPrice(leg.price)}
                        </td>
                        <td
                          className="mono"
                          style={{
                            padding: '6px 8px',
                            textAlign: 'right',
                            color:
                              legPnlTone === 'up'
                                ? 'var(--up)'
                                : legPnlTone === 'down'
                                  ? 'var(--down)'
                                  : 'var(--fg-2)',
                          }}
                        >
                          {fmtUsdt(leg.realized_pnl_usdt, { signed: true, suffix: '' })}
                        </td>
                        <td className="mono" style={{ padding: '6px 10px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                            <span style={{ color: 'var(--fg-1)' }}>
                              {leg.allocated_fee_usdt !== null
                                ? fmtUsdt(leg.allocated_fee_usdt, { suffix: ' U' })
                                : hasNonUsdtFee
                                  ? `${fmtQty(leg.allocated_fee_native)} ${leg.fee_asset}`
                                  : '—'}
                            </span>
                            {hasNonUsdtFee && leg.allocated_fee_usdt !== null && (
                              <span style={{ fontSize: 10, color: 'var(--fg-3)' }}>
                                ({fmtQty(leg.allocated_fee_native)} {leg.fee_asset})
                              </span>
                            )}
                            {leg.fee_conversion_gap && (
                              <span
                                className="chip accent"
                                style={{ height: 17, fontSize: 9, padding: '0 4px' }}
                                title="非 USDT 抵扣手续费缺少同时刻换汇 K 线，未计入 USDT 净盈亏"
                              >
                                fee_conversion_gap
                              </span>
                            )}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                  {cycle.legs.length === 0 && (
                    <tr>
                      <td colSpan={7} style={{ padding: 14, textAlign: 'center', color: 'var(--fg-3)' }}>
                        暂无成交明细
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Economic breakdown & quality flags */}
            <div
              style={{
                padding: '9px 10px',
                borderTop: '1px solid var(--line-1)',
                background: 'var(--bg-2)',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div
                className="mono"
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 12,
                  fontSize: 11,
                  color: 'var(--fg-1)',
                }}
              >
                <span>峰值仓位 {fmtQty(cycle.peak_qty)} ({fmtNotional(cycle.peak_notional_usdt)})</span>
                <span>毛盈亏 {fmtUsdt(cycle.realized_gross_pnl_usdt, { signed: true })}</span>
                <span>
                  MFE <strong style={{ color: 'var(--up)' }}>{fmtUsdt(cycle.mfe_usdt, { signed: true })}</strong>
                </span>
                <span>
                  MAE <strong style={{ color: 'var(--down)' }}>{fmtUsdt(cycle.mae_usdt, { signed: true })}</strong>
                </span>
                {cycle.mfe_source && (
                  <span style={{ color: 'var(--fg-3)' }}>源: {fmtMfeSource(cycle.mfe_source)}</span>
                )}
              </div>

              {cycle.quality_flags.length > 0 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 10.5, color: 'var(--fg-2)' }}>数据质量提示:</span>
                  {cycle.quality_flags.map((flag) => (
                    <span
                      key={flag}
                      className="chip accent"
                      style={{ height: 19, fontSize: 10, textTransform: 'none' }}
                      title={flag}
                    >
                      ⚠ {fmtQualityFlag(flag)}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Right Panel: Ultra-fast Click-to-Review Form */}
          <div className="panel" style={{ overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
            <div className="panel-header">
              <span>极简点选复盘</span>
              <span className="mono" style={{ fontSize: 10, color: 'var(--fg-3)', letterSpacing: 0 }}>
                {ann?.annotated_at_ms
                  ? `上次保存 ${fmtDateTime(ann.annotated_at_ms, timeZone)}`
                  : '尚未复盘'}
              </span>
            </div>

            <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 11, flex: 1 }}>
              {/* 1) Quadrant 4-button selector */}
              <div>
                <div className="stat-label" style={{ marginBottom: 6 }}>
                  交易定性（四象限）
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 6 }}>
                  {QUADRANT_OPTIONS.map((opt) => {
                    const active = quadrant === opt.key
                    const activeColor =
                      opt.tone === 'up'
                        ? 'var(--up)'
                        : opt.tone === 'info'
                          ? 'var(--info)'
                          : opt.tone === 'accent'
                            ? 'var(--accent)'
                            : 'var(--down)'
                    const activeBg =
                      opt.tone === 'up'
                        ? 'var(--up-bg)'
                        : opt.tone === 'info'
                          ? 'var(--info-bg)'
                          : opt.tone === 'accent'
                            ? 'var(--accent-dim)'
                            : 'var(--down-bg)'
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        title={opt.hint}
                        onClick={() => {
                          setQuadrant((prev) => (prev === opt.key ? null : opt.key))
                          setSaveError(null)
                        }}
                        style={{
                          height: 32,
                          borderRadius: 'var(--radius)',
                          border: `1px solid ${active ? activeColor : 'var(--line-1)'}`,
                          background: active ? activeBg : 'var(--bg-2)',
                          color: active ? activeColor : 'var(--fg-1)',
                          fontSize: 12,
                          fontWeight: active ? 700 : 500,
                          transition: 'all .12s',
                        }}
                      >
                        {opt.label}
                      </button>
                    )
                  })}
                </div>
              </div>

              {/* 2) Quick toggle tag chips + custom tag input */}
              <div>
                <div className="stat-label" style={{ marginBottom: 6 }}>
                  快捷复盘标签（点选）
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                  {allTagOptions.map((tag) => {
                    const active = tags.includes(tag)
                    return (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => toggleTag(tag)}
                        style={{
                          height: 24,
                          padding: '0 8px',
                          borderRadius: 3,
                          fontSize: 11.5,
                          border: `1px solid ${active ? 'var(--accent-line)' : 'var(--line-1)'}`,
                          background: active ? 'var(--accent-dim)' : 'var(--bg-2)',
                          color: active ? 'var(--accent)' : 'var(--fg-1)',
                          fontWeight: active ? 600 : 400,
                          transition: 'all .1s',
                        }}
                      >
                        {active ? '✓ ' : ''}
                        {tag}
                      </button>
                    )
                  })}
                </div>
                <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                  <input
                    className="mr-input"
                    style={{ height: 26, fontSize: 11.5 }}
                    placeholder="自定义标签（回车添加）…"
                    value={customTagInput}
                    onChange={(e) => setCustomTagInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        addCustomTag()
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn small"
                    style={{ height: 26, flexShrink: 0 }}
                    onClick={addCustomTag}
                  >
                    + 添加
                  </button>
                </div>
              </div>

              {/* 3) Planned risk (U) + live R multiple */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: '1 1 200px' }}>
                  <label
                    htmlFor={`risk-${cycle.cycle_key}`}
                    className="stat-label"
                    style={{ whiteSpace: 'nowrap' }}
                  >
                    计划亏损 (U)
                  </label>
                  <input
                    id={`risk-${cycle.cycle_key}`}
                    type="number"
                    step="any"
                    min="0"
                    className="mr-input mono"
                    style={{ height: 26, maxWidth: 130, fontSize: 12 }}
                    placeholder="选填，如 50"
                    value={plannedRisk}
                    onChange={(e) => {
                      setPlannedRisk(e.target.value)
                      setSaveError(null)
                    }}
                  />
                </div>
                <div
                  className="mono"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: 12,
                    color: 'var(--fg-2)',
                  }}
                >
                  <span>R 倍数:</span>
                  <span
                    className={`chip ${
                      displayR
                        ? pnlTone(displayR) === 'up'
                          ? 'up'
                          : pnlTone(displayR) === 'down'
                            ? 'down'
                            : ''
                        : ''
                    }`}
                    style={{ fontWeight: 700 }}
                  >
                    {fmtRMultiple(displayR)}
                  </span>
                </div>
              </div>

              {/* 4) Compact reflection textarea */}
              <div>
                <div className="stat-label" style={{ marginBottom: 5 }}>
                  一句话复盘
                </div>
                <textarea
                  className="mr-input"
                  rows={2}
                  style={{
                    height: 'auto',
                    padding: '7px 9px',
                    resize: 'vertical',
                    lineHeight: 1.5,
                    fontSize: 12,
                  }}
                  placeholder="一句话复盘：违反了哪条规则 / 下次怎么改（⌘/Ctrl + Enter 快速保存）"
                  value={userNote}
                  onChange={(e) => {
                    setUserNote(e.target.value)
                    setSaveError(null)
                  }}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                      e.preventDefault()
                      void handleSave()
                    }
                  }}
                />
              </div>

              {/* 5) Mistake toggle + Save action */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  flexWrap: 'wrap',
                  marginTop: 'auto',
                  paddingTop: 4,
                }}
              >
                <button
                  type="button"
                  onClick={() => {
                    setIsMistake((v) => !v)
                    setSaveError(null)
                  }}
                  className="btn"
                  style={{
                    background: isMistake ? 'var(--accent-dim)' : 'var(--bg-2)',
                    borderColor: isMistake ? 'var(--accent)' : 'var(--line-1)',
                    color: isMistake ? 'var(--accent)' : 'var(--fg-1)',
                    fontWeight: isMistake ? 700 : 500,
                  }}
                >
                  {isMistake ? '★ 已加入错题本' : '☆ 加入错题本'}
                </button>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {saveError && (
                    <span style={{ fontSize: 11.5, color: 'var(--down)' }}>{saveError}</span>
                  )}
                  {!saveError && isDirty && (
                    <span style={{ fontSize: 11, color: 'var(--accent)' }}>● 未保存</span>
                  )}
                  {!saveError && !isDirty && justSavedAt && (
                    <span style={{ fontSize: 11, color: 'var(--up)' }}>✓ 已保存</span>
                  )}
                  <button
                    type="button"
                    className="btn primary"
                    disabled={saving}
                    onClick={() => void handleSave()}
                  >
                    {saving ? '保存中…' : '保存复盘'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
