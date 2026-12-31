const { AccountViewModel } = require('../../viewmodels/account-viewmodel.js')
const { createWxStorageAdapter } = require('../../utils/wx-storage.js')
const { prepareAvatarImage } = require('../../utils/avatar-image.js')
const remote = require('../../repositories/remote-data-repository.js')

Component({
  properties: {
    visible: { type: Boolean, value: false }
  },
  data: {
    draft: { nickname: '', avatarUrl: '' },
    avatarPreparing: false,
    saving: false,
    ready: false
  },
  lifetimes: {
    attached() {
      if (!this.storage) this.storage = createWxStorageAdapter()
    },
    detached() {
      this._session = (this._session || 0) + 1
    }
  },
  pageLifetimes: {
    hide() {
      if (this.data.visible && !this.data.saving) this.finish({ saved: false, skipped: true })
    }
  },
  observers: {
    visible(value) {
      if (value) this.openSession()
      else this._session = (this._session || 0) + 1
    }
  },
  methods: {
    ensureVm() {
      if (!this.storage) this.storage = createWxStorageAdapter()
      if (!this.vm) this.vm = new AccountViewModel({ storage: this.storage })
      return this.vm
    },
    openSession() {
      const vm = this.ensureVm()
      const session = this._session = (this._session || 0) + 1
      this._finished = false
      this._saving = false
      const cached = !!remote.getProfile(vm.storage)
      this.setData({ saving: false, avatarPreparing: false, ready: cached })
      const initial = vm.load()
      if (initial && initial.data && initial.data.draft) this.setData({ draft: initial.data.draft })
      vm.refreshRemote({ force: !cached }).then(result => {
        if (!this.data.visible || session !== this._session) return
        this.setData({ ready: true })
        if (result && result.data && result.data.draft) this.setData({ draft: result.data.draft })
      }).catch(error => {
        if (!this.data.visible || session !== this._session) return
        if (!cached) {
          this.setData({ ready: false })
          wx.showToast({ title: (error && error.message) || '资料加载失败，可暂时跳过', icon: 'none' })
        }
      })
    },
    handleChooseAvatar(e) {
      const tempPath = e.detail && e.detail.avatarUrl
      const vm = this.ensureVm()
      if (!tempPath || this.data.avatarPreparing || this.data.saving) return
      const session = this._session
      const token = vm.readAuth().token
      const selection = this._avatarSelection = (this._avatarSelection || 0) + 1
      const current = () => this.data.visible && session === this._session && selection === this._avatarSelection && token === vm.readAuth().token
      this.setData({ avatarPreparing: true })
      prepareAvatarImage(tempPath, current).then(avatar => {
        if (!current()) return
        vm.setField('avatarUrl', avatar)
        this.setData({ 'draft.avatarUrl': avatar, avatarPreparing: false })
      }, error => {
        if (!current() || !error || !error.message) return
        this.setData({ avatarPreparing: false })
        wx.showToast({ title: error.message, icon: 'none' })
      })
    },
    handleFieldInput(e) {
      this.ensureVm().setField('nickname', e.detail.value)
    },
    handleFieldBlur(e) {
      this.ensureVm().setField('nickname', e.detail.value)
    },
    handleNicknameReview(e) {
      if (e.detail.pass === false) {
        this.ensureVm().setField('nickname', '')
        this.setData({ 'draft.nickname': '' })
        wx.showToast({ title: '此昵称暂不可用，请重新选择', icon: 'none' })
      }
    },
    handleSaveTap() {
      const vm = this.ensureVm()
      if (this._saving || this.data.saving || this.data.avatarPreparing || !this.data.ready) return
      const nickname = String((vm.pending && vm.pending.nickname) || '').trim()
      if (!nickname) {
        wx.showToast({ title: '请填写昵称', icon: 'none' })
        return
      }
      if (!vm.dirtyNow()) {
        this.finish({ saved: false, skipped: false })
        return
      }
      this._saving = true
      this.setData({ saving: true })
      Promise.resolve(vm.save()).then(() => {
        this._saving = false
        if (!this.data.visible) return
        this.setData({ saving: false })
        this.finish({ saved: true, skipped: false })
      }, error => {
        this._saving = false
        if (!this.data.visible) return
        this.setData({ saving: false })
        wx.showToast({ title: (error && error.message) || '保存失败，请稍后重试', icon: 'none' })
      })
    },
    handleSkipTap() {
      if (this.data.saving) return
      this.finish({ saved: false, skipped: true })
    },
    handleCloseTap() {
      if (this.data.saving || this.data.avatarPreparing) return
      this.finish({ saved: false, skipped: true })
    },
    finish(detail) {
      if (this._finished) return
      this._finished = true
      this.triggerEvent('complete', detail)
    }
  }
})
