const MODES = [
  { value: 'practice', label: '练习', description: '可逐题看答案' },
  { value: 'test', label: '模拟考', description: '交卷看成绩' },
  { value: 'view', label: '背题', description: '直接看答案' }
]
const INITIAL_PRESET = { id: 'daily', name: '日常练习', mode: 'practice', feedback: 'IMMEDIATE', order: 'order', count: 'ALL', duration: 0 }
function feedbackForMode(config) {
  return config.mode === 'test' ? 'AFTER_FINISH' : config.mode === 'view' ? 'IMMEDIATE' : config.feedback === 'AFTER_FINISH' ? 'AFTER_FINISH' : 'IMMEDIATE'
}
function feedbackLabel(config) { return feedbackForMode(config) === 'IMMEDIATE' ? '即时反馈' : '交卷后反馈' }
function orderForMode(config) { return config.mode === 'test' ? 'random' : config.mode === 'view' ? 'order' : config.order === 'random' ? 'random' : 'order' }
function orderLabel(config) { return orderForMode(config) === 'random' ? '随机' : '顺序' }
function validCount(value) { return value === 'ALL' || Number.isInteger(value) && value >= 1 && value <= 1000 }
function validDuration(value) { return Number.isInteger(value) && value >= 0 && value <= 1440 }
function normalizePresets(raw, defaultId) {
  const presets = []
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!item || typeof item.id !== 'string' || !item.id || presets.some(p => p.id === item.id) || typeof item.name !== 'string' || !item.name.trim() || !MODES.some(m => m.value === item.mode) || !validCount(item.count) || !validDuration(item.duration)) continue
    presets.push({ id: item.id, name: item.name.trim().slice(0, 30), mode: item.mode, feedback: feedbackForMode(item), order: orderForMode(item), count: item.count, duration: item.mode === 'view' ? 0 : item.duration })
  }
  if (!presets.length) presets.push({ ...INITIAL_PRESET })
  return { practicePresets: presets, defaultPracticePresetId: presets.some(p => p.id === defaultId) ? defaultId : presets[0].id }
}
function defaultPreset(preferences) {
  const normalized = normalizePresets(preferences.practicePresets, preferences.defaultPracticePresetId)
  return normalized.practicePresets.find(p => p.id === normalized.defaultPracticePresetId)
}
function describePreset(preset) {
  const parts = [MODES.find(m => m.value === preset.mode).label]
  if (preset.mode === 'view') parts.push('直接看答案', '顺序浏览')
  else parts.push(feedbackForMode(preset) === 'IMMEDIATE' ? '每题确认后看答案' : '交卷后看答案', orderLabel(preset) + '出题')
  if (preset.count !== 'ALL') parts.push(preset.count + ' 题')
  if (preset.duration && preset.mode !== 'view') parts.push(preset.duration + ' 分钟')
  return parts.join(' · ')
}
function routeForPreset(preset) {
  const count = validCount(preset.count) ? preset.count : INITIAL_PRESET.count
  return { mode: preset.mode === 'practice' ? orderForMode(preset) === 'random' ? 'practice' : 'order' : preset.mode,
    feedback: feedbackForMode(preset), count: count === 'ALL' ? 1000 : count, ...(count === 'ALL' ? { countAll: '1' } : {}), duration: String(preset.mode === 'view' ? 0 : preset.duration || 0) }
}
function routeQuery(route) { return Object.keys(route).map(key => key + '=' + encodeURIComponent(route[key])).join('&') }
function timeLimitSeconds(route) {
  if (route.mode === 'view') return null
  if (route.duration === undefined || route.duration === '') return route.mode === 'test' ? 600 : null
  const minutes = Number(route.duration)
  if (!validDuration(minutes)) throw new Error('答题时间应为 0～1440 的整数分钟')
  return minutes ? minutes * 60 : null
}
// 十题以内默认练全部，较多时按预设取题。
function practiceCount(total, configured) {
  return total <= 10 || configured === 'ALL' ? total : Math.min(total, configured)
}
module.exports = { MODES, INITIAL_PRESET, feedbackForMode, feedbackLabel, orderForMode, orderLabel, validCount, validDuration, normalizePresets, defaultPreset, describePreset, routeForPreset, routeQuery, timeLimitSeconds, practiceCount }
