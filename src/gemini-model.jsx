import React, { useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { Button } from './common'
import { Menu } from './choices'

export function GeminiModel({ room, act, disabled, lock }) {
  const [anchor, open] = useState()
  const [menu, set] = useState()
  const current = room.models?.['gemini-mac']
  const close = () => open(null)
  async function read(button, choice) {
    if (choice === undefined) {
      open(button)
      set(null)
    }
    lock(true)
    try {
      const result = await act('gemini', { action: 'models', id: room.id, choice })
      if (!result || choice !== undefined) close()
      else set(result)
    } finally {
      lock(false)
    }
  }
  return (
    <>
      <Button
        className="model-trigger"
        title="选择 Gemini 模型"
        aria-expanded={!!anchor}
        disabled={disabled || room.checkingDesktop}
        onClick={(e) => (anchor ? close() : read(e.currentTarget))}
      >
        <span className="cut">Gemini · {current || '选择模型'}</span>
        <ChevronDown size={15} />
      </Button>
      {anchor && (
        <Menu anchor={anchor} label="Gemini 模型" close={close}>
          <div className="cap">Gemini · 原窗口</div>
          {!menu && <p>正在读取可用模型…</p>}
          {menu?.options.map((label) => {
            const active = label
              .split(/[、,，]/)
              .map((v) => v.trim())
              .includes(menu.model)
            return (
              <Button
                key={label}
                className="choice"
                disabled={disabled}
                aria-pressed={active}
                onClick={() => (active ? close() : read(anchor, label))}
              >
                {label}
                <span className="spacer" />
                {active && <Check size={16} />}
              </Button>
            )
          })}
        </Menu>
      )}
    </>
  )
}
