const assert = require('node:assert/strict')
const { memory, attachFiles, owner, MiB } = require('./helpers/practice-storage.js')
const { createWxStorageAdapter } = require('../miniprogram/utils/wx-storage.js')
const { OnlinePractice } = require('../miniprogram/repositories/online-practice.js')
const { PracticeSession } = require('../miniprogram/models/practice-session.js')
const vault = require('../miniprogram/repositories/answer-vault.js')

const size = values => [...values].reduce((n, value) => n + Buffer.byteLength(value), 0)
const key = 'qandaOnline:owner:practice'
function sample() {
  return {
    id: 'practice', version: 1, status: 'IN_PROGRESS', feedback: 'IMMEDIATE', route: {},
    writer: { deviceId: 'phone', writerToken: 'writer', epoch: 1, acknowledgedSequence: 0 },
    items: [0, 1].map(i => ({ itemId: 'i' + i, position: i,
      question: { id: 'q' + i, revisionId: 'r' + i, type: 'TRUE_FALSE', stem: '题干😀'.repeat(3000) } })),
    offlineGrading: [0, 1].map(i => ({ itemId: 'i' + i, correctValue: !i, explanation: '答题解析😀' + i }))
  }
}
function reopen(platform) { return createWxStorageAdapter({ storage: platform }) }

function activePractice() {
  const { storage, platform, fs } = memory(false, true)
  const runtime = new OnlinePractice(storage)
  runtime.identity()
  const record = { id: 'practice', text: '题'.repeat(600000), cursor: 1 }
  storage.set(key, record)
  runtime.activeId = record.id
  const snapshot = runtime.get(record.id)
  const read = fs.readFileSync
  let reads = 0
  fs.readFileSync = (...args) => { reads++; return read(...args) }
  snapshot.cursor++
  storage.set(key, snapshot)
  assert.equal(runtime.get(record.id).cursor, 2)
  assert.equal(reads, 1, '当前卷只需读回校验变化的块')
  const other = reopen(platform)
  other.set(key, { ...record, cursor: 3 })
  other.set(key, { ...record, cursor: 4 })
  assert.equal(runtime.get(record.id).cursor, 4, '其他适配器两次换槽后仍需重读')
  reads = 0
  runtime.activeId = ''
  runtime.activeId = record.id
  assert.equal(runtime.get(record.id).cursor, 4)
  assert(reads > 1, '退出后重新读取已落盘的题干')
  runtime.queue.stop()
}

function interrupted() {
  const { storage, platform, files, fs } = memory(false, true)
  const first = { text: '中😀'.repeat(200000), answer: '原答案' }
  storage.set(key, first)
  const original = new Map(files)
  assert(original.size > 1)
  const write = fs.writeFileSync
  let writes = 0
  fs.writeFileSync = (...args) => {
    write(...args)
    if (++writes === 2) throw Error('模拟写入中断')
  }
  assert.throws(() => storage.set(key, { ...first, text: '改'.repeat(400000) }), /写入中断/)
  assert.deepEqual(files, original)
  assert.deepEqual(reopen(platform).get(key), first)
  fs.writeFileSync = write
  const update = { ...first, answer: '新答案' }
  platform.onWrite = id => { if (id === key) throw Error('模拟索引写入失败') }
  assert.throws(() => storage.set(key, update), /索引写入失败/)
  assert.deepEqual(files, original)
  platform.onWrite = null
  const unlink = fs.unlinkSync
  fs.unlinkSync = () => { throw Error('模拟旧文件清理失败') }
  storage.set(key, update)
  assert.equal(files.size, original.size + 1, '仅重写变化的末块')
  fs.unlinkSync = unlink
  assert.equal(reopen(platform).collectPracticeParts(owner), 1)
  assert.deepEqual(reopen(platform).get(key), update)
  fs.unlinkSync([...files.keys()][0])
  assert.throws(() => reopen(platform).get(key), /缓存不完整/)
}

