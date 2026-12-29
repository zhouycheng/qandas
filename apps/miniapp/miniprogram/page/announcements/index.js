const { withPageLifecycle } = require('../../utils/page-lifecycle.js')
const { createWxStorageAdapter } = require('../../utils/wx-storage.js')
const { AnnouncementsViewModel } = require('../../viewmodels/announcements-viewmodel.js')
const navigation = require('../../utils/navigation.js')

Page(withPageLifecycle({
  data: {
    reading: false, items: [], total: 0, unreadCount: 0, unreadOnly: false,
    loading: true, error: '', articles: [], position: 0, count: 0, previousId: '', nextId: ''
  },
  onLoad(query = {}) {
    this.viewModel = new AnnouncementsViewModel(createWxStorageAdapter())
    this.articleId = query.id || ''
    this.setData({ reading: !!this.articleId, unreadOnly: query.unread === '1' })
  },
  onShow() {
    this.visible = true
    return this.refresh(false)
  },
  onHide() { this.visible = false; this.request = null },
  onUnload() { this.visible = false; this.request = null },
  getRefreshError() { return this.data.error },
  onPullDownRefresh() { return this.refresh(true) },
  handleRetry() { return this.refresh(true) },

  async refresh(force) {
    const pending = this.request = this.viewModel.load(force)
    this.setData({ loading: true, error: '' })
    let error = ''
    try { await pending } catch (e) { error = e.message || '公告读取失败' }
    if (this.request !== pending || !this.visible) return
    this.request = null
    if (!this.viewModel.active()) {
      this.setData({ items: [], articles: [], total: 0, unreadCount: 0, loading: false, error: '请登录后查看公告' })
      return
    }
    const next = this.articleId
      ? this.viewModel.reader(this.articleId, this.data.unreadOnly)
      : this.viewModel.list(this.data.unreadOnly)
    this.setData({ ...next, loading: false, error })
  },

  handleFilter(e) {
    const unreadOnly = e.currentTarget.dataset.filter === 'unread'
    if (unreadOnly === this.data.unreadOnly) return
    this.setData(this.viewModel.list(unreadOnly))
    wx.pageScrollTo({ scrollTop: 0, duration: 0 })
  },

  handleOpen(e) {
    const id = e.currentTarget.dataset.id
    if (!this.viewModel.active() || !this.data.items.some(item => item.id === id)) return
    navigation.navigateTo('/page/announcements/index?id=' + encodeURIComponent(id) + (this.data.unreadOnly ? '&unread=1' : ''))
  },

  handleStep(e) {
    const id = e.currentTarget.dataset.direction === 'next' ? this.data.nextId : this.data.previousId
    if (!id || !this.viewModel.active()) return
    this.articleId = id
    this.setData(this.viewModel.reader(id, this.data.unreadOnly))
    wx.pageScrollTo({ scrollTop: 0, duration: 0 })
  },

  handleContentReady(e) {
    const item = this.data.articles[0]
    if (!this.visible || !item || item.readKey !== e.currentTarget.dataset.key) return
    this.viewModel.markRead(item)
  }
}))
