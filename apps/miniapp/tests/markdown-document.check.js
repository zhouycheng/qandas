const assert = require('node:assert/strict')
const { PracticeSession } = require('../miniprogram/models/practice-session.js')
const { quiz, restored } = require('../miniprogram/models/practice-snapshot.js')
const { normalizeSession, serializeSession } = require('../miniprogram/models/practice-session-state.js')
const { PracticeViewModel } = require('../miniprogram/viewmodels/practice-viewmodel.js')
const { QuestionDetailViewModel } = require('../miniprogram/viewmodels/question-detail-viewmodel.js')
const { groups } = require('../miniprogram/templates/answer-card.wxs')
const { contentBlocks, documentPatches } = require('../miniprogram/utils/rich-content.js')
const client = require('../miniprogram/models/client-result.js')
const online = require('../miniprogram/repositories/online-practice.js')
const trials = require('../miniprogram/repositories/trial-practice.js')
const http = require('../miniprogram/repositories/http-gateway.js')
const { encrypted } = require('./helpers/encrypted-storage.js')

const stem = [
  '# 学习笔记', '[标题](#学习笔记) 与 [资料](https://example.com)', '示例 {{1}} ==重点== ++插入++ H~2~O X^2^ <kbd>A</kbd>[^a]',
  '- [x] 完成\n- [ ] 待办', '> 1. $x^2$\n> 2. ![插图](asset:file-id)',
  '| 公式 | 图片 |\n| ---: | :---: |\n| $a$ | ![网络图片](https://example.com/a.png) |',
  '~~~js\nconst result = 1\n~~~', '末段内容', '[^a]: 说明'
].join('\n\n')

function snapshot(types, feedback = 'IMMEDIATE') {
  return {
    id: 'session', status: 'IN_PROGRESS', route: {}, questionBankId: 'bank', feedback, configuration: { count: types.length },
    items: types.map((type, i) => ({ itemId: 'i' + i, position: i, question: {
      id: 'q' + i, revisionId: 'r' + i, type, options: [], stem: type === 'MARKDOWN' ? stem : '题干', contentFormat: 'MARKDOWN'
    } })),
    offlineGrading: types.map((type, i) => ({ itemId: 'i' + i, ...(type === 'TRUE_FALSE' ? { correctValue: true } : type === 'SHORT_ANSWER' ? { referenceAnswer: '简答参考' } : {}) }))
  }
}

function open(value, options = {}) {
  const saved = restored(value)
  const session = new PracticeSession({ quiz: quiz(value), feedback: value.feedback, restored: saved, ...options })
  session.reset()
  session.restore(saved)
  return session
}

