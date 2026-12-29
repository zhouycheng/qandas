const assert = require('node:assert/strict')
const { groups } = require('../miniprogram/templates/answer-card.wxs')
const { PracticeSession } = require('../miniprogram/models/practice-session.js')
const { PracticeViewModel } = require('../miniprogram/viewmodels/practice-viewmodel.js')
const { quiz, restored, orderedItems } = require('../miniprogram/models/practice-snapshot.js')
const { normalizeSession, serializeSession } = require('../miniprogram/models/practice-session-state.js')
const { reviewPage, reviewNumbers } = require('../miniprogram/models/practice-review.js')
const vault = require('../miniprogram/repositories/answer-vault.js')
const client = require('../miniprogram/models/client-result.js')

const judge = new Set([2, 13, 14, 19, 20, 25, 26, 27, 30, 33])
const items = Array.from({ length: 43 }, (_, i) => ({
  position: i, itemId: 'item-' + i, question: {
    id: 'q' + (43 - i), revisionId: 'r' + i, stem: '题干 ' + i,
    type: judge.has(i + 1) ? 'TRUE_FALSE' : 'SINGLE_CHOICE',
    options: [{ key: 'A', content: '甲' }, { key: 'B', content: '乙' }], correctAnswer: ['A'], correctValue: true
  }
}))
const cells = data => groups(data.overviewItems).flatMap(group => group.items)
for (const mode of ['order', 'practice', 'test', 'view']) {
  // 固定一个非题库顺序的随机卷，模拟复用预览的正式快照和历史回看。
  const issued = mode === 'order' || mode === 'view' ? items :
    items.map((_, i) => ({ ...items[(i * 17) % items.length], position: i }))
  const snapshot = vault.restore({ id: 'sample', route: { mode }, currentIndex: 5, items: issued.slice().reverse() })
  const model = new PracticeSession({ mode, quiz: quiz(snapshot), restored: restored(snapshot) })
  model.reset()
  const grid = cells(model.openQuestionOverview().data)
  assert.equal(grid.length, 43)
  grid.forEach(({ number, index }, i) => {
    assert.deepEqual([number, index], [i + 1, i])
    const shown = model.jumpToQuestion(index).data
    assert.equal(shown.currentNumber, number)
    assert.equal(shown.currentQuestion.id, issued[i].question.id)
    assert.equal(shown.showQuestionOverview, false)
  })
  assert.equal(model.jumpToQuestion(0.5), null)
  assert.equal(model.jumpToQuestion(43), null)
  model.jumpToQuestion(1)
  model.toggleMarkQuestion()
  if (mode !== 'view') model.selectOption(0)
  assert.equal(model.goNext().data.currentQuestion.id, issued[2].question.id)
  assert.equal(model.goPrev().data.currentQuestion.id, issued[1].question.id)
  const active = cells(model.openQuestionOverview().data)
  assert.deepEqual(active.filter(item => item.isCurrent).map(item => item.number), [2])
  assert.deepEqual(active.filter(item => item.isMarked).map(item => item.number), [2])
  assert.equal(active[1].isCorrect, false)
  assert.equal(active[1].isDraft, mode === 'test')
  if (mode === 'view') continue

  model.jumpToQuestion(0)
  snapshot.localState = model.getPersistedState()
  const saved = restored(snapshot)
  assert.equal(saved.currentIndex, 0)
  const resumed = new PracticeSession({ mode, quiz: quiz(snapshot), restored: saved })
  resumed.reset()
  resumed.restore(saved)
  const result = resumed.forceSubmit().data
  assert.deepEqual(cells(result).filter(item => item.isCorrect && item.isMarked).map(item => item.number), [2])
  const changes = client.progress(resumed, snapshot)
  assert.deepEqual(changes.filter(item => item.confirmed).map(item => item.itemId), [issued[1].itemId])
  const numbers = reviewNumbers(result.resultItems, result.markedQuestionIds)
  assert.deepEqual(numbers.map(row => row.number), issued.map((_, i) => i + 1))
  assert.deepEqual(numbers.filter(row => row.marked), [{ number: 2, marked: true, status: 'correct' }])
  for (const [i, item] of issued.entries()) {
    const page = reviewPage(result.resultItems, i)
    assert.equal(page.filteredResultItems.length, 1)
    assert.equal(page.filteredResultItems[0].id, item.question.id)
    assert.equal(page.filteredResultItems[0].number, i + 1)
  }
  const vm = new PracticeViewModel()
  vm.session = resumed
  vm.setResultFilter('unanswered')
  assert.equal(resumed.state.filteredResultItems[1].number, 3)
  for (const { index } of cells(result)) {
    const route = vm.jumpToQuestion(index).command.url
    assert.equal(new URL(route, 'https://test.invalid').searchParams.get('id'), issued[index].question.id)
    assert.match(route, /sessionId=sample/)
  }
  assert.equal(resumed.state.currentIndex, 0)
  assert.equal(resumed.state.resultFilter, 'unanswered')
}

const legacy = { sessionId: 'x', questionIds: ['q42', 'q43'], questionOrder: [1, 0], answers: [{ selectedKeys: ['A'] }] }
assert.equal(serializeSession(legacy).answers[0].questionId, 'q43')
assert.equal(normalizeSession(legacy).answers[0].questionId, 'q43')
const fixed = restored({ items: items.slice(0, 2), localState: { ...legacy, currentIndex: 0, questionOrder: [0, 1] } })
assert.equal(fixed.currentIndex, 1)
assert.equal(fixed.answers[0], null)
assert.deepEqual(fixed.answers[1].selectedKeys, ['A'])
assert.throws(() => orderedItems([items[0], items[0]]), /题序/)
assert.throws(() => orderedItems([items[1]]), /题序/)
assert.deepEqual(orderedItems([{ id: 'b' }, { id: 'a' }]).map(i => i.id), ['b', 'a'])
console.log('43 题混排、试卷位置、跳题、续答、标记、逐题筛选和交卷回看通过')
