import type { LiveCycle } from './liveApi'

// Keep credentials, account identifiers and internal IDs out of the portable file.
export function holdingExport(cycles: LiveCycle[]) {
  const positive = (x: string | null) => Number.isFinite(Number(x)) && Number(x) > 0
  const cases = cycles.flatMap(c => {
    if (c.lifecycle !== 'CLOSED' || !c.closed_at_ms || c.closed_at_ms < c.opened_at_ms ||
        !['LONG', 'SHORT'].includes(c.direction) || !/^[A-Z0-9]{2,24}USDT$/.test(c.symbol) ||
        !positive(c.peak_qty) || !positive(c.entry_avg_price) || !positive(c.exit_avg_price)) return []
    return [{
      sym: c.symbol, dir: c.direction === 'LONG' ? 1 : -1,
      opened: Math.floor(c.opened_at_ms / 1000), closed: Math.floor(c.closed_at_ms / 1000),
      avg: Number(c.entry_avg_price), exit: Number(c.exit_avg_price), qty: Number(c.peak_qty),
      pnl: c.net_pnl_usdt == null ? null : Number(c.net_pnl_usdt),
      plan: c.annotation?.planned_risk_usdt ? Number(c.annotation.planned_risk_usdt) : null,
      tag: c.annotation?.is_mistake_flagged ? '典型错误' : '高价值复盘',
      note: [...c.quality_flags, ...(c.annotation?.tags ?? []), c.annotation?.user_note].filter(Boolean).join(' · '),
      legs: c.legs.filter(l => positive(l.price) && positive(l.qty)).map(l => ({
        t: Math.floor(l.event_time_ms / 1000), price: Number(l.price), qty: Number(l.qty),
        role: ({ OPEN: '开', ADD: '加', REDUCE: '减', CLOSE: '平' } as Record<string, string>)[l.leg_role] ?? '成交',
      })),
    }]
  })
  return { format: 'holding-live-v1', cases }
}
