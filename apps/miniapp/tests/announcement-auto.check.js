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

function acknowledge(page, key = page.data.selectedAnnouncement.readKey) {
  page.handleAnnouncementAcknowledge({ currentTarget: { dataset: { key } } })
}

async function returnHome(page) {
  page.onHide()
  assert.equal(page.data.announcementSheetVisible, false)
  assert.equal(page.data.selectedAnnouncement, null)
  page.onShow()
  // onShow 不返回刷新任务，等模拟接口的所有分页回调完成。
  await new Promise(resolve => setImmediate(resolve))
}

async function main() {
  remote.enable(true)
  login('one')
  values['qandaAnnouncementReads:one'] = { [items[0].id]: '1' }
  items.slice(1, 20).forEach(item => assert.equal(reads.acknowledge(storage, item), true))
  const page = home(false)
  const firstLoad = page.refresh()
  page.onShow()
  await firstLoad
  assert.equal(page.data.announcementSheetVisible, false, '等待首次渲染')
  page.onReady()
  assert.equal(page.data.announcementSheetVisible, true)
  assert.equal(page.data.selectedAnnouncement.id, items[20].id, '跳过历史已读置顶和已确认公告，找到第二页第一条')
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
  await returnHome(page)
  assert.equal(page.data.selectedAnnouncement.id, items[20].id, '正文已读、查看全部公告均不等于确认')
  page.handleAnnouncementClose()
  assert.equal(page.data.announcementSheetVisible, false)
  await page.refresh({ force: true })
  assert.equal(page.data.announcementSheetVisible, false, '临时关闭后同一次访问不连弹')
  await returnHome(page)
  assert.equal(page.data.selectedAnnouncement.id, items[20].id, '临时关闭后再次进入仍提醒')
  const messages = []
  wx.showToast = ({ title }) => messages.push(title)
  const save = storage.set
  storage.set = () => { throw new Error('full') }
  try { acknowledge(page) } finally { storage.set = save }
  assert.equal(page.data.announcementSheetVisible, true, '保存失败时可直接重试')
  assert.match(messages[0], /重试/)
  acknowledge(page)
  assert.equal(page.data.announcementSheetVisible, false, '点击我知道了后收起')
  await page.refresh()
  assert.equal(page.data.announcementSheetVisible, false, '同次访问不接着弹下一条')
  await returnHome(page)
  assert.equal(page.data.selectedAnnouncement.id, items[21].id, '下一次进入才展示下一条未确认公告')
  contentReady(page)()
  assert.equal(page.data.hasUnreadAnnouncements, false)
  await returnHome(page)
  assert.equal(page.data.selectedAnnouncement.id, items[21].id, '全部已读仍需确认')
  acknowledge(page)
  page.onHide()
  const read = home()
  const reload = read.refresh()
  read.onShow()
  await reload
  assert.equal(read.data.announcementSheetVisible, false, '重新创建首页后仍保留已确认记录')
  read.handleAnnouncementTap()
  assert.deepEqual(routes, ['/page/announcements/index', '/page/announcements/index'], '首页公告入口也可进入公告页')
  pages = []
  items.push({ ...items[21], id: 'new', title: '新公告' })
  await returnHome(read)
  assert.deepEqual(pages, [1, 2], '缓存期内再次进入也重新检查可见公告的每一页')
  assert.equal(read.data.selectedAnnouncement.id, 'new', '首条置顶未变化也可发现新公告')
  items.pop()
  await returnHome(read)
  assert.equal(read.data.announcementSheetVisible, false, '已撤回的公告不再提醒')
  items[3] = { ...items[3], version: 2 }
  await returnHome(read)
  assert.equal(read.data.selectedAnnouncement.readKey, items[3].id + ':2', '同一公告发布新版后重新提醒')
  read.handleAnnouncementClose()
  await read.refresh({ force: true })
  assert.equal(read.data.hasUnreadAnnouncements, true, '刷新发现新版公告后喇叭重新提示')
  assert.equal(read.data.announcementSheetVisible, false, '同一次访问不再弹窗')
  read.handleAnnouncementTap()
  assert.equal(read.data.searchVisible, false, '喇叭不触发搜索')
  assert.equal(routes.at(-1), '/page/announcements/index')
  assert.equal(reads.hasUnread(storage, [items[3]]), true, '只打开公告列表不写入已读')
  read.onHide()
  const updated = home()
  await updated.refresh({ force: true })
  assert.equal(updated.data.selectedAnnouncement.id, items[3].id, '版本变更后再提醒')
  const finishUpdated = contentReady(updated)
  updated.handleAnnouncementContentReady({ currentTarget: { dataset: { key: items[3].id + ':1' } } })
  acknowledge(updated, items[3].id + ':1')
  assert.equal(updated.data.announcementSheetVisible, true, '旧版本按钮不能确认当前版本')
  assert.equal(reads.hasUnread(storage, [items[3]]), true, '旧版本的渲染事件不能标记新版本')
  updated.handleAnnouncementClose()
  finishUpdated()
  assert.equal(reads.hasUnread(storage, [items[3]]), true, '渲染前关闭保留未读')

  login('two')
  await updated.refresh()
  assert.equal(updated.data.selectedAnnouncement.id, items[0].id)
  finishUpdated()
  acknowledge(updated, items[3].id + ':2')
  assert.equal(updated.data.announcementSheetVisible, true, '另一条公告的按钮事件不能确认当前公告')
  assert.equal(reads.hasUnread(storage, [items[0]]), true, '上一条公告的渲染事件不会误标当前公告')
  const finishPreviousUser = contentReady(updated)
  const previousKey = updated.data.selectedAnnouncement.readKey
  login('three')
  finishPreviousUser()
  acknowledge(updated, previousKey)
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
  assert.equal(interrupted.data.selectedAnnouncement.id, items[0].id, '旧账号点击不能替新账号确认同一公告')
  const finishInterrupted = contentReady(interrupted)
  interrupted.onHide()
  finishInterrupted()
  acknowledge(interrupted, previousKey)
  assert.equal(reads.hasUnread(storage, [items[0]]), true, '隐藏后不标记已读')
  const retry = home()
  fail = true
  await retry.refresh({ force: true })
  assert.equal(retry.data.announcementSheetVisible, false, '读取失败不展示过期缓存')
  fail = false
  await retry.refresh({ force: true })
  assert.equal(retry.data.announcementSheetVisible, true, '成功重试可展示')
  assert.equal(retry.data.selectedAnnouncement.id, items[0].id, '页面隐藏后的点击不会确认公告')
  auth.clearAuth(storage)
  const guest = home()
  pages = []
  await guest.refresh()
  assert.deepEqual(pages, [])
  assert.equal(guest.data.announcementSheetVisible, false)
  guest.handleAnnouncementTap()
  assert.equal(routes.at(-1), '/page/login/index', '游客查看公告前需登录')
  console.log('首页公告弹窗：逐条确认、跨页重查、临时关闭、发布与撤回、账号隔离、重试与中断通过')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
