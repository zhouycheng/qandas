const assert = require('node:assert/strict')
const fs = require('node:fs')
const { PracticeSession } = require('../miniprogram/models/practice-session.js')
const { PracticeViewModel } = require('../miniprogram/viewmodels/practice-viewmodel.js')
const { mapQuestion } = require('../miniprogram/repositories/online-practice.js')
const { gradeBlanks } = require('../miniprogram/utils/fill-blank.js')
const { serializeSession, normalizeSession } = require('../miniprogram/models/practice-session-state.js')
const { contentBlocks } = require('../miniprogram/utils/rich-content.js')
const { swipeDirection } = require('../miniprogram/utils/question-swipe.js')
const { normalizePreferences, buildPreferenceView } = require('../miniprogram/utils/preferences.js')
assert.equal(normalizePreferences({ showSelfAssessment: false }).showSelfAssessment, undefined)
assert.equal(buildPreferenceView({ showSelfAssessment: false }).switches.some(item => item.key === 'showSelfAssessment'), false)

function question(type, id) {
  return mapQuestion({ itemId: id, question: { id, type, stem: type === 'FILL_BLANK' ? '{{1}} / {{2}}' : '题干', blankCount: 2, contentFormat: 'MARKDOWN', options: [{ key: 'A', content: '甲' }, { key: 'B', content: '乙' }, { key: 'C', content: '丙' }] } }, {
    correctAnswer: type === 'MULTIPLE_CHOICE' ? ['A', 'B'] : ['A'], correctValue: true, referenceAnswer: 'reference-secret', scoringPoints: ['point-secret'], explanation: 'explanation-secret', blanks: [{ answers: ['A'] }, { answers: ['B'] }], blankMatch: { ignoreCase: false, trimWhitespace: true }
  })
}
function session(types, options) {
  const model = new PracticeSession({ quiz: { bankId: 'bank', questions: types.map((type, index) => question(type, `q${index}`)) }, mode: 'practice', ...options })
  model.reset()
  return model
}

const judge = { id: 'judge', type: 'TRUE_FALSE', stem: '判断题', correctValue: false }
const judgeOptions = [{ key: 'true', label: 'A', text: '正确' }, { key: 'false', label: 'B', text: '错误' }]
assert.deepEqual(mapQuestion({ itemId: 'judge-item', question: judge }).options, judgeOptions)
assert.deepEqual(require('../miniprogram/repositories/remote-data-repository.js').mapQuestion(judge).options, judgeOptions)
const judgeSession = new PracticeSession({ quiz: { bankId: 'bank', questions: [mapQuestion({ itemId: 'judge-item', question: judge })] }, mode: 'practice' })
judgeSession.reset(); judgeSession.selectOption(1)
assert.equal(judgeSession.getViewData().isCurrentAnswerCorrect, true, 'B 仍按 false 判题')
assert.equal(judgeSession.getViewData().currentCorrectAnswerText, 'B', '判断题摘要沿用选项标号')
assert.equal(judgeSession.getViewData().currentSelectedAnswerText, 'B')
judgeSession.reset(); judgeSession.selectOption(0)
assert.equal(judgeSession.getViewData().currentCorrectAnswerText, 'B')
assert.equal(judgeSession.getViewData().currentSelectedAnswerText, 'A')

for (const fixture of require('../../../packages/content-format/fixtures/blank-grading.json')) {
  assert.equal(gradeBlanks({ blanks: [{ answers: fixture.answers }], blankMatch: fixture }, [fixture.value]), fixture.correct, fixture.name)
}
for (const fixture of require('../../../packages/content-format/fixtures/scoring.json')) {
  const model = session(Array(fixture.objective).fill('SINGLE_CHOICE').concat(Array(fixture.subjective).fill('SHORT_ANSWER')), { feedback: 'AFTER_FINISH' })
  for (let i = 0; i < fixture.correct + fixture.wrong; i++) { model.jumpToQuestion(i); model.selectOption(i < fixture.correct ? 0 : 1) }
  for (let i = fixture.objective; i < model.state.total; i++) { model.jumpToQuestion(i); model.setAnswerText('理解') }
  model.jumpToQuestion(0)
  const result = model.forceSubmit()
  assert.equal(result.data.score, fixture.score)
  assert.equal(result.data.objectiveAccuracyText, fixture.accuracy === null ? '—' : `${Math.round(fixture.accuracy * 1000) / 10}%`)
  assert.equal(result.data.wrongQuestionIds.length, fixture.wrong)
  assert.equal(result.data.resultFilterCounts.unscored, fixture.subjective)
  assert.equal(model.forceSubmit().data.isCompleted, true, '重复交卷保持完成状态')
}

