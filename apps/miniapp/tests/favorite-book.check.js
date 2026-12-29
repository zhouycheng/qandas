const assert = require('node:assert/strict')
const { WrongBookViewModel } = require('../miniprogram/viewmodels/wrong-book-viewmodel.js')
const { OnlinePractice } = require('../miniprogram/repositories/online-practice.js')
const remote = require('../miniprogram/repositories/remote-data-repository.js')
const api = require('../miniprogram/repositories/api-transport.js')
const auth = require('../miniprogram/repositories/auth-repository.js')
const values = new Map()
const storage = { get: k => values.get(k), set: (k, v) => values.set(k, v), remove: k => values.delete(k) }
const login = token => auth.saveAuth(storage, { provider: 'email', userId: token, token })
const rows = ['a1', 'a1', 'b1', 'a1', 'a1', 'a2', 'a3'].map((bank, i) => ({
  questionId: String(i), subjectId: bank[0], subjectName: bank[0], questionBankId: bank, questionBankName: bank,
  stem: '题目' + i, type: 'SINGLE_CHOICE', available: true, practiced: i === 0 || i === 5
}))
let definition, modal, fail, reloadFailure, resolvePage
const writes = [], previews = [], notices = []
api.request = async (method, path, input, options) => {
  if (method === 'PUT' && path.startsWith('/me/favorites/')) {
    const questionId = path.split('/').pop()
    rows.push({ questionId, subjectId: questionId[0], questionBankId: questionId[0] + '1', available: true })
    return { ok: true, data: {} }
  }
  if (method === 'DELETE') {
    assert.equal(options.token, 'owner')
    assert.ok(options.idempotencyKey && options.shouldSend())
    writes.push(path)
    if (fail) return { ok: false, statusCode: 503, reason: '写入失败' }
    if (path === '/me/subjects/a/favorites') rows.splice(0, rows.length, ...rows.filter(row => row.subjectId !== 'a'))
    else rows.splice(rows.findIndex(r => path.endsWith('/' + r.questionId)), 1)
    return { ok: true, data: {} }
  }
  if (path === '/practice/scope-preview') {
    assert.equal(input.selectionKind, 'FAVORITE')
    previews.push(input)
    if (previews.length === 1) {
      rows[6].available = false
      return { ok: false, statusCode: 404, reason: '资源不存在或不可访问' }
    }
    return { ok: true, data: { availableCount: 2, selectedCount: 2 } }
  }
  if (path === '/me/learning-overview') return { ok: true, data: { favoriteCount: rows.length, wrongBookCount: 2 } }
  if (reloadFailure) return { ok: false, statusCode: 503, reason: '读取失败' }
  if (path === '/me/question-collections/summary') {
    const facets = [...new Set(rows.map(r => r.questionBankId))].map(id => {
      const list = rows.filter(r => r.questionBankId === id)
      const available = list.filter(r => r.available)
      return { ...list[0], count: list.length, availableCount: available.length,
        practicedCount: list.filter(r => r.practiced).length, availablePracticedCount: available.filter(r => r.practiced).length }
    })
    return { ok: true, data: { total: rows.length, facets, practicedCount: rows.filter(r => r.practiced).length } }
  }
  assert.equal(path, '/me/favorites')
  const list = rows.filter(r => (!input.subjectId || input.subjectId === r.subjectId) &&
    (!input.questionBankId || input.questionBankId === r.questionBankId) &&
    (input.chip === 'all' || (input.chip === 'practiced') === r.practiced))
  const data = { items: list.slice((input.page - 1) * 5, input.page * 5).map(r => ({ ...r })), total: list.length }
  if (input.sort === 'old') await new Promise(resolve => { resolvePage = resolve })
  return { ok: true, data }
}
async function checkRetry() {
  const online = new OnlinePractice(storage)
  online.identity = () => ({ userId: 'owner' })
  const bank = { id: 'a1', contentVersion: 2, questionCount: 10 }
  for (const ids of [['5'], ['0', '5']]) {
    const bankIds = ids.length === 1 ? ['a1'] : ['a1', 'a2']
    const preview = { selectedQuestionIds: ids, selectedCount: ids.length, contentVersion: 1, contentVersions: { a1: 1 } }
    const savedRequest = api.request
    api.request = async (_, path) => ({ ok: true, data: path === '/practice/scope-preview' ? preview : bank })
    try {
      const selection = await remote.previewPracticeScope(storage, { questionBankId: 'a1', questionBankIds: bankIds, questionIds: ids })
      const requests = []
      online.call = async (_, path, body) => {
        if (path === '/question-banks/a1') return { ok: true, data: bank }
        requests.push({ path, ids: body.scope ? body.scope.questionIds : body.questionIds })
        if (path === '/practice/scope-preview') return { ok: true, data: preview }
        if (requests.length === 1) return { ok: false, statusCode: 409, code: 'VERSION_CONFLICT' }
        return { ok: false, statusCode: 404, reason: '资源不存在或不可访问' }
      }
      await assert.rejects(online.createPractice({ bankId: 'a1', bankIds: bankIds.join(','), selectionKind: 'FAVORITE',
        count: ids.length, selectionKey: selection.selectionKey }), /返回重新选择/)
      assert.equal(requests.length, ids.length + 1)
      for (const request of requests) assert.deepEqual(request.ids, ids, '版本变化后不得换成其他题目')
    } finally { api.request = savedRequest }
  }
  let available = true
  const vm = new WrongBookViewModel({ repository: {
    getRemoteCollection: () => ({ data: { items: [{ ...rows[0], available }], total: 1 } }),
    getRemoteResourceState: () => ({}),
    getRemoteCollectionSummary: () => ({ total: 1, facets: [{ ...rows[0], count: 1, availableCount: Number(available) }] }),
    previewRemotePracticeScope: async () => { throw Object.assign(new Error(), { statusCode: 404 }) },
    refreshRemote: async () => { available = false }
  } })
  assert.equal(vm.load({ type: 'favorite' }).data.subject.availableCount, 1)
  const result = await vm.createPracticeCommand()
  assert.equal(result.command.type, 'toast')
  assert.equal(result.data.subject.availableCount, 0)
}

