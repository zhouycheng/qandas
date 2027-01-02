const assert = require('node:assert/strict')
const { OnlinePractice } = require('../miniprogram/repositories/online-practice.js')
const repository = require('../miniprogram/repositories/practice-repository.js')
const remote = require('../miniprogram/repositories/remote-data-repository.js')
const vault = require('../miniprogram/repositories/answer-vault.js')
const { memory, owner } = require('./helpers/practice-storage.js')

const last = `qandaOnlineLast:${owner}`
const records = `qandaPracticeRecords:${owner}`
const closures = `qandaViewClosures:${owner}`
function view(id) {
  return {
    id, version: 1, status: 'CANCELLED', viewCompleted: true, configuration: { mode: 'view' },
    writer: { writerToken: 'writer' },
    items: [{ itemId: 'i', question: { id: 'q', type: 'TRUE_FALSE', revisionId: 'r', stem: '题'.repeat(12000) } }]
  }
}

async function closeView() {
  const { storage } = memory(false, true)
  const runtime = new OnlinePractice(storage)
  const snapshot = await runtime.sealSnapshot({ ...view('reading'), status: 'IN_PROGRESS', viewCompleted: false,
    offlineGrading: [{ itemId: 'i', correctValue: true }] })
  runtime.remember(snapshot)
  runtime.activeId = snapshot.id
  runtime.call = async () => ({ ok: false, statusCode: 503 })
  await runtime.completeView({ meta: { sessionId: snapshot.id } })
  assert.equal(runtime.get(snapshot.id).viewCompleted, true)
  assert(storage.get(closures).reading)
  runtime.activeId = ''
  assert.equal(runtime.pruneCompleted({ fits: () => true }), 0, '关闭请求未确认时不能回收背题')
  runtime.activeId = snapshot.id
  runtime.call = async () => ({ ok: true, data: { version: 2 } })
  await runtime.flushViewClosures()
  assert.equal(storage.get(last), '')
  assert.equal(runtime.pruneCompleted(), 0, '正在查看的内容继续保留')
  assert.equal((await vault.read(storage, snapshot.items[0].gradingRef, snapshot.items[0].question)).correctValue, true)
  runtime.activeId = ''
  assert.equal(runtime.pruneCompleted(), 1)
  assert.deepEqual(runtime.get(snapshot.id), { id: snapshot.id, status: 'CANCELLED', viewCompleted: true, version: 2 })
  assert.equal(storage.get(records).reading.status, 'CANCELLED')
  assert(!storage.keys().some(key => key.startsWith(vault.PREFIX)))
  assert.equal(runtime.pruneCompleted(), 0)
  const original = remote.getOverview
  remote.getOverview = () => ({ recentSession: { id: snapshot.id, status: 'IN_PROGRESS' } })
  try {
    assert.equal(repository.getResumableSession(storage), null, '旧的首页摘要不能重新打开背题')
    await assert.rejects(runtime.prepare({ sessionId: snapshot.id }), /已结束/)
  } finally { remote.getOverview = original; runtime.queue.stop() }
}

function pressure() {
  const { storage, platform, raw } = memory()
  const runtime = new OnlinePractice(storage)
  runtime.identity()
  const key = runtime.key('legacy')
  storage.set(key, view('legacy'))
  storage.set(last, 'legacy')
  runtime.queue.seed('legacy', 0)
  storage.remove(records)
  platform.limit = [...raw.values()].reduce((sum, value) => sum + Buffer.byteLength(value), 0)
  runtime.storePractice(`qandaOnlineCreate:${owner}`, [{ title: '新'.repeat(3000) }])
  assert.equal(runtime.get('legacy').items, undefined, '旧版漏记摘要的背题也能在容量紧张时回收')
  assert.equal(runtime.queue.get('legacy'), null)
  assert.equal(storage.get(last), '')
  runtime.queue.stop()
}

function fullFileIndex() {
  const { storage, platform, raw, files } = memory(false, true)
  const runtime = new OnlinePractice(storage)
  runtime.identity()
  const id = 'f46839a7-7aba-409c-845d-e2b252b949e5'
  storage.set(runtime.key(id), view(id))
  storage.set(records, { [id]: { id, mode: 'view', status: 'IN_PROGRESS', questionCount: 1 } })
  assert(files.size > 0)
  platform.limit = [...raw.values()].reduce((sum, value) => sum + Buffer.byteLength(value), 0)
  assert.equal(runtime.pruneCompleted({ fits: () => true }), 1)
  assert.equal(files.size, 0, '普通缓存已满时也能以结束标记替换文件索引')
  assert.equal(runtime.get(id).id, id)
  assert.equal(storage.get(records)[id].status, 'CANCELLED', '快照写入后中断的旧摘要也要更正')
  runtime.queue.stop()
}

function protect() {
  const { storage, platform, raw } = memory()
  const runtime = new OnlinePractice(storage)
  runtime.identity()
  const scenarios = {
    waiting: {}, detached: {}, sending: {}, excluded: {}, claim: {}, pending: {}, reviewing: {},
    released: { status: 'IN_PROGRESS', released: true },
    otherMode: { configuration: { mode: 'practice' } },
    result: { localResult: { items: [] } },
    assessing: { assessmentCommands: { i: { value: 'WRONG' } } }
  }
  for (const [id, changes] of Object.entries(scenarios)) storage.set(runtime.key(id), { ...view(id), ...changes })
  storage.set(closures, { waiting: { paused: true } })
  storage.set(runtime.key('detached') + ':detached', { snapshot: view('detached') })
  storage.set(runtime.key('sending') + ':wire:retry', { clientSequence: 1 })
  storage.set(`qandaWriterClaim:${owner}:claim`, { key: 'claim' })
  storage.set('qandaOnline:other:legacy', view('legacy'))
  runtime.queue.save('pending', { progress: { items: [] } })
  runtime.activeId = 'reviewing'
  const before = new Map(raw)
  assert.equal(runtime.pruneCompleted({ fits: () => true, exclude: 'excluded' }), 0)
  assert.deepEqual(raw, before)
  storage.set(runtime.key('interrupted'), view('interrupted'))
  platform.onWrite = key => { if (key === runtime.key('interrupted')) throw Error('storage limit exceeded') }
  assert.equal(runtime.pruneCompleted({ fits: () => true, exclude: 'excluded' }), 0)
  assert.deepEqual(runtime.get('interrupted'), view('interrupted'), '写入标记失败保留原快照')
  runtime.queue.stop()
}

async function main() {
  await closeView()
  pressure()
  fullFileIndex()
  protect()
  console.log('已确认结束的背题回收、旧记录和未同步数据保护检查通过')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
