const { readMarker } = require('./markdown-document.js')
const { gradeBlanks } = require('../utils/fill-blank.js')
function mapQuestion(item, grading) {
  const q = item.question
  const g = grading || q
  const boolean = q.type === 'TRUE_FALSE'
  return {
    id: q.id, itemId: item.itemId, revisionId: q.revisionId, type: q.type,
    typeText: { CONCEPT: '概述题', CODE_ANALYSIS: '代码分析', CODE_WRITING: '代码编写' }[q.presentation] || { SINGLE_CHOICE: '单选题', MULTIPLE_CHOICE: '多选题', TRUE_FALSE: '判断题', FILL_BLANK: '填空题', SHORT_ANSWER: '简答题', MARKDOWN: 'Markdown 文档' }[q.type],
    isDocument: q.type === 'MARKDOWN', contentFormat: q.contentFormat || 'PLAIN_TEXT', presentation: q.presentation || 'STANDARD', codeLanguage: q.codeLanguage || 'text', stem: q.stem, isMultiple: q.type === 'MULTIPLE_CHOICE', isShortAnswer: q.type === 'SHORT_ANSWER',
    isFillBlank: q.type === 'FILL_BLANK', blankCount: q.blankCount || 0, blanks: g.blanks || Array.from({ length: q.blankCount || 0 }, () => ({ answers: [] })), blankMatch: g.blankMatch || {},
    scoringPoints: g.scoringPoints || [], material: q.material || null, imagePaths: q.imagePaths || [],
    options: boolean ? [{ key: 'true', label: 'A', text: '正确' }, { key: 'false', label: 'B', text: '错误' }] : (q.options || []).map(o => ({ key: o.key, label: o.key, text: o.content })),
    answerKeys: boolean ? (typeof g.correctValue === 'boolean' ? [String(g.correctValue)] : []) : (g.correctAnswer || []),
    referenceAnswer: g.referenceAnswer || '', explanation: g.explanation || '', assetIds: q.assetIds || []
  }
}
// position 是本场发卷时的全卷下标。旧版无 position 的快照沿用原数组顺序。
function orderedItems(items) {
  if (!items || items.every((item, index) => item.position === index) || items.every(item => item.position == null)) return items
  const ordered = new Array(items.length)
  for (const item of items) {
    const index = item.position
    if (!Number.isInteger(index) || index < 0 || index >= items.length || ordered[index]) {
      throw new Error('练习题序不完整，作答记录已保留，请重新打开')
    }
    ordered[index] = item
  }
  return ordered
}
function sessionItems(snapshot) {
  return orderedItems((snapshot.localResult && snapshot.localResult.items) || (snapshot.result && snapshot.result.items) || snapshot.items)
}
function quiz(snapshot) {
    const grading = new Map()
    for (const item of snapshot.offlineGrading || []) if (!grading.has(item.itemId)) grading.set(item.itemId, item)
    return { subjectId: snapshot.route.subjectId || '', bankId: snapshot.questionBankId, title: snapshot.title || '题库练习', storageKey: '', questions: sessionItems(snapshot).map(item => mapQuestion(item, grading.get(item.itemId))) }
  }
function restored(snapshot) {
    const items = sessionItems(snapshot)
    const local = snapshot.localState
    const index = local && Number.isInteger(local.currentIndex) ? local.currentIndex : snapshot.currentIndex
    const currentIndex = Number.isInteger(index) && index >= 0 && index < items.length ? index : 0
    if (local && (!snapshot.result || snapshot.localResult)) {
      const saved = JSON.parse(JSON.stringify(local))
      saved.currentIndex = currentIndex
      const ids = saved.questionIds || []
      const order = saved.questionOrder || []
      if (order.length && items.some((item, i) => item.question.id !== ids[order[i]])) {
        // 旧缓存可能按返回数组记录草稿。按题目 ID 把游标和答案一起移回原卷位置。
        const positions = new Map(items.map(({ question }, i) => [question.id, i]))
        const answers = new Array(items.length).fill(null)
        ;(saved.answers || []).forEach((answer, i) => {
          if (!answer) return
          const position = positions.get(answer.questionId || ids[order[i]])
          if (position !== undefined) answers[position] = answer
        })
        saved.currentIndex = positions.get(ids[order[currentIndex]]) || 0
        saved.answers = answers
        saved.questionIds = items.map(item => item.question.id)
        saved.questionOrder = items.map((_, i) => i)
      }
      return saved
    }
    const questions = quiz(snapshot).questions
    return { sessionId: snapshot.id, questionIds: questions.map(q => q.id), questionOrder: questions.map((_, i) => i), currentIndex, elapsedTime: snapshot.result ? snapshot.result.durationSeconds : snapshot.durationSeconds,
      markedIds: items.filter(i => i.marked).map(i => i.question.id),
      answers: items.map((item, index) => item.question.type === 'MARKDOWN'
        ? (item.outcome === 'READ' ? readMarker(item.question.id) : null)
        : item.answer ? { questionId: item.question.id, selectedKeys: item.answer.optionKeys || (item.answer.value === null || item.answer.value === undefined ? [] : [String(item.answer.value)]), text: item.answer.text || '', blanks: item.answer.blanks || [], confirmed: item.confirmed, selfAssessment: item.selfAssessment, isCorrect: item.question.type === 'SHORT_ANSWER' ? false : item.outcome ? item.outcome === 'CORRECT' : item.question.type === 'FILL_BLANK' ? gradeBlanks(questions[index], item.answer.blanks) : JSON.stringify((item.answer.optionKeys || (item.answer.value === undefined || item.answer.value === null ? [] : [String(item.answer.value)])).slice().sort()) === JSON.stringify(questions[index].answerKeys.slice().sort()) } : null),
      status: (snapshot.localResult || snapshot.result || snapshot.status === 'SUBMITTED') ? 'SUBMITTED' : 'IN_PROGRESS', config: snapshot.route }
  }
module.exports = { mapQuestion, orderedItems, quiz, restored }
