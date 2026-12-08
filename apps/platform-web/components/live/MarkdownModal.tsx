'use client'

import { useEffect, useRef, useState } from 'react'

interface MarkdownModalProps {
  title: string
  cycleCount: number
  markdown: string
  clipboardFailed?: boolean
  onClose: () => void
}

export function MarkdownModal({
  title,
  cycleCount,
  markdown,
  clipboardFailed = false,
  onClose,
}: MarkdownModalProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    if (clipboardFailed && textareaRef.current) {
      textareaRef.current.focus()
      textareaRef.current.select()
    }
  }, [clipboardFailed])

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(markdown)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      if (textareaRef.current) {
        textareaRef.current.focus()
        textareaRef.current.select()
        document.execCommand('copy')
        setCopied(true)
        setTimeout(() => setCopied(false), 2000)
      }
    }
  }

  return (
    <div
      className="mr-search-overlay"
      style={{ paddingTop: 48, paddingLeft: 16, paddingRight: 16 }}
      onClick={onClose}
    >
      <div
        className="mr-search-box fade-in"
        style={{
          width: 'min(820px, 95vw)',
          maxHeight: '82vh',
          display: 'flex',
          flexDirection: 'column',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '10px 14px',
            borderBottom: '1px solid var(--line-1)',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <span style={{ fontWeight: 700, fontSize: 13.5, color: 'var(--fg-0)' }}>
              {title || 'AI 深度复盘 Markdown'}
            </span>
            <span className="chip info">{cycleCount} 笔交易 · 时间正序</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button type="button" className="btn primary small" onClick={() => void handleCopy()}>
              {copied ? '✓ 已复制' : '复制全文'}
            </button>
            <button type="button" className="btn small ghost" onClick={onClose}>
              关闭 (Esc)
            </button>
          </div>
        </div>

        {clipboardFailed && (
          <div
            style={{
              padding: '7px 14px',
              background: 'var(--accent-dim)',
              borderBottom: '1px solid var(--line-1)',
              fontSize: 12,
              color: 'var(--accent)',
            }}
          >
            浏览器阻止了自动写入剪贴板，已为你选中全文，请按 <span className="kbd">Ctrl+C</span> /{' '}
            <span className="kbd">⌘C</span> 手动复制后直接发给 AI。
          </div>
        )}

        <div style={{ padding: 12, flex: 1, minHeight: 0, display: 'flex' }}>
          <textarea
            ref={textareaRef}
            readOnly
            value={markdown}
            className="mr-input mono"
            style={{
              width: '100%',
              height: '58vh',
              padding: '10px 12px',
              fontSize: 12,
              lineHeight: 1.55,
              resize: 'none',
            }}
          />
        </div>
      </div>
    </div>
  )
}
