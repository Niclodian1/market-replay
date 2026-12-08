import test from 'node:test'
import assert from 'node:assert/strict'
import {
  computeGivebackInfo,
  computeRMultiple,
  fmtDuration,
  fmtMfeSource,
  fmtOriginType,
  fmtPercent,
  fmtPrice,
  fmtQty,
  fmtQualityFlag,
  fmtRMultiple,
  fmtSyncHealth,
  fmtTimeRange,
  fmtUsdt,
  isShortGap,
  parseDecimal,
  shortGapSeverity,
} from '../lib/liveFormat.ts'

test('parseDecimal & fmtUsdt handle backend Decimal strings safely', () => {
  assert.equal(parseDecimal('123.45000000'), 123.45)
  assert.equal(parseDecimal('-0.0042'), -0.0042)
  assert.equal(parseDecimal(null), null)
  assert.equal(parseDecimal(''), null)

  assert.equal(fmtUsdt('124.5', { signed: true }), '+124.50 U')
  assert.equal(fmtUsdt('-45.23', { signed: true }), '-45.23 U')
  assert.equal(fmtUsdt('0.0025', { signed: true }), '+0.0025 U')
  assert.equal(fmtUsdt(null), '—')
})

test('fmtDuration formats seconds including 1m41s domino gap', () => {
  assert.equal(fmtDuration(0), '0s')
  assert.equal(fmtDuration(45), '45s')
  assert.equal(fmtDuration(101), '1m41s')
  assert.equal(fmtDuration(1800), '30m')
  assert.equal(fmtDuration(3665), '1h01m')
  assert.equal(fmtDuration(90000), '1d1h')
  assert.equal(fmtDuration(null), '—')
})

test('short gap detection highlights <= 30m and marks <= 5m critical', () => {
  assert.equal(isShortGap(101), true)
  assert.equal(shortGapSeverity(101), 'critical')
  assert.equal(shortGapSeverity(300), 'critical')
  assert.equal(shortGapSeverity(900), 'warn')
  assert.equal(shortGapSeverity(1800), 'warn')
  assert.equal(isShortGap(1801), false)
  assert.equal(shortGapSeverity(1801), null)
  assert.equal(shortGapSeverity(null), null)
})

test('computeRMultiple computes exact live R multiple when planned risk > 0', () => {
  assert.equal(computeRMultiple('150.00', '50'), '3.00')
  assert.equal(computeRMultiple('-75.00', '50'), '-1.50')
  assert.equal(computeRMultiple('100', '0'), null)
  assert.equal(computeRMultiple('100', '-10'), null)
  assert.equal(fmtRMultiple('1.85'), '+1.85R')
  assert.equal(fmtRMultiple('-0.5'), '-0.50R')
})

test('computeGivebackInfo flags severe profit givebacks from MFE', () => {
  const flipped = computeGivebackInfo('320.00', '-40.00')
  assert.ok(flipped)
  assert.equal(flipped.severe, true)
  assert.equal(Math.round(flipped.givebackUsdt), 360)

  const minor = computeGivebackInfo('100.00', '80.00')
  assert.ok(minor)
  assert.equal(minor.severe, false)

  assert.equal(computeGivebackInfo('-10.00', '-20.00'), null)
})

test('fmtPrice, fmtQty, and fmtTimeRange format cleanly', () => {
  assert.equal(fmtPrice('95123.45'), '95,123.45')
  assert.equal(fmtPrice('132.456'), '132.46')
  assert.equal(fmtPrice('0.123456'), '0.123456')
  assert.equal(fmtQty('12.340000'), '12.34')

  // 2026-12-07 16:27:42 CST (UTC+8) = 2026-12-07 08:27:42Z
  const openMs = Date.UTC(2026, 11, 7, 8, 27, 42)
  const closeMs = Date.UTC(2026, 11, 7, 8, 55, 10)
  assert.equal(fmtTimeRange(openMs, closeMs, 'Asia/Shanghai'), '12-07 16:27:42 → 16:55:10')
  assert.equal(fmtTimeRange(openMs, null, 'Asia/Shanghai'), '12-07 16:27:42 → 持仓中')
})

test('backend enum label formatters map exact backend values cleanly', () => {
  assert.equal(fmtQualityFlag('truncated_history_open'), '回溯窗口前已开仓')
  assert.equal(fmtQualityFlag('fee_conversion_gap'), '非USDT手续费缺汇率')
  assert.equal(fmtOriginType('clean_open'), '完整周期')
  assert.equal(fmtOriginType('flip_open'), '反手开仓')
  assert.equal(fmtMfeSource('mark_1m'), '1m 标记K线')
  assert.deepEqual(fmtSyncHealth('ok'), { label: '同步正常', tone: 'up' })
  assert.deepEqual(fmtSyncHealth('never_synced'), { label: '尚未同步', tone: 'neutral' })
  assert.deepEqual(fmtSyncHealth('degraded'), { label: '同步降级', tone: 'accent' })
})

test('fmtPercent keeps percentage values like fee_drag_pct=1.0 exact without 100x scaling', () => {
  assert.equal(fmtPercent(1.0, 'percent', 1), '1.0%')
  assert.equal(fmtPercent('0.45', 'percent', 1), '0.5%')
  assert.equal(fmtPercent(12.34, 'percent', 1), '12.3%')
  assert.equal(fmtPercent(0.625, 'ratio', 1), '62.5%')
  assert.equal(fmtPercent(null, 'percent', 1), '—')
})