async function upgrade() {
  const { storage, platform, raw } = memory()
  const snapshot = sample()
  snapshot.items[0].question.stem = '长题干'.repeat(150000)
  const saved = await vault.seal(storage, snapshot)
  saved.localState = { currentIndex: 1, answers: [{ answer: '旧草稿' }] }
  storage.set(key, saved)
  vault.publish(saved)
  storage.set('qandaOnline:other:practice', { text: '其他账号'.repeat(4000) })
  const before = new Map(raw)
  assert([...raw.keys()].some(id => id.startsWith('qandaPracticePart:')))
  platform.limit = size(raw.values())
  const { fs, files } = attachFiles(platform)
  const upgraded = reopen(platform)
  const create = () => upgraded.set('qandaOnlineCreate:owner', [{ key: '创建凭据' }])
  const write = fs.writeFileSync
  fs.writeFileSync = () => { throw Error('模拟迁移失败') }
  assert.throws(create, /迁移失败/)
  assert.deepEqual(raw, before)
  assert.equal(files.size, 0)
  fs.writeFileSync = write
  create()
  assert(size(raw.values()) < MiB)
  assert(![...raw.keys()].some(id => id.startsWith('qandaPracticePart:')))
  assert.equal(raw.get('qandaOnline:other:practice'), before.get('qandaOnline:other:practice'))
  const migrated = reopen(platform).get(key)
  assert.deepEqual(migrated, saved)
  const first = migrated.items[0]
  assert.equal((await vault.read(upgraded, first.gradingRef, first.question)).correctValue, true)
}

async function encryptedFiles() {
  const { storage, platform, raw, files, fs } = memory(false, true)
  const old = new Map(raw)
  const snapshot = sample()
  const set = platform.setStorage
  platform.setStorage = options => options.fail(Error('微信密钥写入失败'))
  await assert.rejects(vault.seal(storage, snapshot), /密钥写入失败/)
  assert.deepEqual(raw, old)
  assert.equal(files.size, 0)
  platform.setStorage = set
  const write = fs.writeFileSync
  fs.writeFileSync = (...args) => { write(...args); throw Error('模拟文件写入中断') }
  await assert.rejects(vault.seal(storage, snapshot), /文件写入中断/)
  assert.deepEqual(raw, old)
  assert.equal(files.size, 0)
  fs.writeFileSync = write
  const saved = await vault.seal(storage, snapshot)
  assert.equal(files.size, 1, '相邻小题合并为一块')
  const info = platform.getStorageInfoSync
  platform.getStorageInfoSync = () => ({})
  assert.equal(vault.collect(storage), 0, '无法核对索引时禁止回收')
  platform.getStorageInfoSync = info
  const file = [...files.keys()][0]
  const item = saved.items[1]
  const read = () => vault.read(reopen(platform), item.gradingRef, item.question)
  assert.equal((await read()).explanation, '答题解析😀1')
  files.get(file)[0] ^= 1
  await assert.rejects(read(), /暂时无法读取/)
  vault.discard(saved, storage)
  assert.deepEqual(raw, old)
  assert.equal(files.size, 0)
  snapshot.offlineGrading[0].explanation = '大题解析😀'.repeat(50000)
  const large = await vault.seal(storage, snapshot)
  const first = large.items[0]
  assert(first.gradingRef.blocks.length > 1)
  assert.equal((await vault.read(reopen(platform), first.gradingRef, first.question)).explanation, snapshot.offlineGrading[0].explanation)
  vault.discard(large, storage)
  assert.equal(files.size, 0)
}

function reclaimable(storage) {
  storage.set('qandaOnlineCompleted:owner', ['old'])
  storage.set('qandaOnline:owner:old', {
    id: 'old', status: 'SUBMITTED', cloudConfirmed: true, items: [], localResult: { items: [] }, title: '题'.repeat(50000)
  })
}
async function pressure() {
  const { storage, fs, files, raw } = memory(false, true)
  const runtime = new OnlinePractice(storage)
  runtime.identity()
  reclaimable(storage)
  storage.set('qandaOnline:owner:keep', { text: 'x'.repeat(2000) })
  const original = raw.get('qandaOnline:owner:keep')
  fs.limit = size(files.values())
  const saved = await runtime.sealSnapshot(sample())
  assert.equal(runtime.get('old'), null, '用户文件已满时应先释放已确认的副本')
  assert.equal(raw.get('qandaOnline:owner:keep'), original, '文件已满时不能继续往里迁移')
  vault.discard(saved, storage)
  assert.equal(files.size, 0)
  const before = new Map(raw)
  fs.limit = 0
  await assert.rejects(runtime.sealSnapshot(sample()), { code: 'PRACTICE_STORAGE_FULL' })
  assert.deepEqual(raw, before)
  assert.equal(files.size, 0)
  runtime.queue.stop()
}

