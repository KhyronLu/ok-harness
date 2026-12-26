import { presentMessage } from './imported.mjs'

const stamp = (at) => {
  const d = new Date(at)
  const two = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`
}
const quoted = (text) => text.split('\n').map((line) => '> ' + line).join('\n')
const stages = { work: '执行', verify: '验收', synthesis: '汇总', review: '互评', answers: '独立回答' }

// One conversation as Markdown: what was said, by whom and when. Attachments
// are named, not included, and the process of each answer is left out.
export function exportMarkdown(s, r, { name, project }) {
  const parts = [
    '# ' + r.topic,
    [
      '- 成员：' + r.members.map(name).join('、'),
      project && '- 项目：' + project,
      '- 开始：' + stamp(r.created),
      '- 导出：' + stamp(Date.now()) + '（OK Harness）',
    ]
      .filter(Boolean)
      .join('\n'),
  ]
  let since = 0
  for (;;) {
    const page = s.read(r.id, since, 1000)
    for (const raw of page) {
      const m = presentMessage(r, raw)
      const about = [stages[m.phase] && stages[m.phase] + (m.task ? '「' + m.task + '」' : ''), stamp(m.at)].filter(Boolean)
      const quotes = [
        ...(m.quotes || []).map((q) => quoted(q.text) + (q.comment ? '\n\n' + q.comment : '')),
        ...(m.references || []).map((ref) => (ref.kind === 'file' ? '附件：' + ref.name : [ref.excerpt && quoted(ref.excerpt), ref.comment].filter(Boolean).join('\n\n'))),
      ]
      parts.push(
        ['## ' + name(m.author) + ' · ' + about.join(' · '), ...quotes, m.body, m.files?.length && '附件：' + m.files.map((f) => f.name).join('、')]
          .filter(Boolean)
          .join('\n\n'),
      )
    }
    if (page.length < 1000) break
    since = page.at(-1).seq
  }
  if (r.summary) parts.push('## 纪要\n\n' + r.summary)
  const file = r.topic.replace(/[\\/:*?"<>|\x00-\x1f\s]+/g, ' ').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 60) || '对话'
  return { name: file + '.md', text: parts.join('\n\n') + '\n' }
}
