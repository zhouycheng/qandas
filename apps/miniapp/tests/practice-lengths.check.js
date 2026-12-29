const assert = require('node:assert/strict')
const { PracticeSession } = require('../miniprogram/models/practice-session.js')
const { mapQuestion } = require('../miniprogram/models/practice-snapshot.js')
const { readingPreview } = require('../miniprogram/utils/rich-content.js')
const { reviewPage } = require('../miniprogram/models/practice-review.js')

const material = { revisionId: 'article', passage: '阅读'.repeat(10000) }
const options = Array.from({ length: 26 }, (_, i) => ({
  key: 'OPTION0' + String.fromCharCode(65 + i), content: (i ? '选' : 'W').repeat(4000)
}))
const blanks = Array.from({ length: 20 }, () => ({
  answers: Array.from({ length: 20 }, (_, i) => String(i).padStart(500, '字'))
}))
const cases = [
  { type: 'SINGLE_CHOICE', options, correctAnswer: [options[0].key] },
  { type: 'MULTIPLE_CHOICE', options, correctAnswer: options.map(o => o.key) },
  { type: 'TRUE_FALSE', correctValue: true },
  { type: 'FILL_BLANK', blankCount: 20, blanks, stem: blanks.map((_, i) => '{{' + (i + 1) + '}}').join('中文'.repeat(250)) },
  { type: 'SHORT_ANSWER', referenceAnswer: '答'.repeat(40000), scoringPoints: Array.from({ length: 30 }, () => '点'.repeat(1000)) }
]
function question(source, i) {
  const id = 'item' + i
  return mapQuestion({ itemId: id, question: { id, stem: '题'.repeat(10000), explanation: '解'.repeat(10000), ...source } })
}
const questions = [...cases, ...cases.map(q => ({ ...q, material })), { type: 'MARKDOWN', contentFormat: 'MARKDOWN', stem: '# 文档'.padEnd(40000, '文'), explanation: '' }].map(question)
assert.equal(readingPreview({ contentFormat: 'MARKDOWN', stem: '**Complete** {{1}}.', isFillBlank: true }), 'Complete ____.')
assert.equal(reviewPage([{ id: 'a', stem: '题目' }, { id: 'b', stem: '题目' }], 1).filteredResultItems[0].id, 'b', '短题也逐题回顾')

let definition
global.Page = value => { definition = value }
global.wx = {}
require('../miniprogram/page/practice/index.js')
delete global.Page
delete global.wx
let largest = 0
const page = Object.assign({}, definition, {
  data: structuredClone(definition.data), pageVisible: true, viewModel: {},
  scheduleMeasure() {}, observeSaveStatus() {}, applyViewModelEffects() {},
  setData(patch, done) {
    largest = Math.max(largest, Buffer.byteLength(JSON.stringify(patch)))
    assert(largest < 1024 * 1024, '微信单次页面更新必须小于 1 MiB')
    for (const [key, value] of Object.entries(patch)) {
      const indexed = /^(\w+)\[(\d+)\]$/.exec(key)
      if (indexed) this.data[indexed[1]][indexed[2]] = structuredClone(value)
      else this.data[key] = structuredClone(value)
    }
    if (done) done()
  }
})
const apply = result => page.applyViewModelResult(result)
for (const mode of ['order', 'test', 'view']) {
  const session = new PracticeSession({ quiz: { questions, bankId: 'bank' }, mode })
  apply(session.reset())
  for (const [index, q] of questions.entries()) {
    apply(session.showQuestionAtIndex(index))
    assert.equal(page.data.currentQuestion.stem, q.stem)
    if (q.isDocument) continue
    if (mode === 'view') {
      if (q.isFillBlank) {
        assert(page.data.blankInputs.every(item => item.value.length <= 500))
        assert(page.data.currentCorrectAnswerText.includes(blanks[19].answers[19]))
      }
      continue
    }
    assert(!page.data.currentExplanation && !page.data.currentCorrectAnswerText)
    if (q.isShortAnswer) apply(session.setAnswerText('写'.repeat(10000)))
    else if (q.isFillBlank) blanks.forEach((item, i) => apply(session.setBlank(i, item.answers[0])))
    else if (q.isMultiple) options.forEach((_, i) => apply(session.selectOption(i)))
    else apply(session.selectOption(0))
    if (mode === 'test') assert.equal(page.data.shouldRevealAnswer, false)
  }
  if (mode === 'view') continue
  const result = session.forceSubmit()
  apply(result)
  assert.equal(page.data.reviewPageCount, questions.length)
  assert.equal(page.data.overviewItems.length, 0)
  assert.equal(page.data.score, 100)
  const seen = []
  for (let i = 0; i < page.data.reviewPageCount; i++) {
    if (i) page.changeReviewPage({ currentTarget: { dataset: { step: 1 } } })
    assert.equal(page.data.filteredResultItems.length, 1)
    page.data.filteredResultItems.forEach(row => {
      seen.push(row.id)
      const original = result.data.resultItems[row.number - 1]
      assert.deepEqual(row.options, original.options)
      if (row.options && row.options.length) {
        assert.equal(row.correctText, original.options.filter(o => o.isCorrectOption).map(o => o.label).join('、'))
        assert.equal(row.selectedText, row.correctText)
      } else assert.equal(row.correctText, original.correctText)
      assert(!row.searchText && !row.assetIds)
    })
  }
  assert.deepEqual(seen, questions.map(q => q.id))
  apply(session.setResultKeyword('W'.repeat(12)))
  assert.equal(page.data.reviewPageIndex, 0)
  assert.equal(session.state.filteredResultItems.length, 4, '切题不影响完整选项搜索')
  apply(session.setResultFilter('wrong'))
  assert.deepEqual(page.data.filteredResultItems, [])
}
console.log('各题型长度、揭晓与逐题回顾通过，最大页面更新', largest, '字节')
