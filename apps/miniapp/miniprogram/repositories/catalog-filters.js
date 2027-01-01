const KEY = 'qandaCatalogFilters'
// 旧版在第一次展示时就写入已读，不能把它当成用户主动确认。
const GUIDE_KEY = 'qandaCatalogGuideAcknowledged'
const GRADES = ['不选年级', '大一', '大二', '大三', '大四', '已毕业']
const NO_COLLEGE = { id: '', name: '不选学院' }
const NO_MAJOR = { id: '', name: '不选专业' }

// 只有课程未限定的字段可以忽略。接口会将专业所属学院补到同一条分类中。
function matches(categories, selection) {
  return !categories || !categories.length || categories.some(group =>
    (!group.collegeId || group.collegeId === selection.collegeId) &&
    (!group.majorId || group.majorId === selection.majorId) &&
    (group.grade == null || group.grade === selection.grade))
}

// 兼容仍按“未选择即全部”返回数据的服务。多页结果保留服务端页界，避免漏读后续页。
function visiblePage(data, selection) {
  const items = data.items.filter(item => matches(item.categories, selection))
  if (items.length === data.items.length) return data
  return { ...data, items, total: data.total <= selection.pageSize ? items.length : data.total }
}
function normalize(value) {
  value = value && typeof value === 'object' ? value : {}
  const collegeId = typeof value.collegeId === 'string' ? value.collegeId : ''
  return {
    collegeId,
    majorId: collegeId && typeof value.majorId === 'string' ? value.majorId : '',
    grade: Number.isInteger(value.grade) && value.grade >= 1 && value.grade <= 5 ? value.grade : null
  }
}
function read(storage) { return normalize(storage && storage.get(KEY)) }
function hasSelection(value) { return !!(value.collegeId || value.majorId || value.grade) }
function toggleState(storage) {
  const stored = storage && storage.get(KEY) || {}
  const current = normalize(stored)
  const previous = normalize(stored.previous)
  const active = hasSelection(current)
  return { enabled: active || hasSelection(previous), restoring: !active && hasSelection(previous) }
}
function shouldShowGuide(storage) {
  try { return storage.get(GUIDE_KEY) !== true }
  catch (_) { return true }
}
function acknowledgeGuide(storage) {
  try { storage.set(GUIDE_KEY, true); return true }
  catch (_) { return false }
}
function query(storage) {
  const value = read(storage)
  return { collegeId: value.collegeId || undefined, majorId: value.majorId || undefined, grade: value.grade || undefined }
}
function save(storage, patch, options) {
  const previous = read(storage)
  const stored = storage.get(KEY) || {}
  const next = normalize(Object.assign({}, previous, patch))
  if (next.collegeId !== previous.collegeId && !Object.prototype.hasOwnProperty.call(patch, 'majorId')) next.majorId = ''
  if (!next.collegeId) next.majorId = ''
  const saved = options && options.clearPrevious ? null : hasSelection(previous) && !hasSelection(next) ? previous : normalize(stored.previous)
  if (saved && hasSelection(saved)) next.previous = saved
  if (next.collegeId) next.collegeName = patch.collegeName || (next.collegeId === previous.collegeId && stored.collegeName) || ''
  if (next.majorId) next.majorName = patch.majorName || (next.majorId === previous.majorId && stored.majorName) || ''
  storage.set(KEY, next)
  return read(storage)
}
function toggle(storage) {
  const current = read(storage)
  const saved = normalize((storage.get(KEY) || {}).previous)
  if (!hasSelection(current) && !hasSelection(saved)) return null
  const next = hasSelection(current) ? { collegeId: '', majorId: '', grade: null, previous: current } : Object.assign({}, saved, { previous: saved })
  storage.set(KEY, next)
  return read(storage)
}
async function options(storage) {
  const api = require('./api-transport.js')
  let value = read(storage)
  const colleges = await api.getAll('/colleges')
  if (!colleges.ok) throw new Error(colleges.reason || '分类读取失败')
  let invalid = false
  if (value.collegeId && !colleges.data.some(item => item.id === value.collegeId)) {
    value = Object.assign({}, value, { collegeId: '', majorId: '' }); invalid = true
  }
  let majors = []
  if (value.collegeId) {
    const result = await api.getAll('/colleges/' + encodeURIComponent(value.collegeId) + '/majors')
    if (!result.ok) throw new Error(result.reason || '专业读取失败')
    majors = result.data
    if (value.majorId && !majors.some(item => item.id === value.majorId)) {
      value = Object.assign({}, value, { majorId: '' }); invalid = true
    }
  }
  return { colleges: [NO_COLLEGE].concat(colleges.data), majors: [NO_MAJOR].concat(majors), value, invalid }
}
module.exports = { KEY, GRADES, NO_COLLEGE, NO_MAJOR, matches, visiblePage, read, query, save, toggle, toggleState, options, shouldShowGuide, acknowledgeGuide }
