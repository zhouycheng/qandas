const assert = require('node:assert/strict')
const fs = require('node:fs')
const { CommunityGroupViewModel } = require('../miniprogram/viewmodels/community-group-viewmodel.js')
const repository = require('../miniprogram/repositories/community-group-repository.js')
const api = require('../miniprogram/repositories/api-transport.js')

async function checkBubbleReturn(component) {
  const { show, hide } = component.pageLifetimes
  const pending = []
  const events = []
  const bubble = {
    ...component.methods, active: true,
    data: { ...CommunityGroupViewModel.getInitialData(), bubble: true },
    setData(patch) { Object.assign(this.data, patch) },
    triggerEvent(name) { events.push(name) },
    viewModel: new CommunityGroupViewModel({
      repository: { load: () => new Promise(resolve => pending.push(resolve)) }
    })
  }
  const group = { available: true, imageUrl: '/cache/verified.png', expiresAt: new Date(Date.now() + 60000).toISOString() }
  try {
    show.call(bubble)
    assert.equal(bubble.data.imageUrl, '', '首次读取前不提前展示气泡')
    pending.shift()(group)
    await bubble.refreshPromise

    hide.call(bubble)
    assert.equal(bubble.data.imageUrl, group.imageUrl, '离开首页保留已校验的气泡')
    show.call(bubble)
    const firstReturn = bubble.refreshPromise
    assert.equal(bubble.refresh(false), firstReturn, '页面和组件同时刷新时合并请求')
    assert.equal(pending.length, 1)
    assert.equal(bubble.data.imageUrl, group.imageUrl, '返回首页校验中气泡仍然可见')
    assert.equal(bubble.data.loading, true)
    bubble.invite()
    assert.deepEqual(events, ['invite'], '返回后无需等待复核即可打开详情页')

    hide.call(bubble)
    show.call(bubble)
    pending.shift()({ available: false })
    await firstReturn
    assert.equal(bubble.data.imageUrl, group.imageUrl, '快速切换页面时忽略上一轮迟到的结果')
    pending.shift()({ ...group, imageUrl: '/cache/new.png' })
    await bubble.refreshPromise
    assert.equal(bubble.data.imageUrl, '/cache/new.png', '复核成功后换成新版本')

    hide.call(bubble)
    const originalTimeout = global.setTimeout
    let expire
    try {
      global.setTimeout = callback => { expire = callback }
      show.call(bubble)
    } finally {
      global.setTimeout = originalTimeout
    }
    bubble.data.expiresAt = new Date(Date.now() - 1).toISOString()
    bubble.invite()
    assert.deepEqual(events, ['invite'], '到期和计时器触发之间不接受过期入口的点击')
    expire()
    assert.equal(bubble.data.imageUrl, '', '复核未结束时仍按原有效期隐藏气泡')
    assert.equal(pending.length, 1, '到期时复用在途复核请求')
    pending.shift()(group)
    await bubble.refreshPromise

    hide.call(bubble)
    bubble.data.expiresAt = new Date(Date.now() - 1).toISOString()
    show.call(bubble)
    assert.equal(bubble.data.imageUrl, '', '离开期间群码到期，返回时立即隐藏')
    pending.shift()(group)
    await bubble.refreshPromise
    hide.call(bubble)
    show.call(bubble)
    pending.shift()({ available: false })
    await bubble.refreshPromise
    assert.equal(bubble.data.imageUrl, '', '后台确认群码停用后隐藏气泡')
  } finally {
    component.lifetimes.detached.call(bubble)
  }
}

