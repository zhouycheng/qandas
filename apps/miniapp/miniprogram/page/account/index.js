const navigation = require('../../utils/navigation.js')
const { withPageLifecycle } = require('../../utils/page-lifecycle.js')
const { AccountViewModel } = require('../../viewmodels/account-viewmodel.js')
const { createWxStorageAdapter } = require('../../utils/wx-storage.js')
const { prepareAvatarImage } = require('../../utils/profile-rules.js')
Page(withPageLifecycle({
  data: AccountViewModel.getInitialData(),

  onLoad(options) {
    this.viewModel = new AccountViewModel({
      storage: createWxStorageAdapter()
    })

  },

  /** 从账号安全页面返回时刷新绑定状态，保留未保存的资料。 */
  onShow() {
    if (this.viewModel && !this.data.dirty) {
      this.applyViewModelResult(this.viewModel.load())
      this.applyViewModelResult(this.viewModel.refreshRemote())
    } else if (this.viewModel) {
      this.applyViewModelResult(this.viewModel.refreshRemote())
    }
  },
  onUnload() { },

  /**
   * 输入只更新「有改动」标记，不回写 value。
   * 回写 value 会让真机上的光标每敲一个字跳到末尾，中文输入法还会打断联想。
   */
  handleFieldInput(e) {
    const key = e.currentTarget.dataset.key

    this.applyViewModelResult(this.viewModel.setField(key, e.detail.value))
  },

  handleFieldBlur(e) {
    const key = e.currentTarget.dataset.key

    this.applyViewModelResult(this.viewModel.setField(key, e.detail.value))
  },

  handleChooseAvatar(e) {
    const tempPath = e.detail && e.detail.avatarUrl
    if (!tempPath || this.data.avatarPreparing || this.data.saving) return
    const token = this.viewModel.readAuth().token
    const selection = this._avatarSelection = (this._avatarSelection || 0) + 1
    const current = () => !this._pageUnloaded && selection === this._avatarSelection && token === this.viewModel.readAuth().token
    this.setData({ avatarPreparing: true })
    prepareAvatarImage(wx, tempPath, current).then(avatar => {
      if (!current()) return
      this.applyViewModelResult(this.viewModel.setField('avatarUrl', avatar))
      this.setData({ 'draft.avatarUrl': avatar, avatarPreparing: false })
    }, error => {
      if (!current() || !error || !error.message) return
      this.setData({ avatarPreparing: false })
      wx.showToast({ title: error.message, icon: 'none' })
    })
  },

  handleUseWechatNickname() {
    this.setData({ nicknameFocus: false }, () => this.setData({ nicknameFocus: true }))
  },
  handleNicknameReview(e) {
    if (e.detail.pass === false) {
      this.applyViewModelResult(this.viewModel.setField('nickname', ''))
      this.setData({ 'draft.nickname': '' })
      wx.showToast({ title: '此昵称暂不可用，请重新选择', icon: 'none' })
    }
  },

  handleSaveTap() {
    if (this.data.avatarPreparing || this.data.saving) return
    this.setData({ saving: true })
    Promise.resolve(this.applyViewModelResult(this.viewModel.save())).finally(() => { if (!this._pageUnloaded) this.setData({ saving: false }) })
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

    if (!result.command) {
      return
    }

    if (result.command.type === 'toast') {
      wx.showToast({
        title: result.command.title || '操作完成',
        icon: 'none',
        duration: 1800
      })
      return
    }

    if (result.command.type === 'navigate' && result.command.url) {
      navigation.navigateTo({
        url: result.command.url
      })
    }
  }
}))
