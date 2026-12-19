// Optional, billable smoke tests with synthetic tasks. No user files or threads.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { database } from '../server/store.mjs'
import { answer } from '../server/local.mjs'
import { engine } from '../server/engine.mjs'
import { codexModels } from '../server/codex-history.mjs'
import { isDeepStrictEqual } from 'node:util'

const dir = mkdtempSync(join(tmpdir(), 'okh-evaluate-'))
const s = database(dir)
const filler = Array.from({ length: 90 }, (_, i) => [
  'codex',
  '样本 ' + i + ' 仅归档，忽略。' + 'a'.repeat(255),
])
const tests = [
  {
    name: '计算与筛选',
    task: '只保留稳定且未过曝的测量，对保留项求中位数。数据 (编号, 稳定, 过曝, 测量值) 为 (A,是,否,21) (B,是,是,20) (C,否,否,25) (D,是,否,27) (E,是,否,24) (F,是,否,14)。返回 {"ids":"按原顺序拼接无分隔符","median":数字}。',
    expected: { ids: 'ADEF', median: 22.5 },
  },
  {
    name: '代码审查',
    task: 'JS 函数 const add=(x,a=[])=>a.includes(x)?a:a.push(x) 的约定是返回去重数组、永不修改输入。现让 b=[1]，调用 v=add(2,b)。输出实际 v、调用后的 b，以及所有违反项的编号（1 返回类型、2 原地改动、3 无限递归、4 没有处理默认参数，按升序）。格式 {"v":值,"b":数组,"issues":数组}。',
    expected: { v: 2, b: [1, 2], issues: [1, 2] },
  },
  {
    name: '证据边界',
    task: '实验一采用固件甲、曝光1/50，测出亮度40。实验二采用固件乙、曝光1/25，测出亮度52。设备相同，其余条件一致。是否能把变化完全归因于固件？请返回 {"delta":第二次减第一次的数值,"proven":布尔值,"control":"还应固定的变量"}，变量只可写“曝光”“设备”或“无”。',
    expected: { delta: 12, proven: false, control: '曝光' },
  },
  {
    name: '长对话',
    history: [
      ['me', '请记住本次发布代号是 Vela7，最少通过 9 项。'],
      ...filler,
      ['me', '更正一下，最少通过数改为 12，代号不变。'],
    ],
    task: '按前文最终要求返回 {"code":"发布代号","min":最少通过数}。',
    expected: { code: 'Vela7', min: 12 },
  },
]
async function one(a, test, harness) {
  const body = '不调用任何工具，不访问文件。只输出一个 JSON 对象。' + test.task
  const history = test.history || []
  if (!harness) {
    const prompt =
      history.map(([id, text]) => (id === 'codex' ? a.id : id) + ': ' + text + '\n').join('') + body
    return answer(a.id, prompt, a.model, AbortSignal.timeout(120000), undefined, false, a.effort)
  }
  const r = s.create({
    kind: 'chat',
    topic: test.name,
    members: [a.id],
    models: { [a.id]: a.model },
    efforts: { [a.id]: a.effort },
  })
  for (const [who, msg] of history) r.delivered = s.post(r, who === 'codex' ? a.id : who, msg).seq
  s.save(r)
  const e = engine(s, () => ({ agents: [a], projects: [] }))
  e.action('post', { id: r.id, body })
  const end = Date.now() + 135000
  while (e.running.size && Date.now() < end) await delay(120)
  if (e.running.size) {
    e.action('stop', { id: r.id })
    throw Error('timeout')
  }
  const state = s.room(r.id)
  if (state.error) throw Error(state.error)
  return s.recent(r.id, 1)[0].body
}
async function run(provider) {
  const models =
    provider === 'codex'
      ? await codexModels()
      : await answer(provider, '', null, AbortSignal.timeout(15000), undefined, true)
  const model = models.find((m) => m.isDefault) || models[0]
  if (!model || /claude|anthropic/i.test(model.id)) throw Error('请先选择可用模型')
  const a = {
    id: provider,
    models,
    model: model.id,
    name: provider,
    effort: model.efforts?.some((e) => e.value === 'low') ? 'low' : '',
  }
  console.log(provider, a.model, a.effort || '默认')
  const results = []
  for (const [i, t] of tests.entries()) {
    for (const harness of i % 2 ? [true, false] : [false, true]) {
      const start = Date.now()
      let status = '连接错误'
      try {
        const out = await one(a, t, harness)
        status = '格式不符'
        const actual = JSON.parse(out.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/g, ''))
        status = isDeepStrictEqual(actual, t.expected) ? '通过' : '答案不符'
      } catch {}
      results.push({
        provider,
        route: harness ? 'Harness' : '原生调用',
        test: t.name,
        status,
        ms: Date.now() - start,
      })
      console.log(provider, t.name, results.at(-1).route, status, results.at(-1).ms)
    }
  }
  return results
}
try {
  const results = await Promise.allSettled(['codex', 'antigravity'].map(run))
  if (results.some((r) => r.status === 'rejected' || r.value.some((t) => t.status !== '通过')))
    process.exitCode = 1
} finally {
  s.db.close()
  rmSync(dir, { recursive: true, force: true })
}
