const assert = require('node:assert/strict')
const filters = require('../miniprogram/repositories/catalog-filters.js')
const auth = require('../miniprogram/repositories/auth-repository.js')
const remote = require('../miniprogram/repositories/remote-data-repository.js')
const api = require('../miniprogram/repositories/api-transport.js')
const values = {}
const storage = { get: key => values[key], set: (key, value) => { values[key] = value }, remove: key => delete values[key] }

async function checkVisibility() {
  const { BankDetailViewModel } = require('../miniprogram/viewmodels/bank-detail-viewmodel.js')
  const vm = new BankDetailViewModel({ storage })
  const target = { collegeId: 'cs', majorId: 'media', grade: 4 }
  const common = { id: 'common', name: '大学语文', categories: [] }
  const scoped = { id: 'scoped', name: '计算机网络', categories: [target] }
  const subjects = [scoped, common]
  const banks = subjects.map(s => ({ id: s.id + '-bank', subjectId: s.id, subjectName: s.name,
    name: s.name + '复习', activeQuestionCount: 10, categories: s.categories }))
  const page = items => ({ ok: true, data: { page: 1, pageSize: 20, items, total: items.length } })
  // 模拟旧服务把缺失的条件当成通配，且按 ID 总能读到已发布的科目。
  api.request = async (_, path, query) => {
    if (path === '/subjects') return page(subjects)
    if (path === '/subjects/scoped') return { ok: true, data: scoped }
    if (path === '/question-banks') return page(banks.filter(b => !query.subjectId || query.subjectId === b.subjectId))
    if (path === '/search') return page(subjects.map(s => ({ kind: 'SUBJECT', subjectId: s.id, id: s.id, title: s.name })))
    if (path === '/question-banks/scoped-bank') return { ok: true, data: banks[0] }
    if (path === '/question-banks/history-bank') return { ok: true, data: { ...banks[0], id: 'history-bank', subjectId: 'history' } }
    if (path.endsWith('/chapters')) return { ok: true, data: [] }
    throw new Error('意外读取 ' + path)
  }
  remote.enable(true)
  const clear = { collegeId: '', majorId: '', grade: null }
  const scope = [target, { collegeId: 'second', grade: 3 }]
  assert.equal(filters.matches(scope, { ...target, grade: 3 }), false, '不能拼接不同分类的条件')
  assert.equal(filters.matches(scope, { collegeId: 'second', grade: 3, majorId: 'other' }), true, '后台未限定专业时允许该学院各专业')
  assert.equal(filters.matches([{ grade: 4 }], { grade: 4 }), true, '只限定年级时不要求学院')
  for (const selection of [{}, { grade: 4 }, { collegeId: 'cs' }, { collegeId: 'cs', grade: 4 },
    { collegeId: 'cs', majorId: 'media' }, { ...target, grade: 3 }, { ...target, majorId: 'other' }]) {
    remote.setCatalogFilters(storage, { ...clear, ...selection })
    const data = (await vm.refreshRemote('scoped', { force: true })).data
    assert.equal(data.catalogError, '')
    assert.deepEqual(data.subjects.map(s => s.id), ['common'], JSON.stringify(selection))
    assert.deepEqual(data.rows.map(r => r.bankId), ['common-bank'])
    assert.equal(remote.getSubjectPage(1).data.total, 1)
    assert.deepEqual((await vm.updateSearch('复习')).data.searchResults.map(s => s.subjectId), ['common'])
    assert.deepEqual((await remote.searchQuestions(storage, '复习', 1)).items.map(s => s.subjectId), ['common'])
  }
  remote.setCatalogFilters(storage, target)
  const full = (await vm.refreshRemote('scoped')).data
  assert.deepEqual(full.subjects.map(s => s.id), ['scoped', 'common'])
  assert.equal(full.subjectId, 'scoped')
  assert.equal((await vm.updateSearch('复习')).data.searchResults.length, 2)
  remote.toggleCatalogFilters(storage)
  assert.equal((await remote.searchQuestions(storage, '复习', 1)).total, 1, '先进入首页搜索也遵循新范围')
  assert.equal((await vm.refreshRemote('scoped', { force: true })).data.subjectId, 'common', '重置后旧科目不能通过 ID 回填')
  await remote.loadBank(storage, 'scoped-bank')
  assert.equal(remote.getSubjectDetail('scoped').id, 'scoped', '分享和历史仍可读取公开题库')
  assert.deepEqual(vm.load('scoped').data.subjects.map(s => s.id), ['common'], '直接读取的题库不混入目录')
  assert.equal(vm.switchSubject('scoped'), null)
  await remote.loadBank(storage, 'history-bank')
  const shared = new BankDetailViewModel({ storage })
  const direct = (await shared.openPublicBank('scoped-bank')).data
  assert.deepEqual(direct.subjects.map(s => s.id), ['common', 'scoped'], '分享只补入当前题库的科目')
  assert.deepEqual(shared.projectRemote().subjects, direct.subjects, '刷新时其他历史科目仍不可见')
  assert.equal((await shared.openSubjectConfig('scoped')).data.configSheetVisible, true)
  assert.equal(shared.sheetTarget.bankId, 'scoped-bank')
  remote.toggleCatalogFilters(storage)
  assert.equal((await vm.refreshRemote('scoped')).data.subjectId, 'scoped', '恢复后重新显示限定科目')

  remote.setCatalogFilters(storage, clear)
  const request = api.request
  api.request = async (method, path, query) => {
    if (path !== '/subjects') return request(method, path, query)
    const items = query.page === 1 ? Array.from({ length: 20 }, (_, i) => ({ ...scoped, id: 'hidden' + i })) : [common]
    return { ok: true, data: { items, total: 21, page: query.page, pageSize: 20 } }
  }
  const paged = new BankDetailViewModel({ storage })
  const empty = (await paged.refreshRemote('')).data
  assert.deepEqual(empty.subjects, [])
  assert.equal(empty.subjectsHasMore, true)
  const next = (await paged.loadMoreSubjects()).data
  assert.equal(next.subjectId, 'common')
  assert.deepEqual(next.rows.map(row => row.bankId), ['common-bank'], '后续页首次出现可见科目时自动加载章节')
  assert.equal(next.subjectsHasMore, false)
}

