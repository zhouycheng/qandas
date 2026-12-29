const { wrongBookView } = require('../models/wrong-book-presentation.js')
const { documentExcerpt } = require('../models/markdown-document.js')
const { defaultPreset } = require('../utils/practice-presets.js')
const { preparePracticeRoute, routeQuery } = require('../repositories/practice-launch.js')
const practiceRepository = require('../repositories/practice-repository.js')

const TYPE_WRONG = 'wrong'
const TYPE_FAVORITE = 'favorite'
const PAGE_SIZE = 5

class WrongBookViewModel {
  constructor({ repository = practiceRepository, storage } = {}) {
    this.repository = repository
    this.storage = storage || { get: () => null, set() {}, remove() {}, keys: () => [] }
    this.state = { type: TYPE_WRONG, subjectId: '', page: 1 }
  }
  static getInitialData() {
    return { title: '错题本', type: TYPE_WRONG, subjects: [], items: [], collectionLoading: true }
  }
  readPreferences() {
    const preferences = this.repository.getPreferences && this.repository.getPreferences(this.storage)
    this.state.readingSize = preferences && preferences.fontSize || 'normal'
    this.state.practiceCount = defaultPreset(preferences || {}).count
  }
  load(options = {}) {
    this.state.type = (options.type || options.tab) === TYPE_FAVORITE ? TYPE_FAVORITE : TYPE_WRONG
    this.state.subjectId = options.subjectId || ''
    this.readPreferences()
    this.resetPage()
    return this.refresh()
  }
  remoteOptions() {
    const favorite = this.state.type === TYPE_FAVORITE
    return { kind: favorite ? 'FAVORITE' : 'WRONG', subjectId: this.state.subjectId || undefined,
      page: this.state.page, chip: 'all', sort: favorite ? 'recent' : 'urgent' }
  }
  resetPage() {
    this.morePromise = null
    this.requested = false
    this.state.page = 1
  }
  refreshRemote(options, append = false) {
    const scope = this.remoteOptions()
    this.requested = true
    const pages = append ? [scope.page] : Array.from({ length: scope.page }, (_, i) => i + 1)
    return Promise.allSettled(pages.map(page => this.repository.refreshRemote(this.storage, 'collection', { ...scope, ...options, page })))
      .then(() => this.refresh())
  }
  loadMore() {
    if (this.morePromise) return this.morePromise
    const view = this.buildViewData()
    if (view.directory || (!view.hasMore && !view.loadMoreError) || view.collectionLoading) return null
    if (!view.loadMoreError) this.state.page++
    const pending = this.refreshRemote({}, true).then(() => {
      if (pending !== this.morePromise) return null
      this.morePromise = null
      return this.refresh()
    })
    this.morePromise = pending
    return pending
  }
  reload() {
    this.resetPage()
    return this.refreshRemote({ force: true })
  }
  projectRemote() { return this.buildViewData() }
  refresh() { return { data: this.buildViewData() } }
  buildViewData() {
    const options = this.remoteOptions()
    const resources = Array.from({ length: this.state.page }, (_, i) =>
      this.repository.getRemoteCollection(this.storage, { ...options, page: i + 1 }))
    const summaryState = this.repository.getRemoteResourceState('collectionSummary', { kind: options.kind })
    const summary = this.repository.getRemoteCollectionSummary(this.storage, options.kind) || {}
    const first = resources[0]
    const last = resources[resources.length - 1]
    const total = first.data && first.data.total || 0
    const rows = new Map()
    for (const resource of resources) for (const item of resource.data && resource.data.items || []) {
      rows.set(item.questionId, item.type === 'MARKDOWN' ? { ...item, stem: documentExcerpt(item.stem) } : item)
    }
    const view = wrongBookView(this.state, Array.from(rows.values()), summary)
    return {
      ...view, page: this.state.page, pageCount: Math.max(1, Math.ceil(total / PAGE_SIZE)),
      collectionLoading: !view.directory && !view.items.length &&
        (summaryState.status === 'loading' || first.status === 'loading' || first.status === 'idle' && !this.requested),
      collectionError: summaryState.error || (!view.directory && first.error) || '',
      loadingMore: !!this.morePromise, loadMoreError: this.state.page > 1 ? last.error || '' : '',
      hasMore: !!view.subject && rows.size < total
    }
  }
  // 确认框打开时固定账号和科目，避免迟到的回调影响另一份记录。
  prepareCollectionChange(questionId, expectedSubject) {
    const favorite = this.state.type === TYPE_FAVORITE
    const { token } = this.repository.getAuth(this.storage)
    const { subject, items } = this.buildViewData()
    if (!token || !subject || (questionId && (!favorite || !items.some(row => row.id === questionId)))) return null
    const matches = current => current && current.id === subject.id && current.count === subject.count
    if (expectedSubject && !matches(expectedSubject)) return null
    return async () => {
      if (this.repository.getAuth(this.storage).token !== token) return null
      if (!matches(this.buildViewData().subject)) throw new Error('题目已更新，请重新确认')
      if (questionId) await this.repository.removeQuestionFavorite(this.storage, questionId, token)
      else if (favorite) await this.repository.clearFavorites(this.storage, token, subject.id)
      else await this.repository.clearWrongBook(this.storage, token, subject.id)
      if (this.repository.getAuth(this.storage).token !== token) return null
      if (!questionId) this.resetPage()
      await this.refreshRemote({ force: true })
      if (this.repository.getAuth(this.storage).token !== token) return null
      if (questionId) this.state.page = Math.min(this.state.page, this.buildViewData().pageCount)
      const title = questionId ? '已取消收藏' : favorite ? '已清空本科目收藏' : '已清空本科目错题'
      return { ...this.refresh(), command: { type: 'toast', title, back: !questionId && !!this.state.subjectId } }
    }
  }
  // 整科练习跨题库、跨分页。单题重练只提交当前题号。
  createPracticeCommand({ id, subjectId } = {}, retry = true) {
    const view = this.buildViewData()
    const toast = title => ({ data: view, command: { type: 'toast', title } })
    const target = subjectId && view.directory ? view.subjects.find(s => s.id === subjectId) : view.subject
    if (!target || (subjectId && target.id !== subjectId)) return toast('当前没有可练习的题目')
    const item = id && view.items.find(row => row.id === id && row.available)
    if (id && !item) return toast('这道题暂不可练习')
    const banks = item ? [item.bankId] : target.bankIds
    if (!banks.length) return toast('当前没有可练习的题目')
    if (banks.length > 100) return toast('本科目超过 100 个题库，请先练习单题')
    const scope = { questionBankId: banks[0], selectionKind: this.remoteOptions().kind, collectionChip: 'all' }
    if (banks.length > 1) scope.questionBankIds = banks
    if (id) scope.questionIds = [id]
    const identity = this.repository.getAuth && this.repository.getAuth(this.storage).token
    const sameAccount = () => !identity || this.repository.getAuth(this.storage).token === identity
    const overrides = id ? { count: 1 } : target.availableCount > 1000 ? { count: target.practiceCount } : undefined
    return preparePracticeRoute(this.storage, this.repository, scope, overrides).then(({ route }) => {
      if (!sameAccount()) return null
      if (scope.questionBankIds) route.bankIds = banks.join(',')
      // “再来一次”会清除预览凭据，单题入口仍须保留所选题目。
      if (id) route.ids = id
      Object.assign(route, { subjectId: target.id, selectionKind: scope.selectionKind, collectionChip: 'all' })
      return { command: { type: 'navigate', url: '/page/practice/index?' + routeQuery(route) } }
    }).catch(async error => {
      if (error.statusCode !== 404) throw error
      if (retry) {
        await this.refreshRemote({ force: true })
        if (!sameAccount()) return null
        if (!id) return this.createPracticeCommand({ subjectId: target.id }, false)
      }
      return { ...this.refresh(), command: { type: 'toast', title: '题库已更新，请重新选择可练习的题目' } }
    })
  }
}

module.exports = { PAGE_SIZE, TYPE_FAVORITE, TYPE_WRONG, WrongBookViewModel }
