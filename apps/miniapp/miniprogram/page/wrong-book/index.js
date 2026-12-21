const navigation = require('../../utils/navigation.js')
const { withPageLifecycle } = require('../../utils/page-lifecycle.js')
const { WrongBookViewModel } = require('../../viewmodels/wrong-book-viewmodel.js')
const { createWxStorageAdapter } = require('../../utils/wx-storage.js')
const sheetTitles = { stats: '全部科目统计', scope: '选择科目或题库', sort: '排序方式', filter: '筛选客观错题', practice: '选择重练科目' }

function startPractice(page, target = {}) {
  if (page.launch) return
  const result = page.viewModel.createPracticeCommand(target)
  if (!result || !result.then) return page.applyViewModelResult(result)
  const launch = page.launch = {}
  page.setData({ starting: target.id || 'group', sheet: '' })
  return result.then(value => {
    if (page.launch !== launch) return
    page.applyViewModelResult(value)
  }).catch(error => {
    if (page.launch === launch) wx.showToast({ title: error.message || '暂时无法开始练习', icon: 'none' })
  }).finally(() => {
    if (page.launch !== launch) return
    page.launch = null
    page.setData({ starting: '' })
  })
}

Page(withPageLifecycle({
  data: { ...WrongBookViewModel.getInitialData(), sheet: '', panel: '', sheetTitle: '', starting: '', clearing: false },

  onLoad(options) {
    this.viewModel = new WrongBookViewModel({
      storage: createWxStorageAdapter()
    })
    this.applyViewModelResult(this.viewModel.load(options))
  },

  // 从题目详情返回时重新读一遍：可能刚取消过收藏
  onShow() {
    if (!this.viewModel) {
      return
    }

    this.viewModel.readPreferences()
    this.applyViewModelResult(this.viewModel.refresh({}))
    this.applyViewModelResult(this.viewModel.refreshRemote())
  },

  onHide() {
    this.launch = null
    if (this.data.starting || this.data.clearing) this.setData({ starting: '', clearing: false })
  },

  onUnload() { this.launch = null },

  getRefreshError() { return this.data.collectionError },

  onPullDownRefresh() {
    if (!this.viewModel) {
      wx.stopPullDownRefresh()
      return
    }

    if (this.launch || this.data.sheet) return
    return this.applyViewModelResult(this.viewModel.reload())
  },

  applyCollectionChange(result) {
    if (!result) return
    this.applyViewModelResult(result)
    wx.pageScrollTo({ scrollTop: 0, duration: 0 })
    return this.applyViewModelResult(this.viewModel.refreshRemote())
  },

  handleRetryLoad() { return this.applyViewModelResult(this.viewModel.refreshRemote({ force: true })) },

  handleSubjectPick(e) {
    if (this.launch) return
    const { id, bank } = e.currentTarget.dataset
    this.handleCloseSheet()
    if (id === this.data.subjectFilter && (bank || '') === this.data.bankFilter) return
    return this.applyCollectionChange(this.viewModel.setSubject(id, bank))
  },

  handleSheetTap(e) {
    if (this.launch) return
    const sheet = e.currentTarget.dataset.sheet
    this.setData({ sheet, panel: sheet, sheetTitle: sheetTitles[sheet] })
  },

  handleCloseSheet() { this.setData({ sheet: '' }) },

  handleTabTap(e) {
    const key = e.currentTarget.dataset.key
    if (this.launch || this.data.activeChip === key) return
    return this.applyCollectionChange(this.viewModel.setChip(key))
  },

  handleFilterPick(e) {
    const { key } = e.currentTarget.dataset
    if (!this.data.sheet || this.launch) return
    const sort = this.data.sheet === 'sort'
    this.handleCloseSheet()
    if (sort && this.data.sort === key) return
    return this.applyCollectionChange(sort ? this.viewModel.toggleSort() : this.viewModel.setChip(key))
  },

  handleReset() {
    if (!this.launch) return this.applyCollectionChange(this.viewModel.clearFilters())
  },

  handleEmptyAction() {
    if (this.data.collectionError) return this.handleRetryLoad()
    const target = this.data.empty.target
    if (target === 'reset') return this.handleReset()
    if (target === 'catalog') return navigation.switchTab({ url: '/page/bank-detail/index' })
    return this.applyCollectionChange(this.viewModel.setChip(target))
  },

  handlePickMode() {
    if (!this.launch) this.applyViewModelResult(this.viewModel.togglePicking())
  },

  handleClearBook() {
    const favorite = this.data.type === 'favorite'
    if (this.launch || this.data.sheet || !(favorite ? this.data.totalCount : this.data.objectiveCount || this.data.subjectiveCount)) return
    const clear = favorite ? this.viewModel.prepareClearFavorites() : this.viewModel.prepareClearWrongBook()
    this.confirmChange(clear, favorite ? '清空收藏本？' : '清空错题本？', favorite
      ? '将清空所有科目的全部收藏，无法撤销。错题本、练习记录和成绩会保留。'
      : '将清空所有科目的客观错题和主观复习，无法撤销。练习记录、成绩和收藏会保留。', true)
  },

  handleRemoveTap(e) {
    const id = e.currentTarget.dataset.id
    if (this.launch || this.data.type !== 'favorite' || !id) return
    this.confirmChange(this.viewModel.prepareCollectionChange(id), '取消收藏？', '将这道题从收藏本移除，练习记录会保留。', false)
  },

  confirmChange(change, title, content, clearAll) {
    if (!change) return
    const action = this.launch = {}
    const release = () => {
      if (this.launch !== action) return
      this.launch = null
      this.setData({ clearing: false })
    }
    wx.showModal({
      title, content,
      confirmText: clearAll ? '全部清空' : '取消收藏',
      confirmColor: '#d32f45',
      fail: release,
      success: async ({ confirm }) => {
        if (!confirm || this.launch !== action) return release()
        if (clearAll) this.setData({ clearing: true })
        try {
          const result = await change()
          if (this.launch !== action || !result) return
          this.applyViewModelResult(result)
          if (clearAll) wx.pageScrollTo({ scrollTop: 0, duration: 0 })
        } catch (error) {
          if (this.launch === action) wx.showToast({ title: error.message || '操作失败，请重试', icon: 'none' })
        } finally {
          release()
        }
      }
    })
  },

  handleClearPicks() {
    if (!this.launch) this.applyViewModelResult(this.viewModel.clearPicks())
  },

  handleRedo(e) { return startPractice(this, { id: e.currentTarget.dataset.id }) },

  handleStartSubject(e) {
    if (this.data.sheet === 'practice') return startPractice(this, { subjectId: e.currentTarget.dataset.id })
  },

  onReachBottom() { if (!this.data.loadMoreError) return this.handleLoadMore() },

  handleLoadMore() {
    if (this.launch) return
    const pending = this.viewModel.loadMore()
    if (!pending) return
    this.applyViewModelResult(this.viewModel.refresh({}))
    return this.applyViewModelResult(pending)
  },

  handleItemTap(e) {
    const questionId = e.currentTarget.dataset.id

    if (!questionId || this.launch) return
    const row = (this.data.items || []).find(item => item.id === questionId)
    if (row && !row.available) return wx.showToast({ title: '这道题暂不可用', icon: 'none' })
    if (this.data.picking) return this.applyViewModelResult(this.viewModel.toggleQuestion(questionId))

    navigation.navigateTo({
      url: `/page/question-detail/index?id=${encodeURIComponent(questionId)}${this.data.type === 'wrong' ? '&latest=1' : ''}`
    })
  },

  handleFooterTap() { return startPractice(this) },

  applyViewModelResult(result) {
    if (result && typeof result.then === 'function') {
      return result.then((value) => this.applyViewModelResult(value)).catch((error) => wx.showToast({ title: error.message || '请求失败', icon: 'none' }))
    }
    if (!result) {
      return
    }

    if (result.data) {
      this.setData(result.data)
    }

    this.applyViewModelEffects(result)
  },

  applyViewModelEffects(result) {
    if (!result.command) {
      return
    }

    if (result.command.type === 'pickSubject') {
      this.setData({ sheet: 'practice', panel: 'practice', sheetTitle: this.data.type === 'favorite' ? '选择练习科目' : sheetTitles.practice })
      return
    }

    if (result.command.type === 'toast') {
      wx.showToast({
        title: result.command.title || '操作完成',
        icon: 'none'
      })
      return
    }

    if (result.command.type === 'navigate' && result.command.url) {
      navigation.navigateTo({ url: result.command.url, success: () => {
        if (this.data.picking) this.applyViewModelResult(this.viewModel.togglePicking())
      } })
    }
  }
}))
