const { timeLimitSeconds, feedbackForMode } = require('../utils/practice-presets.js')
const http = require('./http-gateway.js')
const auth = require('./auth-repository.js')
const { createSyncQueue } = require('./practice-sync-queue.js')
const { createWriterSocket } = require('./practice-writer-socket.js')
const assets = require('./question-assets.js')
const { getPreferences } = require('./preference-repository.js')
const { normalizePracticeOptions } = require('../utils/preferences.js')
const vault = require('./answer-vault.js')
const { isQuotaError, quotaError } = require('./practice-storage.js')
const client = require('../models/client-result.js')
let runtime = null

const { summarize } = require('../models/practice-record-summary.js')
const { mapQuestion, quiz, restored } = require('../models/practice-snapshot.js')
function enable(storage) { runtime = new OnlinePractice(storage); return runtime }
function current() { return runtime }
// 快照和同步队列分开写入，两次写入之间中断时，本机快照可能比队列更新。
function hasUnqueuedState(snapshot, draft) {
  if (!snapshot || !snapshot.localState || snapshot.localResult || snapshot.released || snapshot.releaseCommand || snapshot.status !== 'IN_PROGRESS') return false
  return JSON.stringify(snapshot.localState) !== JSON.stringify(draft && draft.payload && draft.payload.state)
}
class OnlinePractice {
  constructor(storage) { this.storage = storage; this.userId = ''; this.token = ''; this.queue = null; this.finishing = {}; this.creating = {}; this.assessing = {}; this.saveErrors = {}; this.statusListeners = new Set(); this.ratingInFlight = false; this.assessmentResumeNeeded = false }
  saveStatus() {
    // 同步状态对用户透明；本机存储失败通过保存时的 toast 提示，不占用答题页布局。
    return { saveStatusText: '', canRetrySync: false }
  }
  observeStatus(id, listener) {
    const owner = this.userId
    const update = (changedId) => { if (changedId === id && auth.getAuth(this.storage).userId === owner) listener(this.saveStatus(id)) }
    this.statusListeners.add(update); update(id)
    return () => this.statusListeners.delete(update)
  }
  identity() {
    const identity = auth.getAuth(this.storage)
    if (!identity.loggedIn || !identity.token) throw new Error('请先登录')
    if (this.userId !== identity.userId) {
      if (this.queue) this.queue.stop()
      clearTimeout(this.assessmentTimer)
      this.userId = identity.userId
      vault.collect(this.storage)
      const queueUserId = this.userId
      this.queue = createSyncQueue({ storage: this.storage, userId: queueUserId,
        store: (key, value, id) => this.storePractice(key, value, id),
        send: (id, command) => this.send(id, command, queueUserId), onChange: (id, draft) => {
        if (draft.lastAcknowledgedKey) this.storage.remove(`qandaOnline:${queueUserId}:${id}:wire:${draft.lastAcknowledgedKey}`)
        // 普通进度已经随快照更新摘要。只有交卷意图会单独改变练习状态。
        if (draft.finish && this.userId === queueUserId) {
          const snapshot = this.storage.get(`qandaOnline:${queueUserId}:${id}`)
          if (snapshot) this.rememberSummary(snapshot, draft)
        }
        if (auth.getAuth(this.storage).userId === queueUserId) this.statusListeners.forEach(listener => { try { listener(id) } catch (_) {} })
      } })
    }
    if (this.token !== identity.token) {
      this.token = identity.token
      this.queue.resumeAuthOnly().catch(() => {})
      this.resumeAssessments().catch(() => {})
    }
    return identity
  }
  key(id) { return `qandaOnline:${this.userId}:${id}` }
  get activeId() { return this.activeSessionId }
  set activeId(id) {
    if (this.activeSessionId !== id && this.storage.releasePractice) this.storage.releasePractice()
    this.activeSessionId = id
  }
  get(id) {
    this.identity()
    const snapshot = vault.restore(this.storage.get(this.key(id), this.activeId === id) || null), task = this.queue && this.queue.get(id)
    if (snapshot && snapshot.status === 'CANCELLED' && !snapshot.items) return { ...snapshot, id, viewCompleted: true }
    if (snapshot && !snapshot.localResult && task && task.finish && task.payload.clientResult) {
      const changes = new Map(task.payload.progress.items.map(i => [i.itemId, i]))
      snapshot.localResult = { ...task.payload.clientResult, id, sessionId: id, version: snapshot.version, resultSource: 'CLIENT', durationSeconds: task.payload.progress.durationSeconds, submittedAt: task.payload.submittedAt, items: snapshot.items.map(i => ({ ...i, ...changes.get(i.itemId) })) }
      snapshot.localState = task.payload.state; snapshot.finishIntent = true
    }
    if (snapshot && task && task.finished && task.lastResponse && task.lastResponse.resultId) {
      snapshot.cloudConfirmed = true; snapshot.status = 'SUBMITTED'; snapshot.resultId = task.lastResponse.resultId; delete snapshot.finishIntent
    }
    return snapshot
  }
  put(id, value) {
    assets.reuseResultImages(value); this.storePractice(this.key(id), vault.strip(value), id)
    vault.publish(value)
    this.rememberSummary(value)
  }
  rememberSummary(snapshot, task) {
    const key = `qandaPracticeRecords:${this.userId}`
    const entries = this.storage.get(key) || {}, summary = summarize(snapshot, task || this.queue && this.queue.get(snapshot.id))
    if (JSON.stringify(entries[snapshot.id]) !== JSON.stringify(summary)) { entries[snapshot.id] = summary; this.storePractice(key, entries, snapshot.id) }
  }
  deviceId() {
    let id = this.storage.get('qandaDeviceId')
    if (!id) { id = http.uuid(); this.storePractice('qandaDeviceId', id) }
    return id
  }
  async call(method, path, body, options) {
    const identity = this.identity()
    const response = await http.request(method, path, body, Object.assign({ token: identity.token }, options))
    if (auth.getAuth(this.storage).userId !== identity.userId) return { ok: false, statusCode: 401, reason: '账号已切换，请重新打开练习' }
    return response
  }
  async required(method, path, body, options) {
    const response = await this.call(method, path, body, options)
    if (!response.ok) throw Object.assign(new Error(response.reason || '请求失败，请重试'), { statusCode: response.statusCode, code: response.code })
    return response.data
  }
  writerState(id) { return this.required('GET', `/practice/sessions/${id}/writer-state?deviceId=${this.deviceId()}`) }
  watchWriter(id, connect, onEvent, binding) {
    const identity = this.identity()
    return createWriterSocket({ id, deviceId: this.deviceId(), token: identity.token, connect,
      current: () => auth.getAuth(this.storage).token === identity.token,
      binding: binding || (() => (this.get(id) || {}).writer || {}), onEvent })
  }
  archiveDraft(id) {
    const snapshot = this.get(id), draft = this.queue.get(id)
    const pendingResult = snapshot && snapshot.localResult && !snapshot.cloudConfirmed
    if (pendingResult || hasUnqueuedState(snapshot, draft) || draft && !this.queue.isIdle(id)) {
      const key = `${this.key(id)}:detached`
      this.storePractice(key, { snapshot: vault.strip(snapshot), draft, savedAt: new Date().toISOString() }, id)
    }
    this.queue.detach(id)
    if (pendingResult) {
      this.storage.remove(this.key(id))
      const key = `qandaPracticeRecords:${this.userId}`, entries = this.storage.get(key) || {}
      delete entries[id]; this.storage.set(key, entries)
    } else if (snapshot) { snapshot.released = true; delete snapshot.releaseCommand; this.put(id, snapshot) }
  }
  detachedSnapshot(id) {
    const saved = this.storage.get(`${this.key(id)}:detached`)
    if (!saved || !saved.snapshot) throw new Error('没有待查看的本机草稿')
    return vault.restore(saved.snapshot)
  }
  restoreDetached() {
    // 设备切换时归档的本机草稿自动恢复到快照与同步队列，由后台续传，不再要求用户手动查看。
    const owner = this.identity().userId
    const prefix = `qandaOnline:${owner}:`
    const keys = this.storage.keysStrict ? this.storage.keysStrict() : this.storage.keys ? this.storage.keys() : []
    let touched = false
    for (const key of keys) {
      if (!key.startsWith(prefix) || !key.endsWith(':detached')) continue
      const id = key.slice(prefix.length, -':detached'.length)
      const saved = this.storage.get(key)
      // 未入队的旧代次作答只留作查看，不能用旧队列补传，也不能因新快照已存在就删除。
      if (!saved || !saved.snapshot || hasUnqueuedState(saved.snapshot, saved.draft)) continue
      touched = true
      if (!this.storage.get(`${prefix}${id}`)) {
        this.storage.set(`${prefix}${id}`, saved.snapshot)
        const snapshot = vault.restore(saved.snapshot)
        if (snapshot) this.rememberSummary(snapshot, saved.draft)
      }
      if (saved.draft && !this.storage.get(`qandaSync:v1:${owner}:${id}`)) {
        this.storage.set(`qandaSync:v1:${owner}:${id}`, saved.draft)
        const indexKey = `qandaSync:v1:${owner}:index`
        const index = this.storage.get(indexKey) || []
        if (!index.includes(id)) this.storage.set(indexKey, index.concat(id))
      }
      // 恢复写入中断时，保留完整归档供下一次恢复。
      this.storage.remove(key)
    }
    return touched
  }
  async prepare(options, connect) {
    const userId = this.identity().userId
    const id = options.sessionId || (options.resume === '1' ? this.storage.get(`qandaOnlineLast:${userId}`) : '')
    if (!id) return this.createPractice(options)
    let cached = this.get(id)
    if (cached && cached.status === 'CANCELLED') throw new Error('这次练习已结束，请返回练习记录')
    if (cached && cached.localResult && !cached.cloudConfirmed) {
      let ownership
      try { ownership = await this.writerState(id) }
      catch (error) {
        if (this.identity().userId !== userId || error.statusCode && error.statusCode < 500 && ![408, 429].includes(error.statusCode)) throw error
        return cached
      }
      if (cached.writer && ownership.writer.epoch === cached.writer.epoch) return cached
      this.archiveDraft(id); cached = null
    }
    if (cached && cached.status === 'SUBMITTED') {
      try {
        const remote = await this.required('GET', `/practice/sessions/${id}`)
        if (remote.version <= cached.version || Object.keys(cached.assessmentCommands || {}).length) {
          // 收藏变化不增加练习版本。复用作答快照时仍需显示最新星标。
          if (Array.isArray(remote.favoriteQuestionIds)) cached.favoriteQuestionIds = remote.favoriteQuestionIds
          return cached
        }
        remote.result = await this.required('GET', `/practice/sessions/${id}/result`)
        remote.items = remote.result.items; remote.cloudConfirmed = true
        return this.remember(await this.sealSnapshot(await assets.completeSnapshot(this.storage, remote), cached), options)
      } catch (error) { if (!error.statusCode || [408, 429].includes(error.statusCode) || error.statusCode >= 500) return cached; throw error }
    }
    let state
    try {
      state = await this.writerState(id)
    } catch (error) {
      // 账号切换必须中断，不能用旧账号快照兜底。
      if (this.identity().userId !== userId) throw error
      // 网络异常时优先使用本机快照，避免阻断用户进入练习。
      if (cached && (!error.statusCode || [408, 429].includes(error.statusCode) || error.statusCode >= 500)) return cached
      throw error
    }
    if (state.status === 'IN_PROGRESS' && options.review !== '1') {
      if (cached && cached.releaseCommand) {
        try { await this.releaseWriter(null, id) } catch (_) { /* 释放失败时继续使用本机快照 */ }
      }
      let current
      try {
        current = await this.writerState(id)
      } catch (error) {
        if (this.identity().userId !== userId) throw error
        if (cached && (!error.statusCode || [408, 429].includes(error.statusCode) || error.statusCode >= 500)) return cached
        throw error
      }
      if (options.passive === '1' && current.writer.deviceId && current.writer.deviceId !== this.deviceId()) throw Object.assign(new Error('答题设备已切换'), { code: 'WRITER_CHANGED' })
      if (current.writer.deviceId !== this.deviceId()) {
        const fallback = cached
        if (cached && !cached.released) this.archiveDraft(id)
        try {
          return await this.claimWriter(id, current, connect)
        } catch (error) {
          if (this.identity().userId !== userId) throw error
          // 接续失败时保留本机快照供查看，不再要求用户重新进入。
          if (fallback) return fallback
          throw error
        }
      }
      if (cached && cached.writer && cached.writer.epoch === current.writer.epoch && (!this.queue.isIdle(id) || hasUnqueuedState(cached, this.queue.get(id)))) {
        this.storage.set(`qandaOnlineLast:${userId}`, id)
        return cached
      }
      const fallback = cached
      if (cached && cached.writer && cached.writer.epoch !== current.writer.epoch) this.archiveDraft(id)
      try {
        return await this.fetchWriterSnapshot(id, current.writer)
      } catch (error) {
        if (this.identity().userId !== userId) throw error
        if (fallback) return fallback
        throw error
      }
    }
    const remote = await this.required('GET', `/practice/sessions/${id}`)
    if (remote.status !== 'SUBMITTED') {
      if (cached) return cached
      throw new Error('这次练习已结束，请返回练习记录')
    }
    remote.result = await this.required('GET', `/practice/sessions/${id}/result`)
    remote.items = remote.result.items; remote.cloudConfirmed = true
    if (hasUnqueuedState(cached, this.queue.get(id))) this.archiveDraft(id)
    return this.remember(await this.sealSnapshot(await assets.completeSnapshot(this.storage, remote), cached), options)
  }
  async fetchWriterSnapshot(id, writer) {
    const owner = this.identity().userId
    const cached = this.get(id)
    const remote = await this.required('GET', `/practice/sessions/${id}/snapshot?deviceId=${this.deviceId()}`, null, { headers: { 'X-Practice-Writer': writer.writerToken } })
    const complete = await assets.completeSnapshot(this.storage, remote)
    if (this.identity().userId !== owner) throw new Error('账号已切换，请重新打开练习')
    const snapshot = await this.sealSnapshot(complete, cached)
    if (cached && cached.writer && cached.writer.epoch === writer.epoch) snapshot.route = cached.route
    if (this.identity().userId !== owner) throw new Error('账号已切换，请重新打开练习')
    const latest = this.get(id)
    if (latest && latest.writer && (latest.writer.epoch > writer.epoch || latest.writer.epoch === writer.epoch && latest.version > remote.version)) { vault.discard(snapshot, this.storage); return latest }
    try {
      // 先尝试同步本机未确认草稿，再接续新的 writer 序号，避免直接抛出"未同步"错误。
      if (!this.queue.isIdle(id)) {
        try { await this.queue.flush(id) } catch (_) { /* 同步失败时由 seed 统一处理 */ }
      }
      this.queue.seed(id, writer.acknowledgedSequence)
      const saved = this.remember(snapshot), key = `qandaWriterClaim:${owner}:${id}`, intent = this.storage.get(key)
      if (intent && intent.body && writer.epoch > intent.body.expectedEpoch) this.storage.remove(key)
      return saved
    }
    catch (error) { vault.discard(snapshot, this.storage); throw error }
  }
  async claimWriter(id, state, connect) {
    const userId = this.identity().userId, key = `qandaWriterClaim:${userId}:${id}`
    let intent = this.storage.get(key), watcher, wake
    if (!intent) {
      state = state || await this.writerState(id)
      intent = { key: http.uuid(), body: { expectedEpoch: state.writer.epoch, deviceId: this.deviceId() } }
      this.storage.set(key, intent)
    }
    const clearIntent = () => { const current = this.storage.get(key); if (current && current.key === intent.key) this.storage.remove(key) }
    try {
      if (connect) watcher = this.watchWriter(id, connect, () => { if (wake) wake() }, () => ({}))
      await this.required('POST', `/practice/sessions/${id}/claim-writer`, intent.body, { idempotencyKey: intent.key })
      const deadline = Date.now() + 60000
      while (Date.now() < deadline) {
        state = await this.writerState(id)
        if (state.writer.deviceId === this.deviceId() && state.transfer && state.transfer.requestId === intent.key && state.transfer.state === 'READY') {
          if (!this.queue.isIdle(id)) this.archiveDraft(id)
          const snapshot = await this.fetchWriterSnapshot(id, state.writer)
          clearIntent()
          require('./remote-data-repository.js').invalidateLearning()
          return snapshot
        }
        if (state.status !== 'IN_PROGRESS' || !state.transfer || state.transfer.requestId !== intent.key || state.transfer.state !== 'WAITING') {
          clearIntent()
          throw new Error(state.status !== 'IN_PROGRESS' ? '练习已结束，请返回记录查看' : '本次接续已结束，请重新打开练习')
        }
        await new Promise(resolve => { const timer = setTimeout(() => { wake = null; resolve() }, 2000); wake = () => { clearTimeout(timer); wake = null; resolve() } })
      }
      clearIntent()
      throw new Error('进度仍在保存，请稍后重新继续答题')
    } catch (error) {
      if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500 && ![408, 429].includes(error.statusCode)) clearIntent()
      throw error
    } finally { if (watcher) watcher.stop() }
  }
  async releaseWriter(session, savedId) {
    const id = savedId || session.meta.sessionId
    let snapshot = this.get(id)
    if (!snapshot || snapshot.finishIntent || snapshot.localResult || snapshot.status !== 'IN_PROGRESS') throw new Error('当前练习不能切换设备')
    if (!snapshot.releaseCommand) {
      if (session) this.save(session)
      const deadline = Date.now() + 12000
      while (!this.queue.isIdle(id)) {
        const response = await this.queue.flush(id)
        if (this.queue.isIdle(id)) break
        if (response.paused || response.storageError || !response.ok && !response.pending && !response.deferred || Date.now() >= deadline) throw new Error(response.reason || '作答还在同步，请联网后重试切换设备')
        await new Promise(resolve => setTimeout(resolve, Math.min(1000, response.retryAfter || 1000)))
      }
      snapshot = this.get(id)
      snapshot.releaseCommand = { key: http.uuid(), body: { expectedVersion: snapshot.version, writerToken: snapshot.writer.writerToken } }
      this.put(id, snapshot)
    }
    const command = snapshot.releaseCommand
    const response = await this.required('POST', `/practice/sessions/${id}/release-writer`, command.body, { idempotencyKey: command.key })
    snapshot = this.get(id)
    if (!snapshot || !snapshot.writer || snapshot.writer.writerToken !== command.body.writerToken || !snapshot.releaseCommand || snapshot.releaseCommand.key !== command.key) return snapshot
    snapshot.version = response.version; snapshot.released = true; snapshot.writer = { ...snapshot.writer, deviceId: null, writerToken: null, version: response.version }
    delete snapshot.releaseCommand
    this.put(id, snapshot)
    if (this.storage.get(`qandaOnlineLast:${this.userId}`) === id) this.storage.remove(`qandaOnlineLast:${this.userId}`)
    require('./remote-data-repository.js').invalidateLearning()
    return snapshot
  }
  createPractice(options) {
    const userId = this.identity().userId
    const route = {}
    Object.keys(options).sort().filter(key => key !== 'sessionId' && key !== 'resume').forEach(key => { route[key] = options[key] })
    const routeKey = JSON.stringify(route)
    const key = `${userId}:${routeKey}`
    if (this.creating[key]) return this.creating[key]
    this.creating[key] = this.createPracticeIntent(userId, routeKey, route).catch(error => {
      if (['FAVORITE', 'WRONG'].includes(route.selectionKind) && (error.statusCode === 404 || error.code === 'QUESTION_SCOPE_MISMATCH')) {
        require('./remote-data-repository.js').invalidateLearning()
        throw new Error('练习范围已更新，请返回重新选择可用题目')
      }
      throw error
    }).finally(() => { delete this.creating[key] })
    return this.creating[key]
  }
  async createPracticeIntent(userId, routeKey, options, previousScope = null) {
    const storageKey = `qandaOnlineCreate:${userId}`
    let intents = this.storage.get(storageKey) || []
    let intent = intents.find(value => value.routeKey === routeKey)
    const retry = !!intent
    if (!intent) {
      const bankId = options.bankId
      if (!bankId) throw new Error('请选择一个题库开始练习')
      const bank = options.selectionKey && require('./remote-data-repository.js').getBankMeta(bankId) || await this.required('GET', `/question-banks/${bankId}`)
      if (this.identity().userId !== userId) throw new Error('账号已切换，请重新打开练习')
      const bankIds = options.bankIds ? String(options.bankIds).split(',').filter(Boolean) : [bankId]
      const scope = { questionBankId: bankId, count: Math.min(Number(options.count) || (bankIds.length > 1 ? 1000 : bank.questionCount || 20), 1000), order: ['practice', 'test'].includes(options.mode) ? 'RANDOM' : 'SEQUENTIAL', selectionKind: options.selectionKind || 'NORMAL', chapterIds: options.chapterId ? [options.chapterId] : [] }
      if (options.bankIds) scope.questionBankIds = bankIds
      scope.collectionChip = options.collectionChip || 'all'
      if (options.ids) { scope.questionIds = String(options.ids).split(',').filter(Boolean); scope.count = scope.questionIds.length }
      // 预览凭据失效时保留已经选定的题，不能只按原题量随机换题。
      if (previousScope && ['FAVORITE', 'WRONG'].includes(previousScope.selectionKind) && previousScope.questionIds && previousScope.questionIds.length) {
        scope.questionIds = previousScope.questionIds
        scope.count = scope.questionIds.length
        scope.order = 'SEQUENTIAL'
      }
      let preview = options.selectionKey ? require('./remote-data-repository.js').getScopePreview(this.storage, options.selectionKey, bankIds) : null
      if (!preview && bankIds.length > 1) preview = await this.required('POST', '/practice/scope-preview', scope)
      if (preview) { scope.questionIds = preview.selectedQuestionIds; scope.count = preview.selectedCount; scope.order = 'SEQUENTIAL' }
      intent = { routeKey, route: Object.assign({}, options, normalizePracticeOptions(null, getPreferences(this.storage))), key: http.uuid(), title: options.title || (bankIds.length > 1 ? `${bankIds.length} 个题库联合练习` : bank.name), body: { scope, expectedContentVersions: preview && preview.contentVersions || {}, expectedContentVersion: preview ? preview.contentVersion : bank.contentVersion, feedback: feedbackForMode(options), mode: options.mode || 'practice', timeLimitSeconds: timeLimitSeconds(options), deviceId: this.deviceId(), } }
      intents = this.storage.get(storageKey) || []
      this.storePractice(storageKey, intents.concat(intent))
    }
    const response = await this.call('POST', '/practice/sessions', intent.body, { idempotencyKey: intent.key })
    if (!response.ok) {
      if ([400, 404, 409, 422].includes(response.statusCode)) this.storage.set(storageKey, (this.storage.get(storageKey) || []).filter(value => value.key !== intent.key))
      if (response.statusCode === 409 && response.code === 'VERSION_CONFLICT') {
        await require('./remote-data-repository.js').loadBank(this.storage, intent.body.scope.questionBankId, { force: true })
        if (!previousScope) return this.createPracticeIntent(userId, routeKey, Object.assign({}, options, { selectionKey: '' }), intent.body.scope)
        throw new Error('题库正在更新，请稍后重试；本次配置已保留')
      }
      throw Object.assign(new Error(response.reason || '创建练习失败，请联网后重试'), { statusCode: response.statusCode, code: response.code })
    }
    const snapshot = response.data
    let created
    // 上次可能已保存快照，只是未能清掉创建凭据。重放的空卷不能覆盖此后已保存的作答。
    if (retry && this.get(snapshot.id)) {
      created = await this.prepare({ sessionId: snapshot.id })
    } else {
      snapshot.title = intent.title
      const complete = await assets.completeSnapshot(this.storage, snapshot)
      if (this.identity().userId !== userId) throw new Error('账号已切换，请重新打开练习')
      const sealed = await this.sealSnapshot(complete)
      created = this.remember(sealed, intent.route)
    }
    this.storage.set(storageKey, (this.storage.get(storageKey) || []).filter(value => value.key !== intent.key))
    return created
  }
  async sealSnapshot(snapshot, previous) {
    const user = this.identity().userId
    const reclaim = fits => {
      if (this.identity().userId !== user) throw new Error('账号已切换，请重新打开练习')
      return this.pruneCompleted({ fits, exclude: snapshot.id })
    }
    return vault.seal(this.storage, snapshot, user, { previous, reclaim })
  }
  storePractice(key, value, exclude) {
    // 缓存完全用尽时，创建凭据可能先于加密快照写入失败。
    let checked = false
    while (true) {
      try { return this.storage.set(key, value) }
      catch (error) {
        if (!isQuotaError(error)) throw error
        if (!checked) {
          checked = true
          if (vault.collect(this.storage, true)) continue
        }
        if (!this.pruneCompleted({ fits: () => true, exclude })) throw quotaError()
      }
    }
  }
  trackCompleted(id) {
    const key = `qandaOnlineCompleted:${this.identity().userId}`
    const previous = this.storage.get(key) || []
    this.storage.set(key, [id].concat(previous.filter((value) => value !== id)))
    this.pruneCompleted()
  }
  pruneCancelledViews(pressure) {
    // 背题结束走取消接口，不进入交卷索引。通常只核对已取消的摘要，空间紧张时补查漏记的快照。
    const owner = this.userId, prefix = `qandaOnline:${owner}:`
    const recordsKey = `qandaPracticeRecords:${owner}`, records = this.storage.get(recordsKey) || {}
    const ids = new Set(Object.keys(records).filter(id => records[id] && records[id].status === 'CANCELLED' && records[id].questionCount !== 0))
    if (!pressure && !ids.size) return 0
    const keys = this.storage.keysStrict ? this.storage.keysStrict() : this.storage.keys ? this.storage.keys() : []
    if (!keys.length) return 0
    const protectedIds = new Set()
    for (const key of keys) {
      if (!key.startsWith(prefix)) continue
      const [id, suffix] = key.slice(prefix.length).split(':')
      if (suffix) protectedIds.add(id)
      else if (pressure && (!records[id] || records[id].mode === 'view')) ids.add(id)
    }
    if (!ids.size) return 0
    const pending = this.storage.get(`qandaViewClosures:${owner}`) || {}
    const last = `qandaOnlineLast:${owner}`
    let removed = 0, changed = false
    for (const id of ids) {
      if (id.includes(':') || id === this.activeId || pressure && id === pressure.exclude || pending[id] || protectedIds.has(id)) continue
      if (this.finishing[`${owner}:${id}`] || this.assessing[`${owner}:${id}`]) continue
      const key = this.key(id)
      try {
        const snapshot = this.storage.get(key)
        if (!snapshot || snapshot.id !== id || snapshot.status !== 'CANCELLED' || !Array.isArray(snapshot.items)) continue
        const mode = (snapshot.configuration || {}).mode || (snapshot.route || {}).mode || snapshot.mode
        if (mode ? mode !== 'view' : !snapshot.viewCompleted) continue
        if (snapshot.result || snapshot.localResult || snapshot.finishIntent || snapshot.finishCommand || snapshot.releaseCommand || Object.keys(snapshot.assessmentCommands || {}).length) continue
        if (this.storage.get(`qandaWriterClaim:${owner}:${id}`) || !this.queue.removeConfirmed(id)) continue
        if (this.storage.get(last) === id) this.storage.remove(last)
        // 迟到的首页摘要仍需看到结束标记。ID 已在键中，标记足够小，缓存用尽时也能直接替换原分块索引。
        const marker = { status: 'CANCELLED', version: snapshot.version }
        this.storage.set(key, marker)
        if (records[id]) { records[id] = { id, status: 'CANCELLED', questionCount: 0 }; changed = true }
        removed++
      } catch (_) { /* 旧缓存无法核验或标记未能写入时，留待下次清理。 */ }
    }
    if (changed) {
      try { this.storage.set(recordsKey, records) } catch (_) { /* 记录页按原键重建摘要。 */ }
    }
    return removed
  }
  pruneCompleted(pressure) {
    const key = `qandaOnlineCompleted:${this.identity().userId}`
    let cancelled = 0
    try { cancelled = this.pruneCancelledViews(pressure) } catch (_) { /* 索引无法核验时跳过背题回收。 */ }
    if (pressure && cancelled) {
      vault.collect(this.storage)
      if (pressure.fits()) return cancelled
    }
    const completed = this.storage.get(key) || []
    const removed = new Set()
    // 通常保留最近五份。空间紧张时优先回收最早的云端副本，保留当前练习和历史摘要。
    const candidates = pressure ? completed.slice().reverse() : completed.slice(5)
    for (const id of candidates) {
      if (id === this.activeId || pressure && (id === pressure.exclude || id === this.storage.get(`qandaOnlineLast:${this.userId}`))) continue
      const snapshot = this.get(id)
      if (snapshot && (!snapshot.cloudConfirmed || snapshot.status !== 'SUBMITTED' || !(snapshot.result || snapshot.localResult) || Object.keys(snapshot.assessmentCommands || {}).length || this.finishing[`${this.userId}:${id}`] || this.assessing[`${this.userId}:${id}`])) continue
      if (!this.queue.removeConfirmed(id)) continue
      this.storage.remove(this.key(id))
      removed.add(id)
      if (pressure) {
        vault.collect(this.storage)
        if (pressure.fits()) break
      }
    }
    if (removed.size) this.storage.set(key, completed.filter(id => !removed.has(id)))
    if (!pressure) vault.collect(this.storage)
    return removed.size + cancelled
  }
  snapshotRoute(snapshot) {
    const config = snapshot.configuration
    if (!config) return snapshot.questionBankId ? { bankId: snapshot.questionBankId } : {}
    return {
      bankId: snapshot.questionBankId,
      bankIds: (config.questionBankIds || []).join(','),
      mode: config.mode || (snapshot.feedback === 'AFTER_FINISH' ? 'test' : config.order === 'SEQUENTIAL' ? 'order' : 'practice'),
      chapterId: (config.chapterIds || [])[0] || '',
      duration: config.timeLimitSeconds ? String(config.timeLimitSeconds / 60) : '',
      count: config.count,
      selectionKind: config.selectionKind,
      ...(['WRONG', 'FAVORITE'].includes(config.selectionKind) && config.questionIds && config.questionIds.length === 1 ? { ids: config.questionIds[0] } : {}),
      collectionChip: config.collectionChip || 'all'
    }
  }
  remember(snapshot, options) {
    try {
      const previous = this.get(snapshot.id)
      snapshot.title = snapshot.title || previous && previous.title || ((snapshot.configuration && snapshot.configuration.questionBankIds || []).length > 1 ? `${snapshot.configuration.questionBankIds.length} 个题库联合练习` : '')
      snapshot.route = Object.assign({}, this.snapshotRoute(snapshot), previous && previous.route || {}, snapshot.route || {}, options || {})
      Object.assign(snapshot.route, normalizePracticeOptions(snapshot.route, getPreferences(this.storage)))
      snapshot.formatVersion = 1
      this.put(snapshot.id, snapshot)
    } catch (error) {
      // 创建、接续、回看都在普通快照成功落盘后发布加密引用。
      vault.discard(snapshot, this.storage)
      throw error
    }
    this.storage.set(`qandaOnlineLast:${this.userId}`, snapshot.id)
    if (snapshot.status === 'SUBMITTED' && snapshot.result) this.trackCompleted(snapshot.id)
    else this.pruneCompleted()
    return snapshot
  }
  async completeView(session) {
    const id = session.meta.sessionId
    const snapshot = this.get(id)
    const key = `qandaViewClosures:${this.userId}`
    const pending = this.storage.get(key) || {}
    if (!pending[id]) {
      pending[id] = { key: http.uuid(), body: { expectedVersion: snapshot.version, writerToken: snapshot.writer.writerToken } }
      this.storage.set(key, pending)
    }
    snapshot.viewCompleted = true
    this.put(id, snapshot)
    await this.flushViewClosures()
  }
  async flushViewClosures() {
    const userId = this.identity().userId
    if (this.closingViews === userId) return
    this.closingViews = userId
    const key = `qandaViewClosures:${userId}`
    try {
      for (const [id, command] of Object.entries(this.storage.get(key) || {})) {
        if (command.paused || this.identity().userId !== userId) continue
        const response = await this.call('POST', `/practice/sessions/${id}/cancel`, command.body, { idempotencyKey: command.key })
        if (this.identity().userId !== userId) return
        const pending = this.storage.get(key) || {}
        if (response.ok) {
          const snapshot = this.get(id)
          if (snapshot) this.put(id, Object.assign({}, snapshot, { status: 'CANCELLED', version: response.data.version }))
          const last = `qandaOnlineLast:${userId}`
          if (this.storage.get(last) === id) this.storage.remove(last)
          delete pending[id]
          require('./remote-data-repository.js').invalidateLearning()
        } else if ([400, 401, 403, 404, 409, 422].includes(response.statusCode)) {
          pending[id] = Object.assign({}, command, { paused: true, reason: response.reason })
        }
        this.storage.set(key, pending)
        if (!response.ok) break
      }
    } finally { if (this.closingViews === userId) this.closingViews = '' }
  }
  quiz(snapshot) { return quiz(snapshot) }
  restored(snapshot) { return restored(snapshot) }
  save(session, snapshot) {
    const id = session.getPersistedState().sessionId
    try { const result = this.saveLocal(session, snapshot); delete this.saveErrors[id]; return result }
    catch (error) { this.saveErrors[id] = true; throw error }
    finally { this.statusListeners.forEach(listener => { try { listener(id) } catch (_) {} }) }
  }
  saveLocal(session, current) {
    this.identity()
    const state = JSON.parse(JSON.stringify(session.getPersistedState()))
    if ((!state.answers[state.currentIndex] || state.answers[state.currentIndex].confirmed === false) && session.state.selectedKeys.length) {
      state.answers[state.currentIndex] = { questionId: session.state.questions[state.currentIndex].id, selectedKeys: session.state.selectedKeys.slice(), confirmed: false, isCorrect: false }
    }
    const snapshot = current && current.id === state.sessionId ? current : this.get(state.sessionId)
    if (!snapshot) throw new Error('未找到这次练习，请返回题库重新打开')
    // 设备切换或 writer 已释放时仍保存本机草稿，由后台同步队列决定何时续传，不阻断用户作答。
    snapshot.localState = state
    if ((snapshot.status === 'SUBMITTED' && snapshot.result || snapshot.finishIntent)) { this.put(snapshot.id, snapshot); return { ok: true, unchanged: true } }
    // 本机可能已生成成绩，但普通保存仍需保留未读文档的空状态，只有 FINISH 能提交 UNANSWERED。
    const items = client.progress(session, snapshot, false)
    const previous = snapshot.immediateFacts || []
    const previousById = new Map(previous.map(item => [item.itemId, item]))
    if (snapshot.feedback === 'IMMEDIATE') snapshot.immediateFacts = items.filter(item => item.confirmed && ['CORRECT', 'WRONG'].includes(item.outcome)).map(item => ({ itemId: item.itemId, outcome: item.outcome, confirmedAt: (previousById.get(item.itemId) || {}).confirmedAt || new Date().toISOString() }))
    this.put(snapshot.id, snapshot)
    const saved = this.queue.save(snapshot.id, { progress: { currentIndex: state.currentIndex, durationSeconds: state.elapsedTime, items }, state })
    if (!saved.ok) throw new Error(saved.reason || '本机存储失败，请释放空间后重试')
    if (JSON.stringify(previous) !== JSON.stringify(snapshot.immediateFacts || [])) require('./remote-data-repository.js').invalidateLearning()
    return saved
  }
  async send(id, command, queueUserId) {
    const identity = auth.getAuth(this.storage)
    if (!identity.loggedIn || identity.userId !== queueUserId) return { ok: false, statusCode: 401, reason: '请登录原账号后同步答题数据' }
    const snapshotKey = `qandaOnline:${queueUserId}:${id}`
    const snapshot = this.storage.get(snapshotKey)
    if (!snapshot || !snapshot.writer || snapshot.released) return { ok: false, statusCode: 409, reason: '暂时无法保存这次练习，请重新打开' }
    const key = `${snapshotKey}:wire:${command.idempotencyKey}`
    let body = this.storage.get(key)
    if (!body) {
      const acknowledged = snapshot.ackItems || {}
      const changes = command.payload.progress.items.filter(item => JSON.stringify(acknowledged[item.itemId]) !== JSON.stringify(item))
      body = Object.assign({}, command.payload.progress, { clientResult: command.payload.clientResult, submittedAt: command.payload.submittedAt, kind: command.kind || 'SAVE', autoAddWrongBook: command.payload.autoAddWrongBook !== false, items: command.kind === 'FINISH' ? command.payload.progress.items : changes, expectedVersion: snapshot.version, writerToken: snapshot.writer.writerToken, clientSequence: command.sequence })
      this.storePractice(key, body, id)
    }
    const path = `/practice/sessions/${id}/sync-commands`
    let accepted = command.serverAccepted
    let reconciled = null
    if (!accepted && command.reconcile) {
      const known = await http.request('GET', `${path}/${command.idempotencyKey}`, null, { token: identity.token, priority: 'background' })
      if (known.ok) { accepted = true; reconciled = known }
      else if (known.statusCode !== 404) return known
    }
    let response = reconciled || (accepted
      ? await http.request('GET', `${path}/${command.idempotencyKey}`, null, { token: identity.token, priority: 'background' })
      : await http.request('POST', path, body, { token: identity.token, idempotencyKey: command.idempotencyKey, priority: 'background' }))
    if (auth.getAuth(this.storage).token !== identity.token || !this.storage.get(snapshotKey)) return { ok: false, statusCode: 401, reason: '账号状态已变化，请重新打开练习' }
    if (response.ok && response.data.state === 'REJECTED' && response.data.failure && [401, 403].includes(response.data.failure.status)) {
      response = await http.request('POST', path, body, { token: identity.token, idempotencyKey: command.idempotencyKey, priority: 'background' })
      if (auth.getAuth(this.storage).token !== identity.token || !this.storage.get(snapshotKey)) return { ok: false, statusCode: 401, reason: '账号状态已变化，请重新打开练习' }
    }
    if (response.ok) {
      const state = response.data
      if (state.state === 'REJECTED') return { ok: false, rejected: true, statusCode: state.failure.status, reason: state.failure.message }
      if (state.state === 'DEAD_LETTER') return { ok: false, statusCode: 409, reason: '进度处理失败，本机答案已保留，请稍后恢复同步' }
      if (state.state !== 'COMMITTED') return { ok: false, pending: true, serverState: state.state, reason: '已保存在本机，可继续练习', retryAfter: state.pollAfterMs || 1000 }
      if (!state.acknowledgement || !Number.isInteger(state.acknowledgement.acknowledgedSequence) || state.acknowledgement.acknowledgedSequence !== command.sequence || !Number.isInteger(state.acknowledgement.version) || !state.acknowledgement.writer) return { ok: false, statusCode: 503, reason: '答题进度仍在同步，本机答案已保留' }
      response = Object.assign({}, response, { data: state.acknowledgement, resultId: state.resultId })
    }
    if (response.ok) {
      const latest = this.get(id)
      if (!latest || latest.released || latest.writer.writerToken !== body.writerToken) return { ok: false, statusCode: 409, reason: '答题设备已切换' }
      if (response.data.version >= latest.version) {
        latest.version = response.data.version; latest.writer = response.data.writer
        latest.ackItems = latest.ackItems || {}
        body.items.forEach(item => { latest.ackItems[item.itemId] = item })
      }
      if (command.kind === 'FINISH' && !response.resultId) return { ok: false, statusCode: 503, reason: '已保存在本机，可继续练习' }
      if (command.kind === 'FINISH' && latest.localResult && response.resultId) {
        latest.cloudConfirmed = true; latest.resultId = response.resultId; latest.status = 'SUBMITTED'; delete latest.finishIntent
      }
      this.storePractice(snapshotKey, vault.strip(latest), id)
      this.rememberSummary(latest)
      if (response.resultId) { this.replayAssessments(id).catch(() => {}); this.trackCompleted(id) }
      if (response.resultId || snapshot.feedback === 'IMMEDIATE' && body.items.some(item => item.confirmed && ['CORRECT', 'WRONG'].includes(item.outcome))) require('./remote-data-repository.js').invalidateLearning()
    }
    return Object.assign({}, response, response.ok ? response.data : {})
  }
  async flush(id) { this.identity(); return this.queue.flush(id) }
  finish(session) {
    const key = `${this.identity().userId}:${session.meta.sessionId}`
    if (this.finishing[key]) return this.finishing[key]
    this.finishing[key] = this.finishSession(session).then((result) => { delete this.finishing[key]; return result }, (error) => { delete this.finishing[key]; throw error })
    return this.finishing[key]
  }
  assess(id, itemId, value) {
    const userId = this.identity().userId
    const key = `${userId}:${id}`
    const previous = this.assessing[key] || Promise.resolve()
    const operation = previous.catch(() => {}).then(() => this.assessSession(id, itemId, value, userId))
    this.assessing[key] = operation
    return operation.then(result => { if (this.assessing[key] === operation) delete this.assessing[key]; return result }, error => { if (this.assessing[key] === operation) delete this.assessing[key]; throw error })
  }
  async assessSession(id, itemId, value, userId) {
    if (!['CORRECT', 'WRONG'].includes(value)) throw new Error('自评结果无效')
    if (this.identity().userId !== userId) throw new Error('账号已切换，请重新打开练习')
    const snapshot = this.get(id), result = snapshot && (snapshot.localResult || snapshot.result)
    const item = result && result.items.find(i => i.itemId === itemId)
    if (!item || item.outcome !== 'SELF_RATED') throw new Error('只有已作答的简答题可以自评')
    const baseAssessment = item.selfAssessment || null
    item.selfAssessment = value
    const savedItem = snapshot.items.find(i => i.itemId === itemId); savedItem.selfAssessment = value
    if (snapshot.localState) { const index = snapshot.items.indexOf(savedItem); if (snapshot.localState.answers[index]) snapshot.localState.answers[index].selfAssessment = value }
    Object.assign(result, client.summary(result.items, result.items))
    snapshot.assessmentCommands = snapshot.assessmentCommands || {}
    const old = snapshot.assessmentCommands[itemId]
    snapshot.assessmentCommands[itemId] = old && old.body ? { ...old, nextValue: value } : { value, baseAssessment }
    this.put(id, snapshot)
    require('./remote-data-repository.js').invalidateLearning()
    this.replayAssessments(id).catch(() => {})
    return result
  }
  scheduleAssessments(until) {
    clearTimeout(this.assessmentTimer)
    this.assessmentTimer = setTimeout(() => this.resumeAssessments().catch(() => {}), Math.max(1000, until - Date.now()))
    if (this.assessmentTimer && this.assessmentTimer.unref) this.assessmentTimer.unref()
  }
  async resumeAssessments() {
    if (!auth.getAuth(this.storage).loggedIn) return
    if (this.ratingInFlight) { this.assessmentResumeNeeded = true; return }
    const entries = this.storage.get(`qandaPracticeRecords:${this.identity().userId}`) || {}
    for (const id of Object.keys(entries)) {
      const snapshot = this.get(id)
      if (snapshot && snapshot.cloudConfirmed && Object.keys(snapshot.assessmentCommands || {}).length) await this.replayAssessments(id)
    }
  }
  async replayAssessments(id) {
    if (this.ratingInFlight) { this.assessmentResumeNeeded = true; return }
    const userId = this.identity().userId
    const cooldownKey = `qandaSyncCooldown:v1:${userId}`, cooldown = this.storage.get(cooldownKey) || { until: 0, failures: 0 }
    if (cooldown.until > Date.now()) { this.scheduleAssessments(cooldown.until); return }
    this.ratingInFlight = true
    try {
      while (true) {
        const snapshot = this.get(id)
        if (!snapshot || !snapshot.cloudConfirmed || !Object.keys(snapshot.assessmentCommands || {}).length) return
        const itemId = Object.keys(snapshot.assessmentCommands)[0], command = snapshot.assessmentCommands[itemId]
        if (!command.body) { command.body = { expectedVersion: snapshot.version, assessment: command.value }; command.key = http.uuid(); this.put(id, snapshot) }
        const response = await this.call('PUT', `/practice/sessions/${id}/items/${itemId}/self-assessment`, command.body, { idempotencyKey: command.key, priority: 'background' })
        if (this.identity().userId !== userId) return
        if (!response.ok) {
          if (!response.statusCode || response.statusCode === 429 || response.statusCode >= 500) {
            const old = this.storage.get(cooldownKey) || { failures: 0 }
            const delay = Math.max(response.retryAfter || 0, Math.min(300000, 10000 * 2 ** Math.min(old.failures, 6)) * (0.5 + Math.random() * 0.5))
            this.storage.set(cooldownKey, { until: Date.now() + delay, failures: old.failures + 1 }); this.scheduleAssessments(Date.now() + delay)
          } else if (response.statusCode === 409 && response.code === 'VERSION_CONFLICT') {
            const current = await this.call('GET', `/practice/sessions/${id}/result`, null, { priority: 'background' })
            if (current.ok) {
              const latest = this.get(id), pending = latest.assessmentCommands[itemId]
              latest.version = current.data.version; latest.assessmentCommands[itemId] = { value: pending.nextValue || command.body.assessment, baseAssessment: pending.baseAssessment }
              this.put(id, latest); this.scheduleAssessments(Date.now() + 1000)
            } else if (!current.statusCode || current.statusCode === 429 || current.statusCode >= 500) {
              const old = this.storage.get(cooldownKey) || { failures: 0 }
              const delay = Math.max(current.retryAfter || 0, Math.min(300000, 10000 * 2 ** Math.min(old.failures, 6)) * (0.5 + Math.random() * 0.5))
              this.storage.set(cooldownKey, { until: Date.now() + delay, failures: old.failures + 1 }); this.scheduleAssessments(Date.now() + delay)
            }
          }
          return
        }
        this.storage.remove(cooldownKey)
        const latest = this.get(id), pending = latest.assessmentCommands[itemId]
        latest.version = response.data.version
        if (pending.nextValue && pending.nextValue !== command.body.assessment) latest.assessmentCommands[itemId] = { value: pending.nextValue, baseAssessment: command.body.assessment }
        else delete latest.assessmentCommands[itemId]
        this.put(id, latest)
        require('./remote-data-repository.js').invalidateLearning()
      }
    } finally {
      this.ratingInFlight = false
      if (this.assessmentResumeNeeded) { this.assessmentResumeNeeded = false; this.resumeAssessments().catch(() => {}) }
    }
  }
  async finishSession(session) {
    const id = session.meta.sessionId
    let snapshot = this.get(id)
    if (!snapshot) throw new Error('未找到本机练习')
    if (snapshot.localResult) return snapshot.localResult
    if (snapshot.result) return snapshot.result
    const localResult = client.result(session, snapshot)
    // Publish the finish intent before reporting completion; retries keep this exact payload.
    snapshot.localState = session.getPersistedState()
    const items = client.progress(session, snapshot)
    const payload = { submittedAt: localResult.submittedAt, progress: { currentIndex: session.state.currentIndex, durationSeconds: localResult.durationSeconds, items }, state: session.getPersistedState(), clientResult: { totalCount: localResult.totalCount, answeredCount: localResult.answeredCount, objective: localResult.objective, shortAnswer: localResult.shortAnswer }, autoAddWrongBook: true }
    const saved = this.queue.finish(id, payload)
    if (!saved.ok) throw new Error(saved.reason)
    snapshot.autoAddWrongBook = true; snapshot.localResult = localResult; snapshot.finishIntent = true; snapshot.localState = session.getPersistedState()
    // The complete queue payload is the durable finish record; summary writes can be rebuilt from it.
    try { this.put(id, snapshot) } catch (_) { /* Keep the already durable finish intent. */ }
    this.queue.flush(id).catch(() => {})
    return localResult
  }



}
module.exports = { enable, current, OnlinePractice, mapQuestion }