for (const feedback of ['IMMEDIATE', 'AFTER_FINISH']) for (const autoNextWhenCorrect of [false, true]) {
  const model = session(['MULTIPLE_CHOICE', 'FILL_BLANK', 'SHORT_ANSWER'], { feedback, preferences: { autoNextWhenCorrect } })
  model.selectOption(1); model.selectOption(0)
  assert.equal(model.state.answers[0].confirmed, false)
  assert.equal(model.state.shouldRevealAnswer, false)
  assert.equal(model.getViewData().currentCorrectAnswerText, '', '待确认时不展示正确选项')
  assert.equal(model.state.primaryActionText, feedback === 'IMMEDIATE' ? '确认答案' : '下一题')
  assert.equal(model.getOverviewItems(model.state.answers, 0)[0].isDraft, true)
  const next = model.goNext()
  assert.equal(!!next.autoAdvance, feedback === 'IMMEDIATE' && autoNextWhenCorrect)
  if (feedback === 'IMMEDIATE') {
    assert.equal(model.state.currentIndex, 0)
    assert.equal(model.getViewData().currentCorrectAnswerText, 'A、B')
    assert.equal(model.getViewData().currentSelectedAnswerText, 'A、B')
    assert.equal(model.selectOption(2), null, '即时确认后锁定')
    model.goNext()
  }
  model.setBlank(0, 'A'); model.setBlank(1, 'B')
  assert.deepEqual(Object.keys(model.updateTimer(10).data).sort(), ['timerSeconds', 'timerText'])
  assert.equal(model.getViewData().blankInputs[0].value, 'A', '计时刷新保持当前输入')
  const blank = model.goNext()
  assert.equal(!!blank.autoAdvance, feedback === 'IMMEDIATE' && autoNextWhenCorrect)
  if (feedback === 'IMMEDIATE') model.goNext()
  model.setAnswerText('理解初稿')
  assert.equal(model.state.shouldRevealAnswer, false)
  assert(!JSON.stringify(model.getViewData()).includes('reference-secret'))
  model.setAnswerText('理解定稿')
  assert.equal(model.state.answers[2].text, '理解定稿')
  model.goPrev(); model.jumpToQuestion(0)
  const restored = session(['MULTIPLE_CHOICE', 'FILL_BLANK', 'SHORT_ANSWER'], { feedback })
  restored.restore(normalizeSession(serializeSession(model.getPersistedState())))
  const finished = restored.forceSubmit().data
  assert.equal(finished.score, 100)
  assert.equal(finished.resultItems[2].correctText, 'reference-secret')
  restored.jumpToQuestion(2); restored.assessShortAnswer('WRONG'); restored.finish()
  assert.equal(restored.state.score, 100)
  assert.deepEqual(restored.state.wrongQuestionIds, [])
  assert.equal(restored.state.resultFilterCounts.review, 1)
}
const skippedRating = session(['SHORT_ANSWER'], { preferences: { showSelfAssessment: false } })
skippedRating.setAnswerText('我的理解')
const skipped = skippedRating.forceSubmit().data
assert.equal(skipped.resultItems[0].selfAssessment, '')
assert.equal(skipped.resultFilterCounts.review, 0)
assert.deepEqual(skipped.wrongQuestionIds, [])
assert.equal(skipped.preferences.showSelfAssessment, undefined)

const partial = session(['FILL_BLANK', 'FILL_BLANK'], { feedback: 'AFTER_FINISH' })
partial.reset(); partial.setBlank(0, 'A')
partial.updateTimer(10)
assert.equal(partial.getViewData().blankInputs[0].value, 'A', '首题重置后的填空输入参与草稿投影')
partial.setBlank(0, 'A'); partial.goNext(); partial.setBlank(0, ' ')
assert.equal(partial.submit().data.pendingConfirmationCount, 1)
const partialResult = partial.autoSubmit().data
assert.equal(partialResult.wrongCount, 1)
assert.equal(partialResult.unansweredCount, 1)
const wrong = session(['MULTIPLE_CHOICE', 'SINGLE_CHOICE'], { preferences: { autoNextWhenCorrect: true } })
wrong.selectOption(0)
assert.equal(wrong.goNext().autoAdvance, undefined, '漏选停留')
wrong.goNext(); assert.equal(wrong.selectOption(0).autoAdvance, undefined, '末题不自动前进')
const view = session(['SHORT_ANSWER'], { mode: 'view', preferences: { autoOpenAnalysis: false } })
assert.equal(view.getViewData().shouldRevealAnswer, true)
assert.equal(view.getViewData().currentCorrectAnswerText, 'reference-secret')
assert.equal(view.forceSubmit().command.type, 'returnBankDetail')
const timed = session(['SINGLE_CHOICE'], { mode: 'practice', feedback: 'AFTER_FINISH', timeLimitSeconds: 17 })
assert.equal(timed.state.isTimed, true); assert.equal(timed.state.timerSeconds, 17)
assert.equal(session(['SINGLE_CHOICE'], { mode: 'test', feedback: 'IMMEDIATE', isTimed: false }).state.isTimed, false)

