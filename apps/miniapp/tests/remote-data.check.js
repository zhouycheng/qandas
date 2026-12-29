const assert = require('assert')
const api = require('../miniprogram/repositories/api-transport.js')
const remote = require('../miniprogram/repositories/remote-data-repository.js')
const auth = require('../miniprogram/repositories/auth-repository.js')
const { QuestionDetailViewModel } = require('../miniprogram/viewmodels/question-detail-viewmodel.js')
const repository = require('../miniprogram/repositories/practice-repository.js')
const { trendWindow } = require('../miniprogram/utils/stats-period.js')
const values = {}
const storage = require('./helpers/encrypted-storage.js').encrypted({ get: (k) => values[k], set: (k,v) => { values[k] = v }, remove: (k) => delete values[k] })
const calls = []
let announcements = [{ id: 'n1', title: '课程通知', body: '公告正文', status: 'PUBLISHED' }]
let wrongRows = [{ questionId: 'q1', questionBankId: 'b1', type: 'SINGLE_CHOICE', stem: '错题', rightCount: 1, wrongCount: 2, lastPracticedAt: '2026-10-28T01:00:00Z' }]
let overviewData = { answeredCount: 1, correctCount: 1, wrongCount: 1, favoriteCount: 1, subjectCount: 1, bankCount: 1, totalCount: 3, durationSeconds: 600, practiceCount: 1 }
api.request = async (method, path, body) => {
  calls.push([method,path,body])
  const lists = {
    '/subjects': [{ id: 's1', name: '课程一', bankCount: 1, questionCount: 3 }],
    '/question-banks': [{ id: 'b1', subjectId: 's1', name: '题库一', activeQuestionCount: 3, contentVersion: 8, progress: { answeredCount: 1, correctCount: 1, wrongCount: 0 } }],
    '/me/favorites': [{ questionId: 'q1', questionBankId: 'b1', type: 'SINGLE_CHOICE', stem: '收藏题' }],
    '/announcements': announcements,
    '/me/recommendations': [{ subject: { id: 's1', name: '课程一', questionCount: null }, banks: [{ bank: { activeQuestionCount: 3 } }] }],
    '/colleges': [{ id: 'c1', name: '学院一' }]
  }
  if (path === '/me/wrong-questions') {
    const page = body.page || 1, pageSize = body.pageSize || 5
    return { ok: true, data: { total: wrongRows.length, page, pageSize, items: wrongRows.slice((page - 1) * pageSize, page * pageSize) } }
  }
  if (lists[path]) return { ok: true, data: { total: lists[path].length, page: body.page, pageSize: body.pageSize, items: lists[path] } }
  if (path === '/subjects/s21') return { ok: true, data: { id: 's21', name: '直接进入的课程', bankCount: 30, questionCount: 600 } }
  if (path === '/me/learning-overview') return { ok: true, data: overviewData }
  if (path === '/me/question-collections/summary') return { ok: true, data: { total: 1, pendingCount: 1, repeatCount: 1, facets: [] } }
  if (path.startsWith('/me/recent-learning')) return { ok: true, data: { total: 1, page: 1, pageSize: 20, items: [{ id: 'p1', questionBankId: 'b1', status: 'IN_PROGRESS', deviceId: body.deviceId }] } }
  if (path === '/me') return { ok: true, data: { id: 'u1', nickname: '同学', version: 2, collegeId: 'c1', majorId: 'm1' } }
  if (path === '/search') return { ok: true, data: { total: 1, page: 1, items: [{ id: 'q1', questionBankId: 'b1', kind: 'QUESTION', title: '题目', summary: '课程一' }] } }
  if (path.startsWith('/questions/')) return { ok: true, data: { id: 'q1', revisionId: 'r1', questionBankId: 'b1', type: 'SINGLE_CHOICE', stem: '题目', options: [{ key: 'A', content: '选项' }], correctAnswer: body && body.includeAnswers ? ['A'] : null, explanation: body && body.includeAnswers ? '不可提前显示' : null } }
  if (path === '/me/statistics') return { ok: true, data: { answerAttemptCount: 20, objectiveAnsweredCount: 20, objectiveCorrectCount: 15, durationSeconds: 600 } }
  if (path === '/me/statistics/days') return { ok: true, data: [{ date: body.startDate, answeredCount: 5, correctCount: 4, durationSeconds: 60 }] }
  return { ok: true, data: {} }
}
async function main() {
  remote.enable(true)
  await Promise.all([remote.refresh(storage, 'catalog'), remote.refresh(storage, 'catalog')])
  assert.deepStrictEqual(calls.map(call => call[1]).sort(), ['/question-banks', '/subjects'], '游客读取分页目录，合并重复请求')
  assert(calls.every(call => call[2].includeProgress === undefined), '游客目录省略个人进度')
  assert.equal(remote.getBankMeta('b1').name, '题库一')
  await remote.refresh(storage, 'catalog')
  assert.equal(calls.length, 2, '游客有效缓存零重复读取')
  await remote.refresh(storage, 'stats')
  assert.equal(calls.length, 2, '游客不请求个人统计')
  await remote.searchQuestions(storage, '题目', 1)
  await remote.loadQuestion(storage, 'q1')
  assert.deepStrictEqual(calls.slice(2).map(call => call[1]), ['/search', '/questions/q1'])
  assert.strictEqual(calls[2][2].kind, undefined, '全部搜索不传类型')
  for (const kind of ['SUBJECT', 'BANK', 'CHAPTER', 'QUESTION', 'SUBJECT,BANK']) {
    await remote.searchQuestions(storage, '内容', 2, kind)
    assert.strictEqual(calls[calls.length - 1][2].kind, kind)
    assert.strictEqual(calls[calls.length - 1][2].page, 2)
  }
  calls.length = 0
  auth.saveAuth(storage, { provider: 'email', userId: 'u1', token: 'token', nickname: '同学' })
  remote.bind(storage)
  assert.equal(remote.getSubjectSummaries().length, 0, '登录账号使用独立目录缓存')
  const { SubjectListViewModel } = require('../miniprogram/viewmodels/subject-list-viewmodel.js')
  const homeVm = new SubjectListViewModel({ repository, storage })
  assert.strictEqual(homeVm.load().data.hasAnnouncements, false, '公告加载前保持静止')
  await Promise.all([homeVm.refreshRemote(), homeVm.refreshRemote()])
  assert.deepStrictEqual(calls.map(c => c[1]).sort(), ['/announcements', '/me/learning-overview'], '首页读取摘要和公告，并发刷新合并')
  assert.strictEqual(calls.find(c => c[1] === '/announcements')[2].pageSize, 20)
  assert.strictEqual(homeVm.load().data.hasAnnouncements, true, '有可见公告时持续摇动')
  assert.strictEqual(homeVm.load().data.announcements[0].body, '公告正文')
  assert.strictEqual(homeVm.openAnnouncement().data.announcementSheetVisible, true)
  assert.strictEqual(homeVm.closeAnnouncement().data.announcementSheetVisible, false)
  assert.strictEqual(homeVm.load().data.hasAnnouncements, true, '关闭公告后仍持续摇动')
  const openSheet = Object.assign({}, homeVm.openAnnouncement().data, (await homeVm.refreshRemote()).data)
  assert.strictEqual(openSheet.announcementSheetVisible, true, '异步刷新保留打开的公告弹窗')
  assert.strictEqual(calls.filter((c) => c[1] === '/announcements').length, 1, '有效缓存不重复请求')
  const originalNow = Date.now
  announcements = []
  Date.now = () => originalNow() + 60001
  try {
    assert.strictEqual((await homeVm.refreshRemote()).data.hasAnnouncements, false, '公告撤下后恢复静止')
  } finally { Date.now = originalNow }
  await remote.refresh(storage, 'catalog')
  await remote.refresh(storage, 'catalog', { subjectId: 's21' })
  assert.strictEqual(remote.getSubjectDetail('s21').questionCount, 600, '科目在目录第一页之外时直接读取目标摘要')
  const directCalls = calls.filter(c => c[1] === '/subjects/s21').length
  await remote.refresh(storage, 'catalog', { subjectId: 's21' })
  assert.strictEqual(calls.filter(c => c[1] === '/subjects/s21').length, directCalls, '直接入口摘要也复用有效缓存')
  await remote.refresh(storage, 'collection', { kind: 'WRONG' })
  await remote.refresh(storage, 'collection', { kind: 'FAVORITE' })
  for (const period of ['WEEK', 'MONTH', 'ALL']) {
    const start = calls.length
    const { startDate, endDateExclusive } = trendWindow(period)
    await remote.refresh(storage, 'stats', { period })
    await remote.refresh(storage, 'stats', { period })
    assert.deepEqual(calls.slice(start), [
      ['GET', '/me/statistics', { period }],
      ['GET', '/me/statistics/days', { startDate, endDateExclusive }]
    ], period + ' 仅请求匹配的汇总和日明细，重复打开复用缓存')
    assert.equal(remote.getDailyLog(storage, period)[startDate].answered, 5)
  }
  await remote.refresh(storage, 'recent')
  assert.strictEqual(repository.getResumableSession(storage).sessionId, 'p1', '创建设备从云端摘要找到进行中练习')
  storage.set('qandaOnlineLast:u1', 'p1')
  storage.set('qandaOnline:u1:p1', { id: 'p1', status: 'IN_PROGRESS', viewCompleted: true })
  assert.strictEqual(repository.getResumableSession(storage), null, '背题本机已结束时，不受迟到的云端进行中摘要影响')
  storage.remove('qandaOnline:u1:p1')
  assert.strictEqual(remote.getSubjectSummaries()[0].questionCount, 3)
  assert.strictEqual(remote.getBankMeta('b1').contentVersion, 8)
  assert.strictEqual(remote.getProgress(storage).b1.answeredCount, 1)
  assert.deepStrictEqual(remote.getProgress(storage).b1.answers, {}, '题库进度使用服务端摘要')
  assert.strictEqual((await remote.searchQuestions(storage, '题目', 1)).items[0].questionId, 'q1')
  assert.strictEqual(remote.getWrongBook(storage).q1.wrongCount, 2)
  assert.deepStrictEqual(remote.getFavorites(storage).ids, ['q1'])
  assert.strictEqual(remote.getDailyLog(storage)[trendWindow('WEEK').startDate].answered, 5, '切换累计后仍保留近 7 天缓存')
  await remote.loadQuestion(storage, 'q1')
  const view = new QuestionDetailViewModel({ repository, storage }).load({ id: 'q1' }).data
  assert.strictEqual(view.correctText, '')
  assert.strictEqual(view.explanation, '')
  assert.ok(view.options.every((o) => !o.isCorrectOption))
  const runtime = require('../miniprogram/repositories/online-practice.js').enable(storage)
  runtime.identity()
  const snapshot = await require('../miniprogram/repositories/answer-vault.js').seal(storage, { id: 'p1', feedback: 'IMMEDIATE', status: 'IN_PROGRESS', items: [{ itemId: 'i1', question: { id: 'q1', revisionId: 'r1', type: 'SINGLE_CHOICE', stem: '题目', options: [{ key: 'A', content: '选项' }] } }], offlineGrading: [{ itemId: 'i1', correctAnswer: ['A'], explanation: '确认后解析' }], localState: { answers: [{ questionId: 'q1', selectedKeys: ['A'], confirmed: false, isCorrect: true }] } })
  runtime.put('p1', snapshot)
  const detail = new QuestionDetailViewModel({ repository, storage })
  assert.strictEqual((await detail.refreshRemote({ id: 'q1', sessionId: 'p1' })).data.explanation, '', '未确认不可显示')
  snapshot.localState.answers[0].confirmed = true
  runtime.put('p1', snapshot)
  assert.strictEqual((await detail.refreshRemote({ id: 'q1', sessionId: 'p1' })).data.explanation, '确认后解析', '即时模式确认后显示')
  snapshot.feedback = 'AFTER_FINISH'; runtime.put('p1', snapshot)
  assert.strictEqual((await detail.refreshRemote({ id: 'q1', sessionId: 'p1' })).data.explanation, '', '统一反馈交卷前不可显示')
  snapshot.status = 'SUBMITTED'; runtime.put('p1', snapshot)
  assert.strictEqual((await detail.refreshRemote({ id: 'q1', sessionId: 'p1' })).data.explanation, '确认后解析', '交卷后显示')
  wrongRows = Array.from({ length: 6 }, (_, i) => ({ questionId: `q${i + 1}`, questionBankId: 'b1', subjectId: 's1', type: 'SINGLE_CHOICE', stem: `错题 ${i + 1}`, rightCount: 1, wrongCount: i === 5 ? 1 : 2, lastPracticedAt: '2026-11-01T01:00:00Z' }))
  overviewData = { includedSessionIds: [], questionFacts: [{ questionId: 'q1', rightCount: 0, wrongCount: 2, judgment: 'WRONG', lastPracticedAt: '2026-11-01T01:00:00Z' }] }
  const correctedQuestion = { id: 'q1', revisionId: 'r1', questionBankId: 'b1', subjectId: 's1', subjectName: '课程一', type: 'SINGLE_CHOICE', stem: '错题 1' }
  runtime.put('pending-correction', { id: 'pending-correction', questionBankId: 'b1', title: '题库一', status: 'SUBMITTED', route: { subjectId: 's1' }, items: [{ itemId: 'i1', question: correctedQuestion }], localResult: { id: 'result-correction', sessionId: 'pending-correction', submittedAt: '2026-11-12T10:00:00Z', totalCount: 1, answeredCount: 1, objective: { answered: 1, correct: 1, wrong: 0 }, shortAnswer: { rated: 0, correct: 0, wrong: 0 }, items: [{ itemId: 'i1', question: correctedQuestion, outcome: 'CORRECT' }] } })
  await remote.refresh(storage, 'collection', { kind: 'WRONG', page: 1, force: true })
  const correctedPage = remote.getCollection(storage, { kind: 'WRONG', page: 1 }).data
  assert.equal(correctedPage.total, 6)
  assert.deepStrictEqual(correctedPage.items.map(item => item.questionId), ['q2', 'q3', 'q4', 'q5', 'q1'], '重练答对的题仍保留，排到本页答错题后面')
  assert.equal(correctedPage.items.at(-1).lastOutcome, 'CORRECT')
  await remote.refresh(storage, 'collection', { kind: 'WRONG', page: 2 })
  const all = [1, 2].flatMap(page => remote.getCollection(storage, { kind: 'WRONG', page }).data.items)
  assert.deepEqual(all.map(item => item.questionId), ['q2', 'q3', 'q4', 'q5', 'q6', 'q1'])
  assert(calls.some(call => call[1] === '/me/wrong-questions' && call[2].status === 'ALL'), '明确读取含答对题的完整错题本')
  runtime.queue.stop()
  const pendingSearch = {}
  const searchVm = new SubjectListViewModel({ storage, repository: { isRemoteEnabled: () => true, searchRemoteQuestions: (storage, text) => new Promise((resolve) => { pendingSearch[text] = resolve }) } })
  const oldSearch = searchVm.searchQuestions('旧词')
  const newSearch = searchVm.searchQuestions('新词')
  pendingSearch['新词']({ total: 1, items: [{ questionId: 'new' }] })
  assert.strictEqual((await newSearch).data.searchResults[0].questionId, 'new')
  pendingSearch['旧词']({ total: 1, items: [{ questionId: 'old' }] })
  assert.strictEqual(await oldSearch, null, '迟到搜索响应不得替换新结果')
  const kindCalls = []
  const kindVm = new SubjectListViewModel({ storage, repository: { searchRemoteQuestions: (storage, text, page, kind) => new Promise(resolve => kindCalls.push({ text, page, kind, resolve })) } })
  const bankSearch = kindVm.searchQuestions('相同词', 'BANK')
  const chapterSearch = kindVm.searchQuestions('相同词', 'CHAPTER')
  kindCalls[1].resolve({ total: 2, items: [{ id: 'c1' }] })
  assert.strictEqual((await chapterSearch).data.searchHasMore, true)
  kindCalls[0].resolve({ total: 1, items: [{ id: 'b1' }] })
  assert.strictEqual(await bankSearch, null, '切换类型拒收旧类型结果')
  const more = kindVm.loadMoreSearch()
  assert.deepStrictEqual([kindCalls[2].page, kindCalls[2].kind], [2, 'CHAPTER'])
  kindCalls[2].resolve({ total: 2, items: [{ id: 'c2' }] })
  assert.deepStrictEqual((await more).data.searchResults.map(item => item.id), ['c1', 'c2'])
  const questionSearch = kindVm.searchQuestions('相同词', 'QUESTION')
  assert.strictEqual(kindCalls[3].page, 1)
  kindCalls[3].resolve({ total: 0, items: [] })
  assert.strictEqual((await questionSearch).data.searchResultCount, 0)
  assert.strictEqual(kindVm.closeSearch().data.searchKind, '')
  assert.strictEqual(kindVm.searchKind, '')


  const historyChoices = await new SubjectListViewModel({ storage, repository: {
    isRemoteEnabled: () => true, refreshRemote: async () => {}, getAuth: () => ({ loggedIn: false }),
    getRemoteRecent: () => [{ id: 'reading', status: 'IN_PROGRESS', createdAt: '2026-11-01T10:00:00Z' }, { id: 'graded', status: 'SUBMITTED' }, { id: 'closed', status: 'CANCELLED' }],
    getScopeMeta: () => null
  } }).openRecent()
  assert.strictEqual(historyChoices.command.payload.url, '/page/login/index', '练习记录沿用登录入口')

  await remote.refreshProfile(storage)
  await remote.saveProfile(storage, { nickname: '新昵称' })
  const save = calls.find((c) => Array.isArray(c) && c[0] === 'PUT' && c[1] === '/me/profile')
  assert.strictEqual(save[2].majorId, undefined, '资料更新只提交昵称和头像')
  auth.saveAuth(storage, { provider: 'email', userId: 'u2', token: 'other' })
  assert.equal(remote.getDailyLog(storage, 'MONTH'), null, '切换账号不继承日明细')
  assert.deepStrictEqual(remote.getFavorites(storage).ids, [], '账号切换立即清理内存快照')
  assert.strictEqual(remote.getSubjectSummaries().length, 0)
  assert.deepStrictEqual(remote.getRecommendations(storage), [], '账号切换清理推荐科目')
  let resolveProfile
  api.request = (method, path) => path === '/me' ? new Promise((resolve) => { resolveProfile = resolve }) : Promise.resolve({ ok: true, data: {} })
  const pendingProfile = remote.refreshProfile(storage)
  await Promise.resolve()
  auth.saveAuth(storage, { provider: 'email', userId: 'u3', token: 'third', nickname: '第三个账号' })
  resolveProfile({ ok: true, data: { id: 'u2', nickname: '旧账号资料', version: 9 } })
  await pendingProfile
  assert.strictEqual(auth.getAuth(storage).nickname, '第三个账号', '切换账号后迟到的资料响应不得写入新身份')

  const originalRequest = api.request
  let resolveAnnouncements
  api.request = (method, path, query) => path === '/announcements' ? new Promise((resolve) => { resolveAnnouncements = resolve }) : originalRequest(method, path, query)
  const pendingHome = homeVm.refreshRemote()
  await Promise.resolve()
  auth.saveAuth(storage, { provider: 'email', userId: 'u4', token: 'fourth' })
  resolveAnnouncements({ ok: true, data: { total: 1, page: 1, pageSize: 1, items: [{ id: 'old', title: '旧账号公告' }] } })
  await pendingHome
  assert.deepStrictEqual(remote.getAnnouncements(storage), [], '迟到公告不得显示到新账号')
  assert.strictEqual(homeVm.load().data.hasAnnouncements, false)

  remote.enable(true)
  let published = true
  api.request = async (method, path) => {
    if (path === '/subjects') return { ok: true, data: { items: published ? [{ id: 'visible', name: '可见课程' }] : [], total: published ? 1 : 0, page: 1, pageSize: 20 } }
    if (path === '/question-banks') return { ok: true, data: { items: published ? [{ id: 'visible-bank', subjectId: 'visible', name: '题库' }] : [], total: published ? 1 : 0, page: 1, pageSize: 20 } }
    return { ok: false, statusCode: 404, reason: '内容已下架' }
  }
  await remote.refreshCatalog(storage)
  assert.strictEqual(remote.getSubjectSummaries().length, 1)
  published = false
  await remote.refreshCatalog(storage, { subjectId: 'visible', force: true })
  assert.strictEqual(remote.getSubjectSummaries().length, 0, '主动刷新移除已失效的课程；原课程 404 不阻断刷新')

  remote.enable(true)
  let detailReads = 0
  api.request = async (method, path) => {
    if (path === '/subjects') return { ok: true, data: { items: [{ id: 'first', name: '第一页课程' }], total: 21, page: 1, pageSize: 20 } }
    if (path === '/subjects/direct') { detailReads++; return { ok: true, data: { id: 'direct', name: '直接进入的课程' } } }
    return { ok: true, data: { items: [], total: 0, page: 1, pageSize: 20 } }
  }
  await remote.refreshCatalog(storage, { subjectId: 'direct' })
  await remote.refreshSubjects(storage, { force: true })
  await remote.refreshCatalog(storage, { subjectId: 'direct' })
  assert.strictEqual(remote.getSubjectDetail('direct').name, '直接进入的课程', '详情缓存命中时仍恢复第一页之外的目标课程')
  assert.strictEqual(detailReads, 1, '目标详情有效缓存不重复请求')
  const tip = require('../miniprogram/utils/home-content.js').buildHomeTip({ answered: 14, total: 8, coverageKnown: false })
  assert(!tip.text.includes('所有题目'), '历史题目和当前可见题目不同，不能推断题库全部做完')

  remote.enable(true)
  let selectedScope
  api.request = async (method, path, body) => {
    const bank = { id: 'bank', subjectId: 'subject', name: '真实题库', activeQuestionCount: 7, contentVersion: 3 }
    if (path === '/subjects') return { ok: true, data: { items: [{ id: 'subject', name: '课程', questionCount: 7, bankCount: 1 }], total: 1, page: 1, pageSize: 20 } }
    if (path === '/question-banks') return { ok: true, data: { items: [bank], total: 1, page: 1, pageSize: 20 } }
    if (path === '/question-banks/bank') return { ok: true, data: bank }
    if (path === '/question-banks/bank/chapters') return { ok: true, data: [{ id: 'chapter', name: '真实章节', questionCount: 2 }] }
    if (path === '/practice/scope-preview') { selectedScope = body; return { ok: true, data: { availableCount: 2, selectedCount: 2 } } }
    return { ok: true, data: {} }
  }
  await remote.refreshCatalog(storage)
  const { BankDetailViewModel } = require('../miniprogram/viewmodels/bank-detail-viewmodel.js')
  const chapterVm = new BankDetailViewModel({ storage })
  chapterVm.load('subject')
  const sheet = await chapterVm.openBankConfig('subject', 'bank', 'chapter')
  assert.strictEqual(sheet.data.rows[0].title, '真实章节')
  assert.strictEqual(sheet.data.sheetStartSummary, '2 题')
  assert.strictEqual(sheet.data.showBankTitles, false)
  assert.strictEqual(chapterVm.setSheetChapter('missing'), null)
  chapterVm.setSheetChapter('chapter')
  const startChapter = await chapterVm.confirmConfig()
  assert.deepStrictEqual(selectedScope.chapterIds, ['chapter'])
  assert(startChapter.command.payload.url.includes('chapterId=chapter'))
  assert(startChapter.command.payload.url.includes('count=2'))

  remote.enable(false)
  console.log('remote-data checks passed')
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
