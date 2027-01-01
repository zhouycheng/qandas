const { getAuth } = require('./auth-repository.js')
function key(storage) { const user = getAuth(storage).userId; return user ? 'qandaAnnouncementReads:' + user : '' }
function records(storage, name) {
  const value = name && storage.get(name)
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}
function revision(item) { return String(item.version || item.updatedAt || '') }
function pendingFilter(storage, requireAcknowledgement) {
  let saved
  try { saved = records(storage, key(storage)) } catch (_) { saved = {} }
  return item => {
    const record = saved[item.id]
    // 旧版只保存已读版本号，升级后不重新弹出这些历史公告。
    if (typeof record === 'string') return record !== revision(item)
    return !record || record.version !== revision(item) || (requireAcknowledgement && !record.acknowledged)
  }
}
function unreadFilter(storage) { return pendingFilter(storage, false) }
function unacknowledgedFilter(storage) { return pendingFilter(storage, true) }
function hasUnread(storage, items) { return items.some(unreadFilter(storage)) }
function save(storage, item, acknowledged) {
  const name = key(storage)
  if (!item || !item.id || !name) return false
  try {
    const saved = records(storage, name)
    const previous = saved[item.id]
    const version = revision(item)
    // 详情页再次渲染不能撤销已确认的版本。
    if (previous === version || (previous && previous.version === version && (!acknowledged || previous.acknowledged))) return true
    storage.set(name, { ...saved, [item.id]: { version, acknowledged } })
    return true
  } catch (_) { return false }
}
function markRead(storage, item) { return save(storage, item, false) }
function acknowledge(storage, item) { return save(storage, item, true) }
module.exports = { hasUnread, markRead, acknowledge, unreadFilter, unacknowledgedFilter, revision }
