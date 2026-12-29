const assert = require('node:assert/strict')
const { PracticeSession, filterResultItems } = require('../miniprogram/models/practice-session.js')
const { viewPatch } = require('../miniprogram/models/view-patch.js')

function session(count = 3, preferences = {}) {
  const questions = Array.from({ length: count }, (_, index) => ({ id: 'q' + index, stem: '题目 ' + index, type: 'SINGLE_CHOICE',
    typeText: '单选题', options: [{ key: 'A', label: 'A', text: '甲' }, { key: 'B', label: 'B', text: '乙' }], answerKeys: ['A'], explanation: '解析' }))
  const value = new PracticeSession({ quiz: { subjectId: 's', bankId: 'b', title: '练习', questions }, mode: 'order', preferences })
  value.reset()
  return value
}
const practice = session()
practice.selectOption(0); practice.goNext(); practice.selectOption(1)
const result = practice.forceSubmit().data
assert.equal(result.correctCount, 1)
assert.equal(result.wrongCount, 1)
assert.equal(result.unansweredCount, 1)
assert.equal(result.score, 33)
assert.equal(filterResultItems(result.resultItems, 'wrong').length, 1)
assert.equal(filterResultItems(result.resultItems, 'unanswered').length, 1)
assert.equal(filterResultItems(result.resultItems, 'all', '题目 1')[0].id, 'q1')
assert.equal(practice.finish().data.score, result.score, '重复交卷保持相同成绩')
const restored = session()
restored.restore(practice.getPersistedState())
assert.equal(restored.state.currentIndex, practice.state.currentIndex)
assert.deepEqual(restored.state.answers, practice.state.answers)
const hidden = session(1, { autoOpenAnalysis: false })
hidden.selectOption(0)
assert.equal(hidden.state.shouldRevealAnswer, true)
assert.equal(hidden.state.currentExplanation, '解析', '关闭自动展开仍可手动查看完整解析')
const measurements = []
for (const count of [20, 100, 1000]) {
  const value = session(count)
  const before = value.getViewData()
  const next = value.selectOption(0).data
  const patch = viewPatch(before, next)
  assert.equal(patch.questions, undefined)
  assert.equal(patch.overviewItems, undefined)
  assert(Buffer.byteLength(JSON.stringify(patch)) < 6000)
  const updated = structuredClone(before)
  Object.entries(patch).forEach(([key, item]) => {
    const indexed = /^(\w+)\[(\d+)\]$/.exec(key)
    if (indexed) updated[indexed[1]][Number(indexed[2])] = item
    else updated[key] = item
  })
  assert.deepEqual(updated, next)
  measurements.push({ count, fullBytes: Buffer.byteLength(JSON.stringify(next)), patchBytes: Buffer.byteLength(JSON.stringify(patch)) })
}
assert.deepEqual(viewPatch({ value: 1 }, { value: 1 }), {})
const overview = session()
overview.selectOption(0)
let overviewProjections = 0
const projectOverview = overview.getOverviewItems.bind(overview)
overview.getOverviewItems = (...args) => { overviewProjections += 1; return projectOverview(...args) }
const card = overview.openQuestionOverview().data
assert.equal(overviewProjections, 1, '打开答题卡复用同一份条目计算待确认数')
assert.equal(card.overviewItems[0].answered, true)
assert.equal(card.overviewItems[0].isCorrect, false, '交卷前答题卡不投影对错')
assert.equal(card.overviewItems[1].answered, false)
assert.equal(card.pendingConfirmationCount, 0)
console.log('result rules and sparse view updates passed', JSON.stringify(measurements))