for (const feedback of ['IMMEDIATE', 'AFTER_FINISH']) {
  const value = snapshot(['MARKDOWN', 'TRUE_FALSE', 'MARKDOWN', 'SHORT_ANSWER'], feedback)
  const model = open(value)
  assert.equal(model.state.currentQuestion.typeText, 'Markdown 文档')
  assert.equal(model.state.currentQuestion.contentFormat, 'DOCUMENT')
  assert.equal(model.state.shouldRevealAnswer, false)
  assert.equal(model.state.answerLocked, true)
  assert.equal(model.state.currentExplanation, '')
  assert.equal(model.state.currentCorrectAnswerText, '')
  assert.equal(model.setAnswerText('作答'), null)
  assert.equal(model.selectOption(0), null)
  model.toggleMarkQuestion()
  const reading = client.progress(model, value)
  assert.deepEqual(reading[0], { itemId: 'i0', revisionId: 'r0', materialRevisionId: null, marked: true, answer: null, confirmed: true, outcome: 'READ', selfAssessment: null })
  assert.equal(reading[2].outcome, null)
  const card = model.openQuestionOverview().data
  assert.equal(card.documentCount, 2)
  assert.equal(card.unreadCount, 1)
  assert.equal(card.unansweredCount, 3)
  const cells = groups(card.overviewItems).flatMap(group => group.items)
  assert.deepEqual(cells.map(i => i.number), [1, 2, 3, 4])
  assert.deepEqual(cells.filter(i => i.isDocument).map(i => [i.number, i.answered]), [[1, true], [3, false]])
  model.jumpToQuestion(1)
  model.selectOption(0)
  model.jumpToQuestion(3)
  model.setAnswerText('简答')
  const restoredLocal = normalizeSession(serializeSession(model.getPersistedState()))
  assert.equal(restoredLocal.questionStates[0], 'unscored')
  const resumed = open({ ...value, localState: restoredLocal })
  assert.equal(resumed.submit().data.unreadCount, 1)
  const done = resumed.forceSubmit().data
  assert.equal(done.score, 100)
  assert.equal(done.wrongCount, 0)
  assert.equal(done.resultFilterCounts.unscored, 3)
  assert.equal(done.resultItems[0].stem, '学习笔记')
  assert.equal(done.resultItems[0].correctText, undefined)
  assert.equal(resumed.setResultKeyword('末段内容').data.filteredResultItems.length, 2, '列表仅显示摘要，仍可按正文搜索')
  assert.equal(client.progress(resumed, value, false)[2].outcome, null, '交卷前的普通保存仍不提交未读结果')
  const result = client.result(resumed, value)
  assert.deepEqual(result.items.map(i => i.outcome), ['READ', 'CORRECT', 'UNANSWERED', 'SELF_RATED'])
  assert.equal(result.totalCount, 4)
  assert.equal(result.answeredCount, 3)
  assert.equal(result.objective.count, 1)
  assert.equal(result.objective.score, 100)
  assert.equal(result.shortAnswer.count, 1)
  const review = open({ ...value, result, currentIndex: 2 }, { review: true, mode: 'view' })
  review.jumpToQuestion(0)
  assert.equal(review.state.shouldRevealAnswer, false)
  review.jumpToQuestion(2)
  assert.equal(review.state.answers[2], null, '回看未读文档不改历史记录')
  assert.equal(review.state.answers[0].confirmed, true)
  const remote = open({ ...value, items: value.items.map((item, i) => ({ ...item, ...reading[i] })), currentIndex: 3 })
  assert.equal(remote.state.answers[0].confirmed, true)
  assert.equal(remote.state.answers[2], null)
  remote.goPrev()
  assert.equal(client.progress(remote, value)[2].outcome, 'READ')
}

const docs = snapshot(['MARKDOWN', 'MARKDOWN'])
const only = open(docs)
assert.equal(only.state.primaryActionText, '下一篇')
assert.equal(only.goNext().data.primaryActionText, '完成阅读')
const done = only.forceSubmit().data
assert.equal(done.score, null)
assert.equal(done.objectiveCount, 0)
assert.equal(done.unreadCount, 0)
assert.equal(done.unansweredCount, 0)
const summary = client.result(only, docs)
assert.equal(summary.objective.score, null)
assert.equal(summary.shortAnswer.count, 0)
assert.equal(summary.answeredCount, 2)

const failed = new PracticeViewModel()
failed.session = open(docs)
let saves = 0
failed.persistSession = () => { if (++saves === 2) throw Error('空间不足') }
assert.match(failed.goNext().command.title, /空间不足/)
assert.equal(failed.session.state.currentIndex, 0)
assert.equal(client.progress(failed.session, docs)[1].outcome, null, '翻页落盘失败不标记目标文档')

