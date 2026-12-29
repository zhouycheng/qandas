const assert = require('node:assert/strict')
const { createWxStorageAdapter } = require('../miniprogram/utils/wx-storage.js')
const { OnlinePractice } = require('../miniprogram/repositories/online-practice.js')
const { PracticeSession } = require('../miniprogram/models/practice-session.js')
const { clean } = require('../miniprogram/repositories/account-deletion-repository.js')
const { encrypted } = require('./helpers/encrypted-storage.js')
const { uuid } = require('../miniprogram/repositories/api-transport.js')
const trial = require('../miniprogram/repositories/trial-practice.js')
const http = require('../miniprogram/repositories/http-gateway.js')
const vault = require('../miniprogram/repositories/answer-vault.js')

const MiB = 1024 * 1024
const owner = 'owner'
function memory(guest = false) {
  const raw = new Map()
  let used = 0
  const size = text => text ? Buffer.byteLength(text) : 0
  const platform = {
    limit: 10 * MiB,
    getAppBaseInfo: () => ({ SDKVersion: '3.10.0' }),
    getStorageInfoSync: () => ({ keys: [...raw.keys()], currentSize: Math.ceil(used / 1024), limitSize: platform.limit / 1024 }),
    getStorageSync: key => raw.has(key) ? JSON.parse(raw.get(key)) : '',
    setStorageSync(key, value) {
      const text = JSON.stringify(value)
      const next = used + size(text) - size(raw.get(key))
      if (size(text) > MiB) throw Error('setStorageSync:fail data size exceeds limit')
      if (next > platform.limit) throw { errMsg: 'setStorageSync:fail storage limit exceeded' }
      if (this.onWrite) this.onWrite(key, value)
      raw.set(key, text)
      used = next
    },
    removeStorageSync(key) { used -= size(raw.get(key)); raw.delete(key) },
    setStorage({ key, data, encrypt, success, fail }) {
      assert(encrypt)
      assert(size(data) < 0.7 * MiB)
      secure.setEncrypted(key, data).then(success, fail)
    },
    getStorage({ key, encrypt, success, fail }) {
      assert(encrypt)
      secure.getEncrypted(key).then(data => success({ data }), fail)
    }
  }
  const secure = encrypted({ set: (key, value) => platform.setStorageSync(key, value), get: platform.getStorageSync })
  const storage = createWxStorageAdapter({ storage: platform })
  if (!guest) storage.set('qandaAuth', { provider: 'email', userId: owner, token: 'test' })
  return { raw, platform, storage }
}

function sample(count) {
  const items = Array.from({ length: count }, (_, position) => ({
    position, itemId: uuid(),
    question: { id: uuid(), type: 'SINGLE_CHOICE', revisionId: uuid(), stem: '这是一道普通练习题。'.repeat(8),
      options: ['A', 'B', 'C', 'D'].map(key => ({ key, content: '这是该题的一个选项。'.repeat(2) })) }
  }))
  return {
    id: uuid(), status: 'IN_PROGRESS', feedback: 'IMMEDIATE', version: 1, questionBankId: 'bank',
    writer: { deviceId: 'phone', writerToken: 'token', epoch: 1, acknowledgedSequence: 0 },
    offlineGrading: items.map(({ itemId }) => ({ itemId, correctAnswer: ['A'], explanation: '仅限加密保存的内容' })),
    items: items.reverse()
  }
}

