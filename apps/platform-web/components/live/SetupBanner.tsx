'use client'

import { useState } from 'react'
import type { LiveConfigStatus } from '@/lib/liveApi'

interface SetupBannerProps {
  config: LiveConfigStatus
}

export function SetupBanner({ config }: SetupBannerProps) {
  const [collapsed, setCollapsed] = useState(false)

  if (config.binance_configured && config.feishu_configured) {
    return null
  }

  const missingBinance = !config.binance_configured
  const missingFeishu = !config.feishu_configured

  return (
    <div
      className="panel fade-in"
      style={{
        borderColor: 'var(--accent-line)',
        background: 'var(--bg-1)',
        marginBottom: 14,
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          padding: '8px 12px',
          background: 'var(--accent-dim)',
          borderBottom: collapsed ? 'none' : '1px solid var(--line-1)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span className="chip accent" style={{ fontWeight: 700 }}>
            首次配置提示
          </span>
          <span style={{ fontSize: 12, color: 'var(--fg-0)', fontWeight: 600 }}>
            {missingBinance && missingFeishu
              ? '尚未配置币安只读 API 与飞书推送 Webhook'
              : missingBinance
                ? '尚未配置币安只读 API，暂时无法同步最新实盘成交'
                : '尚未配置飞书群 Webhook，暂时无法推送飞书复盘卡片'}
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span className={`chip ${config.binance_configured ? 'up' : 'down'}`}>
              币安 API {config.binance_configured ? '已就绪' : '未配置'}
            </span>
            <span className={`chip ${config.proxy_configured ? 'info' : ''}`}>
              本地代理 {config.proxy_configured ? '已配置' : '直连/未配'}
            </span>
            <span className={`chip ${config.feishu_configured ? 'up' : 'accent'}`}>
              飞书 Webhook {config.feishu_configured ? '已就绪' : '未配置'}
            </span>
          </div>
        </div>
        <button
          type="button"
          className="btn small ghost"
          onClick={() => setCollapsed((v) => !v)}
          style={{ flexShrink: 0, color: 'var(--fg-1)' }}
        >
          {collapsed ? '展开指引 ▼' : '收起 ▲'}
        </button>
      </div>

      {!collapsed && (
        <div
          style={{
            padding: '10px 14px',
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
            gap: 12,
            fontSize: 12,
            color: 'var(--fg-1)',
            lineHeight: 1.6,
          }}
        >
          {missingBinance && (
            <div
              style={{
                background: 'var(--bg-2)',
                border: '1px solid var(--line-1)',
                borderRadius: 'var(--radius)',
                padding: '9px 11px',
              }}
            >
              <div style={{ fontWeight: 600, color: 'var(--fg-0)', marginBottom: 4 }}>
                1. 配置币安只读同步（Windows 主机 `.env`）
              </div>
              <div>
                在币安后台创建 API Key 时<strong style={{ color: 'var(--accent)' }}>仅勾选「允许读取」</strong>
                （严禁勾选交易/提币），然后填写：
              </div>
              <div
                className="mono"
                style={{
                  marginTop: 6,
                  padding: '6px 8px',
                  background: 'var(--bg-0)',
                  border: '1px solid var(--line-1)',
                  borderRadius: 'var(--radius)',
                  fontSize: 11,
                  color: 'var(--fg-0)',
                  lineHeight: 1.55,
                }}
              >
                <div>BINANCE_READONLY_API_KEY=...</div>
                <div>BINANCE_READONLY_API_SECRET=...</div>
                <div>BINANCE_PROXY_URL=http://127.0.0.1:7890</div>
              </div>
            </div>
          )}

          {missingFeishu && (
            <div
              style={{
                background: 'var(--bg-2)',
                border: '1px solid var(--line-1)',
                borderRadius: 'var(--radius)',
                padding: '9px 11px',
              }}
            >
              <div style={{ fontWeight: 600, color: 'var(--fg-0)', marginBottom: 4 }}>
                {missingBinance ? '2.' : '1.'} 配置飞书复盘推送（直连，不走币安代理）
              </div>
              <div>
                在仅自己可见的飞书私密群中添加「自定义机器人」，将 Webhook 地址填入主机 `.env` 并重启后端：
              </div>
              <div
                className="mono"
                style={{
                  marginTop: 6,
                  padding: '6px 8px',
                  background: 'var(--bg-0)',
                  border: '1px solid var(--line-1)',
                  borderRadius: 'var(--radius)',
                  fontSize: 11,
                  color: 'var(--fg-0)',
                  lineHeight: 1.55,
                }}
              >
                <div>LIVE_FEISHU_WEBHOOK_URL=https://open.feishu.cn/open-apis/bot/v2/hook/...</div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
