const localLearning = require('./local-learning.js')
const { trendWindow } = require('../utils/stats-period.js')
const api = require('./api-transport.js')
const authRepository = require('./auth-repository.js')
const { observable, runInAction } = require('mobx-miniprogram')
const { createResourceCache, queryKey } = require('./resource-cache.js')
const { scopeKey } = require('../utils/profile-rules.js')
const catalogFilters = require('./catalog-filters.js')
const cache = createResourceCache()
const TTL = { catalog: 300000, profile: 300000, learning: 30000, announcements: 60000, colleges: 86400000 }
let enabled = false
let owner = ''
let sessionToken = ''
let scope = ''
let catalogGeneration = 0
let activeStorage = null
let overviewBase = null
function empty() { return { subjects: [], catalogSubjectIds: [], subjectTotal: 0, banks: [], chapters: {}, questions: {}, questionRevisions: {}, collectionPages: {}, favorites: [], wrong: [], mastered: [], recent: [], history: [], days: {}, statistics: null, periodStatistics: {}, overview: null, profile: null, feedbackSummary: null, colleges: [], majors: [], announcements: [], announcementIndex: [], announcementPreview: null, announcementTotal: 0, recommendations: [], recommendationPage: 0, recommendationTotal: 0 } }
const state = observable.object(empty(), { questions: false }, { deep: false })
function reset() { catalogGeneration++; overviewBase = null; cache.clear(); runInAction(() => Object.assign(state, empty())) }
function enable(value) { enabled = value !== false; owner = ''; sessionToken = ''; scope = ''; activeStorage = null; reset() }
function isEnabled() { return enabled }
function bind(storage) {
  activeStorage = storage || activeStorage
  const auth = authRepository.getAuth(activeStorage)
  const id = auth && auth.token && auth.userId || ''
  const nextScope = scopeKey(auth)
  if (id !== owner || sessionToken !== (auth.token || '')) {
    sessionToken = auth.token || ''; owner = id; scope = nextScope; reset(); api.cancelReads()
    const saved = id && activeStorage && activeStorage.get && activeStorage.get('qandaReadCache:' + id)
    if (saved && saved.version === 1) runInAction(() => {
      state.overview = saved.overview || null; state.profile = saved.profile || null; state.feedbackSummary = saved.feedbackSummary || null
    })
  } else if (scope !== nextScope) {
    scope = nextScope; reset(); api.cancelReads()
  }
  return id
}
function persistSummary() {
  if (!owner || !activeStorage || !activeStorage.set) return
  try { activeStorage.set('qandaReadCache:' + owner, { version: 1, overview: overviewBase || state.overview, profile: state.profile, feedbackSummary: state.feedbackSummary }) } catch (_) { /* Read caches can be rebuilt from the server. */ }
}
function checked(response) {
  if (!response.ok) throw Object.assign(new Error(response.reason || '请求失败'), { statusCode: response.statusCode })
  return response.data
}
function get(path, query) { return api.request(query && query.pendingSessionIds && /^\/me\/statistics(?:\/days)?$/.test(path) ? 'POST' : 'GET', path, query).then(checked) }
function mutate(method, path, data) { return api.request(method, path, data, { idempotencyKey: api.uuid() }).then(checked) }
function resource(storage, name, query, ttl, path, publish, force) {
  if (!enabled) return Promise.resolve(null)
  const user = bind(storage)
  const publicRead = /^\/(subjects|question-banks|questions|colleges|search)(\/|$)/.test(path)
  if (!user && !publicRead) return Promise.resolve(null)
  return cache.load(queryKey(name, query), ttl, () => get(path, query).then(data => {
    bind(storage)
    return path === '/subjects' || path === '/question-banks' ? catalogFilters.visiblePage(data, query) : data
  }), publish, force)
}
function mergeById(previous, items) {
  const byId = new Map(previous.map(item => [item.id, item]))
  items.forEach(item => byId.set(item.id, item))
  return Array.from(byId.values())
}
async function refreshOverview(storage, options) {
  bind(storage)
  if (!owner) return null
  const records = localLearning.snapshots(storage, true)
  const query = { deviceId: authRepository.deviceId(storage) }
  if (!records.length) return resource(storage, 'overview', query, TTL.learning, '/me/learning-overview', data => { overviewBase = data; state.overview = data; persistSummary() }, options && options.force)
  const expected = owner
  const data = await cache.load(queryKey('overview', { ...query, sessions: records.map(s => [s.id, s.immediateOnly, s.localResult.submittedAt, s.assessmentCommands]) }), TTL.learning, async () => checked(await api.request('POST', '/me/learning-overview', { ...query, pendingSessionIds: records.filter(s => !s.immediateOnly).map(s => s.id), pendingItemIds: [...new Set(records.flatMap(s => s.localResult.items.filter(i => ['CORRECT', 'WRONG'].includes(i.outcome)).map(i => i.itemId)))], pendingQuestionIds: [...new Set(records.flatMap(s => s.localResult.items.map(i => i.question.id)))], pendingAssessmentItemIds: records.flatMap(s => Object.keys(s.assessmentCommands || {})) })), null, options && options.force)
  if (!data || bind(storage) !== expected) return null
  overviewBase = data; state.overview = data; persistSummary()
  return state.overview
}