async function main() {
  global.Page = value => { definition = value }
  require('../miniprogram/page/wrong-book/index.js')
  global.wx = { showModal: options => { modal = options }, pageScrollTo() {}, navigateBack() {}, showToast: options => notices.push(options.title) }
  remote.enable(true)
  login('owner')
  await checkRetry()
  const vm = new WrongBookViewModel({ storage })
  vm.load({ type: 'favorite' })
  await remote.refreshOverview(storage)
  const first = (await vm.refreshRemote()).data
  assert.equal(first.directory, true)
  assert.deepEqual(first.subjects.map(s => s.count), [6, 1])
  assert.equal(vm.prepareCollectionChange(), null)
  assert.equal(vm.createPracticeCommand().command.type, 'toast')
  const practice = await vm.createPracticeCommand({ subjectId: 'a' })
  assert.equal(practice.command.type, 'navigate')
  assert.deepEqual(previews.map(p => p.questionBankIds), [['a1', 'a2', 'a3'], ['a1', 'a2']])
  vm.load({ type: 'favorite', subjectId: 'a' })
  const subject = (await vm.refreshRemote()).data.subject
  assert.equal(subject.count, 6)
  assert.equal(subject.progress, 2)
  assert.equal(subject.footerText, '开始练习（5 题）')
  await vm.loadMore()
  assert.equal(vm.createPracticeCommand({ id: '6' }).command.type, 'toast')
  const single = await vm.createPracticeCommand({ id: '5' })
  assert.match(single.command.url, /[?&]ids=5(?:&|$)/)
  assert.deepEqual(previews.at(-1).questionIds, ['5'])
  assert.equal(remote.getFavorites(storage).ids.length, 7)
  const page = { ...definition, viewModel: vm, data: vm.buildViewData(), setData(data) { Object.assign(this.data, data) } }
  reloadFailure = true
  page.handleRemoveTap({ currentTarget: { dataset: { id: '6' } } })
  await modal.success({ confirm: true })
  assert.deepEqual(writes, ['/me/favorites/6'])
  assert.equal(page.data.items.length, 0, '取消成功后即使重读失败也不显示旧收藏')
  reloadFailure = false
  page.data = (await vm.refreshRemote()).data
  assert.equal(page.data.subject.count, 5)
  assert.equal(page.data.subject.progress, 2)
  page.handleClearBook()
  assert.match(modal.content, /「a」.*5 道收藏.*其他科目/)
  await modal.success({ confirm: false })
  page.handleClearBook()
  login('other')
  await modal.success({ confirm: true })
  assert.equal(writes.length, 1)
  login('owner')
  page.data = (await vm.refreshRemote()).data
  fail = true
  page.handleClearBook()
  await modal.success({ confirm: true })
  assert.equal(notices.pop(), '写入失败')
  assert.equal(page.data.items.length, 5)
  fail = false
  const stale = remote.refreshCollection(storage, { kind: 'FAVORITE', sort: 'old', page: 1 })
  await new Promise(resolve => setImmediate(resolve))
  reloadFailure = true
  page.handleClearBook()
  const original = modal
  const change = modal.success({ confirm: true })
  page.handleClearBook()
  assert.equal(modal, original)
  await change
  resolvePage()
  await stale
  assert.equal(writes.length, 3)
  assert.equal(writes.at(-1), '/me/subjects/a/favorites')
  assert.equal(page.data.totalCount, 0)
  assert.equal(page.data.items.length, 0)
  assert.equal(remote.getCollection(storage, { kind: 'FAVORITE', sort: 'old' }).data, null)
  assert.deepEqual(remote.getFavorites(storage).ids, ['2'], '保留其他科目的星标')
  assert.equal(remote.getOverview(storage).favoriteCount, 1)
  assert.equal(remote.getOverview(storage).wrongBookCount, 2)
  reloadFailure = false
  vm.load({ type: 'favorite' })
  const other = (await vm.reload()).data
  assert.equal(other.subject.id, 'b')
  assert.deepEqual(remote.getFavorites(storage).ids, ['2'])
  rows.length = 0
  await vm.reload()
  assert.deepEqual(remote.getFavorites(storage).ids, [], '另一台设备清空后刷新本机星标')
  assert.equal((await vm.refreshRemote()).data.items.length, 0)
  await remote.addQuestionFavorite(storage, 'a-new', 'a')
  await remote.addQuestionFavorite(storage, 'b-new', 'b')
  await remote.clearFavorites(storage, 'owner', 'a')
  assert.deepEqual(remote.getFavorites(storage).ids, ['b-new'], '练习中收藏但未加载到列表的题目也能按科目清空')
  const online = new OnlinePractice(storage)
  online.identity = () => ({ userId: 'owner' })
  online.get = () => ({ status: 'SUBMITTED', version: 1, favoriteQuestionIds: ['0'] })
  online.required = async () => ({ version: 1, favoriteQuestionIds: [] })
  assert.deepEqual((await online.prepare({ sessionId: 'history' })).favoriteQuestionIds, [])
  console.log('收藏本分科练习、下架恢复、单题移除、清空防重、账号隔离和旧响应检查通过')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