async function main() {
  assert.deepEqual(filters.read(storage), { collegeId: '', majorId: '', grade: null })
  assert.deepEqual(filters.toggleState(storage), { enabled: false, restoring: false })
  assert.equal(filters.toggle(storage), null, '从未筛选时不能切换')
  filters.save(storage, { collegeId: 'college', grade: 2 })
  filters.save(storage, { majorId: 'major' })
  assert.deepEqual(filters.toggleState(storage), { enabled: true, restoring: false })
  assert.deepEqual(filters.toggle(storage), { collegeId: '', majorId: '', grade: null })
  assert.deepEqual(filters.toggleState(storage), { enabled: true, restoring: true })
  assert.deepEqual(filters.toggle(storage), { collegeId: 'college', majorId: 'major', grade: 2 }, '恢复时保留同一学院的专业与年级')
  assert.deepEqual(filters.toggle(storage), { collegeId: '', majorId: '', grade: null }, '可重复重置')
  assert.deepEqual(filters.toggle(storage), { collegeId: 'college', majorId: 'major', grade: 2 }, '可重复恢复')
  const failing = { get: storage.get, set() { throw new Error('存储失败') } }
  assert.throws(() => filters.toggle(failing), /存储失败/)
  assert.deepEqual(filters.read(storage), { collegeId: 'college', majorId: 'major', grade: 2 }, '保存失败保留原筛选')
  filters.save(storage, { collegeId: '', grade: null })
  assert.equal(filters.toggleState(storage).restoring, true, '手动清空后仍可恢复最近条件')
  assert.deepEqual(filters.toggle(storage), { collegeId: 'college', majorId: 'major', grade: 2 })
  const invalidValues = {}
  const invalidStorage = { get: key => invalidValues[key], set: (key, value) => { invalidValues[key] = value } }
  filters.save(invalidStorage, { collegeId: 'deleted' })
  filters.save(invalidStorage, { collegeId: '' }, { clearPrevious: true })
  assert.deepEqual(filters.toggleState(invalidStorage), { enabled: false, restoring: false }, '失效分类不会被反复恢复')
  auth.saveAuth(storage, { provider: 'email', userId: 'a', token: 'a-token' })
  auth.saveAuth(storage, { provider: 'email', userId: 'b', token: 'b-token' })
  assert.equal(filters.read(storage).majorId, 'major', '筛选独立于账号')
  filters.save(storage, { collegeId: 'other' })
  assert.equal(filters.read(storage).majorId, '')
  api.getAll = async path => ({ ok: true, data: path === '/colleges' ? [{ id: 'college', name: '学院' }] : [] })
  const invalid = await filters.options(storage)
  assert.equal(invalid.invalid, true)
  assert.equal(filters.read(storage).collegeId, 'other', '读取选项不覆盖并发选择，由页面核验请求后保存')
  remote.setCatalogFilters(storage, invalid.value)
  assert.equal(filters.read(storage).collegeId, '')
  remote.enable(true)
  let resolve
  api.request = () => new Promise(done => { resolve = done })
  const pending = remote.searchQuestions(storage, '旧筛选', 1)
  remote.setCatalogFilters(storage, { grade: 3 })
  resolve({ ok: true, data: { items: [], total: 0, page: 1 } })
  await assert.rejects(pending, /筛选已变化/)
  const requests = []
  let late
  api.request = async (_, path, query) => {
    requests.push({ path, ...query })
    if (path === '/subjects' && query.grade === 1) return new Promise(done => { late = done })
    if (path === '/subjects') return { ok: true, data: { items: [{ id: 'new', name: '新科目' }], total: 30 } }
    if (path === '/subjects/old') return query.grade === 2 ? { ok: false, statusCode: 404 } : { ok: true, data: { id: 'old', name: '旧科目' } }
    return { ok: true, data: { items: [], total: 0 } }
  }
  remote.setCatalogFilters(storage, { grade: 1 })
  const first = remote.refreshCatalog(storage, { subjectId: 'old', subjectPage: 2 })
  await Promise.resolve()
  remote.setCatalogFilters(storage, { grade: 2 })
  await remote.refreshCatalog(storage, { subjectId: 'old', page: 2, force: true })
  late({ ok: true, data: { items: [{ id: 'old', name: '旧科目' }], total: 1 } })
  await first
  assert.deepEqual(remote.getCatalogSubjects().map(row => row.id), ['new'])
  assert.deepEqual(requests.filter(row => row.path === '/question-banks').map(row => [row.grade, row.subjectId, row.page]), [[2,'new',1],[2,'new',2]])
  assert.equal(requests.find(row => row.path === '/subjects/old').grade, 2)
  const { BankDetailViewModel } = require('../miniprogram/viewmodels/bank-detail-viewmodel.js')
  const vm = new BankDetailViewModel({ storage })
  let phase = 'empty'
  api.request = async (_, path, query) => {
    assert.equal(query.grade, 2)
    if (phase === 'error') return { ok: false, statusCode: 503, reason: '目录暂不可用' }
    const items = phase === 'ready' && path === '/subjects' ? [{ id: 'back', name: '恢复的科目' }] : []
    return { ok: true, data: { items, total: items.length } }
  }
  assert.equal((await vm.refreshRemote('', { force: true })).data.subject, null)
  phase = 'error'
  assert.equal((await vm.refreshRemote('', { force: true })).data.catalogError, '目录暂不可用')
  phase = 'ready'
  const restored = (await vm.refreshRemote('', { force: true })).data
  assert.equal(restored.subjectId, 'back')
  assert.equal(restored.catalogError, '')
  await checkVisibility()
  remote.enable(false)
  console.log('分类筛选通过，覆盖通用课、完整条件、多组分类、搜索、重置恢复、ID 回填与迟到响应')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
