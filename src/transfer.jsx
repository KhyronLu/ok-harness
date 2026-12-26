import React, { useRef, useState } from 'react'
import { Copy, ExternalLink, FilePenLine } from 'lucide-react'
import { Avatar, Button, Sheet } from './common'
import { drafts, flushDrafts } from './drafts'
import './transfer.css'

const clients = { gemini: 'Gemini', antigravity: 'Antigravity', grok: 'Grok Bot' }
const blank = { question: '', answer: '', bot: '' }

// Keep a pair together, including an answer pasted before the question.
// This namespace never overlaps with an actual chat's composer.
function readDraft(slot) {
  try {
    const saved = JSON.parse(drafts.get(slot)?.text ?? 'null')
    if (saved && Object.keys(blank).every((key) => typeof saved[key] === 'string')) return saved
  } catch {}
  return blank
}

export function Transfer({ item, run, close }) {
  const [choice, choose] = useState(item?.client || 'gemini')
  const client = item?.room ? item.client : choice
  const slot = 'transfer:' + client + ':' + (item?.room || 'new')
  const lock = useRef(false)
  function dismiss(event) {
    if (lock.current) event?.preventDefault()
    else close()
  }
  return (
    <Sheet title="手动接续" close={dismiss}>
      <TransferFields key={slot} {...{ slot, client, choose, run, lock }} room={item?.room} through={item?.through} />
    </Sheet>
  )
}

function TransferFields({ slot, client, choose, room, through, run, lock }) {
  const [draft, setDraft] = useState(() => readDraft(slot))
  const [busy, setBusy] = useState('')
  const [message, say] = useState(null)
  const field = useRef(null)
  const { question, answer, bot } = draft
  const grok = client === 'grok'
  const prompt = !!question.trim()
  const prefillIssue = !grok ? '' : /[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(question)
    ? 'Grok Bot 草稿仅支持单行文字，请复制全文后手动粘贴。'
    : question.length > 1000 ? 'Grok Bot 草稿最多 1000 个字符，请复制全文后手动粘贴。' : ''
  const tooLong = question.length > 24000 || answer.length > 60000

  function remember(next) {
    setDraft(next)
    if (next.question || next.answer || next.bot) drafts.set(slot, { text: JSON.stringify(next) })
    else drafts.delete(slot)
  }
  function edit(name, value) {
    say(null)
    remember({ ...draft, [name]: value, ...(name !== 'bot' && { key: undefined, through: undefined }) })
  }
  async function perform(action) {
    if (lock.current) return
    lock.current = true
    setBusy(action)
    say(null)
    try {
      if (action === 'copy') {
        await navigator.clipboard.writeText(question)
        say({ text: '已复制完整问题，请在原对话中粘贴并发送。' })
      } else if (action === 'save') {
        // A lost response must be retried with the same UUID and position.
        const key = draft.key || crypto.randomUUID()
        const position = draft.key ? draft.through : through
        const pending = { ...draft, key, through: position }
        remember(pending)
        flushDrafts()
        await run('saveTransfer', { client, question, answer, key, room, through: position })
        if (drafts.get(slot)?.text === JSON.stringify(pending)) drafts.delete(slot)
      } else {
        const prefill = action === 'prefill'
        await run('openTransfer', prefill ? { client, bot, body: question } : { client })
        say({
          text: prefill
            ? '已请求预填，尚未发送。请在 Grok Bot 核对草稿。'
            : '已请求打开 ' + clients[client] + '，尚未发送。请在客户端选择原对话。',
        })
      }
    } catch (error) {
      if (action === 'copy') {
        field.current?.select()
        say({ error: true, text: '无法直接复制，请手动复制选中的问题。' })
      } else {
        if (action === 'save' && error.status === 409) remember({ question, answer, bot })
        say({ error: true, save: action === 'save', text: error.message })
      }
    } finally {
      lock.current = false
      setBusy('')
    }
  }
  return (
    <div className="transfer-form">
      <div className="transfer-source">
        <Avatar id={client === 'gemini' ? 'gemini-mac' : client} />
        <select aria-label="接续客户端" value={client} disabled={!!room || !!busy} onChange={(ev) => choose(ev.target.value)}>
          {Object.entries(clients).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <Button icon={ExternalLink} className="outline" disabled={!!busy} onClick={() => perform('open')}>打开客户端</Button>
      </div>
      <p>无需辅助功能。请在原对话中手动发送，再粘贴回复。</p>
      <label>
        <span>问题 <small>{question.length} / 24000</small></span>
        <textarea
          aria-label="问题" ref={field} rows={3} value={question} readOnly={!!busy}
          placeholder="输入或粘贴你要接着问的问题" onChange={(ev) => edit('question', ev.target.value)}
        />
      </label>
      {grok && (
        <label>
          <span>Grok Bot ID 或分享链接 <small>选填</small></span>
          <input
            aria-label="Grok Bot ID 或分享链接" value={bot} readOnly={!!busy} autoComplete="off" spellCheck={false}
            placeholder="留空使用主 Bot，也可以粘贴官方分享链接" onChange={(ev) => edit('bot', ev.target.value)}
          />
        </label>
      )}
      <div className="transfer-actions">
        <Button icon={Copy} className="outline" disabled={!!busy || !prompt} onClick={() => perform('copy')}>复制问题</Button>
        {grok && (
          <Button icon={FilePenLine} className="outline" disabled={!!busy || !prompt || !!prefillIssue}
            onClick={() => perform('prefill')}>预填 Grok Bot 草稿</Button>
        )}
      </div>
      {grok && !message && <small>{prefillIssue || '预填链接含正文，请勿填入机密。仅空输入框可预填，请核对 Bot 和草稿后再发送。'}</small>}
      {message && !message.save && <p role={message.error ? 'alert' : 'status'}>{message.text}</p>}
      <label>
        <span>回复 <small>{answer.length} / 60000</small></span>
        <textarea
          aria-label="回复" rows={4} value={answer} readOnly={!!busy}
          placeholder="在客户端复制回复，粘贴到这里" onChange={(ev) => edit('answer', ev.target.value)}
        />
      </label>
      {message?.save && <p role="alert">{message.text}</p>}
      {tooLong && <p role="alert">问题最多 24000 个字符，回复最多 60000 个字符。已保留全文，请缩短后保存。</p>}
      <footer>
        <small>草稿仅存本机。手动录入的问答保存后，已配对设备也能看到。</small>
        <Button
          className="primary" disabled={!!busy || !prompt || !answer.trim() || tooLong}
          onClick={() => perform('save')}
        >
          {busy === 'save' ? '正在保存…' : '保存问答'}
        </Button>
      </footer>
    </div>
  )
}
