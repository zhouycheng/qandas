const navigation = require('../../utils/navigation.js')
const { withPageLifecycle } = require('../../utils/page-lifecycle.js')
const { LoginViewModel } = require('../../viewmodels/login-viewmodel.js')
const { createWxStorageAdapter } = require('../../utils/wx-storage.js')
const authRepository = require('../../repositories/auth-repository.js')
const remote = require('../../repositories/remote-data-repository.js')
const { shouldPromptProfileSetup, markProfileSetupSkipped } = require('../../utils/profile-rules.js')
const { AGREEMENT_TEXT, PRIVACY_TEXT } = require('../../utils/legal-content.js')
// hideLoading 之后立刻 showToast 会被吞掉，留一帧再弹
const cooldown = require('../../utils/cooldown.js')
const TOAST_DELAY = 120

Page(withPageLifecycle({
  data: Object.assign(LoginViewModel.getInitialData(), cooldown.getInitialCooldownData(), {
    codeSent: false,
    profileSetupVisible: false,
    agreementSheetVisible: false,
    agreementText: '',
    privacyText: ''
  }),

  onLoad(options) {
    const query = options || {}
    let email = ''
    try { email = decodeURIComponent(query.email || '') } catch (error) { email = '' }
    this.cooldownStore = createWxStorageAdapter()
    this.viewModel = new LoginViewModel({
      storage: this.cooldownStore, email, returnReason: query.reason
    })

    // 浮窗切回时页面可能已被回收重建：倒计时与邮箱从本机恢复，用户不必重新收验证码。
    const saved = cooldown.restore({ storage: this.cooldownStore, purpose: 'login' })
    if (saved) {
      if (!this.viewModel.fields.email && saved.email) this.viewModel.fields.email = saved.email
      this.cooldownEndAt = saved.endAt
      this.setData({ codeSent: true })
    }

    this.applyViewModelResult(this.viewModel.load())
    if (saved) cooldown.resume(this, { storage: this.cooldownStore, purpose: 'login' })
  },

  onShow() {
    if (!this.cooldownStore) this.cooldownStore = createWxStorageAdapter()
    cooldown.resume(this, { storage: this.cooldownStore, purpose: 'login' })
    if (this.viewModel) {
      this.applyViewModelResult(this.viewModel.load())
    }
  },

  /**
   * 输入只回写 errorField 等状态，**不回写 value**。
   * 把 value 也 setData 回去会让受控输入在真机上出现光标跳到末尾的问题。
   */
  syncForm(result) {
    if (!result || !result.data) {
      return
    }

    this.setData({
      errorField: result.data.errorField,
      canSubmit: result.data.canSubmit,
      submitting: result.data.submitting,
      agreed: result.data.agreed
    })
  },

  handleCodeInput(e) { this.syncForm(this.viewModel.setField('code', e.detail.value)) },
  handleSendCode() {
    if (this.data.cooldown > 0) return
    const email = this.viewModel.fields.email.trim().toLowerCase()
    return this.viewModel.sendCode('login').then(result => {
      if (email === this.viewModel.fields.email.trim().toLowerCase()) this.applyViewModelResult(result)
    })
  },
  onHide() {
    cooldown.stop(this)
    if (this.data.agreementSheetVisible) this.setData({ agreementSheetVisible: false })
  },
  onUnload() { this._pendingBack = null; cooldown.stop(this) },
  handleEmailInput(e) {
    const previousEmail = this.viewModel.fields.email.trim().toLowerCase()
    const result = this.viewModel.setField('email', e.detail.value)
    this.syncForm(result)
    const changed = this.data.testAccount !== result.data.testAccount
    const patch = { testAccount: result.data.testAccount, codeMode: result.data.codeMode }
    if (previousEmail !== result.data.email.trim().toLowerCase()) {
      patch.codeSent = false
      // 倒计时未走完就换邮箱：本机记录同步成新邮箱，页面重建时不会回填旧地址。
      cooldown.adopt({ storage: this.cooldownStore, purpose: 'login' }, result.data.email)
    }
    if (changed) Object.assign(patch, { password: '', code: '' })
    this.setData(patch)
  },

  handlePasswordInput(e) {
    this.syncForm(this.viewModel.setField('password', e.detail.value))
  },

  handleLegal(event) { navigation.navigateTo({ url: '/page/legal/index?kind=' + (event.currentTarget.dataset.kind === 'privacy' ? 'privacy' : 'agreement') }) },

  handleToggleAgreed() {
    this.syncForm(this.viewModel.toggleAgreed())
  },

  handleAgreementCancel() {
    if (this._pageUnloaded || !this.data.agreementSheetVisible) return
    this.setData({ agreementSheetVisible: false })
  },

  handleAgreementConfirm() {
    if (this._pageUnloaded || !this.data.agreementSheetVisible || this.busy) return
    this.setData({ agreementSheetVisible: false })
    this.applyViewModelResult(this.viewModel.setField('agreed', true))
    this.runAuth(() => this.viewModel.wechatLogin(), '登录中')
  },

  handleLoginTap() {
    this.runAuth(() => this.viewModel.submit(), '登录中')
  },

  handleWechatTap() {
    this.runAuth(() => this.viewModel.wechatLogin(), '登录中')
  },

  /**
   * 统一跑一次认证请求。
   *
   * 用实例上的 busy 锁而不是 `data.submitting`：setData 是异步生效的，
   * 连点两下时 data 里还是旧值，锁不住 —— 会叠两个 loading，
   * 先结束的那个把另一个的 loading 一起 hide 掉，界面看着像闪了一下。
   * 另外 factory 同步抛错时必须有兜底，否则 loading 永远不消失。
   */
  runAuth(factory, title) {
    if (this.busy) {
      return
    }

    this.busy = true
    wx.showLoading({
      title,
      mask: true
    })

    const done = (result) => {
      this.busy = false
      wx.hideLoading()

      setTimeout(() => {
        this.applyViewModelResult(result)
      }, TOAST_DELAY)
    }

    let pending = null

    try {
      pending = factory()
    } catch (error) {
      pending = Promise.reject(error)
    }

    Promise.resolve(pending).then(done, () => {
      done({
        data: this.viewModel.buildData(),
        command: {
          type: 'toast',
          title: '网络异常，请稍后重试'
        }
      })
    })
  },

  applyViewModelResult(result) {
    if (!result) {
      return
    }

    if (result.data) {
      this.setData(result.data)
    }

    const command = result.command

    if (!command) {
      return
    }

    if (command.type === 'cooldown') { this.setData({ codeSent: true }); cooldown.begin(this, command.seconds, { storage: this.cooldownStore, purpose: 'login', email: this.viewModel.fields.email }); wx.showToast({ title: command.title, icon: 'none' }); return }
    if (command.type === 'confirm-agreement') {
      if (this._pageUnloaded || this.data.agreementSheetVisible) return
      this.setData({ agreementSheetVisible: true, agreementText: AGREEMENT_TEXT, privacyText: PRIVACY_TEXT })
      return
    }
    if (command.type === 'toast') {
      wx.showToast({
        title: command.title || '操作完成',
        icon: 'none',
        duration: 1800
      })
      return
    }

    if (command.type === 'back') {
      if (this.shouldOfferProfileSetup()) {
        this._pendingBack = command
        this.setData({ profileSetupVisible: true }, () => {
          // 登录已经成功，资料组件未能挂载时也要回到原页面，不记录用户主动跳过。
          if (this._pageUnloaded || this._pendingBack !== command || this.selectComponent('#profile-setup')) return
          this._pendingBack = null
          this.setData({ profileSetupVisible: false })
          this.finishBack('登录成功，可在“我的”完善资料')
        })
        return
      }
      this.finishBack(command.title)
      return
    }

    if (command.type === 'navigate' && command.url) {
      const go = command.mode === 'redirect' ? navigation.redirectTo : navigation.navigateTo

      go({
        url: command.url,
        fail: () => navigation.reLaunch({ url: command.url })
      })

      if (command.title) {
        wx.showToast({
          title: command.title,
          icon: 'none',
          duration: 1800
        })
      }
    }
  },

  shouldOfferProfileSetup() {
    const store = this.cooldownStore
    const auth = authRepository.getAuth(store)
    const cached = remote.getProfile(store)
    const nickname = cached ? cached.nickname : auth.nickname
    return shouldPromptProfileSetup({ loggedIn: auth.loggedIn, userId: auth.userId, nickname }, store)
  },

  handleProfileSetupComplete(e) {
    if (this._pageUnloaded || !this._pendingBack) return
    const detail = e && e.detail || {}
    if (!detail.saved) {
      const auth = authRepository.getAuth(this.cooldownStore)
      markProfileSetupSkipped(this.cooldownStore, auth.userId)
    }
    const command = this._pendingBack
    this._pendingBack = null
    this.setData({ profileSetupVisible: false })
    this.finishBack(command.title)
  },

  /**
   * 登录成功后回到来处。
   * 直接进登录页（没有上一页）时 navigateBack 会失败，退回首页兜底，
   * 否则用户点完登录会停在原地，看起来像没生效。
   */
  finishBack(title) {
    wx.navigateBack({ fail: () => navigation.switchTab({ url: '/page/subject-list/index' }) })

    if (title) {
      wx.showToast({
        title,
        icon: 'none',
        duration: 1800
      })
    }
  }
}))