function subjectQuery(storage, page) {
  return { page: page || 1, pageSize: 20, includeProgress: owner ? true : undefined, ...catalogFilters.query(storage) }
}
function refreshSubjects(storage, options) {
  bind(storage)
  const query = subjectQuery(storage, options && options.page)
  return resource(storage, 'subjects', query, TTL.catalog, '/subjects', data => {
    state.subjects = query.page === 1 ? data.items : mergeById(state.subjects, data.items); state.subjectTotal = data.total
    const ids = data.items.map(subject => subject.id)
    state.catalogSubjectIds = query.page === 1 ? ids : [...new Set(state.catalogSubjectIds.concat(ids))]
  }, options && options.force)
}
function bankQuery(options) { return Object.assign({ subjectId: options && options.subjectId || undefined, keyword: options && options.keyword || undefined, page: options && options.page || 1, pageSize: 20, includeProgress: owner ? true : undefined }, catalogFilters.query(activeStorage)) }
function refreshBanks(storage, options) {
  bind(storage)
  const query = bankQuery(options)
  return resource(storage, 'banks', query, TTL.catalog, '/question-banks', data => {
    const previous = query.page === 1 && !query.keyword ? state.banks.filter(bank => query.subjectId && bank.subjectId !== query.subjectId) : state.banks
    state.banks = mergeById(previous, data.items)
  }, options && options.force)
}
async function refreshCatalog(storage, options) {
  const settings = options || {}
  bind(storage)
  const generation = catalogGeneration
  if (settings.force) ['subjects:', 'subject:', 'banks:', 'bank:', 'chapters:'].forEach(cache.invalidate)
  await refreshSubjects(storage, { force: settings.force })
  for (let page = 2; generation === catalogGeneration && page <= (settings.subjectPage || 1); page++) await refreshSubjects(storage, { page, force: settings.force })
  if (generation !== catalogGeneration) return
  if (settings.subjectId && !state.catalogSubjectIds.includes(settings.subjectId)) {
    try {
      const extra = await loadSubject(storage, settings.subjectId, Object.assign({}, settings, { filtered: true }))
      if (extra && generation === catalogGeneration) runInAction(() => { state.catalogSubjectIds = [...new Set(state.catalogSubjectIds.concat(extra.id))] })
    } catch (error) { if (error.statusCode !== 404) throw error }
  }
  const subjectId = state.catalogSubjectIds.includes(settings.subjectId) ? settings.subjectId : state.catalogSubjectIds[0]
  if (subjectId || settings.keyword) {
    for (let page = settings.force ? 1 : (settings.page || 1); generation === catalogGeneration && page <= (settings.page || 1); page++) await refreshBanks(storage, Object.assign({}, settings, { page, subjectId: settings.keyword ? undefined : subjectId }))
  }
  return null
}
async function loadSubject(storage, id, options) {
  bind(storage)
  const listed = getSubjectPage(1)
  const listedSubject = listed.data && listed.data.items.find(subject => subject.id === id)
  if (!(options && options.force) && Date.now() - listed.at < TTL.catalog && listedSubject) {
    runInAction(() => { state.subjects = mergeById(state.subjects, [listedSubject]) })
    return listedSubject
  }
  const query = Object.assign({ includeProgress: owner ? true : undefined }, options && options.filtered ? catalogFilters.query(storage) : {})
  const generation = catalogGeneration
  const data = await resource(storage, 'subject:' + id, query, TTL.catalog, '/subjects/' + encodeURIComponent(id), null, options && options.force)
  // 未传筛选的 ID 详情也用于分享直达，不能仅凭请求成功就把科目补回目录。
  if (!data || generation !== catalogGeneration || (options && options.filtered && !catalogFilters.matches(data.categories, query))) return null
  runInAction(() => { state.subjects = mergeById(state.subjects, [data]) })
  return data
}
function loadBank(storage, id, options) {
  return resource(storage, 'bank:' + id, {}, TTL.catalog, '/question-banks/' + encodeURIComponent(id), data => {
    const previous = getBankMeta(id)
    state.banks = mergeById(state.banks, [Object.assign({}, data, { progress: data.progress || previous && previous.progress })])
    if (!state.subjects.some(s => s.id === data.subjectId)) state.subjects = state.subjects.concat({ id: data.subjectId, name: data.subjectName || '' })
  }, options && options.force)
}
function previewPracticeScope(storage, scope) {
  const user = bind(storage)
  const context = scopeKey(authRepository.getAuth(storage))
  return api.request('POST', '/practice/scope-preview', scope).then(checked).then(data => {
    if (bind(storage) !== user) throw new Error('账号已切换，请重新发起练习')
    if (scopeKey(authRepository.getAuth(storage)) !== context) throw new Error('资料范围已变化，请重新发起练习')
    data.selectionKey = require('./http-gateway.js').uuid()
    storage.set('qandaScopePreview', { context, scope, data })
    return data
  })
}
function getScopePreview(storage, key, bankIds) {
  const record = storage.get('qandaScopePreview')
  const ids = Array.isArray(bankIds) ? bankIds : [bankIds]
  const selected = record && (record.scope.questionBankIds || [record.scope.questionBankId])
  if (!record || record.data.selectionKey !== key || selected.length !== ids.length || ids.some(id => !selected.includes(id)) || record.context !== scopeKey(authRepository.getAuth(storage))) throw new Error('练习配置已更新，请返回题库重新选择')
  return record.data
}
function loadChapters(storage, id, options) {
  return resource(storage, 'chapters:' + id, {}, TTL.catalog, '/question-banks/' + encodeURIComponent(id) + '/chapters', data => { state.chapters = Object.assign({}, state.chapters, { [id]: data }) }, options && options.force)
}
function getChapters(storage, id) { bind(storage); return state.chapters[id] || null }
function refreshProfile(storage, options) {
  return resource(storage, 'profile', {}, TTL.profile, '/me', profile => {
    const nextAuth = Object.assign({}, authRepository.getAuth(storage), { nickname: profile.nickname, avatarUrl: profile.avatarUrl || '', email: profile.email || '', profile, version: profile.version })
    const nextScope = scopeKey(nextAuth)
    if (nextScope !== scope) { reset(); api.cancelReads(); scope = nextScope }
    state.profile = profile
    authRepository.saveAuth(storage, nextAuth)
    persistSummary()
  }, options && options.force)
}
function refreshAnnouncements(storage, options) {
  const query = { page: options && options.page || 1, pageSize: options && options.pageSize || 20 }
  const preview = query.pageSize === 1
  if (!preview && query.page === 1 && options && options.force) cache.invalidate('announcements:')
  return resource(storage, preview ? 'announcementPreview' : 'announcements', query, TTL.announcements, '/announcements', data => {
    const first = data.items[0] || null
    if (preview) {
      const old = state.announcementPreview
      if (JSON.stringify([old && old.id, old && old.version, state.announcementTotal]) !== JSON.stringify([first && first.id, first && first.version, data.total])) { cache.invalidate('announcements:'); state.announcements = [] }
      state.announcementPreview = first
    } else {
      state.announcements = query.page === 1 ? data.items : mergeById(state.announcements, data.items).slice(0, data.total)
      if (query.page === 1) state.announcementPreview = first
    }
    state.announcementTotal = data.total
  }, options && options.force)
}
function refreshFeedbackSummary(storage) {
  return resource(storage, 'feedbackSummary', {}, 0, '/me/feedback-summary', data => {
    if (!data || ![data.questionUnreadCount, data.courseRequestUnreadCount].every(n => Number.isInteger(n) && n >= 0)) throw new Error('反馈提醒读取失败，请重试')
    state.feedbackSummary = data
    persistSummary()
  })
}
function getFeedbackSummary(storage) { bind(storage); return enabled && state.feedbackSummary || { questionUnreadCount: 0, courseRequestUnreadCount: 0 } }
function invalidateFeedbackSummary(storage) { bind(storage); cache.invalidate('feedbackSummary:') }
async function refreshAnnouncementList(storage, options) {
  const identity = authRepository.getAuth(storage).token
  if (!identity) return
  // 每次进入首页都核对当前可见版本，其他首页资源继续用自己的缓存。
  if (options && options.forceAnnouncements) options = { ...options, force: true }
  const first = await refreshAnnouncements(storage, options)
  if (!first || authRepository.getAuth(storage).token !== identity) return
  for (let page = 2; (page - 1) * 20 < first.total; page++) {
    const next = await refreshAnnouncements(storage, Object.assign({}, options, { page }))
    if (!next || authRepository.getAuth(storage).token !== identity) return
  }
  state.announcementIndex = state.announcements.slice()
  // 公告可以先于概览、偏好完成。仅在本次可见列表读取成功后通知首页。
  if (options && options.onAnnouncementsReady) options.onAnnouncementsReady()
}
function refreshRecommendations(storage, options) {
  const user = bind(storage)
  const settings = options || {}
  const query = Object.assign({ page: settings.page || 1, pageSize: 3 }, catalogFilters.query(storage))
  const cached = getResourceState('recommendations', query)
  if (query.page === 1 && !settings.force && state.recommendationPage > 1 && Date.now() - cached.at < TTL.catalog) return Promise.resolve(cached.data)
  if (settings.force && query.page === 1) cache.invalidate('recommendations:')
  return resource(storage, 'recommendations', query, TTL.catalog, '/subjects', data => {
    const items = data.items.map(item => item.subject ? Object.assign({}, item.subject, { questionCount: item.banks.reduce((total, entry) => total + entry.bank.activeQuestionCount, 0) }) : item)
    state.recommendations = query.page === 1 ? items : mergeById(state.recommendations, items)
    state.recommendationPage = query.page
    state.recommendationTotal = data.total
  }, settings.force)
}
function refreshRecent(storage, options) {
  const query = { page: options && options.page || 1, pageSize: 20, deviceId: authRepository.deviceId(storage) }
  return resource(storage, 'recent', query, TTL.learning, '/me/recent-learning', data => { state.recent = query.page === 1 ? data.items : mergeById(state.recent, data.items) }, options && options.force)
}
function refreshStatistics(storage, options) {
  const period = options && options.period || 'WEEK'
  const { startDate, endDateExclusive } = trendWindow(period)
  const records = localLearning.snapshots(storage), pendingSessionIds = records.map(s => s.id)
  const local = pendingSessionIds.length ? { pendingSessionIds, pendingAssessmentItemIds: records.flatMap(s => Object.keys(s.assessmentCommands || {})) } : {}
  return Promise.all([
    resource(storage, 'statistics', { period, ...local }, TTL.learning, '/me/statistics', data => { state.periodStatistics = Object.assign({}, state.periodStatistics, { [period]: data }); if (period === 'ALL') state.statistics = data }, options && options.force),
    resource(storage, 'days', { startDate, endDateExclusive, ...(pendingSessionIds.length ? { pendingSessionIds } : {}) }, TTL.learning, '/me/statistics/days', data => { state.days = { ...state.days, [period]: data } }, options && options.force)
  ])
}
function collectionQuery(options) {
  const input = options || {}
  return { subjectId: input.subjectId || undefined, questionBankId: input.questionBankId || undefined, chip: 'all', status: input.kind === 'WRONG' ? 'ALL' : undefined, sort: input.sort || (input.kind === 'FAVORITE' ? 'recent' : 'urgent'), page: input.page || 1, pageSize: 5 }
}
async function refreshCollection(storage, options) {
  if (localLearning.snapshots(storage, true).length) { try { await refreshOverview(storage, options) } catch (_) {} }
  const kind = options.kind === 'FAVORITE' ? 'FAVORITE' : 'WRONG'
  const query = collectionQuery(options)
  const path = kind === 'FAVORITE' ? '/me/favorites' : '/me/wrong-questions'
  const pageScope = queryKey(kind, { ...query, page: undefined })
  const loadPage = page => resource(storage, 'collection:' + kind, { ...query, page }, TTL.learning, path, data => {
    if (kind === 'FAVORITE') {
      // 完整集合以服务端为准，分页或筛选结果只补充当前已知星标。
      const complete = !query.subjectId && !query.questionBankId && query.chip === 'all' &&
        page === 1 && data.items.length === data.total
      const saved = new Map(complete ? [] : state.favorites.map(item => [item.questionId, item]))
      for (const item of data.items) saved.set(item.questionId, { questionId: item.questionId, subjectId: item.subjectId })
      state.favorites = Array.from(saved.values())
    } else state.wrong = data.items
    const old = state.collectionPages[pageScope] || {}
    state.collectionPages[pageScope] = { ...(page === 1 ? {} : old), [page]: data.items }
    cacheQuestions(data.items.map(q => Object.assign({ id: q.questionId, view: 'summary' }, q)))
  }, options.force)
  const [summary, firstPage] = await Promise.all([
    resource(storage, 'collectionSummary', { kind }, TTL.learning, '/me/question-collections/summary', null, options.force),
    loadPage(kind === 'WRONG' ? 1 : query.page)
  ])
  if (kind === 'FAVORITE') {
    if (summary && summary.total === 0 && firstPage && firstPage.total === 0) {
      // 另一台设备清空后，旧筛选缓存与在途分页不能重新发布星标。
      runInAction(() => {
        discardCollection(kind, queryKey('collection:FAVORITE', query))
        state.favorites = []
      })
    }
    return [summary, firstPage]
  }
  const maxPage = Math.ceil((firstPage && firstPage.total || 0) / query.pageSize)
  let currentPage = query.page === 1 ? firstPage : null
  for (let page = 2; page <= query.page; page++) {
    if (page > maxPage && page < query.page) break
    if (page === query.page || options.force || !(state.collectionPages[pageScope] || {})[page]) currentPage = await loadPage(page)
  }
  if (!currentPage) currentPage = await loadPage(query.page)
  let visible = getCollection(storage, { ...query, kind }).data
  const expected = Math.min(query.pageSize, Math.max(0, visible.total - (query.page - 1) * query.pageSize))
  for (let page = Math.max(1, Math.min(query.page, maxPage)) + 1; visible.items.length < expected && page <= maxPage; page++) {
    if (options.force || !(state.collectionPages[pageScope] || {})[page]) await loadPage(page)
    visible = getCollection(storage, { ...query, kind }).data
  }
  return [summary, currentPage]
}
function collectionLocal(storage) {
  const records = localLearning.snapshots(storage, true)
  const base = overviewBase || { includedSessionIds: records.filter(s => s.cloudConfirmed).map(s => s.id) }
  const enrich = row => { const bank = getBankMeta(row.questionBankId) || {}; return { ...row, subjectId: row.subjectId || bank.subjectId, subjectName: row.subjectName || bank.subjectName || '', questionBankName: row.questionBankName || bank.name || '' } }
  // 已同步的旧快照不能覆盖服务端最新的可用性、题库归属和题干。
  const before = localLearning.collectionRows(base, records, false)
  const prior = new Map(before.map(row => [row.questionId, row]))
  const after = localLearning.collectionRows(base, records, true).filter(row => {
    const old = prior.get(row.questionId)
    return !old || ['lastOutcome', 'lastPracticedAt', 'wrongCount', 'rightCount'].some(key => row[key] !== old[key])
  })
  return { before: after.map(row => prior.get(row.questionId)).filter(Boolean).map(enrich), after: after.map(enrich) }
}
function getCollection(storage, options) {
  bind(storage)
  const query = collectionQuery(options), cached = cache.read(queryKey('collection:' + options.kind, query))
  if (options.kind !== 'WRONG') return cached
  const local = collectionLocal(storage), base = cached.data || { items: [], total: 0, page: query.page, pageSize: query.pageSize }
  const pages = state.collectionPages[queryKey('WRONG', { ...query, page: undefined })]
  const original = pages ? Object.values(pages).flat() : base.items
  const byId = new Map(original.map(i => [i.questionId, i]))
  local.after.forEach(i => { if (localLearning.matchesCollection(i, query)) byId.set(i.questionId, i); else byId.delete(i.questionId) })
  const items = Array.from(byId.values()).sort((a, b) => (query.sort === 'urgent' ? Number(a.lastOutcome === 'CORRECT') - Number(b.lastOutcome === 'CORRECT') || b.wrongCount - a.wrongCount : 0) || Date.parse(b.lastPracticedAt) - Date.parse(a.lastPracticedAt) || String(a.questionId).localeCompare(b.questionId))
  const delta = local.after.filter(i => localLearning.matchesCollection(i, query)).length - local.before.filter(i => localLearning.matchesCollection(i, query)).length
  return { ...cached, data: { ...base, items: items.slice((query.page - 1) * query.pageSize, query.page * query.pageSize), total: Math.max(0, base.total + delta) } }
}
function getCollectionSummary(storage, kind) {
  bind(storage)
  const base = cache.read(queryKey('collectionSummary', { kind })).data
  if (kind !== 'WRONG') return base
  const result = { total: base && base.total || 0, facets: [] }
  const local = collectionLocal(storage)
  const facets = new Map((base && base.facets || []).map(f => [f.questionBankId, { ...f }]))
  for (const [rows, sign] of [[local.before, -1], [local.after, 1]]) {
    for (const row of rows) {
      if (!localLearning.matchesCollection(row, {})) continue
      result.total += sign
      const facet = facets.get(row.questionBankId) || { subjectId: row.subjectId, subjectName: row.subjectName,
        questionBankId: row.questionBankId, questionBankName: row.questionBankName, count: 0, availableCount: 0 }
      if (row.available && facet.availableCount != null) facet.availableCount += sign
      if (row.lastOutcome === 'CORRECT') facet.lastCorrectCount = (facet.lastCorrectCount || 0) + sign
      facet.count += sign
      facets.set(row.questionBankId, facet)
    }
  }
  result.facets = Array.from(facets.values()).filter(f => f.count > 0)
  return result
}
function getOverview(storage) { bind(storage); return localLearning.overview(overviewBase || state.overview, localLearning.snapshots(storage, true)) }
function getCatalogPage(options) { return cache.read(queryKey('banks', bankQuery(options))) }
function getSubjectPage(page) { return cache.read(queryKey('subjects', subjectQuery(activeStorage, page))) }
function getResourceState(name, query) { return cache.read(queryKey(name, name === 'recommendations' ? Object.assign({}, query, catalogFilters.query(activeStorage)) : query || {})) }
function getAnnouncements(storage) { bind(storage); return enabled ? state.announcements.length ? state.announcements : state.announcementPreview ? [state.announcementPreview] : [] : [] }
function getAnnouncementPreview(storage) { bind(storage); return enabled ? state.announcementPreview || null : null }
function getRecommendations(storage) { bind(storage); return state.recommendations }
function getRecommendationPage(storage) { bind(storage); return { page: state.recommendationPage, total: state.recommendationTotal } }
function getAnnouncementTotal(storage) { bind(storage); return state.announcementTotal }
function getBankMeta(id) { return state.banks.find(b => b.id === id) || null }
function invalidateLearning() { ['overview:', 'statistics:', 'days:', 'recent:', 'subjects:', 'banks:', 'chapters:', 'collection'].forEach(cache.invalidate) }
function refresh(storage, kind, options) {
  if (!enabled) return Promise.resolve()
  const user = bind(storage)
  const settings = options || {}
  if (kind === 'catalog') return refreshCatalog(storage, settings)
  if (kind === 'home') return Promise.allSettled([refreshOverview(storage, settings), refreshAnnouncementList(storage, settings), require('./preference-repository.js').refreshPreferences(storage)])
  if (!user) return Promise.resolve()
  if (kind === 'profile') return Promise.all([refreshProfile(storage, settings), require('./preference-repository.js').refreshPreferences(storage)])
  if (kind === 'stats') return refreshStatistics(storage, settings)
  if (kind === 'collection') return refreshCollection(storage, settings)
  if (kind === 'recent') return refreshRecent(storage, settings)
  if (kind === 'announcements') return refreshAnnouncements(storage, settings)
  if (kind === 'announcementList') return refreshAnnouncementList(storage, settings)
  return Promise.resolve()
}
function mapQuestion(q) {
  const type = ({ SINGLE_CHOICE: 'single', MULTIPLE_CHOICE: 'multiple', TRUE_FALSE: 'judge', FILL_BLANK: 'fill', SHORT_ANSWER: 'short', MARKDOWN: 'document' })[q.type] || q.type || 'single'
  const options = type === 'judge' ? [{ key: 'true', label: 'A', text: '正确' }, { key: 'false', label: 'B', text: '错误' }] : (q.options || []).map((o) => ({ key: o.key, label: o.key, text: o.content === undefined ? o.text : o.content }))
  return { id: q.id, bankId: q.questionBankId, chapterId: q.chapterId, revisionId: q.revisionId, type, isMultiple: type === 'multiple', isJudge: type === 'judge', isFillBlank: type === 'fill', isShortAnswer: type === 'short', isDocument: type === 'document', blankCount: q.blankCount || 0, blanks: q.blanks || [], blankMatch: q.blankMatch || {}, material: q.material || null, scoringPoints: q.scoringPoints || [], assetIds: q.assetIds || [], imagePaths: q.imagePaths || [], typeText: ({ single: '单选题', multiple: '多选题', judge: '判断题', fill: '填空题', short: '简答题', document: 'Markdown 文档' })[type], contentFormat: q.contentFormat || 'PLAIN_TEXT', presentation: q.presentation || 'STANDARD', codeLanguage: q.codeLanguage || 'text', stem: q.stem || '', options, answerKeys: typeof q.correctValue === 'boolean' ? [String(q.correctValue)] : q.correctAnswer || [], referenceAnswer: q.referenceAnswer || '', explanation: q.explanation || '', available: q.available !== false, complete: q.view !== 'summary', subjectId: q.subjectId || '', subjectName: q.subjectName || '', bankName: q.questionBankName || '' }
}
function cacheQuestions(questions) { questions.forEach((q) => {
  const mapped = mapQuestion(q)
  if (mapped.complete || !state.questions[mapped.id]) {
    const key = require('./content-revisions.js').revisionKey(q)
    state.questionRevisions[key] = mapped
    state.questions[mapped.id] = mapped
  }
}) }
async function loadQuestion(storage, id, options) {
  const context = scopeKey(authRepository.getAuth(storage))
  const snapshot = await require('./content-revisions.js').latest(storage, id)
  const item = snapshot.items[0], grading = options && options.reveal ? await require('./answer-vault.js').read(storage, item.gradingRef, item.question) : {}
  if (scopeKey(authRepository.getAuth(storage)) !== context) return
  const complete = Object.assign({}, item.question, grading)
  cacheQuestions([complete])
  const question = state.questions[id]
  if (!question) return
  const assets = require('./question-assets.js')
  const imagePaths = await assets.load(storage, question.assetIds)
  const materialImages = question.material ? await assets.load(storage, question.material.assetIds) : []
  if (scopeKey(authRepository.getAuth(storage)) !== context) return
  question.imagePaths = imagePaths
  if (question.material) question.material.imagePaths = materialImages
  return question
}
function getSubjectSummaries() {
  bind(activeStorage)
  return state.subjects.map((s, i) => {
    const banks = state.banks.filter(b => b.subjectId === s.id)
    const count = s.questionCount == null ? banks.reduce((sum, b) => sum + questionCount(b), 0) : s.questionCount
    const bankCount = s.bankCount == null ? banks.length : s.bankCount
    return { id: s.id, name: s.name, description: s.description, progress: s.progress || null,
      theme: ['chinese','mental','english'][i % 3], shortName: s.name.slice(0,1), order: i, banks: banks.map(bankMeta),
      bankCount, questionCount: count, bankText: `${bankCount} 个题库`, questionText: `${count} 道题目`, detailUrl: `/page/bank-detail/index?subjectId=${s.id}` }
  })
}
function questionCount(bank) { return Number(bank.activeQuestionCount === undefined ? bank.questionCount : bank.activeQuestionCount) || 0 }
function bankMeta(b) { const s = state.subjects.find((s) => s.id === b.subjectId) || {}; return { id: b.id, subjectId: b.subjectId, subjectName: b.subjectName || s.name || '', progress: b.progress || null, name: b.name, questionCount: questionCount(b), questionText: `${questionCount(b)} 题`, practiceUrl: `/page/practice/index?subjectId=${b.subjectId}&bankId=${b.id}` } }
function getSubjectDetail(id) { const subject = getSubjectSummaries().find((s) => s.id === id); return subject ? Object.assign({}, subject, { bankBadgeText: subject.bankText, questionBadgeText: subject.questionText }) : null }
function getCatalogStats() { const s = getSubjectSummaries(); const overview = state.overview; return { version: '1.0.0', subjectCount: overview ? overview.subjectCount : s.length, bankCount: overview ? overview.bankCount : state.banks.length, questionCount: overview ? overview.totalCount : s.reduce((n, s) => n+s.questionCount, 0) } }
function getBankQuiz(subjectId, bankId) { const s = getSubjectDetail(subjectId); const bank = s && s.banks.find((b) => b.id === bankId); return bank ? { subjectId, subjectName: s.name, bankId, bankName: bank.name, title: `${s.name} · ${bank.name}`, questions: Object.values(state.questions).filter((q) => q.bankId === bankId), questionCount: bank.questionCount, storageKey: '', sharePath: bank.practiceUrl } : null }
function getSubjectQuiz(id) { const s = getSubjectDetail(id); return s ? { subjectId: id, subjectName: s.name, bankId: '', bankName: '全部题库', title: s.name, questions: Object.values(state.questions).filter((q) => s.banks.some((b) => b.id === q.bankId)), questionCount: s.questionCount, storageKey: '' } : null }
function getQuestionIndex() { bind(activeStorage); const index = {}; Object.values(state.questions).forEach((q) => { const b = state.banks.find((b) => b.id === q.bankId); const s = b && state.subjects.find((s) => s.id === b.subjectId); index[q.id] = { id: q.id, question: q, bankId: q.bankId, bankName: q.bankName || b && b.name || '', subjectId: q.subjectId || s && s.id || '', subjectName: q.subjectName || s && s.name || '' } }); return index }
function findQuestionEntries(ids) { const index = getQuestionIndex(); return ids.map((id) => index[id]).filter(Boolean) }
function getFavorites(storage) { bind(storage); return { ids: state.favorites.map((q) => q.questionId) } }
function getWrongBook(storage) { bind(storage); const result = {}; state.wrong.concat(state.mastered, localLearning.wrong(overviewBase || {}, localLearning.snapshots(storage, true))).forEach((q) => { result[q.questionId] = { wrongCount: q.wrongCount, rightCount: q.rightCount, mastered: q.lastOutcome === 'CORRECT', updatedAt: Date.parse(q.lastPracticedAt) || 0 } }); return result }
function getDailyLog(storage, period = 'WEEK') {
  bind(storage)
  // 日明细还在加载时不展示“没有练习”。已返回的空数组才是有效的空记录。
  if (!state.days[period]) return null
  const result = {}
  for (const day of localLearning.days(state.days[period], localLearning.snapshots(storage))) {
    result[day.date] = {
      answered: day.answeredCount, correct: day.correctCount, objectiveAnswered: day.objectiveAnsweredCount,
      seconds: day.durationSeconds, sessions: day.practiceCount
    }
  }
  return result
}
function getStudyTime(storage) { const overview = getOverview(storage); return { totalSeconds: overview.durationSeconds || 0, sessionCount: overview.practiceCount || 0 } }
function getStatistics(storage, period) { bind(storage); return localLearning.statistics(period ? state.periodStatistics[period] : state.statistics, localLearning.snapshots(storage)) }
function getProgress(storage) {
  bind(storage)
  const result = {}
  state.banks.forEach(bank => { if (bank.progress) result[bank.id] = Object.assign({ total: questionCount(bank), answers: {}, updatedAt: 0 }, bank.progress) })
  return result
}
function getRecent(storage) { bind(storage); return state.recent.length ? state.recent : state.overview && state.overview.recentSession ? [state.overview.recentSession] : [] }
function getHistory(storage) { bind(storage); return state.history }
function getScopeMeta(id) { const b = state.banks.find((b) => b.id === id); const s = getSubjectDetail(b ? b.subjectId : id); if (!s) return null; return { scopeKey: id, subjectId: s.id, bankId: b ? b.id : '', title: b ? b.name : s.name, description: s.name, url: `/page/practice/index?subjectId=${s.id}&bankId=${b ? b.id : (s.banks[0] || {}).id || ''}` } }
function discardCollection(kind, currentPageKey) {
  cache.invalidate('collection:' + kind + ':', true, currentPageKey)
  if (!currentPageKey) cache.invalidate(queryKey('collectionSummary', { kind }), true)
  state.collectionPages = Object.fromEntries(Object.entries(state.collectionPages).filter(([key]) => !key.startsWith(kind + ':')))
}
async function writeFavorite(storage, method, path, token) {
  const sameSession = () => !!token && authRepository.getAuth(storage).token === token
  if (!sameSession()) throw new Error('账号已切换，请重新打开收藏本')
  bind(storage)
  checked(await api.request(method, path, undefined, { token, shouldSend: sameSession, idempotencyKey: api.uuid() }))
  if (!sameSession()) throw new Error('账号已切换，请重新打开收藏本')
}
function setQuestionFavorite(storage, id, value, token = authRepository.getAuth(storage).token, subjectId) {
  const user = bind(storage)
  return writeFavorite(storage, value ? 'PUT' : 'DELETE', `/me/favorites/${encodeURIComponent(id)}`, token).then(() => {
    if (bind(storage) !== user || sessionToken !== token) return { value, favorites: { ids: [] } }
    runInAction(() => {
      const subject = subjectId || (state.questions[id] && state.questions[id].subjectId)
      state.favorites = state.favorites.filter(q => q.questionId !== id).concat(value ? [{ questionId: id, subjectId: subject }] : [])
      invalidateLearning()
      if (!value) discardCollection('FAVORITE')
    })
    return { value, favorites: getFavorites(storage) }
  })
}
function addQuestionFavorite(storage, id, subjectId) { return setQuestionFavorite(storage, id, true, undefined, subjectId) }
function removeQuestionFavorite(storage, id, token) { return setQuestionFavorite(storage, id, false, token) }
function toggleQuestionFavorite(storage, id) { bind(storage); return setQuestionFavorite(storage, id, !state.favorites.some(q => q.questionId === id)) }
function removeQuestionFavorites(storage, ids) { return ids.reduce((p, id) => p.then(() => removeQuestionFavorite(storage, id)), Promise.resolve()) }
// 分科清空使用独立路径。旧版服务端也不会误把它当作全量清空。
async function clearWrongBook(storage, token, subjectId) {
  const sameSession = () => !!token && authRepository.getAuth(storage).token === token
  if (!subjectId) throw new Error('请选择科目')
  if (!sameSession()) throw new Error('账号已切换，请重新打开错题本')
  bind(storage)
  const overview = localLearning.snapshots(storage, true).length ? await refreshOverview(storage, { force: true }) : {}
  if (!sameSession()) throw new Error('账号已切换，请重新打开错题本')
  if (!overview || localLearning.hasPendingReview(storage, overview, subjectId)) throw new Error('错题还在同步，请稍后再清空')
  checked(await api.request('DELETE', '/me/subjects/' + encodeURIComponent(subjectId) + '/wrong-questions', undefined, { token, shouldSend: sameSession, idempotencyKey: api.uuid() }))
  if (!sameSession()) throw new Error('账号已切换，请重新打开错题本')
  runInAction(() => {
    invalidateLearning()
    discardCollection('WRONG')
    state.wrong = state.wrong.filter(row => row.subjectId !== subjectId)
    state.mastered = state.mastered.filter(row => row.subjectId !== subjectId)
  })
  // 清空已成功，刷新失败不重复提交删除请求。
  await refreshOverview(storage, { force: true }).catch(() => null)
}
async function clearFavorites(storage, token, subjectId) {
  if (!subjectId) throw new Error('请选择科目')
  await writeFavorite(storage, 'DELETE', '/me/subjects/' + encodeURIComponent(subjectId) + '/favorites', token)
  if (authRepository.getAuth(storage).token !== token) return
  runInAction(() => {
    invalidateLearning()
    discardCollection('FAVORITE')
    state.favorites = state.favorites.filter(row => row.subjectId !== subjectId)
  })
  await refreshOverview(storage, { force: true }).catch(() => null)
}
// 首页的搜索结果只有 subjectId。复用同一筛选范围的科目列表，避免逐题查详情。
async function visibleSearchHits(items, selection, generation) {
  const pending = new Set(items.map(item => item.subjectId).filter(Boolean))
  if (!pending.size) return items
  const first = getSubjectPage(1)
  const visible = new Set()
  if (first.data && first.data.total <= 20 && Date.now() - first.at < TTL.catalog) {
    first.data.items.forEach(item => visible.add(item.id))
  } else {
    for (let page = 1; pending.size && generation === catalogGeneration; page++) {
      const query = { ...selection, page, pageSize: 100 }
      const batch = await cache.load(queryKey('subjects:search', query), TTL.catalog, () => get('/subjects', query))
      if (!batch) break
      for (const item of batch.items) {
        pending.delete(item.id)
        if (catalogFilters.matches(item.categories, selection)) visible.add(item.id)
      }
      if (page * query.pageSize >= batch.total || batch.items.length < query.pageSize) break
    }
  }
  return items.filter(item => visible.has(item.subjectId))
}
async function searchQuestions(storage, keyword, page, kind) {
  const user = bind(storage)
  const context = scopeKey(authRepository.getAuth(storage))
  const generation = catalogGeneration
  const selection = catalogFilters.query(storage)
  const query = { keyword, page: page || 1, pageSize: 20, ...(kind ? { kind } : {}), ...selection }
  function checkScope() {
    bind(storage)
    if (owner !== user) throw new Error('账号已切换，请重新搜索')
    if (generation !== catalogGeneration || scopeKey(authRepository.getAuth(storage)) !== context || JSON.stringify(selection) !== JSON.stringify(catalogFilters.query(storage))) throw new Error('筛选已变化，请重新搜索')
  }
  const result = await get('/search', query)
  checkScope()
  const items = await visibleSearchHits(result.items || [], selection, generation)
  checkScope()
  return { total: result.total <= query.pageSize ? items.length : result.total, page: result.page,
    hasMore: query.page * query.pageSize < result.total,
    items: items.map(item => Object.assign({}, item, {
      questionId: item.id, stem: item.title, typeText: { SUBJECT: '科目', BANK: '题库', CHAPTER: '章节', QUESTION: '题目' }[item.kind], sourceText: item.summary
    })) }
}
function getProfile(storage) { bind(storage); return state.profile }
function getColleges() { return state.colleges }
function loadColleges(storage, page) {
  return resource(storage, 'colleges', { page: page || 1, pageSize: 100 }, TTL.colleges, '/colleges', data => { state.colleges = page > 1 ? mergeById(state.colleges, data.items) : data.items })
}
function loadMajors(id, page) {
  return resource(activeStorage, 'majors:' + id, { page: page || 1, pageSize: 100 }, TTL.colleges, `/colleges/${id}/majors`, null).then(data => data || { items: [], total: 0, page: 1, pageSize: 100 })
}
function saveProfile(storage, patch) {
  const profile = getProfile(storage)
  if (!profile) return Promise.reject(new Error('请先刷新账号资料'))
  const user = owner
  return mutate('PUT', '/me/profile', Object.assign({ expectedVersion: profile.version, nickname: profile.nickname }, patch)).then(() => {
    if (bind(storage) !== user) throw new Error('账号已切换，请重新查看资料')
    reset(); api.cancelReads()
    return refreshProfile(storage, { force: true }).then(result => { scope = scopeKey(authRepository.getAuth(storage)); return result })
  })
}
module.exports = { searchQuestions, addQuestionFavorite, removeQuestionFavorite, getBankMeta, invalidateLearning, enable, isEnabled, bind, refresh, refreshCatalog, refreshProfile, mapQuestion, cacheQuestions, loadQuestion, getSubjectSummaries, getSubjectDetail, getCatalogStats, getBankQuiz, getSubjectQuiz, getQuestionIndex, findQuestionEntries, getFavorites, getWrongBook, getDailyLog, getStudyTime, getStatistics, getProgress, getRecent, getHistory, getScopeMeta, toggleQuestionFavorite, removeQuestionFavorites, clearWrongBook, clearFavorites, getProfile, getColleges, loadMajors, saveProfile }
module.exports.getAnnouncements = getAnnouncements
module.exports.getAnnouncementPreview = getAnnouncementPreview
module.exports.getRecommendations = getRecommendations
Object.assign(module.exports, { getRecommendationPage, refreshRecommendations })
function invalidateCatalogFilters(next) {
  if (!next) return null
  catalogGeneration++
  ;['subjects:', 'subject:', 'banks:', 'bank:', 'chapters:', 'recommendations:'].forEach(cache.invalidate)
  runInAction(() => { state.subjects = []; state.catalogSubjectIds = []; state.banks = []; state.chapters = {}; state.recommendations = []; state.recommendationPage = 0; state.recommendationTotal = 0 })
  api.cancelReads()
  return next
}
module.exports.setCatalogFilters = function (storage, patch, options) { return invalidateCatalogFilters(catalogFilters.save(storage, patch, options)) }
module.exports.toggleCatalogFilters = function (storage) { return invalidateCatalogFilters(catalogFilters.toggle(storage)) }
module.exports.getChapters = getChapters

Object.assign(module.exports, { refreshOverview, refreshSubjects, refreshBanks, refreshAnnouncements, refreshRecent, refreshCollection, refreshStatistics, getOverview, getCollection, getCollectionSummary, getCatalogPage, getSubjectPage, getResourceState, getAnnouncementTotal, loadColleges, loadSubject, loadBank, loadChapters, previewPracticeScope, getScopePreview })

module.exports.getAnnouncementIndex = storage => { bind(storage); return state.announcementIndex }
Object.assign(module.exports, { refreshFeedbackSummary, getFeedbackSummary, invalidateFeedbackSummary })

module.exports.releaseQuestion = function (id) {
  for (const q of Object.values(state.questionRevisions)) if (q.id === id) { require('./answer-vault.js').release([q]); q.complete = false }
}

// 分享直达只补入当前题库所属科目，不能把其它历史记录带回目录。
module.exports.getCatalogSubjects = directBankId => getSubjectSummaries().filter(subject =>
  state.catalogSubjectIds.includes(subject.id) || (directBankId && subject.banks.some(bank => bank.id === directBankId)))
