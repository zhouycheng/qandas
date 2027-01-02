const { createPracticeFiles, isAnswerFile } = require('./practice-files.js')

// 普通缓存只放小记录和分块索引。旧版缓存块、无文件接口的环境继续使用同一套双槽提交。
const PREFIX = 'qandaPracticePart:v1:'
const PART_CHARS = 256 * 1024
const LIMIT = 1024 * 1024
const FILE_THRESHOLD = 8 * 1024
const ONLINE_SNAPSHOT = /^qandaOnline:[^:]+:[^:]+$/
// 同一进程可能有多个页面适配器。任一适配器覆盖快照后，其他适配器必须重读。
let snapshotGeneration = 0
function practiceOwner(key) {
  if (key === 'qandaTrialPractice') return 'guest'
  const match = /^(?:qandaOnline|qandaSync:v1|qandaPracticeRecords|qandaOnlineCreate|qandaContent):([^:]+)/.exec(key)
  return match && match[1]
}
function bytes(text) {
  let n = 0
  for (const c of text) {
    const p = c.codePointAt(0)
    n += p < 128 ? 1 : p < 2048 ? 2 : p < 65536 ? 3 : 4
  }
  return n
}
function quotaError() {
  return Object.assign(new Error('小程序缓存空间不足，请释放设备空间后重试'), { code: 'PRACTICE_STORAGE_FULL' })
}
function isFileQuotaError(error) {
  return Number(error.errCode || error.errno) === 1300202 || /file storage limit|no space|ENOSPC/i.test(error.errMsg || error.message || '')
}
function isQuotaError(error) {
  return error.code === 'PRACTICE_STORAGE_FULL' || isFileQuotaError(error) || /quota|exceed.*(size|limit)|(?:storage|size).*(?:full|limit|exceed)|空间不足/i.test(error.errMsg || error.message || '')
}
function damaged() { return new Error('练习缓存不完整，作答记录已保留，请联网重新打开') }
function slots(value) {
  if (!value) return ''
  const active = value.qandaPracticeFilesV1 === undefined ? value.qandaPracticePartsV1 : value.qandaPracticeFilesV1
  if (active === undefined) return ''
  if (typeof active !== 'string' || !/^[01]+$/.test(active)) throw damaged()
  return active
}
function createPracticeStorage(wx, files = createPracticeFiles(wx)) {
  let current = null
  function releasePractice() { current = null }
  function currentParts(key, raw) {
    if (current && current.key === key && current.generation === snapshotGeneration &&
        raw && current.slots === raw.qandaPracticeFilesV1 && current.length === raw.length) return current.parts
    return null
  }
  const cache = {
    part: (key, index, slot) => PREFIX + key + ':' + index + ':' + slot,
    read: key => wx.getStorageSync(key),
    write: (key, value) => wx.setStorageSync(key, value),
    remove(key) {
      try { wx.removeStorageSync(key) } catch (_) { /* 启动时按已发布的索引清理。 */ }
    }
  }
  function backend(raw) {
    if (!raw || raw.qandaPracticeFilesV1 === undefined) return cache
    if (!files) throw damaged()
    return files
  }
  function get(key, reuse = false) {
    const raw = wx.getStorageSync(key)
    const active = practiceOwner(key) && slots(raw)
    if (!active) return raw
    const source = backend(raw)
    try {
      const keep = reuse && source === files && ONLINE_SNAPSHOT.test(key)
      const parts = (keep && currentParts(key, raw)) || Array.from(active, (slot, i) => source.read(source.part(key, i, slot)))
      if (parts.some(text => !text || typeof text !== 'string')) throw damaged()
      const json = parts.join('')
      if (json.length !== raw.length) throw damaged()
      const record = JSON.parse(json)
      if (keep) current = { key, slots: active, length: json.length, parts, generation: snapshotGeneration }
      return record
    } catch (_) { throw damaged() }
  }
  function write(key, value, forceFile = false) {
    const raw = wx.getStorageSync(key), previous = slots(raw), source = backend(raw)
    const json = JSON.stringify(value)
    const target = files && (forceFile || json.length >= FILE_THRESHOLD || source === files && json.length >= 1024) ? files : cache
    const cached = currentParts(key, raw)
    const next = cached && target === files ? [] : null
    const pending = []
    let active = ''
    try {
      if (target === cache && (json.length * 3 <= LIMIT || bytes(json) <= LIMIT)) {
        wx.setStorageSync(key, value)
      } else {
        // 原索引始终指向完整的旧记录，写入新块并逐一读回后才切换索引。
        for (let start = 0; start < json.length;) {
          let end = Math.min(start + PART_CHARS, json.length)
          if (end < json.length && /[\uD800-\uDBFF]/.test(json[end - 1])) end--
          const text = json.slice(start, end), i = active.length
          start = end
          if (next) next.push(text)
          if (target === source && previous[i] && (cached ? cached[i] : source.read(source.part(key, i, previous[i]))) === text) {
            active += previous[i]
            continue
          }
          const slot = previous[i] === '0' ? '1' : '0'
          const part = target.part(key, i, slot)
          pending.push(part)
          target.write(part, text)
          if (target.read(part) !== text) throw new Error('练习保存不完整，请重试')
          active += slot
        }
        const field = target === files ? 'qandaPracticeFilesV1' : 'qandaPracticePartsV1'
        wx.setStorageSync(key, { [field]: active, length: json.length })
      }
    } catch (error) {
      pending.forEach(target.remove)
      // 缓存已满时，正在增长的草稿可能是唯一可迁移的记录。仅在单块索引更小时改走文件区。
      if (target === cache && files && isQuotaError(error) && !isFileQuotaError(error)) {
        const index = { qandaPracticeFilesV1: '0', length: json.length }
        if (bytes(json) > JSON.stringify(index).length) return write(key, value, true)
      }
      throw error
    }
    if (ONLINE_SNAPSHOT.test(key)) snapshotGeneration++
    if (next) current = { key, slots: active, length: json.length, parts: next, generation: snapshotGeneration }
    for (let i = 0; i < previous.length; i++) {
      if (source !== target || previous[i] !== active[i]) source.remove(source.part(key, i, previous[i]))
    }
  }
  // 老用户升级时普通缓存可能已满。每次只搬一份同账号记录，提交新索引后才删除旧块。
  function migratePracticeRecord(owner, exclude) {
    if (!files || !owner) return false
    for (const key of wx.getStorageInfoSync().keys || []) {
      if (key === exclude || practiceOwner(key) !== owner) continue
      const raw = wx.getStorageSync(key)
      if (!raw || raw.qandaPracticeFilesV1 !== undefined || (!slots(raw) && JSON.stringify(raw).length < 1024)) continue
      try {
        write(key, get(key), true)
        return true
      } catch (error) {
        // 文件区也已满时由上层回收可重建的副本，不能继续把普通缓存搬到文件区。
        if (isQuotaError(error)) return false
        throw error
      }
    }
    return false
  }
  function set(key, value) {
    const owner = practiceOwner(key)
    if (key === 'qandaAuth') { snapshotGeneration++; releasePractice() }
    if (!owner && !/^(?:qandaScopePreview$|qandaDeviceId$|qandaOnlineLast:|qandaOnlineCompleted:|qandaWriterClaim:|qandaViewClosures:|qandaContentLatest:)/.test(key)) return wx.setStorageSync(key, value)
    while (true) {
      try { return owner ? write(key, value) : wx.setStorageSync(key, value) }
      catch (error) {
        if (!isQuotaError(error)) throw error
        if (isFileQuotaError(error) || !migratePracticeRecord(owner || (wx.getStorageSync('qandaAuth') || {}).userId || 'guest', key)) throw quotaError()
      }
    }
  }
  function remove(key) {
    const raw = practiceOwner(key) && wx.getStorageSync(key)
    const previous = slots(raw)
    const source = backend(raw)
    wx.removeStorageSync(key)
    if (key === 'qandaAuth' || ONLINE_SNAPSHOT.test(key)) { snapshotGeneration++; releasePractice() }
    if (files && isAnswerFile(key)) files.removeAnswer(key)
    for (let i = 0; i < previous.length; i++) source.remove(source.part(key, i, previous[i]))
  }
  function info() {
    const raw = wx.getStorageInfoSync()
    if (!raw || !Array.isArray(raw.keys)) throw damaged()
    return { ...raw, keys: raw.keys.filter(key => !key.startsWith(PREFIX)) }
  }
  function collectPracticeParts(owner, used, staged) {
    const published = new Map()
    let removed = 0
    const raw = wx.getStorageInfoSync()
    if (!raw || !Array.isArray(raw.keys)) throw damaged()
    const keys = new Set(raw.keys)
    function active(root, index, slot, source) {
      if (practiceOwner(root) !== owner) return true
      if (!published.has(root)) {
        const raw = wx.getStorageSync(root)
        if (keys.has(root) && !raw) throw damaged()
        published.set(root, { source: backend(raw), slots: slots(raw) })
      }
      const record = published.get(root)
      return record.source === source && record.slots[index] === slot
    }
    for (const key of keys) {
      if (!key.startsWith(PREFIX)) continue
      const match = /^(.+):(\d+):([01])$/.exec(key.slice(PREFIX.length))
      if (!match || active(match[1], match[2], match[3], cache)) continue
      wx.removeStorageSync(key)
      removed++
    }
    if (files) {
      if (used) used.forEach(key => keys.add(key))
      if (staged) staged.forEach(key => keys.add(key))
      removed += files.collect(owner, keys, (root, i, slot) => active(root, i, slot, files))
    }
    return removed
  }
  return { get, set, remove, info, collectPracticeParts, migratePracticeRecord, releasePractice, practiceFiles: !!files }
}
module.exports = { createPracticeStorage, bytes, quotaError, isQuotaError, isFileQuotaError }