async function queueInterruption(reclaim, changeWriter = false) {
  const { storage, platform } = memory(false, true)
  storage.set('qandaDeviceId', 'phone')
  const runtime = new OnlinePractice(storage)
  const saved = runtime.remember(await runtime.sealSnapshot(sample()))
  const quiz = runtime.quiz(saved)
  await vault.hydrate(storage, saved, quiz.questions, [0])
  const session = new PracticeSession({ quiz, restored: { sessionId: saved.id }, mode: 'order', feedback: 'IMMEDIATE' })
  session.reset()
  session.selectOption(0)
  if (reclaim) reclaimable(storage)
  const set = storage.set
  storage.set = (k, v) => {
    if (k === 'qandaSync:v1:owner:practice' && (!reclaim || runtime.get('old'))) throw Error('storage limit exceeded')
    return set(k, v)
  }
  if (reclaim) {
    runtime.save(session)
    assert.equal(runtime.get('old'), null)
    assert(!runtime.queue.isIdle(saved.id))
  } else {
    assert.throws(() => runtime.save(session), /保存失败/)
    assert(runtime.queue.isIdle(saved.id))
  }
  runtime.queue.stop()
  const fresh = new OnlinePractice(reopen(platform))
  const remote = sample()
  if (changeWriter) remote.writer = { ...remote.writer, epoch: 2, writerToken: 'next' }
  fresh.writerState = async () => ({ status: 'IN_PROGRESS', writer: remote.writer })
  fresh.required = async () => remote
  const restored = await fresh.prepare({ sessionId: saved.id })
  if (changeWriter) {
    assert.equal(restored.writer.epoch, 2)
    assert.equal(restored.localState, undefined, '新写入代次只使用云端确认的进度')
    fresh.restoreDetached()
    const archived = fresh.detachedSnapshot(saved.id)
    assert.deepEqual(archived.localState.answers[0].selectedKeys, ['true'], '未入队的草稿应保留为只读副本')
    assert.equal(fresh.get(saved.id).writer.epoch, 2)
    assert(fresh.queue.isIdle(saved.id), '不能跨代次补发旧作答')
    fresh.queue.stop()
    return
  }
  assert.deepEqual(restored.localState.answers[0].selectedKeys, ['true'])
  fresh.save(session)
  assert(!fresh.queue.isIdle(saved.id))
  fresh.queue.stop()
}

async function details() {
  const { storage } = memory(false, true)
  const practice = await vault.seal(storage, sample())
  storage.set(key, practice)
  vault.publish(practice)
  const historical = await vault.seal(storage, sample())
  storage.set('qandaContent:owner:q:r:', historical)
  vault.publish(historical)
  storage.set('qandaContentLatest:owner:q', { key: 'qandaContent:owner:q:r:', checkedAt: 0 })
  const pinned = await vault.seal(storage, sample())
  storage.set('qandaContent:owner:current:r:', pinned)
  vault.publish(pinned)
  storage.set('qandaContentLatest:owner:current', { key: 'qandaContent:owner:current:r:', checkedAt: Date.now() })
  vault.collect(storage, true)
  assert(!storage.get('qandaContent:owner:q:r:'))
  assert(!storage.get('qandaContentLatest:owner:q'))
  assert(storage.get('qandaContent:owner:current:r:'))
  for (const record of [practice, pinned]) {
    const item = record.items[0]
    assert.equal((await vault.read(storage, item.gradingRef, item.question)).correctValue, true)
  }
}

async function main() {
  activePractice()
  interrupted()
  await upgrade()
  await encryptedFiles()
  await pressure()
  await queueInterruption(true)
  await queueInterruption(false)
  await queueInterruption(false, true)
  await details()
  console.log('练习文件原子切换、旧缓存迁移、加密读回、容量回收与入队中断恢复检查通过')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
