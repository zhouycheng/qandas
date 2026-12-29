// Runs against the disposable PostgreSQL fixture, never the configured student account.
const assert = require('node:assert/strict')
const api = require('../miniprogram/repositories/api-transport.js')
const remote = require('../miniprogram/repositories/remote-data-repository.js')
const auth = require('../miniprogram/repositories/auth-repository.js')
const { validPng } = require('../miniprogram/utils/valid-png.js')
const { SubjectListViewModel } = require('../miniprogram/viewmodels/subject-list-viewmodel.js')
const { AnnouncementsViewModel } = require('../miniprogram/viewmodels/announcements-viewmodel.js')
const env = process.env
assert.match(env.QANDA_TEST_URL, /^http:\/\/127\.0\.0\.1:\d+$/)
const values = new Map()
const storage = { get: k => values.get(k), set: (k, v) => values.set(k, v), remove: k => values.delete(k) }
global.wx = {
  request(options) {
    const url = new URL(options.url)
    const read = options.method === 'GET'
    if (read) Object.entries(options.data || {}).forEach(([k, v]) => url.searchParams.set(k, v))
    fetch(url, { method: options.method, headers: options.header, body: read ? undefined : JSON.stringify(options.data) })
      .then(async response => options.success({ statusCode: response.status, data: options.responseType === 'arraybuffer' ? await response.arrayBuffer() : await response.json() }))
      .catch(e => options.fail({ errMsg: e.message }))
  }
}
async function main() {
  auth.saveAuth(storage, { provider: 'email', userId: env.QANDA_TEST_USER_ID, token: env.QANDA_TEST_TOKEN })
  api.configure({ baseUrl: env.QANDA_TEST_URL, tokenProvider: () => auth.getAuth(storage).token })
  remote.enable(true)
  const home = new SubjectListViewModel({ storage })
  let ready = false
  const { data } = await home.refreshRemote({ onAnnouncementsReady: () => { ready = true } })
  assert.ok(ready)
  assert.equal(data.homeRefreshError, '')
  assert.ok(data.entries.length === 4)
  assert.equal(data.lastPractice.resumed, true)
  assert.match(data.lastPractice.metaText, /4 题/)
  const choices = await home.loadRecentChoices()
  assert.ok(choices.subjects.some(s => s.banks.some(b => b.id === env.QANDA_TEST_BANK_ID)))
  const first = home.openAnnouncement().data.selectedAnnouncement
  assert.equal(first.id, env.QANDA_TEST_NOTICE)
  assert.equal(first.pinned, true)
  assert.equal(first.showCommunityGroup, true)
  home.markAnnouncementRead(first)
  const vm = new AnnouncementsViewModel(storage)
  await vm.load(false)
  const list = vm.list(false)
  assert.ok(list.total >= 22)
  assert.equal(list.unreadCount, list.total - 1)
  assert.equal(list.items.some(item => item.id === env.QANDA_TEST_OTHER_NOTICE), false)
  assert.equal(vm.list(true).items.some(item => item.id === first.id), false)
  const next = vm.reader(first.id, false).nextId
  const current = vm.reader(next, false)
  assert.equal(current.previousId, first.id)
  assert.ok(current.articles[0].body)
  assert.equal(vm.markRead(current.articles[0]), true)
  assert.equal(home.projectRemote().unreadAnnouncementCount, list.total - 2)
  const group = await api.request('GET', '/community/group', {}, { token: '' })
  assert.equal(group.data.available, true)
  const image = await api.request('GET', '/community/group/image?v=' + group.data.version, {}, { token: '', responseType: 'arraybuffer' })
  assert.ok(validPng(image.data))
  console.log(JSON.stringify({ passed: true, total: list.total, read: 2, group: true, resume: true }))
}
main().catch(e => { console.error(e); process.exitCode = 1 })