const { blocks } = contentBlocks(stem, 'DOCUMENT', '', [], true)
const asText = JSON.stringify(blocks)
assert(asText.includes('{{1}}'))
assert(!asText.includes('blankIndex'))
assert(asText.includes('☑') && asText.includes('☐'))
assert(asText.includes('background-color:#fef08a'))
assert(asText.includes('text-decoration:underline'))
assert(asText.includes('"name":"sup"') && asText.includes('"name":"sub"'))
assert.equal(blocks[0].anchor, '学习笔记')
assert(blocks.some(b => b.anchor === 'fn-1'))
assert(blocks.some(b => b.parts && b.parts.some(p => p.href === '#fn-1')))
assert(blocks.some(b => b.quoted && b.marker === '1.' && b.parts[0].tex === 'x^2'))
assert(blocks.some(b => b.quoted && b.marker === '2.' && b.parts[0].assetId === 'file-id'))
const table = blocks.find(b => b.tag === 'table')
assert.equal(table.rows[1].cells[0].align, 'right')
assert.equal(table.rows[1].cells[1].align, 'center')
assert.equal(table.rows[1].cells[1].parts[0].src, 'https://example.com/a.png')
const code = blocks.find(b => b.tag === 'pre')
assert.equal(code.raw, 'const result = 1\n')
let component, copied, jump
global.Component = definition => { component = definition }
global.wx = { setClipboardData: options => { copied = options.data } }
require('../miniprogram/components/rich-content/index.js')
const context = {
  data: { blocks, text: stem },
  createSelectorQuery() {
    return { select(selector) { assert.equal(selector, '#rich-block-0'); return this }, boundingClientRect() {}, exec(then) { then([{ top: 123 }]) } }
  },
  triggerEvent(name, payload) { if (name === 'anchorjump') jump = payload.top }
}
component.methods.copyCode.call(context, { currentTarget: { dataset: { index: code.index } } })
assert.equal(copied, code.raw)
component.methods.activateLink.call(context, { currentTarget: { dataset: { href: 'https://example.com' } } })
assert.equal(copied, 'https://example.com')
component.methods.activateLink.call(context, { currentTarget: { dataset: { href: '#' + encodeURIComponent('学习笔记') } } })
assert.equal(jump, 123)
delete global.wx
delete global.Component

const long = contentBlocks('- 项\n'.repeat(10000), 'DOCUMENT', '', null, true)
const patches = documentPatches(long)
const output = {}
assert(patches.length > 1)
for (const patch of patches) {
  assert(Buffer.byteLength(JSON.stringify(patch)) < 1024 * 1024)
  for (const [path, value] of Object.entries(patch)) {
    const keys = path.split(/[.\[\]]/).filter(Boolean), last = keys.pop()
    const target = keys.reduce((object, key) => object[key], output)
    target[last] = structuredClone(value)
  }
}
assert.deepEqual(output, long)

async function guest() {
  const storage = encrypted({ values: {}, get(key) { return structuredClone(this.values[key]) }, set(key, value) { this.values[key] = structuredClone(value) }, remove(key) { delete this.values[key] } })
  online.enable(storage)
  const original = snapshot(['MARKDOWN', 'MARKDOWN'])
  for (const item of original.items) item.question.stem = '# 本地阅读\n\n**正文**'
  http.request = async (method, path) => ({ ok: true, data: path === '/question-banks/bank' ? { id: 'bank', questionCount: 2 } : original })
  const vm = new PracticeViewModel({ storage })
  await vm.load({ bankId: 'bank', mode: 'order' })
  await vm.forceSubmit()
  const route = vm.jumpToQuestion(1).command
  assert.match(route.url, /question-detail.*id=q1&sessionId=session/, '结果答题卡可进入文档全文')
  const saved = trials.get(storage, original.id)
  assert.deepEqual(saved.localResult.items.map(i => i.outcome), ['READ', 'UNANSWERED'])
  const restored = await new PracticeViewModel({ storage }).load({ sessionId: original.id })
  assert.equal(restored.data.unreadCount, 1)
  assert.equal(restored.data.objectiveCount, 0)
  const detail = await new QuestionDetailViewModel({ storage }).refreshRemote({ sessionId: original.id, id: 'q1' })
  assert.equal(detail.data.stem, original.items[1].question.stem)
  assert.equal(detail.data.contentFormat, 'DOCUMENT')
  assert.equal(detail.data.canReveal, false)
  assert.equal(detail.data.explanation, '')
  assert.equal(detail.data.hasAnswer, false)
  console.log('Markdown 文档阅读、混合计分、同步恢复、游客回看、长文分批渲染与锚点检查通过')
}
guest().catch(error => { console.error(error); process.exitCode = 1 })
