const assert = require('node:assert/strict')
const { WrongBookViewModel } = require('../miniprogram/viewmodels/wrong-book-viewmodel.js')
const { SubjectListViewModel } = require('../miniprogram/viewmodels/subject-list-viewmodel.js')
const remote = require('../miniprogram/repositories/remote-data-repository.js')
const api = require('../miniprogram/repositories/api-transport.js')
const auth = require('../miniprogram/repositories/auth-repository.js')
const values = new Map()
const storage = { get: key => values.get(key), set: (key, value) => values.set(key, value), remove: key => values.delete(key) }
const login = token => auth.saveAuth(storage, { userId: token, provider: 'email', token })
const facet = { subjectId: 'a', questionBankId: 'public', subjectName: '课程', questionBankName: '公开', count: 6, availableCount: 6, availableRepeatCount: 6, availableRecentCount: 0 }
const old = { ...facet, questionBankId: 'old', count: 1, availableCount: 1, availableRepeatCount: 0, availableRecentCount: 1 }
const items = Array.from({ length: 5 }, (_, i) => ({ ...facet, questionId: String(i), available: true, wrongCount: 2, type: 'TRUE_FALSE' }))
let attempts = 0, deletes = 0, fail = false, cleared = false, modal, synced = false
const toasts = []
api.request = async (method, path, data, options) => {
  if (method === 'DELETE') {
    assert.equal(path, '/me/subjects/a/wrong-questions')
    assert.ok(options.idempotencyKey)
    assert.equal(options.token, 'u1')
    deletes++
    if (fail) return { ok: false, statusCode: 503, reason: '稍后重试' }
    cleared = true
    return { ok: true, data: { cleared: true } }
  }
  if (path === '/practice/scope-preview') {
    if (++attempts === 1) {
      assert.deepEqual(data.questionBankIds, ['public', 'old'])
      old.availableCount = 0
      old.availableRecentCount = 0
      return { ok: false, statusCode: 404, reason: '资源不存在或不可访问' }
    }
    assert.equal(data.questionBankId, 'public')
    assert.equal(data.questionBankIds, undefined)
    return { ok: true, data: { availableCount: 6, selectedCount: 6 } }
  }
  if (path === '/me/learning-overview') return { ok: true, data: {
    wrongCount: 7, wrongBookCount: cleared ? 0 : 7, favoriteCount: 1,
    includedSessionIds: ['essay'], includedItemIds: synced ? ['i0'] : [], collectionQuestionFacts: synced ? [
      { questionId: '0', judgment: 'WRONG', lastPracticedAt: '2026-11-01T00:00:00Z', wrongCount: cleared ? 0 : 2, rightCount: 0 }
    ] : []
  } }
  if (path === '/me/question-collections/summary') return { ok: true, data: cleared ? { total: 0, facets: [] } :
    { total: 7, facets: [facet, { ...old }], subjectiveCount: 1, subjectiveFacets: [old] } }
  assert.equal(path, '/me/wrong-questions')
  return { ok: true, data: cleared ? { total: 0, items: [] } : { total: 7, items } }
}
async function main() {
  let definition
  global.Page = value => { definition = value }
  require('../miniprogram/page/wrong-book/index.js')
  global.wx = { showModal: options => { modal = options }, pageScrollTo() {}, showToast: options => toasts.push(options.title) }
  remote.enable(true)
  login('u1')
  const vm = new WrongBookViewModel({ storage })
  vm.load()
  await remote.refreshOverview(storage)
  await vm.refreshRemote()
  assert.deepEqual(vm.buildViewData().subject.bankIds, ['public', 'old'])
  assert.equal((await vm.createPracticeCommand()).command.type, 'navigate')
  assert.equal(attempts, 2, '题库下架后刷新范围并仅重试一次')
  assert.deepEqual(vm.buildViewData().subject.bankIds, ['public'])
  const page = { ...definition, viewModel: vm, data: (await vm.refreshRemote()).data, setData(patch) { Object.assign(this.data, patch) } }
  assert.equal(vm.prepareCollectionChange(null, { ...page.data.subject, id: 'other' }), null, '不能清空与页面不符的科目')
  page.handleClearBook()
  facet.count++
  await modal.success({ confirm: true })
  assert.equal(deletes, 0, '确认时题数发生变化，应重新确认')
  assert.match(toasts.pop(), /重新确认/)
  facet.count--
  page.handleClearBook()
  assert.match(modal.content, /课程.*7 道错题.*其他科目/)
  assert.doesNotMatch(modal.content, /主观/)
  await modal.success({ confirm: false })
  assert.equal(deletes, 0)
  page.handleClearBook()
  login('u2')
  await modal.success({ confirm: true })
  assert.equal(deletes, 0, '确认前切换账号不发送请求')
  login('u1')
  storage.set('qandaPracticeRecords:u1', { essay: {} })
  for (const [field, command] of [['localResult', { value: 'WRONG' }], ['result', { body: { assessment: 'WRONG' } }],
    ['result', { body: { assessment: 'CORRECT' }, nextValue: 'WRONG' }]]) {
    storage.set('qandaOnline:u1:essay', { id: 'essay', cloudConfirmed: true, assessmentCommands: { short: command },
      items: [{ itemId: 'short', question: { id: 'essay1', type: 'SHORT_ANSWER' } }],
      [field]: { items: [{ itemId: 'short', outcome: 'SELF_RATED', selfAssessment: 'WRONG' }] } })
    assert.equal(require('../miniprogram/repositories/local-learning.js').hasPendingReview(storage, {}, 'a'), false, '主观自评不妨碍清空错题')
  }
  storage.set('qandaPracticeRecords:u1', { session: {} })
  storage.set('qandaOnline:u1:session', {
    id: 'session', questionBankId: 'public', route: { subjectId: 'a' },
    items: [{ itemId: 'i0', question: { id: '0', type: 'TRUE_FALSE', stem: '旧题干' } }],
    immediateFacts: [{ itemId: 'i0', outcome: 'WRONG', confirmedAt: '2026-11-01T00:00:00Z' }]
  })
  assert.equal(require('../miniprogram/repositories/local-learning.js').hasPendingReview(storage, {}, 'b'), false, '其他科目独立同步')
  page.data = vm.buildViewData()
  page.handleClearBook()
  await modal.success({ confirm: true })
  assert.match(toasts.pop(), /同步/)
  assert.equal(deletes, 0, '尚未同步的即时错题不能被静默忽略')
  synced = true
  page.data = (await vm.refreshRemote({ force: true })).data
  assert.ok(vm.buildViewData().items.every(item => item.stem !== '旧题干'), '已同步快照不能覆盖当前题干')
  fail = true
  page.handleClearBook()
  await modal.success({ confirm: true })
  assert.equal(page.data.items.length, 5)
  assert.equal(page.data.subject.id, 'a')
  assert.equal(toasts.pop(), '稍后重试')
  fail = false
  page.handleClearBook()
  const pending = modal.success({ confirm: true })
  const original = modal
  page.handleClearBook()
  assert.equal(original, modal)
  await pending
  assert.equal(deletes, 2, '一次失败和一次成功')
  assert.equal(page.data.items.length, 0)
  assert.equal(page.data.subject, null)
  assert.equal(page.data.totalCount, 0)
  assert.equal((await vm.reload()).data.items.length, 0, '不重用清空前的缓存')
  assert.equal(remote.getOverview(storage).wrongCount, 7)
  assert.equal(remote.getOverview(storage).wrongBookCount, 0)
  const entries = new SubjectListViewModel({ storage }).load().data.entries
  assert.equal(entries.find(entry => entry.key === 'wrong').badge, '', '清空后首页错题入口不再显示数量')
  assert.equal(entries.find(entry => entry.key === 'favorite').badge, '共 1 题')
  assert.equal(vm.prepareCollectionChange(), null)
  console.log('错题本下架重试、跨题库练习、清空确认、账号隔离、失败保留与首页计数通过')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
