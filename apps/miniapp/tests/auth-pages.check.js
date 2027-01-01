const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { LoginViewModel } = require('../miniprogram/viewmodels/login-viewmodel.js')
const auth = require('../miniprogram/repositories/auth-repository.js')
const gateway = require('../miniprogram/repositories/auth-gateway.js')
const form = require('../miniprogram/utils/auth-form.js')
const cooldown = require('../miniprogram/utils/cooldown.js')
const root = path.join(__dirname, '../miniprogram')
const memory = () => { const raw = {}; return { raw, get: key => raw[key], set: (key, value) => { raw[key] = value }, remove: key => delete raw[key] } }
async function main() {
  assert(form.isValidEmail(' a+b@example.test '))
  assert(!form.isValidEmail('a@example'))
  assert(form.isValidCode('123456'))
  assert(!form.isValidCode('12345x'))
  assert.equal(form.maskEmail('abcd@example.test'), 'a***@example.test')
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'app.json')))
  assert(manifest.pages.includes('page/legal/index'))
  for (const obsolete of ['register', 'forgot-password', 'profile-setup', 'reminder']) assert(!manifest.pages.includes('page/' + obsolete + '/index'))
  const page = fs.readFileSync(path.join(root, 'page/login/index.wxml'), 'utf8')
  assert(page.includes('邮箱验证码') && page.includes('测试登录码'))
  assert(page.includes('data-kind="privacy"') && page.includes('catchtap="handleLegal"'))
  let sent = 0, login = 0, resolveLogin
  gateway.setAuthGateway({
    sendCode: () => { sent++; return { ok: true, challengeId: 'proof', expiresAt: new Date(Date.now() + 600000).toISOString(), cooldown: 60 } },
    loginByCode: input => { login++; assert.equal(input.challengeId, 'proof'); assert.equal(input.code, '123456'); return new Promise(resolve => { resolveLogin = resolve }) }
  })
  const storage = memory(), vm = new LoginViewModel({ storage })
  assert.equal(vm.load().data.codeMode, true)
  assert.equal((await vm.submit()).data.errorField, 'email')
  vm.setField('email', 'new@example.test')
  assert.equal((await vm.sendCode('login')).command.type, 'cooldown')
  assert.equal(sent, 1)
  vm.setField('code', '123456')
  assert.equal((await vm.submit()).data.errorField, 'agreed')
  vm.toggleAgreed()
  const pending = vm.submit()
  assert.equal((await vm.submit()).command, undefined)
  await Promise.resolve(); assert.equal(login, 1)
  resolveLogin({ ok: true, userId: 'user', token: 'session', email: 'new@example.test' })
  const result = await pending
  assert.equal(result.command.type, 'back')
  assert.equal(auth.getAuth(storage).userId, 'user')
  assert(!JSON.stringify(storage.raw).includes('123456'))
  const failed = new LoginViewModel({ storage: memory() })
  failed.setField('email', 'new@example.test'); failed.setField('code', '123456'); failed.toggleAgreed()
  gateway.setAuthGateway({ loginByCode: () => ({ ok: false, reason: '验证码不正确' }), sendCode: () => ({ ok: false, reason: '请稍后重试' }) })
  assert.equal((await failed.submit()).command.title, '验证码不正确')
  assert.equal((await failed.sendCode('login')).command.type, 'toast')
  assert.equal(failed.submitting, false)
  assert.equal(cooldown.remainingSeconds(6000, 1000), 5)
  assert.equal(cooldown.remainingSeconds(1000, 6000), 0)
  // 浮窗返回：页面被系统回收重建后，倒计时与邮箱从本机恢复，用户不必重新收验证码
  const store = memory()
  const sendPage = { data: { cooldown: 0 }, setData(patch) { Object.assign(this.data, patch) } }
  cooldown.begin(sendPage, 60, { storage: store, purpose: 'login', email: 'kept@example.test' })
  cooldown.stop(sendPage)
  const savedCooldown = cooldown.restore({ storage: store, purpose: 'login' })
  assert.equal(savedCooldown.email, 'kept@example.test')
  assert(cooldown.remainingSeconds(savedCooldown.endAt) > 0, '结束时刻按绝对时间保存')
  assert(!JSON.stringify(store.raw).includes('123456'), '不持久化验证码本身')
  const reborn = { data: { cooldown: 0 }, setData(patch) { Object.assign(this.data, patch) } }
  cooldown.resume(reborn, { storage: store, purpose: 'login' })
  assert(reborn.data.cooldown > 0, '页面重建后倒计时自动续上')
  cooldown.stop(reborn)
  cooldown.adopt({ storage: store, purpose: 'login' }, 'renamed@example.test')
  assert.equal(cooldown.restore({ storage: store, purpose: 'login' }).email, 'renamed@example.test', '换邮箱后不把旧地址回填')
  store.set('qandaCooldown:v1:login', { email: 'old@example.test', endAt: Date.now() - 1000 })
  assert.equal(cooldown.restore({ storage: store, purpose: 'login' }), null, '过期记录不再恢复')
  assert.equal(store.get('qandaCooldown:v1:login'), undefined, '过期记录顺手清理')
  store.set('qandaCooldown:v1:login', { email: 'x@example.test', endAt: Date.now() - 1 })
  const expiredPage = { data: { cooldown: 3 }, setData(patch) { Object.assign(this.data, patch) }, cooldownEndAt: Date.now() - 1 }
  cooldown.resume(expiredPage, { storage: store, purpose: 'login' })
  assert.equal(expiredPage.data.cooldown, 0, '回到前台时已走完的倒计时直接归零')
  assert.equal(store.get('qandaCooldown:v1:login'), undefined, '归零后清理本机记录')
  let definition, finishSend
  global.Page = value => { definition = value }
  global.wx = { showToast() {} }
  require('../miniprogram/page/login/index.js')
  assert.equal(definition.data.codeMode, true, '首次渲染直接显示邮箱验证码表单')
  assert.equal(definition.data.profileSetupVisible, false)
  assert.match(page, /<profile-setup-sheet\b[^>]*wx:if="{{profileSetupVisible}}"/, '登录前不创建资料弹窗和头像选择器')
  const sender = { sendAuthCode: async () => ({ ok: false, reason: '发送失败' }) }
  const loginPage = Object.assign({}, definition, { data: structuredClone(definition.data),
    viewModel: new LoginViewModel({ repository: sender }),
    setData(patch) { Object.assign(this.data, patch) }
  })
  assert.equal(loginPage.data.codeSent, false)
  loginPage.handleEmailInput({ detail: { value: 'first@example.test' } })
  await loginPage.handleSendCode()
  assert.equal(loginPage.data.codeSent, false, '发送失败不显示有效期提示')
  sender.sendAuthCode = async () => ({ ok: true, cooldown: 60 })
  await loginPage.handleSendCode()
  assert.equal(loginPage.data.codeSent, true, '发送成功才显示提示')
  assert.equal(loginPage.data.cooldown, 60)
  cooldown.stop(loginPage)
  loginPage.setData({ cooldown: 0 })
  loginPage.handleEmailInput({ detail: { value: 'second@example.test' } })
  assert.equal(loginPage.data.codeSent, false, '换邮箱后清除旧提示')
  sender.sendAuthCode = () => new Promise(resolve => { finishSend = resolve })
  const oldSend = loginPage.handleSendCode()
  loginPage.handleEmailInput({ detail: { value: 'third@example.test' } })
  finishSend({ ok: true, cooldown: 60 }); await oldSend
  assert.equal(loginPage.data.codeSent, false, '旧邮箱的迟到发送结果不显示提示')
  assert.equal(loginPage.data.cooldown, 0)

  // 微信登录未勾选协议：弹层内展示《用户协议》和《隐私政策》全文；同意后自动勾选并继续登录，取消/关闭/切后台保持不变
  const { AGREEMENT_TEXT, PRIVACY_TEXT } = require('../miniprogram/utils/legal-content.js')
  const loginJson = JSON.parse(fs.readFileSync(path.join(root, 'page/login/index.json'), 'utf8'))
  const loginJs = fs.readFileSync(path.join(root, 'page/login/index.js'), 'utf8')
  assert(loginJson.usingComponents['bottom-sheet'], '登录页声明 bottom-sheet 组件')
  assert(page.includes('title="用户协议与隐私政策"') && page.includes('fixed-footer="{{true}}"'))
  assert(page.includes('bind:close="handleAgreementCancel"'))
  assert(page.includes('bindtap="handleAgreementCancel"') && page.includes('bindtap="handleAgreementConfirm"'))
  assert(page.includes('{{agreementText}}') && page.includes('{{privacyText}}'), '弹层正文渲染两份协议全文')
  assert(!loginJs.includes('wx.showModal'), '协议确认不再使用系统 wx.showModal')
  assert.equal(definition.data.agreementSheetVisible, false)
  assert(!definition.data.agreementText && !definition.data.privacyText, '首屏不传输隐藏的协议全文')
  assert(AGREEMENT_TEXT.length > 500 && PRIVACY_TEXT.length > 500)

  const realShowLoading = wx.showLoading, realHideLoading = wx.hideLoading, realShowModal = wx.showModal
  let wechatAttempts = 0
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  try {
    wx.showLoading = () => {}
    wx.hideLoading = () => {}
    global.wx.showModal = () => { throw new Error('协议确认不应调用 wx.showModal') }
    const agreementVm = new LoginViewModel({
      storage: memory(),
      repository: {
        login: () => {
          wechatAttempts += 1
          return Promise.resolve({ ok: false, reason: '模拟微信登录返回' })
        }
      }
    })
    const agreementPage = Object.assign({}, definition, {
      data: structuredClone(definition.data),
      viewModel: agreementVm,
      cooldownStore: memory(),
      setData(patch) { Object.assign(this.data, patch) }
    })

    agreementPage.handleWechatTap()
    await wait(180)
    assert.equal(agreementPage.data.agreementSheetVisible, true, '未勾选点击微信登录打开协议正文弹层')
    assert.equal(agreementPage.data.agreementText, AGREEMENT_TEXT)
    assert.equal(agreementPage.data.privacyText, PRIVACY_TEXT)
    assert.equal(agreementPage.data.agreed, false)
    assert.equal(wechatAttempts, 0, '弹层打开时尚未发起微信登录')

    agreementPage.handleAgreementCancel()
    assert.equal(agreementPage.data.agreementSheetVisible, false, '取消关闭协议弹层')
    assert.equal(agreementPage.data.agreed, false, '取消后 checkbox 保持未勾选')
    assert.equal(wechatAttempts, 0, '取消后不发起微信登录')

    agreementPage.handleWechatTap()
    await wait(180)
    assert.equal(agreementPage.data.agreementSheetVisible, true)
    agreementPage.onHide()
    assert.equal(agreementPage.data.agreementSheetVisible, false, '页面隐藏时自动关闭协议弹层')
    agreementPage.handleAgreementConfirm()
    assert.equal(agreementPage.data.agreed, false, '弹层已关闭时确认事件不生效')
    assert.equal(wechatAttempts, 0)

    agreementPage.handleWechatTap()
    await wait(180)
    agreementPage.handleAgreementConfirm()
    assert.equal(agreementPage.data.agreementSheetVisible, false, '同意后关闭协议弹层')
    assert.equal(agreementPage.data.agreed, true, '同意后自动勾选 checkbox')
    assert.equal(agreementVm.fields.agreed, true)
    assert.notEqual(agreementPage.data.errorField, 'agreed', '同意后清除协议勾选错误态')
    assert.equal(wechatAttempts, 1, '同意后自动继续微信登录')
    await wait(180)
    assert.equal(wechatAttempts, 1, '协议同意后不重复发起微信登录')
  } finally {
    wx.showLoading = realShowLoading
    wx.hideLoading = realHideLoading
    if (realShowModal === undefined) delete global.wx.showModal
    else global.wx.showModal = realShowModal
  }

  delete global.wx
  gateway.resetAuthGateway()
  console.log('登录表单通过：首次邮箱、协议、并发提交、失败重试、凭据不持久化与协议入口')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
