const assert = require('node:assert/strict')
const path = require('path')

const MP = path.resolve(__dirname, '../miniprogram')
const remote = require(path.join(MP, 'repositories/remote-data-repository.js'))
const rulesPath = require.resolve(path.join(MP, 'utils/profile-rules.js'))
assert.ok(require.cache[rulesPath], '启动时随资料仓储加载资料补全和头像处理，避免进入页面时首次注入')
const { needsProfileSetup, shouldPromptProfileSetup, markProfileSetupSkipped, prepareAvatarImage } = require(rulesPath)
const authRepository = require(path.join(MP, 'repositories/auth-repository.js'))

function memoryStorage() {
  const map = new Map()
  return { get: key => (map.has(key) ? map.get(key) : null), set: (key, value) => map.set(key, value), remove: key => map.delete(key) }
}

function checkRules() {
  assert.equal(needsProfileSetup({ nickname: '' }), true)
  assert.equal(needsProfileSetup({ nickname: '   ' }), true)
  assert.equal(needsProfileSetup({ nickname: '微信用户' }), true)
  assert.equal(needsProfileSetup({ nickname: ' 同学 ' }), false)
  const store = memoryStorage()
  assert.equal(shouldPromptProfileSetup({ loggedIn: false, userId: 'u1', nickname: '' }, store), false)
  assert.equal(shouldPromptProfileSetup({ loggedIn: true, userId: '', nickname: '' }, store), false)
  assert.equal(shouldPromptProfileSetup({ loggedIn: true, userId: 'u1', nickname: '' }, store), true)
  assert.equal(markProfileSetupSkipped(store, 'u1'), true)
  assert.equal(shouldPromptProfileSetup({ loggedIn: true, userId: 'u1', nickname: '' }, store), false, '跳过后同账号不再打扰')
  assert.equal(shouldPromptProfileSetup({ loggedIn: true, userId: 'u2', nickname: '' }, store), true, '跳过标记按账号隔离')
}

async function checkAvatarImage() {
  const platform = {
    compressImage: options => options.success({ tempFilePath: 'compressed' }),
    getFileSystemManager: () => ({ readFile: options => options.success({ data: '/9j/abc' }) })
  }
  assert.equal(await prepareAvatarImage(platform, 'tmp-path'), 'data:image/jpeg;base64,/9j/abc')

  platform.getFileSystemManager = () => ({ readFile: options => options.success({ data: 'not-image' }) })
  await assert.rejects(prepareAvatarImage(platform, 'tmp-path'), /头像过大或格式不支持/)

  platform.getFileSystemManager = () => ({ readFile: options => options.success({ data: 'iVBORw0KGgo' + 'A'.repeat(87384) }) })
  await assert.rejects(prepareAvatarImage(platform, 'tmp-path'), /头像过大或格式不支持/)
}

function instantiateComponent() {
  let definition
  const modulePath = path.join(MP, 'components/profile-setup-sheet/index.js')
  delete require.cache[require.resolve(modulePath)]
  global.Component = value => { definition = value }
  require(modulePath)
  delete global.Component
  const comp = Object.assign({}, definition.methods, {
    data: structuredClone(definition.data),
    properties: definition.properties,
    storage: memoryStorage(),
    setData(patch, cb) {
      for (const key of Object.keys(patch)) {
        if (key.includes('.')) {
          const [parent, child] = key.split('.')
          this.data[parent] = Object.assign({}, this.data[parent], { [child]: patch[key] })
        } else this.data[key] = patch[key]
      }
      if (cb) cb()
    },
    triggerEvent(name, detail) { (this.events || (this.events = [])).push({ name, detail }) }
  })
  return { comp, observers: definition.observers }
}

