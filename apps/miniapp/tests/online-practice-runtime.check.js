const assert = require('node:assert/strict')
const http = require('../miniprogram/repositories/http-gateway.js')
const online = require('../miniprogram/repositories/online-practice.js')
const vault = require('../miniprogram/repositories/answer-vault.js')
const { PracticeViewModel } = require('../miniprogram/viewmodels/practice-viewmodel.js')
const { PracticeSession } = require('../miniprogram/models/practice-session.js')
const { encrypted } = require('./helpers/encrypted-storage.js')
const copy = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value))
async function main() {
  const data = { qandaAuth: { provider: 'email', userId: 'u1', token: 'token1' }, qandaDeviceId: 'device1' }
  let full = false, offline = false, lostCreate = true, lostFinish = true, version = 1
  const storage = encrypted({ get: k => copy(data[k]), set: (k, v) => { if (full) throw Error('full'); data[k] = copy(v) }, remove: k => delete data[k], keys: () => Object.keys(data) })
  const writer = { deviceId: 'device1', writerToken: 'writer1', acknowledgedSequence: 0, version: 1 }
  const snapshot = { id: 's1', questionBankId: 'b1', version: 1, status: 'IN_PROGRESS', feedback: 'IMMEDIATE', currentIndex: 0, durationSeconds: 0,
    writer, configuration: { count: 2, mode: 'practice', chapterIds: [], feedback: 'IMMEDIATE', contentVersion: 1 },
    items: ['SINGLE_CHOICE', 'SHORT_ANSWER'].map((type, i) => ({ itemId: 'i' + i, position: i, question: { id: 'q' + i, revisionId: 'r' + i, type, options: type === 'SINGLE_CHOICE' ? [{ key: 'A', content: '甲' }, { key: 'B', content: '乙' }] : [], assetIds: [] } })),
    offlineGrading: [{ itemId: 'i0', correctAnswer: ['A'], explanation: '仅答后展示的解析' }, { itemId: 'i1', referenceAnswer: '简答参考内容', explanation: '简答解析' }] }
  const requests = [], commands = new Map(), original = http.request
  http.request = async (method, path, body, settings = {}) => {
    requests.push({ method, path, body: copy(body), settings, offline })
    if (offline) return { ok: false, statusCode: 0, reason: '网络暂不可用' }
    if (path === '/question-banks/b1') return { ok: true, data: { id: 'b1', contentVersion: 1, questionCount: 2, name: '练习题库' } }
    if (path === '/practice/sessions') {
      if (lostCreate) { lostCreate = false; return { ok: false, statusCode: 0, reason: '请求超时' } }
      return { ok: true, data: copy(snapshot) }
    }
    if (path.endsWith('/sync-commands') && method === 'POST') {
      const key = settings.idempotencyKey
      if (!commands.has(key)) commands.set(key, { state: 'COMMITTED', acknowledgement: { id: 's1', version: ++version, acknowledgedSequence: body.clientSequence, writer: { ...writer, version } }, resultId: body.kind === 'FINISH' ? 'result1' : null, result: null })
      if (body.kind === 'FINISH' && lostFinish) { lostFinish = false; return { ok: false, statusCode: 0, reason: '请求超时' } }
      return { ok: true, data: copy(commands.get(key)) }
    }
    if (method === 'GET' && path.includes('/sync-commands/')) return commands.has(path.split('/').pop()) ? { ok: true, data: copy(commands.get(path.split('/').pop())) } : { ok: false, statusCode: 404 }
    if (path.endsWith('/self-assessment')) return { ok: true, data: { version: ++version } }
    throw Error('Unexpected request ' + path)
  }
  const runtime = online.enable(storage)
  await assert.rejects(runtime.prepare({ bankId: 'b1', mode: 'practice' }), /超时/)
  const saved = await runtime.prepare({ bankId: 'b1', mode: 'practice' })
  const creations = requests.filter(r => r.path === '/practice/sessions')
  assert.equal(creations[0].settings.idempotencyKey, creations[1].settings.idempotencyKey)
  assert.deepEqual(creations[0].body, creations[1].body)
  assert(!JSON.stringify(data).includes('仅答后展示的解析'))
  const quiz = runtime.quiz(saved)
  await vault.hydrate(storage, saved, quiz.questions, [0, 1])
  const session = new PracticeSession({ quiz, restored: { sessionId: 's1' }, mode: 'practice', feedback: 'IMMEDIATE' })
  session.reset(); session.selectOption(1)
  assert.equal(session.state.answers[0].isCorrect, false)
  session.showQuestionAtIndex(1); session.setAnswerText('我的简答'); runtime.save(session)
  const localLearning = require('../miniprogram/repositories/local-learning.js')
  const early = localLearning.snapshots(storage, true)
  assert.equal(localLearning.snapshots(storage).length, 0, '交卷前不生成正式成绩')
  assert.equal(early.length, 1)
  assert.equal(localLearning.collectionRows({}, early, true)[0].wrongCount, 1, '即时确认答错后立即进入本机错题本')
  assert.equal(localLearning.overview({}, early).practiceCount || 0, 0)
  const firstConfirmedAt = runtime.get('s1').immediateFacts[0].confirmedAt
  runtime.save(session)
  assert.equal(runtime.get('s1').immediateFacts[0].confirmedAt, firstConfirmedAt, '重复保存不改变确认时间')
  const synchronized = { questionFacts: [], collectionQuestionFacts: [{ questionId: 'q0', judgment: 'WRONG', wrongCount: 1, rightCount: 0, lastPracticedAt: firstConfirmedAt }], includedItemIds: ['i0'], wrongBookCount: 1 }
  assert.equal(localLearning.collectionRows(synchronized, early, true)[0].wrongCount, 1, '云端已收录的条目不重复累计')
  assert.equal(localLearning.overview(synchronized, early).wrongBookCount, 1)
  const flush = async current => {
    storage.remove('qandaSyncCooldown:v1:u1')
    const draft = current.queue.get('s1'); if (draft) { draft.nextAttemptAt = 0; storage.set('qandaSync:v1:u1:s1', draft) }
    return current.flush('s1')
  }
  await flush(runtime)
  full = true; assert.throws(() => runtime.save(session), /full/); full = false
  assert.equal(runtime.saveStatus('s1').saveStatusText, '', '同步状态不再占用答题页提示')
  offline = true; session.finish()
  full = true
  await assert.rejects(runtime.finish(session), /保存失败|空间/)
  assert(!runtime.get('s1').localResult, '本地交卷写入失败不能发布完成结果')
  full = false
  const localResult = await runtime.finish(session)
  assert.equal(localResult.objective.wrong, 1)
  assert.equal(runtime.get('s1').localResult.objective.wrong, 1)
  assert.equal(localLearning.collectionRows(synchronized, localLearning.snapshots(storage, true), true)[0].wrongCount, 1, '交卷沿用同一条目，保留一次错题记录')
  assert(!JSON.stringify(data).includes('简答参考内容'))
  delete data['qandaOnline:u1:s1'].localResult
  assert.equal(runtime.get('s1').localResult.submittedAt, localResult.submittedAt, '完整交卷日志恢复未成功写入的摘要')
  runtime.queue.stop()
  const recovered = online.enable(storage)
  const vm = new PracticeViewModel({ storage })
  const restored = await vm.load({ sessionId: 's1' })
  assert.equal(restored.data.isCompleted, true)
  assert.equal(restored.data.resultSubmitted, false, '仅在本机保存时不展示已提交')
  let submitted
  const releaseStatus = vm.observeSaveStatus(data => { submitted = data.resultSubmitted })
  assert.equal(submitted, false)
  assert.equal(vm.session.state.score, 0)
  assert.equal(restored.command, undefined)
  offline = false
  await flush(recovered)
  await flush(recovered)
  assert.equal(recovered.get('s1').cloudConfirmed, true)
  assert.equal(submitted, true, '云端确认后更新练习总结')
  releaseStatus()
  vm.answerSnapshot = recovered.get('s1')
  vm.setResultFilter('wrong')
  vm.pauseStudy()
  assert.equal(vm.session.state.resultItems.length, 0)
  const returned = await vm.checkWriter()
  assert.equal(returned.data.resultFilter, 'wrong')
  assert.equal(returned.data.filteredResultItems.length, 1)
  assert.equal(returned.data.filteredResultItems[0].correctText, 'A. 甲', '从题目详情返回后重新载入当前场次的答案')

  assert.equal(recovered.get('s1').localResult.objective.wrong, 1)
  const finishes = requests.filter(r => !r.offline && r.method === 'POST' && r.body && r.body.kind === 'FINISH')
  assert.equal(finishes.length, 1, '丢响应后读取原回执，不重传交卷')
  assert.equal(finishes[0].body.items[0].outcome, 'WRONG')
  assert.equal(finishes[0].body.items[0].revisionId, 'r0')
  assert.equal(finishes[0].body.submittedAt, localResult.submittedAt, '离线交卷保留实际完成时间')
  assert(!JSON.stringify(finishes[0].body).includes('explanation'))
  offline = true
  const rated = await recovered.assess('s1', 'i1', 'CORRECT')
  assert.equal(rated.shortAnswer.correct, 1)
  assert(recovered.get('s1').assessmentCommands.i1)
  offline = false; storage.remove('qandaSyncCooldown:v1:u1'); await recovered.replayAssessments('s1')
  assert(!recovered.get('s1').assessmentCommands.i1)
  const secondSession = copy(recovered.get('s1'))
  secondSession.id = 's2'; secondSession.resultId = 'result2'; secondSession.version = recovered.get('s1').version
  secondSession.assessmentCommands = {}
  secondSession.items.forEach(item => { item.itemId = `s2-${item.itemId}` })
  secondSession.localResult.id = 'result2'; secondSession.localResult.sessionId = 's2'
  secondSession.localResult.items.forEach(item => { item.itemId = `s2-${item.itemId}` })
  recovered.put('s2', secondSession)
  let releaseFirstAssessment, markFirstStarted, markSecondSent
  const firstAssessmentGate = new Promise(resolve => { releaseFirstAssessment = resolve })
  const firstAssessmentStarted = new Promise(resolve => { markFirstStarted = resolve })
  const secondAssessmentSent = new Promise(resolve => { markSecondSent = resolve })
  const regularRequest = http.request
  const assessmentRequests = []
  http.request = async (method, path, body, settings) => {
    if (path.endsWith('/self-assessment')) {
      assessmentRequests.push(path)
      if (path === '/practice/sessions/s1/items/i1/self-assessment') {
        markFirstStarted()
        await firstAssessmentGate
      }
      if (path === '/practice/sessions/s2/items/s2-i1/self-assessment') markSecondSent()
      return { ok: true, data: { version: ++version } }
    }
    return regularRequest(method, path, body, settings)
  }
  await recovered.assess('s1', 'i1', 'WRONG')
  await firstAssessmentStarted
  await recovered.assess('s2', 's2-i1', 'WRONG')
  assert.deepEqual(assessmentRequests, ['/practice/sessions/s1/items/i1/self-assessment'], '首个自评请求占锁时不并发发送第二个请求')
  releaseFirstAssessment()
  await secondAssessmentSent
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(recovered.get('s2').assessmentCommands['s2-i1'], undefined, '首个请求完成后自动补传另一个会话的自评')
  assert.equal(assessmentRequests.length, 2)
  http.request = regularRequest
  clearTimeout(recovered.assessmentTimer); recovered.assessmentTimer = null; storage.remove('qandaSyncCooldown:v1:u1')
  const conflicted = recovered.get('s1')
  conflicted.assessmentCommands.i1 = { value: 'CORRECT', baseAssessment: 'WRONG' }
  recovered.put('s1', conflicted)
  http.request = async (method, path, body, settings) => {
    if (path.endsWith('/self-assessment')) return { ok: false, statusCode: 409, code: 'VERSION_CONFLICT' }
    if (path === '/practice/sessions/s1/result') return { ok: false, statusCode: 503, retryAfter: 5000 }
    return regularRequest(method, path, body, settings)
  }
  await recovered.replayAssessments('s1')
  assert.equal(recovered.get('s1').assessmentCommands.i1.value, 'CORRECT', '冲突回读失败时保留本机自评命令')
  assert(storage.get('qandaSyncCooldown:v1:u1').until > Date.now(), '冲突回读遇到暂时错误时安排退避重试')
  assert(recovered.assessmentTimer, '冲突回读遇到暂时错误时创建重试定时器')
  clearTimeout(recovered.assessmentTimer); recovered.assessmentTimer = null; http.request = regularRequest
  offline = true
  assert((await recovered.prepare({ sessionId: 's1', review: '1' })).localResult, '回读云端失败时仍可离线查看已保存结果')
  offline = false
  const completed = ['recent-1', 'recent-2', 'recent-3', 'recent-4', 'recent-5', 'old', 'pending']
  data['qandaOnlineCompleted:u1'] = completed
  completed.forEach((id, i) => { data[`qandaOnline:u1:${id}`] = { id, status: 'SUBMITTED', cloudConfirmed: id !== 'pending', resultId: id, items: [], localResult: { items: [] }, assessmentCommands: {} } })
  const removeConfirmed = recovered.queue.removeConfirmed
  const removed = []
  recovered.queue.removeConfirmed = id => { removed.push(id); return true }
  recovered.pruneCompleted()
  recovered.queue.removeConfirmed = removeConfirmed
  assert.equal(data['qandaOnline:u1:old'], undefined, '云端确认且仅保留本机结果的旧练习可清理')
  assert.deepEqual(data['qandaOnlineCompleted:u1'], completed.slice(0, 5).concat('pending'), '保留最近五份和仍未云端确认的练习')
  assert.deepEqual(removed, ['old'])
  const protectedIds = ['recent-5', 'recent-4', 'recent-3', 'pending']
  data['qandaOnline:u1:recent-5'].assessmentCommands = { i1: { value: 'WRONG' } }
  data['qandaOnline:u1:recent-4'].status = 'IN_PROGRESS'
  data['qandaSync:v1:u1:recent-3'] = { userId: 'u1', sessionId: 'recent-3', revision: 1, acknowledgedRevision: 0 }
  data['qandaOnline:u2:recent-2'] = { id: 'recent-2' }
  data['qandaOnlineLast:u1'] = 'recent-1'
  const setter = storage.setEncrypted
  const orphan = vault.PREFIX + 'u1:orphan'
  data[orphan] = {}
  storage.setEncrypted = async (id, value) => {
    if (data[orphan]) throw { errMsg: 'setStorage:fail storage limit exceeded' }
    return setter(id, value)
  }
  const retry = await recovered.sealSnapshot({ ...snapshot, id: 'retry' })
  assert.equal(data[orphan], undefined)
  assert(data['qandaOnline:u1:recent-2'], '实际写入超限时先回收无引用块，不提前删除已同步副本')
  vault.discard(retry, storage)
  storage.setEncrypted = setter
  storage.info = () => ({ currentSize: data['qandaOnline:u1:recent-2'] ? 10200 : 8100, limitSize: 10240 })
  const created = await recovered.sealSnapshot({ ...snapshot, id: 'new' })
  assert.equal(data['qandaOnline:u1:recent-2'], undefined, '额度不足时可提前回收最早的已同步副本')
  for (const id of protectedIds.concat('recent-1')) assert(data['qandaOnline:u1:' + id], id + ' 不得回收')
  assert(data['qandaOnline:u2:recent-2'])
  assert(data['qandaSync:v1:u1:recent-3'])
  assert.deepEqual((await vault.read(storage, created.items[0].gradingRef, created.items[0].question)).correctAnswer, ['A'])
  vault.discard(created, storage)
  storage.setEncrypted = async () => { throw { errMsg: 'setStorage:fail storage limit exceeded' } }
  await assert.rejects(recovered.sealSnapshot({ ...snapshot, id: 'new' }), /小程序缓存空间不足/)
  storage.setEncrypted = setter
  delete storage.info
  storage.set('qandaAuth', { provider: 'email', userId: 'u2', token: 'token2' })
  recovered.identity()
  assert.equal((await recovered.send('s1', { sequence: 3 }, 'u1')).statusCode, 401)
  recovered.queue.stop(); http.request = original
  console.log('加密快照、本地交卷、丢响应恢复、自评补传及账号隔离检查通过')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
