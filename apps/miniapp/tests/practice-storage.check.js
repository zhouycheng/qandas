const assert = require('node:assert/strict')
const { createWxStorageAdapter } = require('../miniprogram/utils/wx-storage.js')
const { OnlinePractice } = require('../miniprogram/repositories/online-practice.js')
const { PracticeSession } = require('../miniprogram/models/practice-session.js')
const { clean } = require('../miniprogram/repositories/account-deletion-repository.js')
const { memory, owner, MiB } = require('./helpers/practice-storage.js')
const { uuid } = require('../miniprogram/repositories/api-transport.js')
const trial = require('../miniprogram/repositories/trial-practice.js')
const http = require('../miniprogram/repositories/http-gateway.js')
const vault = require('../miniprogram/repositories/answer-vault.js')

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

function growDraftInFullCache() {
  const { storage, platform, raw, fs, files } = memory(false, true)
  const key = 'qandaSync:v1:owner:s'
  const old = { userId: owner, sessionId: 's', payload: { answer: 'a'.repeat(5000) } }
  const next = { ...old, payload: { answer: old.payload.answer + 'b' } }
  storage.set(key, old)
  assert.equal(files.size, 0)
  platform.limit = [...raw.values()].reduce((n, text) => n + Buffer.byteLength(text), 0)
  platform.onWrite = id => { if (id === key) throw Error('模拟索引切换失败') }
  assert.throws(() => storage.set(key, next), /索引切换失败/)
  assert.deepEqual(storage.get(key), old)
  assert.equal(files.size, 0, '索引写入失败时回收未发布的文件')
  platform.onWrite = null
  storage.set(key, next)
  assert.equal(files.size, 1, '普通缓存已满时允许迁移正在更新的唯一草稿')
  assert.deepEqual(createWxStorageAdapter({ storage: platform }).get(key), next)

  let writes = 0
  const write = fs.writeFileSync
  fs.writeFileSync = (...args) => { writes++; write(...args) }
  platform.onWrite = id => { if (id === key) throw Error('storage limit exceeded') }
  assert.throws(() => storage.set(key, old), { code: 'PRACTICE_STORAGE_FULL' })
  assert.equal(writes, 1, '已走文件路径的记录不能因索引超限重复写入')
  assert.deepEqual(storage.get(key), next)
}

function assertNoGrading(raw, files = new Map()) {
  for (const value of [...raw.values(), ...files.values()]) {
    assert(!value.includes('仅限加密保存的内容'), '普通缓存及用户文件不得明文保存解析')
    assert(!value.includes('correctAnswer'), '普通缓存及用户文件不得明文保存判题数据')
  }
}

async function largePractice(snapshot = sample(1000), { storage, platform, raw, files } = memory()) {
  const runtime = new OnlinePractice(storage)
  snapshot.offlineGrading[999].correctAnswer = ['B']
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
  assertNoGrading(raw, files)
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
  assert.equal(loaded.localState.answers[0].isCorrect, true)
  assert.equal(restarted.queue.get(saved.id).payload.progress.items[0].itemId, loaded.items[0].itemId)
  const resumedQuiz = restarted.quiz(loaded)
  await vault.hydrate(restarted.storage, loaded, resumedQuiz.questions, [0, 999])
  for (const index of [0, 999]) {
    assert.equal(resumedQuiz.questions[index].stem, snapshot.items.find(item => item.position === index).question.stem)
    assert.equal(resumedQuiz.questions[index].explanation, snapshot.offlineGrading[index].explanation)
    assert.deepEqual(resumedQuiz.questions[index].answerKeys, snapshot.offlineGrading[index].correctAnswer)
  }
  const restored = restarted.restored(loaded)
  const resumed = new PracticeSession({ quiz: resumedQuiz, restored, mode: 'order', feedback: 'IMMEDIATE' })
  resumed.restore(restored)
  resumed.selectOption(1)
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
    resumed.forceSubmit()
    const result = await restarted.finish(resumed)
    assert.equal(result.objective.correct, 2)
    await restarted.flush(saved.id)
    assert.equal(submitted.kind, 'FINISH')
    assert.deepEqual(submitted.items.map(i => i.itemId), loaded.items.map(i => i.itemId))
    assert.equal(restarted.get(saved.id).cloudConfirmed, true)
    assert(!storage.keys().some(key => key.includes(':wire:')))
    assertNoGrading(raw, files)
  } finally {
    http.request = request
    restarted.queue.stop()
  }
}