async function checkSheetComponent() {
  const toasts = []
  global.wx = { showToast: opts => toasts.push(opts.title) }
  const originalGetProfile = remote.getProfile
  remote.getProfile = () => ({ nickname: '', version: 1 })

  try {
    const { comp, observers } = instantiateComponent()
    comp.data.visible = true
    const savedDraft = { nickname: '', avatarUrl: 'https://example.test/default.png' }
    let savedCalls = 0, rejectSave = null
    comp.vm = {
      pending: { nickname: '', avatarUrl: savedDraft.avatarUrl },
      load() { return { data: { draft: Object.assign({}, savedDraft) } } },
      async refreshRemote() { return { data: { draft: Object.assign({}, savedDraft) } } },
      setField(key, value) { this.pending[key] = value },
      dirtyNow() { return this.pending.nickname !== '' || this.pending.avatarUrl !== savedDraft.avatarUrl },
      save() {
        savedCalls += 1
        return rejectSave ? Promise.reject(rejectSave) : Promise.resolve({})
      },
      readAuth() { return { token: 'token-1' } }
    }
    observers.visible.call(comp, true)
    await Promise.resolve()
    await Promise.resolve()
    assert.equal(comp.data.ready, true)
    assert.equal(comp.data.draft.avatarUrl, savedDraft.avatarUrl)

    comp.handleSaveTap()
    assert(toasts.includes('请填写昵称'))
    assert.equal(savedCalls, 0, '昵称为空不提交保存')

    // 昵称未改、头像未改时不产生多余写请求
    comp.vm.pending.nickname = '已有昵称'
    comp.vm.dirtyNow = () => false
    comp.handleSaveTap()
    assert.equal(savedCalls, 0)
    assert.deepEqual(comp.events.at(-1), { name: 'complete', detail: { saved: false, skipped: false } })

    const second = instantiateComponent().comp
    second.data.visible = true
    second.vm = {
      pending: { nickname: '', avatarUrl: 'a' },
      load() { return { data: { draft: { nickname: '', avatarUrl: 'a' } } } },
      async refreshRemote() { return { data: { draft: { nickname: '', avatarUrl: 'a' } } } },
      setField(key, value) { this.pending[key] = value },
      dirtyNow() { return true },
      save() { return Promise.resolve({}) },
      readAuth() { return { token: 'token-1' } }
    }
    comp.data.saving = false

    // 保存失败保留弹窗并提示原因
    const failing = instantiateComponent().comp
    failing.data.visible = true
    failing.data.ready = true
    second.data.ready = true
    failing.vm = Object.assign({}, second.vm, { save: () => Promise.reject(new Error('内容未通过检查，请修改或重试')) })
    failing.vm.pending = { nickname: '测试名', avatarUrl: 'a' }
    failing.handleSaveTap()
    assert.equal(failing.data.saving, true, '保存期间按钮处于加载态')
    await Promise.resolve()
    await Promise.resolve()
    assert.equal(failing.data.saving, false)
    assert.equal(!failing._finished, true, '保存失败不关闭弹窗')
    assert(toasts.includes('内容未通过检查，请修改或重试'))

    // 保存成功发送 complete
    second.vm.pending.nickname = '新名字'
    failing.handleSkipTap()
    assert.equal(failing._finished, true)
    second.handleSaveTap()
    await Promise.resolve()
    await Promise.resolve()
    assert.deepEqual(second.events.at(-1), { name: 'complete', detail: { saved: true, skipped: false } })

    // 原生头像选择
    global.wx.compressImage = options => options.success({ tempFilePath: 'c' })
    global.wx.getFileSystemManager = () => ({ readFile: options => options.success({ data: 'iVBORw0KGgoAAA' }) })
    const avatarComp = instantiateComponent().comp
    avatarComp.data.visible = true
    avatarComp.vm = second.vm
    avatarComp.handleChooseAvatar({ detail: { avatarUrl: 'wx-temp' } })
    assert.equal(avatarComp.data.avatarPreparing, true)
    await Promise.resolve()
    await Promise.resolve()
    assert.equal(avatarComp.data.avatarPreparing, false)
    assert.equal(avatarComp.data.draft.avatarUrl, 'data:image/png;base64,iVBORw0KGgoAAA')
    assert.equal(avatarComp.vm.pending.avatarUrl, 'data:image/png;base64,iVBORw0KGgoAAA')
  } finally {
    remote.getProfile = originalGetProfile
    delete global.wx
  }
}

