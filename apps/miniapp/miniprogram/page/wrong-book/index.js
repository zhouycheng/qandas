const navigation = require('../../utils/navigation.js')
const { withPageLifecycle } = require('../../utils/page-lifecycle.js')
const { WrongBookViewModel } = require('../../viewmodels/wrong-book-viewmodel.js')
const { createWxStorageAdapter } = require('../../utils/wx-storage.js')
function startPractice(page, target = {}) {
  if (page.launch) return
  const result = page.viewModel.createPracticeCommand(target)
  if (!result || !result.then) return page.applyViewModelResult(result)
  const launch = page.launch = {}
  page.setData({ starting: target.id || (page.data.directory ? target.subjectId : 'group') })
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
  data: { ...WrongBookViewModel.getInitialData(), starting: '', clearing: false },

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
    this.applyViewModelResult(this.viewModel.refresh())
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

    if (this.launch) return
    return this.applyViewModelResult(this.viewModel.reload())
  },

  handleRetryLoad() { return this.applyViewModelResult(this.viewModel.refreshRemote({ force: true })) },

  handleSubjectTap(e) {
    const id = e.currentTarget.dataset.id
    if (this.launch || !id) return
    navigation.navigateTo({ url: `/page/wrong-book/index?type=${this.data.type}&subjectId=${encodeURIComponent(id)}` })
  },

  handleEmptyAction() {
    if (this.data.collectionError) return this.handleRetryLoad()
    if (this.data.empty.back) return wx.navigateBack()
    return navigation.switchTab({ url: '/page/bank-detail/index' })
  },

  handleClearBook() {
    const { subject, type } = this.data
    if (this.launch || !subject || !subject.count) return
    const label = type === 'favorite' ? '收藏' : '错题'
    this.confirmChange(this.viewModel.prepareCollectionChange(null, subject), '清空这门课的' + label + '？',
      `将移除「${subject.name}」的全部 ${subject.count} 道${label}，无法撤销。其他科目、练习记录和成绩会保留。`, true)
  },

  handleRemoveTap(e) {
    const id = e.currentTarget.dataset.id
    if (this.launch || this.data.type !== 'favorite' || !id) return
    this.confirmChange(this.viewModel.prepareCollectionChange(id, this.data.subject), '取消收藏？', '将这道题从收藏本移除，练习记录会保留。', false)
  },

  confirmChange(change, title, content, clearAll) {
    if (!change) {
      this.applyViewModelResult(this.viewModel.refresh())
      return wx.showToast({ title: '题目已更新，请重新确认', icon: 'none' })
    }
    const action = this.launch = {}
    const release = () => {
      if (this.launch !== action) return
      this.launch = null
      this.setData({ clearing: false })
    }
    wx.showModal({
      title, content,
      confirmText: clearAll ? '确认清空' : '取消收藏',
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

  handleRedo(e) { return startPractice(this, { id: e.currentTarget.dataset.id }) },

  handleStartSubject(e) {
    return startPractice(this, { subjectId: e.currentTarget.dataset.id })
  },

  onReachBottom() { if (!this.data.loadMoreError) return this.handleLoadMore() },

  handleLoadMore() {
    if (this.launch) return
    const pending = this.viewModel.loadMore()
    if (!pending) return
    this.applyViewModelResult(this.viewModel.refresh())
    return this.applyViewModelResult(pending)
  },

  handleItemTap(e) {
    const questionId = e.currentTarget.dataset.id

    if (!questionId || this.launch) return
    const row = (this.data.items || []).find(item => item.id === questionId)
    if (!row || !row.available) return wx.showToast({ title: '这道题暂不可用', icon: 'none' })

    navigation.navigateTo({
      url: `/page/question-detail/index?id=${encodeURIComponent(questionId)}${this.data.type === 'wrong' ? '&latest=1' : ''}`
    })
  },

  handleFooterTap() {
    if (this.data.subject) return startPractice(this, { subjectId: this.data.subject.id })
  },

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

    if (result.command.type === 'toast') {
      if (result.command.back) wx.navigateBack()
      wx.showToast({
        title: result.command.title || '操作完成',
        icon: 'none'
      })
      return
    }

    if (result.command.type === 'navigate' && result.command.url) {
      navigation.navigateTo({ url: result.command.url })
    }
  }
}))
