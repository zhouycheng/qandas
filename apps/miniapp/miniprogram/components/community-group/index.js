const { CommunityGroupViewModel } = require('../../viewmodels/community-group-viewmodel.js')

function hasValidImage({ imageUrl, expiresAt }) {
  return !!imageUrl && Date.parse(expiresAt) > Date.now()
}

Component({
  properties: {
    inline: { type: Boolean, value: false },
    compact: { type: Boolean, value: false },
    hideUnavailable: { type: Boolean, value: false },
    bubble: { type: Boolean, value: false },
    detail: { type: Boolean, value: false }
  },
  data: CommunityGroupViewModel.getInitialData(),
  lifetimes: {
    attached() { this.active = true; this.viewModel = new CommunityGroupViewModel(); this.refresh(false) },
    detached() { this.active = false; clearTimeout(this.expiryTimer) }
  },
  pageLifetimes: {
    show() { this.pageShown = true; this.refresh(false) },
    hide() {
      this.pageShown = false
      this.refreshPromise = null
      this.refreshVersion = (this.refreshVersion || 0) + 1
      clearTimeout(this.expiryTimer)
      // 首页只显示入口，保留有效气泡。详情和公告里的二维码仍随页面隐藏而清除。
      const keepBubble = this.data.bubble && hasValidImage(this.data)
      this.setData(keepBubble ? { loading: false } : { loading: false, imageUrl: '' })
    }
  },
  methods: {
    syncExpiry() {
      clearTimeout(this.expiryTimer)
      if (!this.data.imageUrl) return
      const remaining = Date.parse(this.data.expiresAt) - Date.now()
      if (!(remaining > 0)) {
        this.setData({ imageUrl: '' })
        return
      }
      this.expiryTimer = setTimeout(() => {
        if (this.active && this.pageShown !== false) this.refresh(false)
      }, Math.min(2147483647, remaining))
    },
    refresh(preview) {
      // 即使正在等待复核，也要按原有效期及时撤下入口。
      this.syncExpiry()
      if (this.refreshPromise) {
        if (preview === true) this.previewRequested = true
        return this.refreshPromise
      }
      this.previewRequested = preview === true
      const pending = this.loadGroup().finally(() => { if (this.refreshPromise === pending) this.refreshPromise = null })
      this.refreshPromise = pending
      return pending
    },
    async loadGroup() {
      const version = this.refreshVersion = (this.refreshVersion || 0) + 1
      this.setData({ loading: true, message: '' })
      const result = await this.viewModel.load()
      if (!this.active || this.pageShown === false || this.refreshVersion !== version) return
      this.setData(result.data)
      this.syncExpiry()
      if (this.previewRequested && this.data.imageUrl) {
        wx.previewImage({ current: result.data.imageUrl, urls: [result.data.imageUrl], fail: () => {
          if (this.active && this.refreshVersion === version) this.imageError()
        } })
      }
    },
    invite() {
      if (this.pageShown !== false && hasValidImage(this.data)) this.triggerEvent('invite')
    },
    retry() { return this.refresh(false) },
    open() { return this.refresh(true) },
    imageError() {
      clearTimeout(this.expiryTimer)
      this.setData({ imageUrl: '', message: '群二维码加载失败', retryable: true })
    }
  }
})
