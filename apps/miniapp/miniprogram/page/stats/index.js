const navigation = require('../../utils/navigation.js')
const { withPageLifecycle } = require('../../utils/page-lifecycle.js')
const { StatsViewModel } = require('../../viewmodels/stats-viewmodel.js')
const { createWxStorageAdapter } = require('../../utils/wx-storage.js')
const { refreshFeedbackSummary } = require('../../repositories/remote-data-repository.js')

Page(withPageLifecycle({
  customHeader: true,
  data: StatsViewModel.getInitialData(),

  onLoad() {
    this.viewModel = new StatsViewModel({ storage: createWxStorageAdapter() })
  },

  onShow() {
    if (!this.viewModel) return
    const tabBar = this.getTabBar && this.getTabBar()
    if (tabBar && tabBar.setSelected) tabBar.setSelected('page/stats/index')
    this.applyViewModelResult(this.viewModel.load())
    this.applyViewModelResult(this.viewModel.refreshRemote())
  },

  handleRangeTap(e) {
    if (!this.viewModel || this.data.requiresLogin) return
    const result = this.viewModel.setRange(e.currentTarget.dataset.value)
    if (!result) return
    this.applyViewModelResult(result)
    return this.applyViewModelResult(this.viewModel.refreshRemote())
  },

  handleModeTap(e) {
    if (!this.viewModel || this.data.requiresLogin) return
    this.applyViewModelResult(this.viewModel.setMode(e.currentTarget.dataset.value))
  },

  handlePracticeTap() {
    if (!this.data.requiresLogin) navigation.switchTab({ url: '/page/bank-detail/index' })
  },

  handleTrendTap(e) {
    this.focusColumn(e.detail && e.detail.x)
  },

  handleTrendStart(e) {
    this.gesture = e.touches && e.touches[0]
  },

  handleTrendMove(e) {
    const start = this.gesture, point = e.touches && e.touches[0]
    if (!start || !point) return
    const dx = Math.abs(point.clientX - start.clientX)
    const dy = Math.abs(point.clientY - start.clientY)
    if (dy > dx && dy > 8) this.gesture = null
    else if (dx > 8) this.focusColumn(point.clientX)
  },

  onResize() { this.graphRect = null },

  focusColumn(x) {
    const bars = this.data.trend.bars
    if (!Number.isFinite(x) || !bars || !bars.length || this.data.requiresLogin) return
    const select = rect => {
      if (!rect || !rect.width || this.data.trend.bars !== bars || this._pageUnloaded) return
      this.graphRect = rect
      const index = Math.floor((x - rect.left) * bars.length / rect.width)
      const focus = Math.max(0, Math.min(bars.length - 1, index))
      if (focus !== this.data.trend.focus) this.setData({ 'trend.focus': focus })
    }
    if (this.graphRect) select(this.graphRect)
    else this.createSelectorQuery().select('.graph').boundingClientRect(select).exec()
  },

  handleRecordsTap() {
    if (this.data.requiresLogin) return this.handleLoginTap()
    navigation.navigateTo({ url: '/page/practice-records/index' })
  },

  handleLoginTap() { navigation.navigateTo({ url: '/page/login/index' }) },

  getRefreshError() { return this.data.statsError || '' },
  onPullDownRefresh() {
    if (!this.viewModel || this.data.requiresLogin) return
    return Promise.all([this.handleRetryLoad(), refreshFeedbackSummary(this.viewModel.storage)])
  },

  handleRetryLoad() {
    if (!this.viewModel || this.data.requiresLogin) return
    const pending = this.viewModel.refreshRemote({ force: true })
    this.applyViewModelResult(this.viewModel.load())
    return this.applyViewModelResult(pending)
  },

  applyViewModelResult(result) {
    if (result && typeof result.then === 'function') {
      return result.then(value => this.applyViewModelResult(value))
        .catch(error => wx.showToast({ title: error.message || '请求失败', icon: 'none' }))
    }
    if (result && result.data) this.setData(result.data)
  }
}))