function atomicWrites() {
  const { raw, platform, storage } = memory()
  const key = 'qandaOnline:owner:s', other = 'qandaOnline:other:s'
  const old = { localState: { currentIndex: 2 } }
  const large = { text: 'a'.repeat(256 * 1024 - 10) + '😀中文'.repeat(120000), currentIndex: 3 }
  platform.setStorageSync(key, old)
  const before = new Map(raw)
  let writes = 0
  platform.onWrite = () => { if (++writes === 2) throw Error('模拟分块写入中断') }
  assert.throws(() => storage.set(key, large), /写入中断/)
  assert.deepEqual(raw, before)
  assert.deepEqual(storage.get(key), old)
  platform.onWrite = null
  storage.set(key, large)
  assert.deepEqual(storage.keys(), [...before.keys()])
  assert.deepEqual(storage.keysStrict(), storage.keys())
  assert.deepEqual(storage.info().keys, storage.keys())
  const published = new Map(raw)
  writes = 0
  platform.onWrite = id => {
    if (id === key) throw { errMsg: 'setStorageSync:fail storage limit exceeded' }
    writes++
  }
  assert.throws(() => storage.set(key, { ...large, currentIndex: 4 }), /小程序缓存空间不足/)
  assert.equal(writes, 1, '仅游标改变时复用所有未变化的块')
  assert.deepEqual(raw, published)
  assert.deepEqual(createWxStorageAdapter({ storage: platform }).get(key), large)
  platform.onWrite = null
  const part = [...raw.keys()].find(id => !before.has(id))
  const value = platform.getStorageSync(part)
  platform.removeStorageSync(part)
  assert.throws(() => storage.get(key), /缓存不完整/)
  platform.setStorageSync(part, value)
  storage.set(key, old)
  assert.deepEqual(raw, before, '改写为小记录时回收原有块')
  storage.set(key, large)
  storage.set(other, large)
  storage.set(trial.KEY, large)
  const orphan = part.replace('owner:s:', 'owner:orphan:')
  platform.setStorageSync(orphan, value)
  const otherOrphan = orphan.replace('owner:', 'other:')
  platform.setStorageSync(otherOrphan, value)
  clean(storage, owner)
  assert(![...raw.keys()].some(id => id.includes('owner:')))
  assert(raw.has(otherOrphan))
  assert.deepEqual(storage.get(trial.KEY), large)
  assert.deepEqual(storage.get(other), large)
  storage.remove(other)
  storage.remove(trial.KEY)
  assert.deepEqual([...raw.keys()], [otherOrphan])
}

async function largePractice() {
  const { storage, platform, raw } = memory()
  const snapshot = sample(1000)
  const runtime = new OnlinePractice(storage)
  let starts = 0
  runtime.call = async (method, path) => {
    if (path === '/question-banks/bank') return { ok: true, data: { id: 'bank', contentVersion: 1, questionCount: 1000 } }
    assert.equal(path, '/practice/sessions')
    starts++
    return { ok: true, data: structuredClone(snapshot) }
  }
  storage.set('qandaDeviceId', 'phone')
  const start = () => runtime.prepare({ bankId: 'bank', mode: 'order' })
  const [saved, same] = await Promise.all([start(), start()])
  assert.equal(starts, 1)
  assert.equal(saved.id, same.id)
  assert(Buffer.byteLength(JSON.stringify(saved)) > MiB)
  assert(![...raw.values()].some(value => value.includes('仅限加密保存的内容')))
  const quiz = runtime.quiz(saved)
  await vault.hydrate(storage, saved, quiz.questions, [0])
  const session = new PracticeSession({ quiz, restored: { sessionId: saved.id }, mode: 'order', feedback: 'IMMEDIATE' })
  session.reset()
  session.selectOption(0)
  session.showQuestionAtIndex(999)
  runtime.save(session)
  runtime.queue.stop()
  const restarted = new OnlinePractice(createWxStorageAdapter({ storage: platform }))
  restarted.writerState = async () => ({ status: 'IN_PROGRESS', writer: snapshot.writer })
  const loaded = await restarted.prepare({ sessionId: saved.id })
  assert.deepEqual(loaded.items.map(i => i.itemId), snapshot.items.map(i => i.itemId).reverse())
  assert.equal(loaded.localState.currentIndex, 999)
  assert.equal(loaded.localState.answers[0].questionId, saved.items[0].question.id)
  assert.equal(restarted.queue.get(saved.id).payload.progress.items[0].itemId, loaded.items[0].itemId)
  const sealed = await restarted.sealSnapshot(snapshot, loaded)
  assert.deepEqual(sealed.items.map(i => i.gradingRef), saved.items.map(i => i.gradingRef))
  const request = http.request
  let submitted
  http.request = async (method, path, body) => {
    submitted = body
    return { ok: true, data: {
      state: 'COMMITTED', resultId: 'result',
      acknowledgement: { version: 2, writer: saved.writer, acknowledgedSequence: body.clientSequence }
    } }
  }
  try {
    session.forceSubmit()
    await restarted.finish(session)
    await restarted.flush(saved.id)
    assert.equal(submitted.kind, 'FINISH')
    assert.deepEqual(submitted.items.map(i => i.itemId), loaded.items.map(i => i.itemId))
    assert.equal(restarted.get(saved.id).cloudConfirmed, true)
    assert(!storage.keys().some(key => key.includes(':wire:')))
  } finally {
    http.request = request
    restarted.queue.stop()
  }
}

