import assert from 'node:assert/strict'
import test from 'node:test'
import type { LiveCycle } from '../lib/liveApi'
import { holdingExport } from '../lib/holdingExport.ts'

test('closed USD-M export omits account identifiers and preserves missing PnL', () => {
  const cycle: LiveCycle = {
    position_side: 'SHORT', origin_type: null, duration_sec: 60, open_gap_from_prev_account_close_sec: null,
    open_gap_from_prev_symbol_close_sec: null, remaining_qty: '0', peak_notional_usdt: null,
    leverage_snapshot: null, realized_gross_pnl_usdt: null, confirmed_fees_usdt: null,
    signed_funding_usdt: null, mfe_usdt: null, mae_usdt: null, mfe_source: null,
    symbol: 'XYZUSDT', cycle_key: 'account-hidden', lifecycle: 'CLOSED', direction: 'SHORT',
    opened_at_ms: 1770000000010, closed_at_ms: 1770000060000, peak_qty: '2.50',
    entry_avg_price: '12.44', exit_avg_price: '11', net_pnl_usdt: null, quality_flags: ['audit'],
    legs: [{ id: 0, side: 'SELL', realized_pnl_usdt: null, allocated_fee_native: null, fee_asset: null,
      allocated_fee_usdt: null, fee_conversion_gap: false, leg_role: 'OPEN', price: '12.44', qty: '2.50', event_time_ms: 1770000000010 }],
    annotation: { cycle_key: 'account-hidden', quality_quadrant: null, r_multiple: null, user_note: null,
      annotated_at_ms: null, planned_risk_usdt: '4.9', tags: [], is_mistake_flagged: true },
  }
  const data = holdingExport([cycle, {...cycle, lifecycle: 'OPEN'}, {...cycle, direction: 'UNKNOWN'},
    {...cycle, peak_qty: null}, {...cycle, symbol: 'BTCUSD'}])
  assert.equal(data.cases.length, 1)
  const row = data.cases[0]
  assert.equal(row.dir, -1)
  assert.equal(row.pnl, null)
  assert.equal(row.plan, 4.9)
  assert.equal(row.opened, 1770000000)
  assert.deepEqual(row.legs[0], {t: row.opened, role: '开', price: row.avg, qty: 2.5})
  assert.ok(!JSON.stringify(data).includes('account-hidden'))
})