const { reviewPage, reviewNumbers, reviewSummary } = require('../miniprogram/models/practice-review.js')
const { PracticeViewModel } = require('../miniprogram/viewmodels/practice-viewmodel.js')
const { mapQuestion } = require('../miniprogram/models/practice-snapshot.js')
const { readFileSync } = require('node:fs')
const summary = reviewSummary({ ...result, elapsedText: '0:31' })
assert.equal(summary.rate, '50', '正确率只除以已答客观题数量，分数仍按全部客观题计算')
assert.equal(summary.elapsed, '31秒')
assert.deepEqual(summary.segments.map(part => part.count), [1, 1, 1])
assert.equal(reviewSummary(session().forceSubmit().data).rate, '—')
assert.equal(reviewSummary({ ...result, elapsedText: '10:01' }).elapsed, '10分1秒')
assert.equal(reviewSummary({ ...result, elapsedText: '60:00' }).elapsed, '60:00')

const questions = ['TRUE_FALSE', 'SHORT_ANSWER', 'SINGLE_CHOICE', 'MARKDOWN', 'SHORT_ANSWER'].map((type, i) =>
  mapQuestion({ itemId: 'i' + i, question: { id: 'm' + i, type, stem: '题' + i, correctValue: false,
    ...(type === 'SINGLE_CHOICE' ? { options: [{ key: 'A', content: '检索选项' }], correctAnswer: ['A'] } : {}) } }))
const mixed = new PracticeSession({ quiz: { questions }, mode: 'order' })
mixed.reset()
mixed.selectOption(0)
mixed.jumpToQuestion(1)
mixed.setAnswerText('思路')
mixed.jumpToQuestion(3)
const done = mixed.forceSubmit().data
assert.deepEqual(reviewSummary(done).segments.map(part => part.count), [0, 1, 2, 2], '未答简答题不重复计入已完成段')
assert.equal(done.resultItems[0].selectedText, 'A. 正确')
assert.equal(done.resultItems[0].correctText, 'B. 错误')
const judge = reviewPage(done.resultItems, 0).filteredResultItems[0]
assert.equal(judge.selectedText, 'A')
assert.equal(judge.correctText, 'B')
assert.deepEqual(reviewNumbers(done.resultItems, ['m3']).map(n => n.status), ['wrong', 'done', 'pending', 'done', 'pending'])
const pending = mixed.setResultFilter('unanswered').data.filteredResultItems
assert.deepEqual(reviewNumbers(pending).map(n => n.number), [3, 5])
assert.equal(reviewPage(pending, 1).filteredResultItems[0].id, 'm4')
assert.equal(reviewPage(pending, 1).reviewPageCount, 2)
assert.equal(reviewPage(pending, 100).reviewPageIndex, 1)
assert.equal(mixed.setResultKeyword('检索选项').data.filteredResultItems[0].number, 3)
assert.equal(reviewPage([], 0).filteredResultItems.length, 0)
const docs = new PracticeSession({ quiz: { questions: [questions[3], { ...questions[3], id: 'm5' }] }, mode: 'order' })
docs.reset()
const read = reviewSummary(docs.forceSubmit().data)
assert.equal(read.rate, '50')
assert.deepEqual(read.segments.map(part => [part.label, part.count]), [['已读', 1], ['未读', 1]])

const view = new PracticeViewModel()
view.session = mixed
view.revisionUpdates = [{ questionId: 'm2', available: true }]
assert.equal(view.contentUpdateData().filteredResultItems[0].latestAvailable, true)
const template = readFileSync(require.resolve('../miniprogram/page/practice/index.wxml'), 'utf8')
assert(!/答题明细|res-grid|res-detail/.test(template))
assert.match(template, /practice-review\.wxml/)
const review = readFileSync(require.resolve('../miniprogram/templates/practice-review.wxml'), 'utf8')
assert.match(review, /scroll-x/)
assert.match(review, /data-index="{{index}}"/)
assert.match(review, /第 {{item.number}}/)
assert.match(review, /reviewPageIndex \+ 1}} \/ {{reviewPageCount/)
console.log('练习总结、混排单题回顾、横向题号、分类与正确率口径通过')