async function pressure() {
  const { storage, platform, raw } = memory()
  const runtime = new OnlinePractice(storage)
  runtime.identity()
  const protectedIds = ['active', 'unsynced', 'assessment', 'last', 'review']
  runtime.activeId = 'review'
  const eligible = ['a', 'b', 'c']
  storage.set('qandaOnlineCompleted:owner', [...protectedIds, ...eligible])
  storage.set('qandaOnlineLast:owner', 'last')
  for (const id of [...protectedIds, ...eligible]) {
    storage.set(runtime.key(id), {
      id, status: id === 'active' ? 'IN_PROGRESS' : 'SUBMITTED', cloudConfirmed: true, items: [],
      assessmentCommands: id === 'assessment' ? { i: { value: 'WRONG' } } : {},
      localResult: { items: [] }, title: 'x'.repeat(80 * 1024)
    })
  }
  runtime.queue.save('unsynced', { progress: { items: [{ itemId: 'i', answer: '不要清除' }] } })
  const draft = runtime.queue.get('unsynced')
  const snapshot = sample(1)
  snapshot.offlineGrading[0].explanation = '题'.repeat(30000)
  platform.limit = (storage.info().currentSize + 4) * 1024
  const sealed = await runtime.sealSnapshot(snapshot)
  assert.deepEqual(storage.get('qandaOnlineCompleted:owner'), protectedIds)
  vault.discard(sealed, storage)
  const before = new Map(raw)
  platform.limit = (storage.info().currentSize + 4) * 1024
  await assert.rejects(runtime.sealSnapshot(snapshot), /小程序缓存空间不足/)
  assert.deepEqual(raw, before)
  assert.deepEqual(runtime.queue.get('unsynced'), draft)
  runtime.queue.stop()
}

async function fullCache() {
  const { storage, platform, raw } = memory()
  const runtime = new OnlinePractice(storage)
  runtime.identity()
  const snapshot = sample(1)
  storage.set('qandaDeviceId', 'phone')
  storage.set('qandaOnlineCompleted:owner', ['old'])
  storage.set(runtime.key('old'), { id: 'old', status: 'SUBMITTED', cloudConfirmed: true,
    items: [], localResult: { items: [] }, title: '题'.repeat(40000) })
  platform.limit = [...raw.values()].reduce((n, text) => n + Buffer.byteLength(text), 0)
  runtime.call = async (method, path) => path === '/question-banks/bank'
    ? { ok: true, data: { id: 'bank', questionCount: 1 } }
    : { ok: true, data: structuredClone(snapshot) }
  const created = await runtime.prepare({ bankId: 'bank', mode: 'order' })
  assert.equal(created.id, snapshot.id)
  assert.equal(runtime.get('old'), null)
  assert(!raw.has('qandaSync:v1:owner:index'))
  runtime.queue.stop()
}