async function checkProfileRetry() {
  const { AccountViewModel } = require(path.join(MP, 'viewmodels/account-viewmodel.js'))
  const { comp, observers } = instantiateComponent()
  const originalGetProfile = remote.getProfile
  let profile = null, attempts = 0
  remote.getProfile = () => profile
  try {
    comp.data.visible = true
    comp.vm = new AccountViewModel({
      storage: comp.storage,
      repository: {
        getAuth: () => ({ provider: 'wechat', userId: 'new', token: 'test' }),
        async refreshRemote() {
          if (++attempts === 1) throw new Error('网络异常')
          profile = { nickname: '微信用户', version: 1 }
        }
      }
    })
    observers.visible.call(comp, true)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(comp.data.ready, false, '刷新返回错误命令时不能保存缺少版本的资料')
    assert.equal(comp.data.loadFailed, true, '无缓存时可重试')
    comp.handleFieldInput({ detail: { value: '我的昵称' } })
    profile = { nickname: '微信用户' }
    comp.handleRetryTap()
    assert.equal(comp.data.ready, false, '旧缓存缺少版本时也要等待刷新完成')
    comp.handleRetryTap()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(attempts, 2, '连续点击只重试一次')
    assert.equal(comp.data.ready, true)
    assert.equal(comp.data.loadFailed, false)
    assert.equal(comp.vm.pending.nickname, '我的昵称', '重试保留用户已填的昵称')
  } finally { remote.getProfile = originalGetProfile }
}

async function checkLoginPageFlow() {
  let definition
  global.Page = value => { definition = value }
  let backCount = 0, toastCount = 0
  global.wx = {
    showToast() { toastCount += 1 },
    navigateBack(options) { backCount += 1; if (options && options.fail) options.fail() },
    switchTab() {}
  }
  const navigation = require(path.join(MP, 'utils/navigation.js'))
  navigation.switchTab = () => {}
  require(path.join(MP, 'page/login/index.js'))
  delete global.Page

  const store = memoryStorage()
  authRepository.saveAuth(store, { provider: 'wechat', userId: 'new-user', token: 'token-1', nickname: '' })
  const page = Object.assign({}, definition, {
    data: structuredClone(definition.data),
    cooldownStore: store,
    selectComponent: () => ({}),
    setData(patch, callback) { Object.assign(this.data, patch); if (callback) callback() }
  })
  const originalGetProfile = remote.getProfile
  remote.getProfile = () => null
  try {
    page.applyViewModelResult({ command: { type: 'back', title: '登录成功' } })
    assert.equal(page.data.profileSetupVisible, true, '首次无昵称登录成功弹出资料补全')
    assert.equal(backCount, 0, '资料设置完成前不离开登录页')

    page.handleProfileSetupComplete({ detail: { saved: false, skipped: true } })
    assert.equal(page.data.profileSetupVisible, false)
    assert.equal(backCount, 1, '跳过后回到登录前来处')

    page.applyViewModelResult({ command: { type: 'back', title: '登录成功' } })
    assert.equal(page.data.profileSetupVisible, false, '已跳过的账号再次登录不再自动弹')
    assert.equal(backCount, 2)

    authRepository.saveAuth(store, { provider: 'wechat', userId: 'named-user', token: 'token-2', nickname: '小明' })
    page.applyViewModelResult({ command: { type: 'back', title: '登录成功' } })
    assert.equal(page.data.profileSetupVisible, false, '昵称已完善的账号直接返回')
    assert.equal(backCount, 3)

    authRepository.saveAuth(store, { provider: 'wechat', userId: 'missing-sheet', token: 'token-4', nickname: '' })
    page.selectComponent = () => null
    page.applyViewModelResult({ command: { type: 'back', title: '登录成功' } })
    assert.equal(page.data.profileSetupVisible, false, '资料组件未挂载也能结束登录')
    assert.equal(page._pendingBack, null)
    page.handleProfileSetupComplete({ detail: { saved: false, skipped: true } })
    assert.equal(backCount, 4)
    assert.equal(page.shouldOfferProfileSetup(), true, '组件缺失或迟到的事件不算主动跳过')
    page.selectComponent = () => ({})

    authRepository.saveAuth(store, { provider: 'wechat', userId: 'late-user', token: 'token-3', nickname: '' })
    page.applyViewModelResult({ command: { type: 'back', title: '登录成功' } })
    assert.equal(page.data.profileSetupVisible, true)
    page._pendingBack = { type: 'back', title: '登录成功' }
    page._pageUnloaded = true
    page.handleProfileSetupComplete({ detail: { saved: false, skipped: true } })
    assert.equal(backCount, 4, '页面已卸载后不再触发延迟返回')
  } finally {
    remote.getProfile = originalGetProfile
    delete global.wx
  }
}

async function main() {
  checkRules()
  await checkAvatarImage()
  await checkSheetComponent()
  await checkProfileRetry()
  await checkLoginPageFlow()
  console.log('PASS profile setup: 规则判断、头像处理、弹窗保存与跳过、登录页拦截返回通过')
}

main().catch(error => { console.error(error); process.exitCode = 1 })
