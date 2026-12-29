const repository = require('../repositories/preference-repository.js')
const { MODES, INITIAL_PRESET, defaultPreset, describePreset, feedbackForMode, orderForMode, validCount, validDuration } = require('../utils/practice-presets.js')
class PracticePresetsViewModel {
  constructor(options) { this.storage = options.storage; this.repository = options.repository || repository; this.draft = null }
  static getInitialData() { return { presets: [], editing: false, draft: {}, modeOptions: MODES, error: '' } }
  load() {
    const preferences = this.repository.getPreferences(this.storage)
    return { data: { presets: preferences.practicePresets.map(p => ({ ...p, summary: describePreset(p), isDefault: p.id === preferences.defaultPracticePresetId })) } }
  }
  edit(id) {
    const preferences = this.repository.getPreferences(this.storage)
    const source = id ? preferences.practicePresets.find(p => p.id === id) : { ...INITIAL_PRESET, id: '', name: '' }
    if (!source) return null
    this.draft = { ...source }
    return { data: { editing: true, draft: this.draft, error: '' } }
  }
  change(key, value) {
    if (!this.draft || !['name', 'mode', 'feedback', 'order'].includes(key)) return null
    if (key === 'mode' && !MODES.some(mode => mode.value === value)) return null
    if (key === 'feedback' && (this.draft.mode !== 'practice' || !['IMMEDIATE', 'AFTER_FINISH'].includes(value))) return null
    if (key === 'order' && (this.draft.mode !== 'practice' || !['order', 'random'].includes(value))) return null
    this.draft[key] = value
    if (key === 'name') return null
    return { data: { ['draft.' + key]: value, error: '' } }
  }
  cancel() { this.draft = null; return { data: { editing: false, error: '' } } }
  write(action) {
    try {
      const preferences = this.repository.getPreferences(this.storage)
      action(preferences)
      this.repository.savePreferences(this.storage, preferences)
      return { data: { ...this.load().data, editing: false, error: '' }, command: { type: 'toast', title: '已保存' } }
    } catch (error) { return { data: { error: error.message || '保存失败，请重试' } } }
  }
  save() {
    const draft = this.draft
    if (!draft) return null
    const name = draft.name.trim()
    if (!name || name.length > 30) return { data: { error: '请输入 1～30 字的预设名称' } }
    // 新增沿用全部题目和不限时。编辑历史预设时保留已有的题数和时长。
    const count = draft.count
    const duration = draft.mode === 'view' ? 0 : draft.duration
    if (!validCount(count) || !validDuration(duration)) return { data: { error: '预设已失效，请重新选择' } }
    const feedback = feedbackForMode(draft)
    const order = orderForMode(draft)
    const existing = this.repository.getPreferences(this.storage).practicePresets.find(p => p.id !== draft.id && p.mode === draft.mode && p.feedback === feedback && p.order === order && p.count === count && p.duration === duration)
    if (existing) return { data: { error: '该配置已存在，请使用或编辑已有预设' }, existing }
    const saved = { id: draft.id || 'preset-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name, mode: draft.mode, feedback, order, count, duration }
    const result = this.write(preferences => { preferences.practicePresets = draft.id ? preferences.practicePresets.map(p => p.id === draft.id ? saved : p) : preferences.practicePresets.concat(saved) })
    if (!result.data.error) result.value = saved
    return result
  }
  createFromConfig(name, config) {
    this.edit()
    Object.assign(this.draft, { name, mode: config.mode, feedback: feedbackForMode(config), order: orderForMode(config), count: config.count, duration: config.duration })
    const result = this.save()
    return result.existing ? { value: result.existing, duplicate: true } : result
  }
  setDefault(id) {
    return this.write(preferences => { if (!preferences.practicePresets.some(p => p.id === id)) throw new Error('预设不存在，请重新选择'); preferences.defaultPracticePresetId = id })
  }
  remove(id) {
    return this.write(preferences => { if (defaultPreset(preferences).id === id) throw new Error('请先将其他预设设为默认'); preferences.practicePresets = preferences.practicePresets.filter(p => p.id !== id) })
  }
}
module.exports = { PracticePresetsViewModel }
