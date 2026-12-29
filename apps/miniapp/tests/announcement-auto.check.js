const assert = require('node:assert/strict')
const { SubjectListViewModel } = require('../miniprogram/viewmodels/subject-list-viewmodel.js')
const reads = require('../miniprogram/repositories/announcement-reads.js')
const auth = require('../miniprogram/repositories/auth-repository.js')
const remote = require('../miniprogram/repositories/remote-data-repository.js')
const api = require('../miniprogram/repositories/api-transport.js')
let definition
const routes = []
global.Page = value => { definition = value }
global.wx = { navigateTo({ url, complete }) { routes.push(url); complete() } }
require('../miniprogram/page/subject-list/index.js')

const values = {}
const storage = { get: key => values[key], set: (key, value) => { values[key] = value }, remove: key => delete values[key] }
const login = id => auth.saveAuth(storage, { provider: 'email', userId: id, token: 'token-' + id })
const items = Array.from({ length: 22 }, (_, index) => ({
  id: 'notice-' + index, title: '公告 ' + index, pinned: index === 0, version: 1,
  body: '第 ' + (index + 1) + ' 条正文', updatedAt: '2026-10-10T00:00:00Z'
}))
let pages = [], fail = false, delay
api.request = async (_, path, query) => {
  if (path !== '/announcements') return { ok: true, data: {} }
  pages.push(query.page)
  if (fail) return { ok: false, reason: '离线' }
  if (delay) await delay
  return { ok: true, data: { items: items.slice((query.page - 1) * 20, query.page * 20), total: items.length } }
}

function home(ready = true) {
  return Object.assign({}, definition, {
    data: SubjectListViewModel.getInitialData(), _viewReady: ready,
    viewModel: new SubjectListViewModel({ storage }),
    loadRecentChoices: async () => {},
    setData(patch) { Object.assign(this.data, patch) }
  })
}

// 富文本可能在弹窗关闭、切页或切换用户后才触发 contentready。
function contentReady(page) {
  const key = page.data.selectedAnnouncement.readKey
  assert.ok(key)
  return () => page.handleAnnouncementContentReady({ currentTarget: { dataset: { key } } })
}

async function main() {
  remote.enable(true)
  login('one')
  items.slice(0, 20).forEach(item => reads.markRead(storage, item))
  const page = home(false)
  await page.refresh()
  assert.equal(page.data.announcementSheetVisible, false, '等待首次渲染')
  page.onReady()
  assert.equal(page.data.announcementSheetVisible, true)
  assert.equal(page.data.selectedAnnouncement.id, items[20].id, '跳过已读置顶，找到第二页未读')
  assert.equal(page.data.selectedAnnouncement.body, items[20].body)
  assert.equal(page.data.unreadAnnouncementCount, 2)
  assert.deepEqual(pages, [1, 2], '展示未读不重新请求第一页')
  assert.equal(reads.hasUnread(storage, [items[20]]), true, '渲染前不能标已读')
  contentReady(page)()
  assert.equal(reads.hasUnread(storage, [items[20]]), false)
  assert.equal(reads.hasUnread(storage, [items[21]]), true, '未打开的其他公告保持未读')
  assert.equal(page.data.hasUnreadAnnouncements, true)
  assert.equal(page.data.unreadAnnouncementCount, 1)
  page.handleAnnouncementTap()
  assert.deepEqual(routes, ['/page/announcements/index'], '弹窗里的全部公告打开独立公告页')
  page.onHide()
  assert.equal(page.data.announcementSheetVisible, false)
  assert.equal(page.data.selectedAnnouncement, null)
  page._homeHidden = false
  await page.refresh({ force: true })
  assert.equal(page.data.announcementSheetVisible, false, '切页和刷新不连弹')
  const another = home()
  await another.refresh()
  assert.equal(another.data.selectedAnnouncement.id, items[21].id)
  contentReady(another)()
  assert.equal(another.data.hasUnreadAnnouncements, false)
  const read = home()
  await read.refresh()
  assert.equal(read.data.announcementSheetVisible, false, '全部已读不弹窗')
  read.handleAnnouncementTap()
  assert.deepEqual(routes, ['/page/announcements/index', '/page/announcements/index'], '首页公告入口也可进入公告页')
  items[3] = { ...items[3], version: 2 }
  await read.refresh({ force: true })
  assert.equal(read.data.hasUnreadAnnouncements, true, '刷新发现新版公告后喇叭重新提示')
  assert.equal(read.data.announcementSheetVisible, false, '同一次访问不再弹窗')
  read.handleAnnouncementTap()
  assert.equal(read.data.searchVisible, false, '喇叭不触发搜索')
  assert.equal(routes.at(-1), '/page/announcements/index')
  assert.equal(reads.hasUnread(storage, [items[3]]), true, '只打开公告列表不写入已读')
  const updated = home()
  await updated.refresh({ force: true })
  assert.equal(updated.data.selectedAnnouncement.id, items[3].id, '版本变更后再提醒')
  const finishUpdated = contentReady(updated)
  updated.handleAnnouncementContentReady({ currentTarget: { dataset: { key: items[3].id + ':1' } } })
  assert.equal(reads.hasUnread(storage, [items[3]]), true, '旧版本的渲染事件不能标记新版本')
  updated.handleAnnouncementClose()
  finishUpdated()
  assert.equal(reads.hasUnread(storage, [items[3]]), true, '渲染前关闭保留未读')

  login('two')
  await updated.refresh()
  assert.equal(updated.data.selectedAnnouncement.id, items[0].id)
  finishUpdated()
  assert.equal(reads.hasUnread(storage, [items[0]]), true, '上一条公告的渲染事件不会误标当前公告')
  const finishPreviousUser = contentReady(updated)
  login('three')
  finishPreviousUser()
  assert.equal(reads.hasUnread(storage, [items[0]]), true, '旧账号绘制回调不能改新账号已读状态')
  updated.applyViewModelResult({ data: updated.viewModel.projectRemote() })
  assert.equal(updated.data.announcementSheetVisible, false)

  const hidden = home()
  let release
  delay = new Promise(resolve => { release = resolve })
  const pending = hidden.refresh({ force: true })
  hidden.onHide()
  release()
  await pending
  delay = null
  assert.equal(hidden.data.announcementSheetVisible, false, '隐藏时迟到的列表不弹窗')
  const searching = home()
  searching.data.searchVisible = true
  await searching.refresh()
  assert.equal(searching.data.announcementSheetVisible, false, '搜索时不抢焦点')
  const interrupted = home()
  await interrupted.refresh()
  const finishInterrupted = contentReady(interrupted)
  interrupted.onHide()
  finishInterrupted()
  assert.equal(reads.hasUnread(storage, [items[0]]), true, '隐藏后不标记已读')
  const retry = home()
  fail = true
  await retry.refresh({ force: true })
  assert.equal(retry.data.announcementSheetVisible, false, '读取失败不展示过期缓存')
  fail = false
  await retry.refresh({ force: true })
  assert.equal(retry.data.announcementSheetVisible, true, '成功重试可展示')
  auth.clearAuth(storage)
  const guest = home()
  pages = []
  await guest.refresh()
  assert.deepEqual(pages, [])
  assert.equal(guest.data.announcementSheetVisible, false)
  guest.handleAnnouncementTap()
  assert.equal(routes.at(-1), '/page/login/index', '游客查看公告前需登录')
  console.log('首次公告弹窗：跨页首条未读、渲染确认、切换账号、版本、重试与中断通过')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
