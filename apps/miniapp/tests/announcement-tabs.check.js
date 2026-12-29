const assert = require('node:assert/strict')
const api = require('../miniprogram/repositories/api-transport.js')
const remote = require('../miniprogram/repositories/remote-data-repository.js')
const auth = require('../miniprogram/repositories/auth-repository.js')
const reads = require('../miniprogram/repositories/announcement-reads.js')
const { createWxStorageAdapter } = require('../miniprogram/utils/wx-storage.js')

let definition
const routes = []
const values = new Map()
global.Page = value => { definition = value }
global.wx = {
  getStorageSync: key => values.get(key),
  setStorageSync: (key, value) => values.set(key, value),
  removeStorageSync: key => values.delete(key),
  navigateTo({ url, complete }) { routes.push(url); complete() },
  pageScrollTo() {}
}
require('../miniprogram/page/announcements/index.js')

const storage = createWxStorageAdapter()
const login = id => auth.saveAuth(storage, { provider: 'email', userId: id, token: 'token-' + id })
const event = dataset => ({ currentTarget: { dataset } })
const items = Array.from({ length: 22 }, (_, i) => ({
  id: 'n' + i, title: '公告 ' + i, body: '正文 ' + i, pinned: i === 0, version: 1,
  updatedAt: i === 20 ? '2026-11-06' : '2026-11-01'
}))
const pages = []
let failure = 0, delay
api.request = async (_, path, { page, pageSize }) => {
  assert.equal(path, '/announcements')
  pages.push(page)
  if (page === failure) return { ok: false, reason: '网络不可用' }
  if (delay) await delay
  return { ok: true, data: { items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length } }
}

function announcements(query) {
  const page = { ...definition, data: { ...definition.data }, setData(patch) { Object.assign(this.data, patch) } }
  page.onLoad(query)
  return page
}

async function main() {
  remote.enable(true)
  login('one')
  items.slice(0, 19).forEach(item => reads.markRead(storage, item))
  const list = announcements()
  failure = 2
  await list.onShow()
  assert.equal(list.data.error, '网络不可用')
  assert.equal(list.data.loading, false)
  assert.equal(list.data.items.length, 20, '第二页失败保留已加载的公告')
  failure = 0
  await list.handleRetry()
  assert.deepEqual(pages, [1, 2, 1, 2], '重试重新核对可见公告并补齐第二页')
  assert.equal(list.data.error, '')
  assert.equal(list.data.total, items.length)
  assert.equal(list.data.items[0].pinned, true)
  assert.equal(list.data.items[20].latest, true)
  assert.equal(list.data.unreadCount, 3)
  list.handleFilter(event({ filter: 'unread' }))
  assert.deepEqual(list.data.items.map(item => item.id), ['n19', 'n20', 'n21'])
  list.handleOpen(event({ id: 'n19' }))
  assert.deepEqual(routes, ['/page/announcements/index?id=n19&unread=1'])
  list.onHide()

  const reader = announcements({ id: 'n19', unread: '1' })
  await reader.onShow()
  assert.equal(pages.length, 4, '详情复用分页缓存')
  assert.equal(reader.data.articles[0].body, items[19].body)
  assert.equal(reader.data.previousId, '')
  assert.equal(reader.data.count, 3)
  const firstReady = event({ key: reader.data.articles[0].readKey })
  reader.handleStep(event({ direction: 'next' }))
  assert.equal(reader.data.position, 2)
  assert.equal(reader.data.articles[0].id, 'n20')
  reader.handleContentReady(firstReady)
  assert.equal(reads.hasUnread(storage, [items[19]]), true, '快速翻篇后旧正文事件失效')
  assert.equal(reads.hasUnread(storage, [items[20]]), true, '旧事件也不会误标当前文章')
  reader.handleContentReady(event({ key: reader.data.articles[0].readKey }))
  assert.equal(reads.hasUnread(storage, [items[20]]), false)
  failure = 1
  await reader.handleRetry()
  assert.equal(reader.data.error, '网络不可用')
  assert.equal(reader.data.articles[0].id, 'n20', '刷新失败仍可阅读当前正文')
  failure = 0
  await reader.handleRetry()
  assert.equal(reader.data.error, '')
  reader.handleStep(event({ direction: 'previous' }))
  assert.equal(reader.data.articles[0].id, 'n19')
  assert.equal(reader.data.nextId, 'n20', '连续阅读时仍可返回刚读过的一篇')
  reader.onHide()
  reader.handleContentReady(firstReady)
  assert.equal(reads.hasUnread(storage, [items[19]]), true, '隐藏后不标记已读')
  await list.onShow()
  assert.deepEqual(list.data.items.map(item => item.id), ['n19', 'n21'], '返回未读列表后移除读过的公告')
  list.handleFilter(event({ filter: 'all' }))
  assert.equal(list.data.items.length, items.length)

  let release
  delay = new Promise(resolve => { release = resolve })
  const pending = list.handleRetry()
  list.onHide()
  const hidden = { ...list.data }
  items[0] = { ...items[0], title: '离开页面后更新的标题' }
  release()
  await pending
  assert.deepEqual(list.data, hidden, '隐藏后不再接受迟到的刷新结果')
  await reader.onShow()
  login('two')
  reader.handleContentReady(firstReady)
  assert.equal(reads.hasUnread(storage, [items[19]]), true, '旧账号的渲染回调不能修改新账号')
  await reader.handleRetry()
  assert.deepEqual(reader.data.articles, [])
  assert.equal(reader.data.error, '请登录后查看公告')
  console.log('独立公告页：分页重试、未读筛选、连续阅读、迟到事件与账号隔离通过')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
