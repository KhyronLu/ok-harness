// Verification and review end with one fixed line. Only that line decides the
// result; a reply without it is unclear, never a pass.
const ending = (label) =>
  new RegExp(label + '[\\s*_`]*[:：][\\s*_`]*(不通过|未通过|部分通过|有条件通过|需要修改|无法确认|通过)', 'g')

export function readVerdict(text, label) {
  const found = [...String(text || '').matchAll(ending(label))].at(-1)?.[1]
  if (found === '通过') return 'passed'
  if (!found || found === '无法确认') return 'unclear'
  return 'failed'
}
export const askVerdict = (label, bad) =>
  '\n最后单独写一行，三选一，不要改写：\n' +
  label + '：通过\n' + label + '：' + bad + '\n' + label + '：无法确认'
