const assert = require('node:assert/strict')
const fs = require('node:fs')
const { MyViewModel } = require('../miniprogram/viewmodels/my-viewmodel.js')
const auth = require('../miniprogram/repositories/auth-repository.js')
const { savePreferences } = require('../miniprogram/repositories/preference-repository.js')
const values = {}
const storage = { get: key => values[key], set: (key, value) => { values[key] = value }, remove: key => delete values[key] }
let now = new Date(2026, 11, 1, 12).getTime()
const vm = new MyViewModel({ storage, now: () => now })
let data = vm.load().data
assert.equal(data.auth.displayName, '点击登录')
assert.equal(vm.tapRow('account').command.url, '/page/login/index')
assert.equal(vm.tapRow('profile').command.url, '/page/login/index')
assert.equal(vm.tapRow('account-deletion').command.url, '/page/login/index')
assert.deepEqual(data.learningTools.map(item => item.key), ['practice', 'layout'])
assert.deepEqual(data.learningTools.map(item => item.value), ['标准字号', '顺序模式'])
assert.deepEqual(data.serviceRows.map(row => row.key), ['feedback', 'about'])
assert.deepEqual(data.links.map(row => row.key), ['agreement', 'privacy'])
assert.equal(data.exam.configured, false)
assert.equal(vm.tapRow('add-countdown').command.url, '/page/exam-countdown/index?add=1')
let countdownPage
global.Page = definition => { countdownPage = definition }
require('../miniprogram/page/exam-countdown/index.js')
delete global.Page
function openCountdown(query) {
  const page = { ...countdownPage, data: { ...countdownPage.data }, setData(patch) { Object.assign(this.data, patch) } }
  page.onLoad(query)
  page.onShow()
  return page
}
assert.equal(openCountdown({}).data.editorVisible, false, '普通入口打开列表')
const adding = openCountdown({ add: '1' })
assert.equal(adding.data.editorVisible, true, '添加考试直接展开表单')
adding.handleCancelEdit()
adding.onShow()
assert.equal(adding.data.editorVisible, false, '取消后再次显示页面不会重开表单')
assert.equal(vm.tapRow('feedback').command.url, '/page/login/index')
assert.equal(vm.tapRow('content-confirm'), null)
auth.saveAuth(storage, { provider: 'email', userId: 'user', token: 'token', nickname: '同学', email: 'learner@example.test' })
data = vm.load().data
assert.equal(data.auth.displayName, '同学')
assert.equal(data.auth.accountTag, '邮箱登录')
assert.equal(data.auth.emailMasked, 'l***@example.test')
assert(!data.serviceRows.some(row => row.key === 'content-confirm'))
assert.equal(vm.tapRow('content-confirm'), null)
auth.saveAuth(storage, { provider: 'email', userId: 'test-user', token: 'test-token', email: 'Admin@QANDA.MAIL' })
data = vm.load().data
assert.equal(data.auth.displayName, '题小搭用户')
assert(!JSON.stringify(data.auth).includes('Admin@QANDA.MAIL'), '无昵称时标题也不能暴露完整邮箱')
assert.deepEqual(data.learningTools.map(item => item.key), ['practice', 'layout'])
assert.deepEqual(data.serviceRows.map(row => row.key), ['security', 'feedback', 'about'])
assert.equal(vm.tapRow('feedback').command.url, '/page/feedback/index')
assert.equal(vm.tapRow('content-confirm'), null)
assert.equal(vm.tapRow('profile').command.url, '/page/account/index')
for (const [key, route] of Object.entries({ account: 'account', practice: 'settings', security: 'account-security-hub', layout: 'practice-layout', countdown: 'exam-countdown', 'account-deletion': 'account-deletion', about: 'about' })) assert.equal(vm.tapRow(key).command.url, '/page/' + route + '/index')
savePreferences(storage, { moduleOrder: ['info', 'response', 'stem', 'tools'] })
assert.equal(vm.load().data.learningTools[1].value, '已调整顺序')
savePreferences(storage, {
  fontSize: 'large', layoutMode: 'custom', practiceStemPercent: 65,
  examCountdowns: [
    { examName: '已考', examDate: '2026-11-30' },
    { examName: '期末考试', examDate: '2026-12-19' },
    { examName: '英语四级', examDate: '2026-12-01' }
  ]
})
data = vm.load().data
assert.deepEqual(data.learningTools.map(item => item.value), ['大字号', '分屏 65/35'])
assert.equal(data.exam.examName, '英语四级')
assert.equal(data.exam.statusText, '今天考试')
now = new Date(2026, 11, 2).getTime()
assert.equal(vm.projectRemote().exam.daysLeft, 17)
now = new Date(2026, 11, 20).getTime()
assert.equal(vm.load().data.exam.examName, '期末考试')
assert.equal(vm.load().data.exam.statusText, '已结束')
assert(vm.openSheet('agreement').data.sheetBody.length > 20)
assert(vm.openSheet('privacy').data.sheetBody.includes('内容安全'))
assert(!Object.hasOwn(vm.projectRemote(), 'sheet'), '刷新保留已打开协议')
assert.equal(vm.closeSheet().data.sheet, '')
assert.equal(vm.tapRow('unknown'), null)
data = vm.logout().data
assert.equal(data.auth.loggedIn, false)
assert.equal(data.exam.configured, false, '退出后不展示原账号的考试')
assert.deepEqual(data.learningTools.map(item => item.value), ['标准字号', '顺序模式'])
assert(values['qandaPreferences:account:test-user'])
const account = fs.readFileSync(require.resolve('../miniprogram/page/account/index.wxml'), 'utf8')
const securityHub = fs.readFileSync(require.resolve('../miniprogram/page/account-security-hub/index.wxml'), 'utf8')
const myPage = fs.readFileSync(require.resolve('../miniprogram/page/my/index.wxml'), 'utf8')
assert.match(myPage, /class="profile"\s+bindtap="handleProfileTap"/)
assert(!myPage.includes('profile-entry'))
assert.match(myPage, /class="logout-block"/)
assert.match(myPage, /class="q-button logout-button"/)
assert(!myPage.includes('class="row" bindtap="confirmLogout"'))
assert.match(myPage, /data-key="{{exam.configured \? 'countdown' : 'add-countdown'}}"/)
assert.match(myPage, /<bottom-sheet[^>]+fixed-footer/)
assert.match(myPage, /slot="footer"/)
const myStyles = fs.readFileSync(require.resolve('../miniprogram/page/my/index.wxss'), 'utf8')
assert.match(myStyles, /\.legal-link\s*\{[^}]*min-height: var\(--touch-min\)/)
assert.match(myStyles, /\.my-page\s*\{[^}]*env\(safe-area-inset-bottom\)/)
assert.match(securityHub, /bindtap="handleAccountDeletion"/)
assert(!account.includes('bindtap="handleAccountDeletion"'), '注销入口不得再贴着保存按钮')
assert(account.includes('open-type="chooseAvatar"'))
assert(!account.includes('currentGrade'))
console.log('我的入口、绑定资料、偏好、协议、退出保留设置通过')