const vm = new PracticeViewModel({ storage: { get: () => null, set: () => { throw new Error('存储已满') } } })
vm.session = session(['MULTIPLE_CHOICE', 'SHORT_ANSWER'])
vm.persistSession = () => { throw new Error('存储已满') }
vm.session.selectOption(0)
assert.match(vm.goNext().command.title, /存储/)
assert.equal(vm.session.state.currentIndex, 0)
assert.equal(vm.forceSubmit().data.isCompleted, false)
assert.deepEqual(vm.session.state.answers[0].selectedKeys, ['A'])

const wrongBook = require('../miniprogram/utils/wrong-book.js')
const repository = require('../miniprogram/repositories/practice-repository.js')
const { WrongBookViewModel } = require('../miniprogram/viewmodels/wrong-book-viewmodel.js')
const stored = {}
const storage = { get: key => stored[key], set: (key, value) => { stored[key] = value }, keys: () => Object.keys(stored) }

console.log("answer confirmation and drafts passed")

const mixedBlocks = contentBlocks('1. $x^2$\n2. ![示意图](asset:fig-1) {{1}}', 'MARKDOWN', '', [{ value: '混合 A1' }], true).blocks
assert.deepEqual(mixedBlocks.map(block => block.marker), ['1.', '2.'])
assert.equal(mixedBlocks[0].parts[0].tex, 'x^2')
assert.equal(mixedBlocks[1].parts[0].assetId, 'fig-1')
assert.equal(mixedBlocks[1].parts.find(part => part.blankIndex === 0).value, '混合 A1')
for (const format of ['PLAIN_TEXT', 'MARKDOWN']) {
  const sentence = contentBlocks('选词填空\nI have lived on campus {{1}} September, and I have worked at the library {{2}} two weeks.', format, '', [{ value: 'since' }, { value: 'for' }], true).blocks[0]
  assert.deepEqual(sentence.parts.map(part => part.break ? '\n' : part.text ?? part.value),
    ['选词填空', '\n', 'I have lived on campus ', 'since', ' September, and I have worked at the library ', 'for', ' two weeks.'],
    '填空与相邻文字在同一行内自然排版，保留题干的换行和空格')
}
const pythonStem = '填中文术语或对应的 Python 类型名。 `True` 和 `False` 所属的类型是 {{1}}。 Python 内置的可变有序序列，常用方括号书写，称为 {{2}}。'
const blankBlock = (stem, inputs = []) => contentBlocks(stem, 'MARKDOWN', '', inputs, true).blocks[0]
const prompts = blankBlock(pythonStem, [{ value: '布尔类型' }, { value: '列表' }])
assert.equal(prompts.prompts, true)
assert.equal(prompts.parts.filter(part => part.prompt).length, 2, '说明和两个独立设问各占一段')
assert.deepEqual(prompts.parts.filter(part => part.blankIndex !== undefined).map(part =>
  [part.blankIndex, part.prefix.trim(), part.value, part.suffix]),
  [[0, '所属的类型是', '布尔类型', '。'], [1, '称为', '列表', '。']], '短提示与句末标点跟随空位')
assert.deepEqual(prompts.parts.map(part => ({ ...part, value: '' })), blankBlock(pythonStem).parts.map(part => ({ ...part, value: '' })),
  '输入前后空位节点及顺序保持稳定')
const inSentence = blankBlock('填入（{{1}}）和（{{2}}）。')
assert(!inSentence.prompts)
assert.deepEqual(inSentence.parts.filter(part => part.prefix).map(part => [part.prefix, part.suffix]), [['（', '）'], ['（', '）。']])
assert.equal(blankBlock('第一空 {{1}}。\n第二空 {{2}}。').parts.filter(part => part.break).length, 1, '保留已有换行')
const brokenFormula = contentBlocks('第一行 $x^2$\n第二行', 'MARKDOWN', '', null, true).blocks[0]
assert.equal(brokenFormula.parts.some(part => part.break), true)
const plainBrokenFormula = contentBlocks('第一行\nx^2 第二行', 'PLAIN_TEXT', '', null, true).blocks[0]
assert.equal(plainBrokenFormula.parts.some(part => part.break), true)
const cell = contentBlocks('|空位|\n|---|\n|$a_i$ {{1}}|', 'MARKDOWN', '', [], true).blocks[0].rows[1].cells[0]
assert.equal(cell.parts[0].tex, 'a_i')
assert.equal(cell.parts.find(part => part.blankIndex === 0).value, '')

