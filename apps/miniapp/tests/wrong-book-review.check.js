const assert = require('node:assert/strict')
const { WrongBookViewModel } = require('../miniprogram/viewmodels/wrong-book-viewmodel.js')
const { PracticeViewModel } = require('../miniprogram/viewmodels/practice-viewmodel.js')
const { matchesCollection } = require('../miniprogram/repositories/local-learning.js')

const bank = (subjectId, questionBankId, count) => ({
  subjectId, subjectName: subjectId === 'a' ? '高等数学' : '英语', questionBankId, questionBankName: '题库' + questionBankId, count
})
const first = bank('a', 'a1', 4), second = bank('a', 'a2', 1), english = bank('b', 'b1', 1)
const summary = {
  total: 6, repeatCount: 1, recentCount: 0, rightCount: 3, wrongCount: 7, facets: [first, second, english],
  subjectiveCount: 1, subjectiveFacets: [bank('b', 'b1', 1)]
}
const rows = [first, first, english, first, first, second].map((facet, i) => ({
  ...facet, questionId: 'q' + i, type: 'SINGLE_CHOICE', lastOutcome: 'WRONG', wrongCount: i ? 1 : 2,
  stem: '第' + (i + 1) + '题', available: i !== 4
}))
Object.assign(rows[0], { type: 'FILL_BLANK', contentFormat: 'MARKDOWN', stem: '**填写** {{1}}。' })
Object.assign(rows[1], { stem: '求 $x^2$ 的导数。' })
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
  const vm = new WrongBookViewModel({ repository })
  const view = vm.load({ tab: 'wrong' }).data
  assert.equal(view.accuracy, '30%')
  assert.equal(view.subjects[0].count, 5)
  assert.equal(view.items[0].stem, '填写 ____。')
  assert.equal(view.items[1].math, true)
  assert.equal(view.items[2].withImage, true)
  assert(!view.items[2].stem.includes('asset:'))
  assert.equal(vm.createPracticeCommand().command.type, 'pickSubject')
  assert.equal(calls.length, 0, '跨科目先选科目')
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
  assert.equal(vm.createPracticeCommand({ id: 'q4' }).command.type, 'toast')
  await vm.createPracticeCommand({ id: 'q2' })
  assert.deepEqual(calls[1].questionIds, ['q2'])
  assert.equal(calls[1].count, 1)
  vm.togglePicking()
  assert.equal(vm.toggleQuestion('q0').data.pickedCount, 1)
  assert.equal(vm.toggleQuestion('q2').command.type, 'toast')
  assert.equal(vm.toggleQuestion('q4'), null)
  await vm.loadMore()
  assert.equal(vm.toggleQuestion('q5').data.pickedCount, 2)
  const selected = await vm.createPracticeCommand()
  assert.deepEqual(calls[2].questionIds, ['q0', 'q5'])
  assert.deepEqual(calls[2].questionBankIds, ['a1', 'a2'])
  assert.equal(calls[2].count, 2)
  assert.match(selected.command.url, /selectionKey=selection/)
  assert(!selected.command.url.includes('&ids='), '已有预览凭据时无需把题号列表放入路由')
  assert.equal(vm.clearPicks().data.pickedCount, 0)
  vm.togglePicking()
  vm.setSubject('a', 'a1')
  assert.equal(vm.remoteOptions().questionBankId, 'a1')
  assert.equal(vm.setChip('repeat').data.filteredCount, 1)
  await vm.createPracticeCommand()
  assert.equal(calls[3].collectionChip, 'repeat')
  assert.equal(calls[3].questionBankId, 'a1')
  assert.equal(calls[3].questionBankIds, undefined)
  const subjective = vm.setChip('subjective').data
  assert.equal(subjective.sort, 'recent')
  assert.equal(subjective.filteredCount, 1)
  assert.equal(subjective.subjects.length, 1)
  await vm.createPracticeCommand({ id: 'essay' })
  assert.equal(calls[4].collectionChip, 'subjective')
  assert.equal(calls[4].selectionKind, 'WRONG')
  const restored = vm.setChip('all').data
  assert.equal(restored.activeChip, 'repeat')
  assert.equal(restored.bankFilter, 'a1')
  assert.equal(vm.setChip('recent').data.empty.target, 'reset')
  assert.equal(vm.clearFilters().data.filteredCount, 6)

  let release
  const delayed = new WrongBookViewModel({ repository: { ...repository, refreshRemote: () => new Promise(resolve => { release = resolve }) } })
  delayed.load()
  const stale = delayed.loadMore()
  delayed.setChip('repeat')
  release()
  assert.equal(await stale, null)
  assert.equal(delayed.buildViewData().loadingMore, false)
  assert.equal(delayed.buildViewData().items.length, 1)
  console.log('错题本分科重练、跨题库选题、题干预览、筛选记忆及迟到分页响应检查通过')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
