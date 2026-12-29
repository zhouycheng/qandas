const assert = require('node:assert/strict')
const { WrongBookViewModel } = require('../miniprogram/viewmodels/wrong-book-viewmodel.js')
const { PracticeViewModel } = require('../miniprogram/viewmodels/practice-viewmodel.js')
const { matchesCollection } = require('../miniprogram/repositories/local-learning.js')
const { summarizeWrongBook } = require('../miniprogram/utils/wrong-book.js')

const bank = (subjectId, questionBankId, count) => ({
  subjectId, subjectName: subjectId === 'a' ? '高等数学' : '英语', questionBankId, questionBankName: '题库' + questionBankId, count
})
const first = { ...bank('a', 'a1', 4), availableCount: 3, lastCorrectCount: 1 }, second = bank('a', 'a2', 1), english = bank('b', 'b1', 1)
const summary = {
  total: 6, repeatCount: 1, recentCount: 0, rightCount: 3, wrongCount: 7, facets: [first, second, english],
  subjectiveCount: 1, subjectiveFacets: [bank('c', 'c1', 1)]
}
const rows = [first, first, english, first, first, second].map((facet, i) => ({
  ...facet, questionId: 'q' + i, type: 'SINGLE_CHOICE', lastOutcome: 'WRONG', wrongCount: i ? 1 : 2,
  stem: '第' + (i + 1) + '题', available: i !== 4
}))
Object.assign(rows[0], { type: 'FILL_BLANK', contentFormat: 'MARKDOWN', stem: '**填写** {{1}}。' })
Object.assign(rows[1], { lastOutcome: 'CORRECT', stem: '求 $x^2$ 的导数。' })
Object.assign(rows[2], { contentFormat: 'MARKDOWN', stem: '![题图](asset:test) Choose an answer.' })
rows.push({ ...english, questionId: 'essay', type: 'SHORT_ANSWER', stem: '简述原因。', lastOutcome: 'SELF_RATED', selfAssessment: 'WRONG' })
const calls = []
const repository = {
  getRemoteResourceState() { return {} },
  getRemoteCollectionSummary() { return summary },
  getRemoteCollection(_, options) {
    const list = rows.filter(row => matchesCollection(row, options))
    return { status: 'ready', data: { total: list.length, items: list.slice((options.page - 1) * 5, options.page * 5) } }
  },
  async refreshRemote() {},
  async previewRemotePracticeScope(_, scope) {
    calls.push(scope)
    return { selectedCount: scope.questionIds ? scope.questionIds.length : 4, selectionKey: 'selection' }
  }
}
async function main() {
  assert.deepEqual(summarizeWrongBook({
    essay: { subjective: true, wrongCount: 1 }, incorrect: { wrongCount: 1 }, corrected: { wrongCount: 1, mastered: true }
  }), { total: 2, pending: 1, mastered: 1 })
  const vm = new WrongBookViewModel({ repository })
  const directory = vm.load({ tab: 'wrong' }).data
  assert.equal(directory.directory, true)
  assert.deepEqual(directory.subjects.map(s => s.id), ['a', 'b'])
  assert.equal(directory.subjects[0].count, 5)
  assert.equal(directory.subjects[0].progress, 1)
  assert.equal(directory.subjects[0].availableCount, 4)
  assert.equal(directory.items.length, 0)
  assert.equal(vm.loadMore(), null)
  assert.equal(vm.createPracticeCommand().command.type, 'toast')
  assert.equal(calls.length, 0, '不能混合多个科目开练')
  const batch = await vm.createPracticeCommand({ subjectId: 'a' })
  assert.deepEqual(calls[0].questionBankIds, ['a1', 'a2'], '整科练习覆盖未加载的题库')
  assert.equal(calls[0].count, 1000)
  assert.equal(calls[0].questionIds, undefined)
  const route = Object.fromEntries(batch.command.url.split('?')[1].split('&').map(pair => pair.split('=')))
  assert.equal(route.bankIds, 'a1%2Ca2')
  const practice = new PracticeViewModel({ repository: { getAuth: () => ({ loggedIn: true }) } })
  practice.loadOnline = options => options
  assert.equal(practice.load(route).bankIds, 'a1,a2', '微信保留的 ID 分隔符在答题入口解码')
  assert.equal(practice.load({ ids: 'q0%2Cq5' }).ids, 'q0,q5')
  assert.equal(practice.load({ bankIds: 'a1,a2' }).bankIds, 'a1,a2')
  assert.equal(calls[0].collectionChip, 'all')
  assert.match(batch.command.url, /selectionKey=selection/)
  const view = vm.load({ subjectId: 'a' }).data
  assert.equal(view.items[0].stem, '填写 ____。')
  assert.equal(view.items[1].math, true)
  assert.equal(view.items[1].statusText, '上次答对')
  assert.equal(view.subject.footerText, '开始重练（4 题）')
  assert.equal(vm.createPracticeCommand({ id: 'q4' }).command.type, 'toast')
  assert.equal(vm.createPracticeCommand({ id: 'essay' }).command.type, 'toast')
  assert.equal(vm.createPracticeCommand({ subjectId: 'b' }).command.type, 'toast')
  const single = await vm.createPracticeCommand({ id: 'q1' })
  assert.match(single.command.url, /[?&]ids=q1(?:&|$)/)
  assert.match(single.command.url, /selectionKey=selection/)
  assert.deepEqual(calls[1].questionIds, ['q1'])
  assert.equal(calls[1].count, 1)
  await vm.createPracticeCommand()
  assert.deepEqual(calls[2].questionBankIds, ['a1', 'a2'])
  assert.equal(calls[2].questionIds, undefined)
  const englishView = vm.load({ subjectId: 'b' }).data
  assert.equal(englishView.items[0].withImage, true)
  assert(!englishView.items[0].stem.includes('asset:'))
  assert.equal(englishView.items.length, 1)
  assert.equal(englishView.subject.footerText, '开始重练（1 题）')
  const capped = new WrongBookViewModel({ repository: { ...repository,
    getPreferences: () => ({ practicePresets: [{ id: 'daily', name: '日常', mode: 'practice', count: 10, duration: 0 }] }),
    getRemoteCollectionSummary: () => ({ total: 22, facets: [bank('a', 'a1', 22)] }) } })
  assert.equal(capped.load().data.subject.footerText, '开始重练（10 题）')
  const large = new WrongBookViewModel({ repository: { ...repository,
    getRemoteCollectionSummary: () => ({ total: 1001, facets: [bank('a', 'a1', 1001)] }),
    previewRemotePracticeScope: async (_, scope) => ({ availableCount: 1001, selectedCount: scope.count })
  } })
  assert.equal(large.load().data.subject.footerText, '开始重练（1000 题）')
  const largeRoute = (await large.createPracticeCommand()).command.url
  assert.match(largeRoute, /count=1000/)
  assert.doesNotMatch(largeRoute, /countAll/, '超过单次上限时标明本次题量')

  let release
  const delayed = new WrongBookViewModel({ repository: { ...repository,
    getRemoteCollection: (_, options) => ({ status: 'ready', data: { total: 11, items: rows.slice(0, 5).filter(row => row.subjectId === options.subjectId) } }),
    refreshRemote: () => new Promise(resolve => { release = resolve }) } })
  delayed.load({ subjectId: 'a' })
  const stale = delayed.loadMore()
  delayed.load({ subjectId: 'b' })
  release()
  assert.equal(await stale, null)
  assert.equal(delayed.buildViewData().loadingMore, false)
  assert.equal(delayed.buildViewData().items.length, 1)
  console.log('错题本分科、跨题库重练、客观题保留、题干预览和迟到分页响应通过')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
