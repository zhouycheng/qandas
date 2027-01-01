const navigation = require('../../utils/navigation.js')
const { withPageLifecycle } = require('../../utils/page-lifecycle.js')
const { SubjectListViewModel } = require('../../viewmodels/subject-list-viewmodel.js')
const { createWxStorageAdapter } = require('../../utils/wx-storage.js')
const { getInitialHomeHeaderData } = require('../../utils/home-header.js')
const { refreshFeedbackSummary } = require('../../repositories/remote-data-repository.js')
const { nextHomeChange } = require('../../utils/home-content.js')

Page(withPageLifecycle({
  data: Object.assign(SubjectListViewModel.getInitialData(), getInitialHomeHeaderData()),

  isNavigating: false,

  hasLoadedOnce: false,

  onLoad() {
    if (wx.showShareMenu) wx.showShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] })
    this.updateHeaderLayout()
    this.viewModel = new SubjectListViewModel({
      storage: createWxStorageAdapter()
    })
    this.refresh()
  },

  onResize() {
    this.updateHeaderLayout()
    if (this.data.searchVisible) this.updateSearchAnchor()
  },

  updateHeaderLayout() {
    const windowInfo = typeof wx.getWindowInfo === 'function' ? wx.getWindowInfo() : null
    const menuButton = typeof wx.getMenuButtonBoundingClientRect === 'function' ? wx.getMenuButtonBoundingClientRect() : null
    this.setData(getInitialHomeHeaderData(windowInfo, menuButton))
  },

  updateSky(home) {
    if (this._homeHidden || !home.skyColor || this.skyColor === home.skyColor) return
    this.skyColor = home.skyColor
    const night = home.dayPart === 'evening' || home.dayPart === 'dawn'
    if (wx.setNavigationBarColor) wx.setNavigationBarColor({
      frontColor: night ? '#ffffff' : '#000000', backgroundColor: home.skyColor
    })
    if (wx.setBackgroundColor) wx.setBackgroundColor({ backgroundColorTop: home.skyColor })
    if (wx.setBackgroundTextStyle) wx.setBackgroundTextStyle({ textStyle: night ? 'light' : 'dark' })
  },

  scheduleHomeChange() {
    clearTimeout(this.homeChangeTimer)
    const now = Date.now()
    this.homeChangeTimer = setTimeout(() => {
      if (this._homeHidden || this._pageUnloaded) return
      const { home, exam } = this.viewModel.projectRemote()
      this.applyViewModelResult({ data: { home, exam } })
      this.scheduleHomeChange()
    }, nextHomeChange(now) - now)
    if (this.homeChangeTimer && this.homeChangeTimer.unref) this.homeChangeTimer.unref()
  },

  onShow() {
    this._homeHidden = false
    this.scheduleHomeChange()
    this.isNavigating = false
    this.syncTabBar()

    // 从答题页返回时重新读取进度，保证统计实时
    if (this.hasLoadedOnce && this.viewModel) {
      this.refresh()
    }

    this.hasLoadedOnce = true
  },

  /**
   * 自定义 tabBar 不会自动跟随页面切换，必须由页面 onShow 主动同步选中态。
   * 不写这段的话：从首页跳到题库，底栏仍然高亮「首页」。
   */
  syncTabBar() {
    if (typeof this.getTabBar !== 'function') {
      return
    }

    const tabBar = this.getTabBar()

    if (tabBar && typeof tabBar.setSelected === 'function') {
      tabBar.setSelected('page/subject-list/index')
    }
  },

  noop() {},

  handleContinuePractice() { this.handleContinueTap() },

  handleCommunityTap() { navigation.navigateTo('/page/community-group/index') },

  onShareAppMessage() {
    return this.viewModel.getShareMessage()
  },
  onShareTimeline() { return { title: '题小搭 公开题库' } },

  // 下拉刷新
  getRefreshError() { return this.data.homeRefreshError || this.data.recentError || '' },
  onPullDownRefresh() {
    if (!this.viewModel) {
      wx.stopPullDownRefresh()
      return
    }

    return Promise.all([this.refresh({ force: true }), refreshFeedbackSummary(this.viewModel.storage)])
  },

  refresh(options) {
    this.applyViewModelResult({ data: this.viewModel.projectRemote() })
    const group = typeof this.selectComponent === 'function' && this.selectComponent('#home-community')
    const auth = this.viewModel.repository.getAuth(this.viewModel.storage)
    const settings = { ...options }
    if (!auth.loggedIn) this.announcementCheckedUser = ''
    if (auth.loggedIn && auth.userId !== this.announcementCheckedUser) {
      const check = this.announcementCheck = { token: auth.token, ready: false }
      settings.forceAnnouncements = true
      settings.onAnnouncementsReady = () => {
        if (this.announcementCheck !== check) return
        check.ready = true
        this.openPendingAnnouncement()
      }
    }
    return Promise.all([this.applyViewModelResult(this.viewModel.refreshRemote(settings)), this.loadRecentChoices(options), group && group.refresh(false)])
  },

  onForegroundReady() { this.openPendingAnnouncement() },

  async loadRecentChoices(options) {
    const revision = this.recentRevision = (this.recentRevision || 0) + 1
    const owner = this.viewModel.repository.getAuth(this.viewModel.storage).token
    const sameOwner = this.recentOwner === owner
    this.recentOwner = owner
    this.setData(Object.assign({ recentLoading: true, recentError: '', newPracticeLoading: !!this.newPracticePending }, sameOwner ? {} : { recentSubjects: [], recentColumns: [[], []], recentSelectedSubjectId: '', recentSelectedBankId: '', recentSelectedName: '', recentHasHistory: false, recentLoaded: false }))
    try {
      const result = await this.viewModel.loadRecentChoices(options)
      if (revision !== this.recentRevision || !result) return
      const { subjects, hasHistory } = result
      const subject = subjects.find(item => item.id === this.data.recentSelectedSubjectId) || subjects[0]
      const bank = subject && (subject.banks.find(item => item.id === this.data.recentSelectedBankId) || subject.banks[0])
      this.setData({ recentLoaded: true, recentSubjects: subjects, recentColumns: [subjects.map(item => item.name), subject ? subject.banks.map(item => item.name) : []], recentPickerValue: [Math.max(0, subjects.indexOf(subject)), bank ? subject.banks.indexOf(bank) : 0], recentSelectedSubjectId: subject ? subject.id : '', recentSelectedBankId: bank ? bank.id : '', recentSelectedName: bank ? subject.name + ' · ' + bank.name : '', recentHasHistory: hasHistory })
    } catch (error) {
      if (revision === this.recentRevision) this.setData({ recentError: error.message || '最近练习读取失败' })
    } finally {
      if (revision === this.recentRevision) this.setData({ recentLoading: false })
    }
  },

  handleRecentColumnChange(event) {
    const { column, value } = event.detail
    const selection = this.data.recentPickerValue.slice()
    selection[column] = value
    if (column === 0) selection[1] = 0
    const subject = this.data.recentSubjects[selection[0]]
    if (subject) this.setData({ recentPickerValue: selection, recentColumns: [this.data.recentSubjects.map(item => item.name), subject.banks.map(item => item.name)] })
  },

  handleRecentSelect(event) {
    const [subjectIndex, bankIndex] = event.detail.value
    const subject = this.data.recentSubjects[subjectIndex]
    const bank = subject && subject.banks[bankIndex]
    if (bank) this.setData({ recentPickerValue: [subjectIndex, bankIndex], recentSelectedSubjectId: subject.id, recentSelectedBankId: bank.id, recentSelectedName: subject.name + ' · ' + bank.name })
  },

  handleRecentCancel() {
    const subjectIndex = this.data.recentSubjects.findIndex(item => item.id === this.data.recentSelectedSubjectId)
    const subject = this.data.recentSubjects[subjectIndex]
    if (subject) this.setData({ recentPickerValue: [subjectIndex, Math.max(0, subject.banks.findIndex(item => item.id === this.data.recentSelectedBankId))], recentColumns: [this.data.recentSubjects.map(item => item.name), subject.banks.map(item => item.name)] })
  },

  handleRecentRetry() { return this.loadRecentChoices({ force: true }) },

  async handleNewPractice() {
    if (this.data.recentLoading || this.data.recentError || this.newPracticePending) return
    const subjects = this.data.recentSubjects
    const subject = subjects.find(item => item.id === this.data.recentSelectedSubjectId)
    const choice = subject && subject.banks.find(item => item.id === this.data.recentSelectedBankId)
    if (subjects.length && !choice) return
    const revision = this.recentRevision
    this.newPracticePending = true
    this.setData({ newPracticeLoading: true })
    try {
      const result = await this.viewModel.openNewPractice(choice)
      if (revision === this.recentRevision) this.applyViewModelResult(result)
    } catch (error) {
      if (revision === this.recentRevision) wx.showToast({ title: error.message || '无法开始答题，请重试', icon: 'none' })
    } finally {
      this.newPracticePending = false
      if (!this._pageUnloaded) this.setData({ newPracticeLoading: false })
    }
  },

  handleContinueTap() {
    const lastPractice = this.viewModel.buildResumablePractice()

    if (!lastPractice) {
      wx.showToast({ title: '暂无可继续的练习', icon: 'none' })
      this.applyViewModelResult({ data: this.viewModel.projectRemote() })
      return
    }

    this.applyViewModelResult(this.viewModel.openPractice(lastPractice.url, lastPractice.title))
  },

  // ---------- 倒计时卡 ----------

  /**
   * ViewModel 根据当前身份决定进入登录页或独立倒计时页。
   * 两种情况都走同一个入口，不因为状态不同而分成「看详情」和「去设置」两条路。
   */
  handleExamTap() {
    this.applyViewModelResult(this.viewModel.openExamSettings())
  },

  // ---------- 我的学习空间 ----------

  handleEntryTap(e) {
    const key = e.currentTarget.dataset.key

    if (!key) {
      return
    }

    this.applyViewModelResult(this.viewModel.openEntry(key))
  },

  // ---------- 搜索 ----------

  handleOpenSearch() {
    if (this.data.searchVisible || this.data.announcementSheetVisible) {
      return
    }
    this.announcementCheck = null
    this.updateSearchAnchor(() => this.applyViewModelResult(this.viewModel.openSearch()))
  },

  updateSearchAnchor(onReady) {
    const revision = this.searchAnchorRevision = (this.searchAnchorRevision || 0) + 1
    this.createSelectorQuery().select('.search-box').boundingClientRect(rect => {
      if (!rect || this._pageUnloaded || revision !== this.searchAnchorRevision) return
      this.setData({
        searchAnchorStyle: `left: ${rect.left}px; top: ${rect.top}px; width: ${rect.width}px; height: ${rect.height}px;`,
        searchResultsTop: rect.bottom + 12
      }, onReady)
    }).exec()
  },

  handleSearchInput(e) { this.changeSearchKeyword(e.detail.value) },
  handleSearchClear() { this.changeSearchKeyword('') },

  changeSearchKeyword(value) {
    this.setData({ searchInputValue: value, searchResults: [], searchHasMore: false, searchSearched: false, searchResultCount: 0 })
    this.runSearch(value, value ? 300 : 0)
  },

  handleSearchConfirm(e) {
    this.runSearch(e.detail.value, 0)
  },

  handleSearchKindChange(e) {
    const kind = e.currentTarget.dataset.kind
    const selected = new Set((this.data.searchKind || '').split(',').filter(Boolean))
    if (!kind) selected.clear()
    else if (selected.has(kind)) selected.delete(kind)
    else selected.add(kind)
    const searchKinds = this.data.searchKinds.map(item => Object.assign({}, item, { selected: item.value ? selected.has(item.value) : selected.size === 0 }))
    const searchKind = searchKinds.filter(item => item.selected && item.value).map(item => item.value).join(',')
    this.setData({ searchKind, searchKinds, searchResults: [], searchHasMore: false, searchSearched: false, searchResultCount: 0 })
    this.runSearch(this.searchInputKeyword === undefined ? this.data.searchKeyword : this.searchInputKeyword, 0)
  },

  runSearch(keyword, delay) {
    this.searchInputKeyword = keyword

    if (!this.viewModel.repository.isRemoteEnabled || !this.viewModel.repository.isRemoteEnabled()) return this.applyViewModelResult(this.viewModel.searchQuestions(keyword, this.data.searchKind))
    if (this.searchTimer) clearTimeout(this.searchTimer)
    const revision = (this.searchRevision || 0) + 1
    this.searchRevision = revision
    const execute = () => {
      this.setData({ searchLoading: true })
      Promise.resolve(this.viewModel.searchQuestions(keyword, this.data.searchKind)).then((result) => {
        if (this.searchRevision === revision) this.applyViewModelResult(result)
      }).catch((error) => {
        if (this.searchRevision === revision) wx.showToast({ title: error.message, icon: 'none' })
      }).finally(() => { if (this.searchRevision === revision) this.setData({ searchLoading: false }) })
    }
    if (delay) this.searchTimer = setTimeout(execute, delay)
    else execute()
  },

  handleSearchMore() {
    if (this.data.searchLoading) return
    this.setData({ searchLoading: true })
    const revision = this.searchRevision
    Promise.resolve(this.viewModel.loadMoreSearch()).then((result) => {
      if (this.searchRevision === revision) this.applyViewModelResult(result)
    }).catch((error) => wx.showToast({ title: error.message, icon: 'none' })).finally(() => { if (this.searchRevision === revision) this.setData({ searchLoading: false }) })
  },

  handleSearchClose() {
    this.searchAnchorRevision = (this.searchAnchorRevision || 0) + 1
    this.searchInputKeyword = ''
    this.setData({ searchInputValue: '' })
    if (this.searchTimer) clearTimeout(this.searchTimer)
    this.searchRevision = (this.searchRevision || 0) + 1
    this.setData({ searchLoading: false })
    this.applyViewModelResult(this.viewModel.closeSearch())
  },

  onHide() {
    clearTimeout(this.homeChangeTimer)
    this._homeHidden = true
    this.skyColor = ''
    this.announcementCheck = null
    this.announcementCheckedUser = ''
    this.handleSearchClose()
    this.setData({ selectedAnnouncement: null })
    this.recentRevision = (this.recentRevision || 0) + 1
    this.setData({ newPracticeLoading: false })
  },

  onUnload() {
    clearTimeout(this.homeChangeTimer)
    this.announcementCheck = null
    this.recentRevision = (this.recentRevision || 0) + 1
    if (this.searchTimer) clearTimeout(this.searchTimer)
    this.searchRevision = (this.searchRevision || 0) + 1
  },

  handleSearchResultTap(e) {
    const questionId = e.currentTarget.dataset.id
    const item = (this.data.searchResults || []).find(result => result.id === questionId)

    if (!questionId) {
      return
    }

    this.handleSearchClose()
    if (item && item.kind !== 'QUESTION') {
      this.handleViewModelCommand({ type: 'switchTab', url: '/page/bank-detail/index', target: {
        subjectId: item.subjectId, bankId: item.questionBankId, chapterId: item.chapterId || ''
      } })
      return
    }
    this.applyViewModelResult(this.viewModel.openSearchResult(questionId))
  },

  // ---------- 公告 ----------

  openPendingAnnouncement() {
    const check = this.announcementCheck
    if (!check || !check.ready || !this._viewReady || this._homeHidden || this._pageUnloaded) return
    this.announcementCheck = null
    const auth = this.viewModel.repository.getAuth(this.viewModel.storage)
    if (!auth.loggedIn || auth.token !== check.token || this.announcementCheckedUser === auth.userId) return
    this.announcementCheckedUser = auth.userId
    if (this.data.searchVisible || this.data.announcementSheetVisible) return
    this.announcementOwner = auth.token
    this.applyViewModelResult(this.viewModel.openAnnouncement())
  },

  currentAnnouncement(e) {
    const item = this.data.selectedAnnouncement
    if (!item || this._homeHidden || this._pageUnloaded || !this.data.announcementSheetVisible) return
    if (item.readKey !== e.currentTarget.dataset.key || this.announcementOwner !== this.viewModel.repository.getAuth(this.viewModel.storage).token) return
    return item
  },

  handleAnnouncementContentReady(e) {
    const item = this.currentAnnouncement(e)
    if (item && item.unread) this.applyViewModelResult(this.viewModel.markAnnouncementRead(item))
  },

  handleAnnouncementAcknowledge(e) {
    const item = this.currentAnnouncement(e)
    if (item) this.applyViewModelResult(this.viewModel.acknowledgeAnnouncement(item))
  },

  handleAnnouncementTap() {
    this.announcementCheck = null
    this.announcementCheckedUser = this.viewModel.repository.getAuth(this.viewModel.storage).userId
    this.applyViewModelResult(this.viewModel.openAnnouncementList())
  },

  handleRetryLoad() { return this.refresh({ force: true }) },

  handleAnnouncementClose() { this.applyViewModelResult(this.viewModel.closeAnnouncement()) },

  applyViewModelResult(result) {
    if (result && typeof result.then === 'function') {
      return result.then((value) => this.applyViewModelResult(value)).catch((error) => wx.showToast({ title: error.message || '请求失败', icon: 'none' }))
    }
    if (!result) {
      return
    }

    if (result.data) {
      if (result.data.home) this.updateSky(result.data.home)
      if (this.data.announcementSheetVisible && this.announcementOwner !== this.viewModel.repository.getAuth(this.viewModel.storage).token) {
        this.setData(this.viewModel.closeAnnouncement().data)
      }
      this.setData(result.data)
    }

    if (result.command) {
      this.handleViewModelCommand(result.command)
    }
  },

  choosePractice(command, offset) {
    const start = offset || 0
    const page = command.choices.slice(start, start + 5)
    const hasNavigation = command.choices.length > 5
    wx.showActionSheet({
      itemList: page.map(item => item.label).concat(hasNavigation ? [start + 5 < command.choices.length ? '更多练习' : '返回第一组'] : []),
      success: result => {
        if (result.tapIndex === page.length) return this.choosePractice(command, start + 5 < command.choices.length ? start + 5 : 0)
        const selected = page[result.tapIndex]
        if (selected) this.applyViewModelResult(this.viewModel.openPractice(`/page/practice/index?sessionId=${encodeURIComponent(selected.id)}`, selected.label))
      }
    })
  },

  handleViewModelCommand(command) {
    if (command.type === 'choosePractice') return this.choosePractice(command, 0)

    if (command.type === 'toast') {
      wx.showToast({
        title: command.title || '操作失败',
        icon: 'none'
      })
      return
    }

    if (command.type === 'openRouteWithLoading') {
      this.openRouteWithLoading(command.payload)
      return
    }

    if (command.type === 'switchTab') {
      const app = getApp()
      if (command.target && app && app.setPendingBankTarget) app.setPendingBankTarget(command.target)
      else if (command.subjectId && app && app.setPendingSubjectId) app.setPendingSubjectId(command.subjectId)
      navigation.switchTab({
        url: command.url,
        fail: () => {
          if (command.target && app && app.setPendingBankTarget) app.setPendingBankTarget(null)
          if (command.subjectId && app && app.setPendingSubjectId) app.setPendingSubjectId('')
          wx.showToast({
            title: '页面暂不可用',
            icon: 'none'
          })
        }
      })
    }
  },

  openRouteWithLoading(payload) {
    const detail = payload || {}
    return navigation.navigateTo({ url: detail.url })
  }
}))
