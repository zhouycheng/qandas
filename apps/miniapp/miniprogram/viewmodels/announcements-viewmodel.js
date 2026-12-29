const repository = require('../repositories/practice-repository.js')
const reads = require('../repositories/announcement-reads.js')

function dateText(item) {
  const date = new Date(item.publishAt || item.updatedAt || '')
  if (!Number.isFinite(date.getTime())) return ''
  const pad = n => String(n).padStart(2, '0')
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
}

// 首页和公告页共用后端的可见顺序、版本及本地日期。
function announcementItems(storage, source) {
  if (!source.getRemoteAnnouncements) return []
  const unread = reads.unreadFilter(storage)
  return source.getRemoteAnnouncements(storage).map(item => ({
    ...item, dateText: dateText(item), unread: unread(item), readKey: item.id + ':' + reads.revision(item)
  }))
}

class AnnouncementsViewModel {
  constructor(storage, source = repository) {
    this.storage = storage
    this.source = source
    this.token = source.getAuth(storage).token
    this.sequence = []
  }

  active() {
    return !!this.token && this.token === this.source.getAuth(this.storage).token
  }

  async load(force) {
    if (!this.active()) return
    await this.source.refreshRemote(this.storage, 'announcementList', { force })
  }

  list(unreadOnly) {
    const all = this.active() ? announcementItems(this.storage, this.source) : []
    const unread = all.filter(item => item.unread)
    const latest = all.reduce((best, item) => !best || item.updatedAt > best.updatedAt ? item : best, null)
    const items = (unreadOnly ? unread : all).map(item => ({
      id: item.id, title: item.title, summary: item.summary || '', dateText: item.dateText,
      pinned: item.pinned, latest: item === latest && !item.pinned, unread: item.unread
    }))
    return { items, unreadOnly, total: all.length, unreadCount: unread.length }
  }

  reader(id, unreadOnly) {
    const all = this.active() ? announcementItems(this.storage, this.source) : []
    // 一次连续阅读保留原顺序，读完一篇后仍能返回上一篇。
    if (!unreadOnly || !this.sequence.length) {
      this.sequence = all.filter(item => !unreadOnly || item.unread || item.id === id).map(item => item.id)
    }
    const byId = new Map(all.map(item => [item.id, item]))
    this.sequence = this.sequence.filter(key => byId.has(key))
    const index = this.sequence.indexOf(id)
    const item = byId.get(id)
    return {
      articles: item ? [item] : [], position: index + 1, count: this.sequence.length,
      previousId: this.sequence[index - 1] || '', nextId: this.sequence[index + 1] || ''
    }
  }

  markRead(item) {
    if (!this.active() || !item || !item.unread || !(item.body || item.summary)) return
    return reads.markRead(this.storage, item)
  }
}
module.exports = { AnnouncementsViewModel, announcementItems }