async function replay() {
  const { storage, platform } = memory()
  const snapshot = sample(1)
  const runtime = new OnlinePractice(storage)
  storage.set('qandaDeviceId', 'phone')
  runtime.call = async (method, path) => path === '/question-banks/bank'
    ? { ok: true, data: { id: 'bank', questionCount: 1 } }
    : { ok: true, data: structuredClone(snapshot) }
  platform.onWrite = (key, value) => {
    if (key === 'qandaOnlineCreate:owner' && !value.length) throw Error('模拟清理创建凭据中断')
  }
  const start = () => runtime.prepare({ bankId: 'bank', mode: 'order' })
  await assert.rejects(start(), /清理创建凭据中断/)
  platform.onWrite = null
  const saved = runtime.get(snapshot.id), quiz = runtime.quiz(saved)
  await vault.hydrate(storage, saved, quiz.questions, [0])
  const session = new PracticeSession({ quiz, restored: { sessionId: saved.id }, mode: 'order', feedback: 'IMMEDIATE' })
  session.reset()
  session.selectOption(0)
  runtime.save(session)
  const draft = runtime.queue.get(saved.id)
  const resumed = await start()
  assert.deepEqual(resumed.localState.answers[0].selectedKeys, ['A'])
  assert.deepEqual(runtime.queue.get(saved.id), draft)
  assert.deepEqual(storage.get('qandaOnlineCreate:owner'), [])
  runtime.queue.stop()
}

async function guest() {
  const { storage, platform, raw } = memory(true)
  const snapshot = sample(1)
  snapshot.items[0].question.stem = '题'.repeat(360000)
  const request = http.request
  http.request = async (_, path) => ({ ok: true, data: path === '/practice/trial-snapshots'
    ? structuredClone(snapshot) : { id: 'bank', contentVersion: 1, questionCount: 1 } })
  try {
    platform.onWrite = key => { if (key === trial.KEY) throw Error('模拟试答落盘失败') }
    await assert.rejects(trial.prepare(storage, { bankId: 'bank' }), /落盘失败/)
    assert.equal(trial.remaining(storage), 2)
    assert.equal(raw.size, 0)
    platform.onWrite = null
    await trial.prepare(storage, { bankId: 'bank' })
    assert.equal(trial.remaining(storage), 1)
    assert.equal(trial.get(storage, snapshot.id).items[0].question.stem, snapshot.items[0].question.stem)
  } finally { http.request = request }
}

async function failedReview() {
  const { storage, platform } = memory()
  const runtime = new OnlinePractice(storage)
  const { id, items, writer } = sample(1)
  items[0].question.correctAnswer = ['A']
  runtime.writerState = async () => ({ status: 'SUBMITTED', writer })
  runtime.required = async (method, path) => path.endsWith('/result') ? { id, items } : { id, status: 'SUBMITTED', version: 1 }
  platform.onWrite = key => { if (key === runtime.key(id)) throw Error('模拟成绩缓存写入中断') }
  await assert.rejects(runtime.prepare({ sessionId: id, review: '1' }), /成绩缓存写入中断/)
  assert(!storage.keys().some(key => key.startsWith(vault.PREFIX)), '回看成绩失败也要撤销暂存的答案块')
  runtime.queue.stop()
}

function detached() {
  const { storage, platform } = memory()
  const runtime = new OnlinePractice(storage)
  const key = 'qandaOnline:owner:s:detached'
  storage.set(key, { snapshot: { id: 's', items: [], status: 'IN_PROGRESS' }, draft: { userId: owner, sessionId: 's', revision: 1, payload: { answer: '保留' } } })
  const original = storage.get(key)
  platform.onWrite = id => { if (id === 'qandaSync:v1:owner:s') throw Error('模拟恢复中断') }
  assert.throws(() => runtime.restoreDetached(), /模拟恢复中断/)
  assert.deepEqual(storage.get(key), original, '恢复中断必须保留隔离的草稿')
  platform.onWrite = null
  runtime.restoreDetached()
  assert.deepEqual(runtime.queue.get('s'), original.draft)
  runtime.queue.stop()
}

async function main() {
  atomicWrites()
  await largePractice()
  await replay()
  await fullCache()
  await guest()
  await failedReview()
  detached()
  await pressure()
  console.log('微信单条缓存限制、千题重开、容量回收、游客与未同步草稿检查通过')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
