// Only the isolated PostgreSQL fixture supplies this account.
const assert = require('node:assert/strict')
const api = require('../miniprogram/repositories/api-transport.js')
const remote = require('../miniprogram/repositories/remote-data-repository.js')
const auth = require('../miniprogram/repositories/auth-repository.js')
const online = require('../miniprogram/repositories/online-practice.js')
const { WrongBookViewModel } = require('../miniprogram/viewmodels/wrong-book-viewmodel.js')
const { PracticeViewModel } = require('../miniprogram/viewmodels/practice-viewmodel.js')
const env = process.env
assert.match(env.QANDA_TEST_URL, /^http:\/\/127\.0\.0\.1:\d+$/)
const values = new Map()
const storage = require('./helpers/encrypted-storage.js').encrypted({
  get: key => structuredClone(values.get(key)), set: (key, value) => values.set(key, structuredClone(value)),
  remove: key => values.delete(key), keys: () => [...values.keys()]
})
global.wx = { request(options) {
  const url = new URL(options.url)
  const read = options.method === 'GET'
  if (read) Object.entries(options.data).forEach(([key, value]) => url.searchParams.set(key, value))
  fetch(url, { method: options.method, headers: options.header, body: read ? undefined : JSON.stringify(options.data) })
    .then(async response => options.success({ statusCode: response.status, data: await response.json() }))
    .catch(error => options.fail({ errMsg: error.message }))
} }
async function main() {
  auth.saveAuth(storage, { provider: 'email', userId: env.QANDA_TEST_USER_ID, token: env.QANDA_TEST_TOKEN })
  api.configure({ baseUrl: env.QANDA_TEST_URL, tokenProvider: () => auth.getAuth(storage).token })
  remote.enable(true)
  online.enable(storage)
  const book = new WrongBookViewModel({ storage })
  const favorite = !!env.QANDA_TEST_FAVORITE_BANK
  const type = favorite ? 'favorite' : 'wrong'
  const subjectId = env.QANDA_TEST_SUBJECT
  book.load({ type })
  const first = (await book.refreshRemote()).data
  assert.equal(first.collectionError, '')
  assert.equal(first.directory, true)
  assert.equal(first.totalCount, favorite ? 12 : 9)
  assert.equal(first.subjects.length, 2)
  assert.equal(first.items.length, 0)
  assert.equal(book.prepareCollectionChange(), null, '科目目录不能一键清空所有科目')
  const start = await book.createPracticeCommand({ subjectId })
  const route = Object.fromEntries(new URLSearchParams(start.command.url.split('?')[1]))
  assert.equal(route.selectionKind, favorite ? 'FAVORITE' : 'WRONG')
  assert.equal(route.collectionChip, 'all')
  if (favorite) assert.deepEqual(route.bankIds.split(',').sort(), [env.QANDA_TEST_BANK_ID, env.QANDA_TEST_FAVORITE_BANK].sort())
  else {
    assert.equal(route.bankId, env.QANDA_TEST_BANK_ID)
    assert.equal(route.bankIds, undefined)
  }
  const practice = new PracticeViewModel({ storage })
  const view = await practice.load(route)
  assert.equal(view.data.total, favorite ? 6 : 3)
  book.load({ type, subjectId })
  const detail = (await book.refreshRemote()).data
  assert.equal(detail.items.length, 5)
  assert.equal(detail.subject.progress, favorite ? 4 : 0)
  assert.equal(detail.subject.availableCount, favorite ? 6 : 3)
  await book.loadMore()
  const rows = book.buildViewData().items
  assert.equal(rows.filter(row => !row.available).length, favorite ? 2 : 3)
  assert.equal(rows.some(row => row.typeText === '简答题'), favorite)
  const cleared = await book.prepareCollectionChange()()
  assert.equal(cleared.data.collectionError, '')
  assert.equal(cleared.data.items.length, 0)
  assert.equal(cleared.data.totalCount, favorite ? 4 : 3, '另一科目保留')
  book.load({ type })
  const remaining = (await book.refreshRemote()).data
  assert.equal(remaining.directory, false, '只剩一科，直接显示题目')
  assert.notEqual(remaining.subject.id, subjectId)
  assert.equal(remaining.items.length, favorite ? 4 : 3)
  assert.equal((await book.prepareCollectionChange()()).data.totalCount, 0)
  assert.equal((await book.reload()).data.items.length, 0)
  console.log(JSON.stringify({ passed: true, type, subjects: first.subjects.length, total: first.totalCount, retried: view.data.total, remaining: 0 }))
}
main().catch(error => { console.error(error); process.exitCode = 1 }).finally(() => online.current()?.queue?.stop())
