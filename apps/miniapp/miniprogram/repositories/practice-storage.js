// 微信普通缓存每个键最多 1 MiB。只有可能装下整卷的键需要分块。
const PREFIX = 'qandaPracticePart:v1:'
const PART_CHARS = 256 * 1024
const LIMIT = 1024 * 1024
function practiceOwner(key) {
  if (key === 'qandaTrialPractice') return 'guest'
  const match = /^(?:qandaOnline|qandaSync:v1|qandaPracticeRecords|qandaOnlineCreate):([^:]+)/.exec(key)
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
  return Object.assign(new Error('小程序缓存空间不足，请联网同步已有练习，或选择题量较少的章节重试'), { code: 'PRACTICE_STORAGE_FULL' })
}
function isQuotaError(error) {
  return /quota|exceed.*(size|limit)|(?:storage|size).*(?:full|limit|exceed)|no space|空间不足/i.test(error.errMsg || error.message || '')
}
function damaged() { return new Error('练习缓存不完整，作答记录已保留，请联网重新打开') }
function slots(value) {
  if (!value || value.qandaPracticePartsV1 === undefined) return ''
  if (typeof value.qandaPracticePartsV1 !== 'string' || !/^[01]+$/.test(value.qandaPracticePartsV1)) throw damaged()
  return value.qandaPracticePartsV1
}
function partKey(key, index, slot) { return `${PREFIX}${key}:${index}:${slot}` }
function createPracticeStorage(wx) {
  function get(key) {
    const raw = wx.getStorageSync(key)
    const active = practiceOwner(key) && slots(raw)
    if (!active) return raw
    const parts = []
    for (let i = 0; i < active.length; i++) {
      const text = wx.getStorageSync(partKey(key, i, active[i]))
      if (!text || typeof text !== 'string') throw damaged()
      parts.push(text)
    }
    const json = parts.join('')
    if (json.length !== raw.length) throw damaged()
    try { return JSON.parse(json) } catch (_) { throw damaged() }
  }
  function discard(keys) {
    for (const key of keys) {
      try { wx.removeStorageSync(key) } catch (_) { /* 启动时按已发布的索引清理。 */ }
    }
  }
  function set(key, value) {
    if (!practiceOwner(key)) return wx.setStorageSync(key, value)
    const previous = slots(wx.getStorageSync(key))
    const json = JSON.stringify(value)
    const pending = []
    let active = ''
    try {
      if (!json || json.length * 3 <= LIMIT || bytes(json) <= LIMIT) {
        wx.setStorageSync(key, value)
      } else {
        // 每块有两个位置。复用未变的题干，改动只写空闲位置，全部读回后再一次切换索引。
        for (let start = 0; start < json.length;) {
          let end = Math.min(start + PART_CHARS, json.length)
          if (end < json.length && /[\uD800-\uDBFF]/.test(json[end - 1])) end--
          const text = json.slice(start, end), i = active.length
          start = end
          if (previous[i] && wx.getStorageSync(partKey(key, i, previous[i])) === text) {
            active += previous[i]
            continue
          }
          const slot = previous[i] === '0' ? '1' : '0'
          const part = partKey(key, i, slot)
          pending.push(part)
          wx.setStorageSync(part, text)
          if (wx.getStorageSync(part) !== text) throw new Error('练习保存不完整，请重试')
          active += slot
        }
        wx.setStorageSync(key, { qandaPracticePartsV1: active, length: json.length })
      }
    } catch (error) {
      discard(pending)
      throw isQuotaError(error) ? quotaError() : error
    }
    for (let i = 0; i < previous.length; i++) {
      if (previous[i] !== active[i]) discard([partKey(key, i, previous[i])])
    }
  }
  function remove(key) {
    const previous = practiceOwner(key) && slots(wx.getStorageSync(key))
    wx.removeStorageSync(key)
    if (previous) discard(Array.from(previous, (slot, i) => partKey(key, i, slot)))
  }
  function info() {
    const raw = wx.getStorageInfoSync()
    return { ...raw, keys: (raw.keys || []).filter(key => !key.startsWith(PREFIX)) }
  }
  function collectPracticeParts(owner) {
    const published = new Map()
    let removed = 0
    const keys = new Set(wx.getStorageInfoSync().keys || [])
    for (const key of keys) {
      if (!key.startsWith(PREFIX)) continue
      const match = /^(.+):(\d+):([01])$/.exec(key.slice(PREFIX.length))
      if (!match || practiceOwner(match[1]) !== owner) continue
      const [, root, index, slot] = match
      if (!published.has(root)) {
        const raw = wx.getStorageSync(root)
        if (keys.has(root) && !raw) throw damaged()
        published.set(root, slots(raw))
      }
      if (published.get(root)[index] === slot) continue
      wx.removeStorageSync(key)
      removed++
    }
    return removed
  }
  return { get, set, remove, info, collectPracticeParts }
}
module.exports = { createPracticeStorage, bytes, quotaError, isQuotaError }