const mixedSession = session(['TRUE_FALSE', 'SINGLE_CHOICE', 'FILL_BLANK', 'MULTIPLE_CHOICE', 'SHORT_ANSWER', 'SINGLE_CHOICE', 'SINGLE_CHOICE'])
mixedSession.state.questions[5].material = { id: 'passage' }
const groups = require('../miniprogram/templates/answer-card.wxs').groups
for (const data of [mixedSession.openQuestionOverview().data, mixedSession.forceSubmit().data]) {
  assert.deepEqual(groups(data.overviewItems), [{ label: '', items: data.overviewItems }])
  assert.deepEqual(data.overviewItems.map(item => item.group), ['判断题', '单选题', '填空题', '多选题', '简答题', '阅读题', '单选题'])
}
assert.deepEqual(groups([]), [])
const contiguous = session(['TRUE_FALSE', 'TRUE_FALSE', 'SINGLE_CHOICE', 'FILL_BLANK'])
assert.deepEqual(groups(contiguous.openQuestionOverview().data.overviewItems).map(g => [g.label, g.items.map(i => i.number)]),
  [['判断题', [1, 2]], ['单选题', [3]], ['填空题', [4]]])
assert.deepEqual(groups([{ group: '新题型', number: 1 }])[0].items.map(i => i.number), [1])
assert.deepEqual(groups([{ number: 1 }]), [{ label: '', items: [{ number: 1 }] }])

const sheet = '../miniprogram/components/question-overview-sheet/index'
const markup = fs.readFileSync(require.resolve(sheet + '.wxml'), 'utf8')
const styles = fs.readFileSync(require.resolve(sheet + '.wxss'), 'utf8')
assert.match(markup, /<view class="mask"[^>]*catchtap="handleCloseTap"[^>]*catchtouchmove="noop"/)
assert.doesNotMatch(markup, /<(?:view|scroll-view) class="(?:portal-theme overview|panel|grid-scroll)"[^>]*catchtouchmove/, '题号滚动手势不能被拦截')
assert.match(markup, /<button[^>]*aria-label="关闭答题卡"[^>]*bindtap="handleCloseTap"/)
assert.equal(markup.match(/<button\b/g).length, 1, '答题卡只保留右上角关闭按钮')
assert.match(markup, /<scroll-view class="grid-scroll"[^>]*scroll-y[^>]*>[\s\S]*bindtap="handleItemTap"[\s\S]*<\/scroll-view>/)
assert.match(styles, /\.panel\s*\{[^}]*grid-template-rows:[^;]*minmax\(0,\s*1fr\)/, '给题号区分配标题和图例以外的剩余高度')
assert.match(styles, /\.grid-scroll\s*\{[^}]*\bheight:\s*100%/, '原生滚动区需要明确高度')

let methods
const previousComponent = global.Component
try {
  global.Component = definition => { methods = definition.methods }
  require('../miniprogram/components/question-overview-sheet/index.js')
} finally {
  if (previousComponent === undefined) delete global.Component
  else global.Component = previousComponent
}
const overview = session(['MULTIPLE_CHOICE', 'SINGLE_CHOICE'])
const card = {
  ...methods,
  triggerEvent(name, detail) {
    if (name === 'close') return overview.closeQuestionOverview()
    assert.equal(name, 'jump')
    return overview.jumpToQuestion(detail.index)
  }
}
overview.selectOption(0)
overview.openQuestionOverview()
card.handleCloseTap()
assert.equal(overview.state.showQuestionOverview, false)
assert.equal(overview.state.currentIndex, 0)
assert.equal(overview.state.showSubmitModal, false)
overview.openQuestionOverview()
card.handleItemTap({ currentTarget: { dataset: { index: '1' } } })
assert.equal(overview.state.showQuestionOverview, false)
assert.equal(overview.state.currentIndex, 1)
assert.equal(overview.state.showSubmitModal, false)
assert.deepEqual(overview.state.answers[0].selectedKeys, ['A'])
assert.equal(overview.state.answers[0].confirmed, false)
assert.equal(overview.goNext().data.showSubmitModal, true, '从末题主按钮进入交卷确认')