async function consecutivePractice() {
  const { storage, platform } = memory(false, true)
  storage.set('qandaDeviceId', 'phone')
  const runtime = new OnlinePractice(storage)
  runtime.call = async (_, path) => ({ ok: true, data: path === '/practice/sessions'
    ? sample(1000) : { id: 'bank', questionCount: 1000 } })
  const ids = []
  try {
    // 旧实现每场约占 1.5 MiB，加上额外的作答预留后，第六场在开练时被拒绝。
    for (let count = 0; count < 6; count++) {
      const saved = await runtime.prepare({ bankId: 'bank', mode: 'order' })
      ids.push(saved.id)
      if (count !== 0) continue
      const quiz = runtime.quiz(saved)
      await vault.hydrate(storage, saved, quiz.questions, [0])
      const session = new PracticeSession({ quiz, restored: { sessionId: saved.id }, mode: 'order' })
      session.reset()
      session.selectOption(0)
      runtime.save(session)
    }
  } finally { runtime.queue.stop() }
  assert.equal(new Set(ids).size, 6)
  const restarted = new OnlinePractice(createWxStorageAdapter({ storage: platform }))
  try {
    const first = restarted.get(ids[0])
    assert.equal(first.items.length, 1000)
    assert.deepEqual(first.localState.answers[0].selectedKeys, ['A'])
    assert(!restarted.queue.isIdle(ids[0]))
    assert.deepEqual(restarted.queue.get(ids[0]).payload.progress.items[0].answer.optionKeys, ['A'])
    const quiz = restarted.quiz(first)
    await vault.hydrate(restarted.storage, first, quiz.questions, [0])
    assert.deepEqual(quiz.questions[0].answerKeys, ['A'])
  } finally { restarted.queue.stop() }
}

async function oversizedPractice() {
  const environment = memory(true, true)
  const { storage, platform, files, fs } = environment
  fs.writeFileSync(platform.env.USER_DATA_PATH + '/unrelated.txt', '保留其他文件', 'utf8')
  const guest = sample(1)
  guest.items[0].question.stem = '游客'.repeat(180000)
  const request = http.request
  http.request = async (_, path) => ({ ok: true, data: path === '/practice/trial-snapshots'
    ? structuredClone(guest) : { id: 'bank', questionCount: 1 } })
  try { await trial.prepare(storage, { bankId: 'bank' }) } finally { http.request = request }
  storage.set('qandaDeviceId', 'phone')
  const guestKeys = storage.keysStrict().sort()
  const originalFiles = new Map(files)
  storage.set('qandaAuth', { provider: 'email', userId: owner, token: 'test' })
  const snapshot = sample(1000)
  for (const item of snapshot.items) {
    item.question.stem = item.position + '题'.repeat(3600)
    snapshot.offlineGrading[item.position].explanation = item.position + '仅限加密保存的内容😀' + '解'.repeat(2500)
  }
  assert(snapshot.items.reduce((size, item) => size + Buffer.byteLength(item.question.stem), 0) > 10 * MiB)
  assert(snapshot.offlineGrading.reduce((size, item) => size + Buffer.byteLength(item.explanation), 0) > 7.1 * MiB)
  await largePractice(snapshot, environment)
  assert(files.size > originalFiles.size)
  const restarted = createWxStorageAdapter({ storage: platform })
  clean(restarted, owner)
  assert.deepEqual(restarted.keysStrict().sort(), guestKeys, '注销不能残留账号的加密缓存和索引')
  assert.deepEqual([...files.keys()].sort(), [...originalFiles.keys()].sort(), '注销清除账号文件并保留游客与无关文件')
  for (const [path, bytes] of originalFiles) assert(files.get(path).equals(bytes))
  assert.equal(trial.remaining(restarted), 1)
  const record = trial.get(restarted, guest.id).items[0]
  assert.equal(record.question.stem, guest.items[0].question.stem)
  assert.deepEqual((await vault.read(restarted, record.gradingRef, record.question)).correctAnswer, ['A'])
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

async function guest(withFiles) {
  const { storage, platform, raw, files } = memory(true, withFiles)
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
    if (files) assert.equal(files.size, 0)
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
  growDraftInFullCache()
  await largePractice()
  await replay()
  await fullCache()
  await guest(false)
  await guest(true)
  await failedReview()
  detached()
  await pressure()
  await consecutivePractice()
  await oversizedPractice()
  console.log('微信缓存限制、连续千题开练、超大题卷、加密判题、游客及未同步草稿检查通过')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
