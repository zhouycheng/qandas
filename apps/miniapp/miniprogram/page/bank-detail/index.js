const navigation = require('../../utils/navigation.js')
const { withPageLifecycle } = require('../../utils/page-lifecycle.js')
const { BankDetailViewModel } = require('../../viewmodels/bank-detail-viewmodel.js')
const { createWxStorageAdapter } = require('../../utils/wx-storage.js')
const filters = require('../../repositories/catalog-filters.js')
const remote = require('../../repositories/remote-data-repository.js')

const guideSteps = [
  { title: '先选学院', text: '默认只显示通用课程。点上方「选择学院」查找专业课。' },
  { title: '再选专业', text: '先选学院，再选对应专业。没有专业选项时，可直接选年级。' },
  { title: '选择年级', text: '年级可以单独选。筛选自动保存，点「重置筛选」可清空条件。' },
  { title: '挑选题库', text: '左侧选科目，右侧点章节练习。科目有多个题库时，点「整科练习」，展开「选择题库」勾选。' }
]

Page(withPageLifecycle({
  customHeader: true,
  data: Object.assign(BankDetailViewModel.getInitialData(), {
    foldedBanks: {}, panelScrollTop: 0, railAnchor: '', sheetBanksOpen: false,
    searchFocus: false, searchScrollTop: 0,
    guideSteps, guideStep: null,
    filterToggle: { enabled: false, restoring: false }, hasFilters: false,
    filterColleges: [filters.NO_COLLEGE], filterMajors: [filters.NO_MAJOR],
    filterGrades: filters.GRADES, filterCollegeIndex: 0, filterMajorIndex: 0, filterGradeIndex: 0, filterError: ''
  }),

  isOpeningPractice: false,

  hasLoadedOnce: false,

  onLoad(options) {
    if (wx.showShareMenu) wx.showShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] })
    this.routeSubjectId = options && options.subjectId || ''
    this.routeBankId = options && options.bankId || ''
    this.routeChapterId = options && options.chapterId || ''
    this.locateSubject = !!(this.routeSubjectId || this.routeBankId)
    this.viewModel = new BankDetailViewModel({
      storage: createWxStorageAdapter()
    })
  },

  onShow() {
    this.isOpeningPractice = false
    this.syncTabBar()
    const app = getApp()
    const target = app && app.consumePendingBankTarget ? app.consumePendingBankTarget()
      : { subjectId: app && app.consumePendingSubjectId ? app.consumePendingSubjectId() : '' }
    if (target.subjectId || target.bankId || target.intent === 'test') {
      this.handleSearchClear()
      this.resetPanel()
      this.viewModel.mockSelection = target.intent === 'test'
      this.setData({ mockSelection: this.viewModel.mockSelection })
      this.routeSubjectId = target.subjectId || ''
      this.routeBankId = target.bankId || ''
      this.routeChapterId = target.chapterId || ''
      this.chapterLocated = false
      this.viewModel.directBankId = ''
      this.locateSubject = true
    }
    this.showSavedFilters(filters.read(this.viewModel.storage))
    // 只在首次进入页面时读确认状态，切回题库时保留当前步骤。
    if (this.data.guideStep === null) this.setData({ guideStep: filters.shouldShowGuide(this.viewModel.storage) ? 1 : 0 })
    this.loadFilters()
    return this.refreshCatalog()
  },

  syncTabBar() {
    const tabBar = typeof this.getTabBar === 'function' && this.getTabBar()
    if (tabBar && tabBar.setSelected) tabBar.setSelected('page/bank-detail/index')
  },

  async refreshCatalog(options) {
    const request = this.catalogRequest = (this.catalogRequest || 0) + 1
    const stale = () => this._pageUnloaded || request !== this.catalogRequest
    const subjectId = this.routeSubjectId || this.data.subjectId
    const bankId = this.routeBankId
    if (bankId) this.setData({ catalogLoading: true, catalogSwitching: false, catalogError: '' })
    else if (!this.hasLoadedOnce) this.applyViewModelResult(this.viewModel.load(subjectId))
    this.hasLoadedOnce = true
    try {
      const result = bankId ? await this.viewModel.openPublicBank(bankId, options) : await this.viewModel.refreshRemote(subjectId, options)
      if (stale() || !result) return
      this.applyViewModelResult(result)
      if (result.data && !result.data.catalogError) this.routeSubjectId = result.data.subjectId || ''
      this.revealRouteSubject()
      if (bankId && this.routeChapterId && !this.chapterLocated) {
        const sheet = await this.viewModel.openBankConfig(this.data.subjectId, bankId, this.routeChapterId)
        if (stale()) return
        this.chapterLocated = true
        this.applyViewModelResult(sheet)
      }
      const keyword = this.data.searchKeyword
      if (keyword && keyword.trim() && !this.data.searchLoading) await this.runSearch(keyword)
      if (stale()) return
      const pending = await this.viewModel.restorePendingPractice()
      if (!stale()) this.applyViewModelResult(pending)
    } catch (error) {
      if (!stale()) this.setData({ catalogLoading: false, catalogSwitching: false, catalogError: error.message || '题库加载失败' })
    }
  },

  revealRouteSubject() {
    if (!this.locateSubject || !this.data.subjectId) return
    this.locateSubject = false
    this.setData({ railAnchor: 'subject-' + this.data.subjectId })
  },

  showSavedFilters(value) {
    const options = (rows, id, label) => id && !rows.some(row => row.id === id) ? rows.concat({ id, name: label }) : rows
    const stored = this.viewModel.storage.get(filters.KEY) || {}
    const colleges = options(this.data.filterColleges, value.collegeId, stored.collegeName || '已选学院')
    const majors = options(this.data.filterMajors, value.majorId, stored.majorName || '已选专业')
    this.setData({ filterColleges: colleges, filterMajors: majors, filterToggle: filters.toggleState(this.viewModel.storage),
      hasFilters: !!(value.collegeId || value.majorId || value.grade),
      filterCollegeIndex: Math.max(0, colleges.findIndex(row => row.id === value.collegeId)),
      filterMajorIndex: Math.max(0, majors.findIndex(row => row.id === value.majorId)), filterGradeIndex: value.grade || 0 })
  },

  async loadFilters() {
    const request = this.filterRequest = (this.filterRequest || 0) + 1
    try {
      const result = await filters.options(this.viewModel.storage)
      if (this._pageUnloaded || request !== this.filterRequest) return
      this.setData({ filterColleges: result.colleges, filterMajors: result.majors, filterGrades: filters.GRADES,
        filterCollegeIndex: Math.max(0, result.colleges.findIndex(item => item.id === result.value.collegeId)),
        filterMajorIndex: Math.max(0, result.majors.findIndex(item => item.id === result.value.majorId)),
        filterGradeIndex: result.value.grade || 0, filterError: '' })
      if (result.invalid) {
        this.viewModel.beginFilterRefresh()
        remote.setCatalogFilters(this.viewModel.storage, result.value, { clearPrevious: true })
        this.showSavedFilters(result.value)
        wx.showToast({ title: '已清理失效分类，请重新选择', icon: 'none' })
        return this.routeBankId ? this.refreshCatalog() : this.refreshFilteredCatalog()
      }
    } catch (error) {
      if (!this._pageUnloaded && request === this.filterRequest) this.setData({ filterError: error.message })
    }
  },

  showFilterGuide() { this.setData({ guideStep: 1 }) },
  handleGuidePrevious() {
    if (this.data.guideStep > 1) this.setData({ guideStep: this.data.guideStep - 1 })
  },
  handleGuideNext() {
    const step = this.data.guideStep
    if (step && step < guideSteps.length) this.setData({ guideStep: step + 1 })
  },
  handleGuideAcknowledge() {
    if (!this.data.guideStep) return
    if (!filters.acknowledgeGuide(this.viewModel.storage)) {
      wx.showToast({ title: '确认未保存，请重试', icon: 'none' })
      return
    }
    this.setData({ guideStep: 0 })
  },

  changeFilters(patch) {
    try {
      this.viewModel.beginFilterRefresh()
      const value = patch ? remote.setCatalogFilters(this.viewModel.storage, patch) : remote.toggleCatalogFilters(this.viewModel.storage)
      if (!value) return this.viewModel.cancelFilterRefresh()
      if (!patch || patch.collegeId !== undefined && !value.majorId) this.setData({ filterMajors: [this.data.filterMajors[0]] })
      this.showSavedFilters(value)
      if (this.data.guideStep && patch) {
        // 只在真实筛选保存成功后推进，手动翻页不会改变筛选。
        let step
        if (patch.collegeId !== undefined) step = value.collegeId ? 2 : 1
        else if (patch.majorId !== undefined) step = value.majorId ? 3 : 2
        else step = value.grade ? 4 : 3
        this.setData({ guideStep: step })
      }
      this.loadFilters()
      return this.refreshFilteredCatalog()
    } catch (error) { this.viewModel.cancelFilterRefresh(); wx.showToast({ title: error.message || '筛选保存失败', icon: 'none' }) }
  },

  refreshFilteredCatalog() {
    const keyword = this.data.searchKeyword || ''
    this.resetPanel()
    this.routeBankId = ''; this.routeSubjectId = ''; this.routeChapterId = ''
    this.viewModel.directBankId = ''
    const selected = this.data.subjectId
    this.viewModel.remotePage = 1
    this.viewModel.remoteSubjectPage = 1
    this.setData({ catalogSwitching: true })
    this.prepareSearch(keyword)
    const searchVersion = this.searchVersion
    const request = this.catalogRequest = (this.catalogRequest || 0) + 1
    return this.viewModel.refreshRemote(selected, { force: true }).then(async result => {
      if (this._pageUnloaded || request !== this.catalogRequest) return
      this.applyViewModelResult(result)
      if (keyword.trim() && searchVersion === this.searchVersion) await this.runSearch(keyword)
    }).catch(error => {
      if (this._pageUnloaded || request !== this.catalogRequest) return
      if (searchVersion === this.searchVersion) this.setData({ searchLoading: false, searchError: error.message || '筛选读取失败' })
      this.setData({ catalogSwitching: false, catalogError: error.message || '筛选读取失败' })
    })
  },

  handleFilterToggle() { if (this.data.filterToggle.enabled) return this.changeFilters() },
  handleMajorHint() { if (!this.data.filterCollegeIndex) wx.showToast({ title: '请先选择学院', icon: 'none' }) },
  handleCollegeFilter(event) { const item = (this.data.filterColleges || [])[Number(event.detail.value)]; if (item) return this.changeFilters({ collegeId: item.id, collegeName: item.name }) },
  handleMajorFilter(event) { const item = (this.data.filterMajors || [])[Number(event.detail.value)]; if (item) return this.changeFilters({ majorId: item.id, majorName: item.name }) },
  handleGradeFilter(event) { return this.changeFilters({ grade: Number(event.detail.value) || null }) },

  onShareAppMessage() {
    return this.viewModel.getShareMessage(this.data.subjectId, this.routeBankId)
  },

  onShareTimeline() { const share = this.onShareAppMessage(); return { title: share.title, query: (share.path.split('?')[1] || '') } },

  resetPanel() {
    // 交替写入接近零的值，让原生滚动区在连续切科时也能回顶。
    this.applyViewModelResult({ data: { foldedBanks: {}, panelScrollTop: this.data.panelScrollTop ? 0 : 0.01, railAnchor: '' } })
  },

  handleGroupToggle(event) {
    const id = event.currentTarget.dataset.id
    if (!this.data.showBankTitles || !this.data.chapterGroups.some(group => group.id === id && !group.wholeBank)) return
    const folded = this.data.foldedBanks
    this.setData({ foldedBanks: { ...folded, [id]: !folded[id] } })
  },

  handleRequestCourse() {
    this.applyViewModelResult(this.viewModel.requestCourse())
  },

  handleSubjectSwitch(e) {
    const subjectId = e.currentTarget.dataset.subjectId

    if (!subjectId || this.data.catalogSwitching) {
      return
    }

    // 从分享直达单个题库时，点击同一科目仍需展开完整目录。
    if (subjectId === this.data.subjectId && !this.routeBankId) {
      return
    }

    this.routeBankId = ''; this.routeSubjectId = subjectId; this.viewModel.directBankId = ''
    this.resetPanel()
    this.applyViewModelResult(this.viewModel.switchSubject(subjectId))
    return this.refreshCatalog()
  },

  handleBanksMore() { return this.applyViewModelResult(this.viewModel.loadMoreBanks()) },
  handleSubjectsMore() { if (!this.data.catalogSwitching) return this.applyViewModelResult(this.viewModel.loadMoreSubjects()) },
  handleRetryLoad() { return this.refreshCatalog({ force: true }) },
  handleCatalogErrorRetry() {
    return this.data.filterError ? Promise.all([this.loadFilters(), this.handleRetryLoad()]) : this.handleRetryLoad()
  },
  getRefreshError() { return this.data.catalogError || this.data.filterError || '' },
  onPullDownRefresh() { return Promise.all([this.loadFilters(), this.handleRetryLoad(), remote.refreshFeedbackSummary(this.viewModel.storage)]) },
  onHide() {
    clearTimeout(this.searchTimer)
    this.filterRequest = (this.filterRequest || 0) + 1
    this.catalogRequest = (this.catalogRequest || 0) + 1
    this.practiceRequest = (this.practiceRequest || 0) + 1
    if (this.isOpeningPractice) wx.hideLoading()
    this.searchVersion = (this.searchVersion || 0) + 1
    this.setData({ searchFocus: false, searchLoading: false })
    this.viewModel.closeConfig()
    const pages = getCurrentPages()
    if (pages.length && pages[pages.length - 1].route !== 'page/bank-detail/index') { this.viewModel.mockSelection = false; this.setData({ mockSelection: false }) }
  },
  onUnload() { clearTimeout(this.searchTimer) },

  handleSearchFocus() { this.setData({ searchFocus: true }) },
  handleSearchBlur() { this.setData({ searchFocus: false }) },

  // 在防抖开始时就撤掉旧命中，避免新输入误开上一次的章节。
  prepareSearch(keyword) {
    clearTimeout(this.searchTimer)
    this.failedSearchPage = 1
    this.searchVersion = (this.searchVersion || 0) + 1
    const active = !!keyword.trim()
    this.setData({ ...this.viewModel.clearSearch().data, searchKeyword: keyword,
      searchLoading: active, searchActive: active, searchScrollTop: this.data.searchScrollTop ? 0 : 0.01 })
    return active
  },

  async runSearch(keyword, page = 1) {
    const version = this.searchVersion = (this.searchVersion || 0) + 1
    this.setData({ searchLoading: true, searchError: '' })
    try {
      const result = await this.viewModel.updateSearch(keyword, page)
      if (version === this.searchVersion) this.applyViewModelResult(result)
    } catch (error) {
      if (!this._pageUnloaded && version === this.searchVersion) {
        this.failedSearchPage = page
        this.setData({ searchError: error.message || '搜索失败' })
      }
    } finally {
      if (!this._pageUnloaded && version === this.searchVersion) this.setData({ searchLoading: false })
    }
  },

  handleSearchInput(e) {
    const keyword = e.detail.value
    if (this.prepareSearch(keyword)) this.searchTimer = setTimeout(() => this.runSearch(keyword), 250)
  },
  handleSearchConfirm(e) {
    const keyword = e.detail.value
    if (typeof wx.hideKeyboard === 'function') wx.hideKeyboard({})
    if (this.prepareSearch(keyword)) return this.runSearch(keyword)
  },
  handleSearchClear() { this.prepareSearch('') },
  handleSearchCancel() {
    this.handleSearchClear()
    this.handleSearchBlur()
    if (typeof wx.hideKeyboard === 'function') wx.hideKeyboard({})
  },
  handleSearchRetry() {
    if (!this.data.searchLoading && this.data.searchError) return this.runSearch(this.data.searchKeyword, this.failedSearchPage)
  },

  handleSearchMore() {
    if (this.data.searchLoading || !this.data.searchHasMore) return
    return this.runSearch(this.data.searchKeyword, (this.viewModel.remoteSearchPage || 1) + 1)
  },

  async openPracticeTarget(open, configure) {
    if (this.isOpeningPractice || this.data.catalogSwitching) return
    const request = this.practiceRequest = (this.practiceRequest || 0) + 1
    this.isOpeningPractice = true
    wx.showLoading({ title: open ? '正在读取题目' : '正在准备答题', mask: true })
    try {
      if (open) {
        const result = await open()
        if (request !== this.practiceRequest) return
        if (!result || !result.data || !this.viewModel.sheetTarget) return this.applyViewModelResult(result)
        if (configure && !this.viewModel.mockSelection) {
          this.applyViewModelResult(result)
          return this.refreshSheetScope()
        }
      }
      const launch = await this.viewModel.confirmConfig()
      if (request === this.practiceRequest) this.applyViewModelResult(launch)
    } catch (error) {
      if (request === this.practiceRequest) wx.showToast({ title: error.message || '暂时无法开始，请重试', icon: 'none' })
    } finally {
      if (request === this.practiceRequest) { wx.hideLoading({ noConflict: true }); this.isOpeningPractice = false }
    }
  },
  handleBankOpen(e) { const bank = e.detail.bank; return this.openPracticeTarget(() => this.viewModel.openBankConfig(this.data.subjectId, bank.bankId, bank.chapterId), false) },
  handleBankConfigure(e) { const bank = e.detail.bank; return this.openPracticeTarget(() => this.viewModel.openBankConfig(this.data.subjectId, bank.bankId, bank.chapterId), true) },
  handleSearchResultTap(e) { const d = e.currentTarget.dataset; return this.openPracticeTarget(() => this.viewModel.openBankConfig(d.subjectId, d.bankId, d.chapterId), false) },
  handleSearchConfigure(e) { const d = e.currentTarget.dataset; return this.openPracticeTarget(() => this.viewModel.openBankConfig(d.subjectId, d.bankId, d.chapterId), true) },
  handleStatTap() { return this.openPracticeTarget(() => this.viewModel.openSubjectConfig(this.data.subjectId), true) },
  handleExitMock() { this.viewModel.mockSelection = false; this.setData({ mockSelection: false }); this.handleSheetClose() },

  handleToggleBanks() { this.setData({ sheetBanksOpen: !this.data.sheetBanksOpen }) },

  handleSheetBank(event) {
    this.applyViewModelResult(this.viewModel.setSheetBank(event.currentTarget.dataset.id))
    return this.refreshSheetScope()
  },

  handleSheetMode(e) {
    this.applyViewModelResult(this.viewModel.setSheetMode(e.currentTarget.dataset.value))
  },
  handleSheetFeedback(e) { this.applyViewModelResult(this.viewModel.setSheetFeedback(e.currentTarget.dataset.value)) },
  handleSheetOrder(e) { this.applyViewModelResult(this.viewModel.setSheetOrder(e.currentTarget.dataset.value)) },

  handlePresetSave() { this.applyViewModelResult(this.viewModel.saveSheetPreset()) },
  handleSheetPreset(e) { this.applyViewModelResult(this.viewModel.selectSheetPreset(Number(e.detail.value))) },
  async refreshSheetScope() { const pending = this.viewModel.refreshSheetScope(); this.setData(this.viewModel.buildSheetData()); this.applyViewModelResult(await pending) },
  handleSheetOnlyWrong(e) {
    this.applyViewModelResult(this.viewModel.setSheetOnlyWrong(e.detail.value))
    return this.refreshSheetScope()
  },

  handleSheetClose() {
    this.applyViewModelResult(this.viewModel.closeConfig())
  },

  handleConfigConfirm() {
    if (!this.data.sheetStartDisabled) return this.openPracticeTarget()
  },

  applyViewModelResult(result) {
    if (result && typeof result.then === 'function') {
      return result.then((value) => this.applyViewModelResult(value)).catch((error) => wx.showToast({ title: error.message || '请求失败', icon: 'none' }))
    }
    if (!result) {
      return
    }

    if (result.data) {
      if (result.data.configSheetVisible && !this.data.configSheetVisible) {
        this.setData({ ...result.data, sheetBanksOpen: false })
      } else this.setData(result.data)
    }

    if (result.command) {
      this.handleViewModelCommand(result.command)
    }
  },

  handleViewModelCommand(command) {
    if (command.type === 'toast') {
      wx.showToast({
        title: command.title || '操作失败',
        icon: 'none'
      })
      return
    }

    if (command.type === 'openRouteWithLoading') {
      this.openRouteWithLoading(command.payload)
    }
  },

  openRouteWithLoading(payload) {
    const detail = payload || {}
    return navigation.navigateTo({ url: detail.url })
  }
}))