async function main() {
  let group = { available: true, expiresAt: new Date(Date.now() + 60000).toISOString(), imageUrl: 'https://example.test/group?v=2' }
  const model = new CommunityGroupViewModel({ repository: { load: async () => group } })
  assert.equal((await model.load(true)).command.url, group.imageUrl)
  assert.equal((await model.load()).data.imageUrl, group.imageUrl)
  assert.match((await model.load()).data.expiresText, /^\d{1,2}月\d{1,2}日 \d{2}:\d{2}$/)
  group = Object.assign({}, group, { expiresAt: new Date(Date.now() - 1).toISOString() })
  assert.equal((await model.load(true)).command, null)
  assert.equal((await model.load()).data.imageUrl, '')
  assert.equal((await model.load()).data.expiresText, '')
  assert.match((await model.load()).data.message, /过期/)
  group = { available: false, expiresAt: null }
  assert.match((await model.load()).data.message, /更新中/)
  const failed = new CommunityGroupViewModel({ repository: { load: async () => { throw new Error('网络失败') } } })
  assert.equal((await failed.load(true)).data.message, '网络失败')

  let component, previews = []
  global.Component = value => { component = value }
  global.wx = { previewImage(options) { previews.push(options.current) } }
  require('../miniprogram/components/community-group/index.js')
  await checkBubbleReturn(component)
  group = { available: true, expiresAt: new Date(Date.now() + 60000).toISOString(), imageUrl: 'https://example.test/group' }
  const card = { ...component.methods, active: true, data: Object.assign({ hideUnavailable: true }, CommunityGroupViewModel.getInitialData()), viewModel: model, setData(patch) { Object.assign(this.data, patch) } }
  card.refresh = component.methods.refresh
  const events = []
  card.triggerEvent = name => events.push(name)
  card.invite()
  assert.deepEqual(events, [], '群码就绪前无法触发跳转')
  assert.equal(card.data.imageUrl, '', '首页气泡默认隐藏')
  await card.refresh(false)
  assert.equal(card.data.imageUrl, group.imageUrl, '图片加载成功后显示')
  card.invite()
  assert.deepEqual(events, ['invite'], '气泡请求打开详情页')
  assert.deepEqual(previews, [], '首页气泡点击后不直接预览图片')
  card.viewModel = failed
  await card.refresh(false)
  assert.equal(card.data.imageUrl, '', '图片加载失败后隐藏')
  card.viewModel = model
  group = { available: false, expiresAt: null }
  await card.refresh(false)
  assert.equal(card.data.imageUrl, '', '未配置群码时隐藏')
  const template = fs.readFileSync(require.resolve('../miniprogram/components/community-group/index.wxml'), 'utf8')
  assert.match(template, /wx:if="\{\{imageUrl\}\}" class="portal-theme group-bubble" bindtap="invite" aria-role="button"/)
  assert.ok(template.includes('加入用户交流群吧') && template.includes('查看群码'))
  assert.match(template, /class="group-qr"[^>]*mode="widthFix"[^>]*show-menu-by-longpress="\{\{true\}\}"[^>]*bindtap="open"/)
  const styles = fs.readFileSync(require.resolve('../miniprogram/components/community-group/index.wxss'), 'utf8')
  assert.match(styles, /\.group-bubble\s*\{[^}]*min-height: var\(--touch-min\)/)
  assert.doesNotMatch(styles, /\.group-bubble\s*\{[^}]*animation:/, '仅气泡内容浮动，热区保持固定')
  assert.match(styles, /\.group-speech\s*\{[^}]*animation: group-float/)
  assert.match(styles, /prefers-reduced-motion: reduce[^.]*\.group-speech\s*\{\s*animation: none/)
  assert.match(template, /compact && imageUrl[^\n]*catchtap="open"/, '卡片内按钮仅在群码可用时显示并拦截父级点击')
  const about = fs.readFileSync(require.resolve('../miniprogram/page/about/index.wxml'), 'utf8')
  assert.match(about, /<community-group hide-unavailable="\{\{true\}\}"\s*\/>/, '关于页沿用首页群码可用性规则')
  group = { available: true, expiresAt: new Date(Date.now() + 60000).toISOString(), imageUrl: 'https://example.test/group?v=4' }
  await card.refresh(false)
  assert.equal(card.data.imageUrl, group.imageUrl, '失败隐藏后再次获取可恢复气泡')
  await Promise.all([card.refresh(false), card.open()])
  assert.deepEqual(previews, [group.imageUrl], '刷新期间点击仍会预览')
  component.pageLifetimes.hide.call(card)
  assert.equal(card.data.imageUrl, '', '非气泡展示仍在页面隐藏时清空群码')
  await component.pageLifetimes.show.call(card)
  await card.refreshPromise
  assert.equal(card.data.imageUrl, group.imageUrl, '重新进入页面主动获取')
  assert.match(template, /class="group-arrow" src="\/assets\/icons\/arrow-right.svg"/, '入口显示右箭头图标')
  const home = fs.readFileSync(require.resolve('../miniprogram/page/subject-list/index.wxml'), 'utf8')
  assert.match(home, /id="home-community" hide-unavailable="\{\{true\}\}"/, '首页失败时隐藏气泡并保留组件实例')

  const route = 'page/community-group/index'
  assert.ok(require('../miniprogram/app.json').pages.includes(route))
  const detail = fs.readFileSync(require.resolve('../miniprogram/' + route + '.wxml'), 'utf8')
  assert.match(detail, /<community-group id="community-code" detail="\{\{true\}\}"/)
  let definition
  global.Page = value => { definition = value }
  require('../miniprogram/page/community-group/index.js')
  const page = {
    ...definition, data: {}, setData: card.setData,
    selectComponent(selector) { assert.equal(selector, '#community-code'); return card }
  }
  card.viewModel = failed
  await page.onPullDownRefresh()
  assert.equal(page.data.pullRefreshState, 'error')
  assert.equal(card.data.imageUrl, '', '详情刷新失败后移除旧码')
  card.viewModel = model
  await card.retry()
  assert.equal(card.data.imageUrl, group.imageUrl)
  assert.deepEqual(previews, [group.imageUrl], '重新获取不弹出大图')
  await page.onPullDownRefresh()
  assert.equal(page.data.pullRefreshState, 'success')
  page.onUnload()
  component.lifetimes.detached.call(card)
  delete global.Page
  delete global.Component
  delete global.wx

  const original = api.request
  api.configure({ baseUrl: 'https://example.test/api/v1' })
  const files = new Map()
  let decoded = true
  global.wx = {
    env: { USER_DATA_PATH: '/cache' },
    getImageInfo({ src, success, fail }) { assert.ok(src.startsWith('/cache/')); (decoded && files.has(src) ? success : fail)() },
    getFileSystemManager: () => ({
      writeFile({ filePath, data, success }) { files.set(filePath, data); success() },
      renameSync(from, to) { files.set(to, files.get(from)); files.delete(from) },
      unlinkSync(path) { files.delete(path) },
      readdirSync() { return [...files.keys()].map(path => path.slice('/cache/'.length)) }
    })
  }
  let version = 3, downloads = 0, states = 0, available = true, imageOk = true
  let expiresAt = new Date(Date.now() + 60000).toISOString()
  api.request = async (method, path, data, options) => {
    assert.equal(method, 'GET'); assert.equal(options.token, '')
    if (path === '/community/group') {
      states++
      return { ok: true, data: JSON.stringify({ available, version, expiresAt }) }
    }
    assert.equal(path, '/community/group/image?v=' + version)
    assert.equal(options.responseType, 'arraybuffer')
    downloads++
    return { ok: imageOk, data: new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,0,73,69,78,68,174,66,96,130]).buffer }
  }
  const first = await Promise.all([repository.load(), repository.load(), repository.load()])
  assert.equal(new Set(first.map(group => group.imageUrl)).size, 1)
  assert.equal(downloads, 1)
  assert.ok(files.has(first[0].imageUrl))
  await repository.load()
  assert.equal(downloads, 1)
  assert.equal(states, 4)
  version++
  imageOk = false
  await assert.rejects(repository.load(), /读取失败/)
  imageOk = true
  decoded = false
  await assert.rejects(repository.load(), /无法显示/)
  decoded = true
  const replacement = await repository.load()
  assert.notEqual(replacement.imageUrl, first[0].imageUrl)
  assert.deepEqual([...files.keys()], [replacement.imageUrl])
  available = false
  assert.equal((await repository.load()).imageUrl, '')
  available = true
  expiresAt = new Date(Date.now() - 1000).toISOString()
  assert.equal((await repository.load()).imageUrl, '')
  assert.equal(downloads, 4)
  api.request = async () => ({ ok: false, reason: '请求超时' })
  await assert.rejects(repository.load(), /请求超时/)
  delete global.wx
  api.request = original
  console.log('群码自检通过：有效预览、过期隐藏、未配置、读取失败、公共接口与版本图片地址')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
