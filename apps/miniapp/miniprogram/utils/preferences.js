/**
 * 用户学习偏好：纯计算模块，不依赖微信 API，便于在 Node 中直接测试。
 *
 * qandaPreferences 使用平铺字段，normalizePreferences 校验并补全缺省值。
 */

const { normalizePresets } = require('./practice-presets.js')

const PREFERENCE_STORAGE_KEY = 'qandaPreferences:guest'
const { DEFAULT_ORDER, normalizeOrder, normalizeStemPercent } = require('./practice-layout.js')
const { normalizeExamList } = require('./exam-countdown.js')

const FONT_SIZE_OPTIONS = [
  { value: 'small', label: '小' },
  { value: 'normal', label: '标准' },
  { value: 'large', label: '大' },
  { value: 'xlarge', label: '特大' },
  { value: 'xxlarge', label: '超大' }
]

// 模块顺序通过 flex order 应用，保持题目节点与滚动位置稳定。
const DEFAULT_PREFERENCES = {
  autoOpenAnalysis: true,
  optionOutline: false,
  // 即时反馈中客观题确认答对后自动翻题
  autoNextWhenCorrect: false,
  vibrateOnAnswer: false,
  fontSize: 'normal',
  moduleOrder: DEFAULT_ORDER,
  layoutMode: 'flow',
  practiceStemPercent: 50,
  swipeEnabled: true,
  swipeDraftAction: 'save',
  examCountdowns: []
}

/** 设置页的长期答题习惯。 */
const PREFERENCE_SWITCHES = [
  { key: 'autoNextWhenCorrect', heading: '即时答题设置', label: '答对后自动下一题', description: '返回练习后生效，即时反馈答对后等待 0.8 秒切题' },
  { key: 'swipeDraftAction', label: '左滑时先确认答案', description: '即时反馈的多选、填空先确认答案；关闭时保存草稿并切题' },
  { key: 'swipeEnabled', heading: '通用设置', label: '左右手势切题', description: '左滑下一题，右滑上一题' },
  {
    key: 'optionOutline',
    label: '答题卡选项显示外框',
    description: '更清楚的看清楚选项范围'
  },
  {
    key: 'vibrateOnAnswer',
    label: '答题时振动',
    description: '轻微震动，效果受设备及系统设置影响'
  }
]

/** 选择型偏好 */
const PREFERENCE_CHOICES = [
  {
    key: 'fontSize',
    label: '题目文字大小',
    description: '影响题干、选项、答案与解析',
    options: FONT_SIZE_OPTIONS,
    available: true
  }
]

function cloneDefaultPreferences() {
  return Object.assign({}, DEFAULT_PREFERENCES, { moduleOrder: DEFAULT_ORDER.slice(), examCountdowns: [] })
}

function isBoolean(value) {
  return typeof value === 'boolean'
}

function pickOptionValue(options, value, fallback) {
  const matched = (options || []).find((option) => option.value === value)

  return matched ? matched.value : fallback
}

/**
 * 规范化偏好：非法值一律回落到默认值，
 * 保证页面拿到的永远是一份完整可用的配置。
 */
function normalizePreferences(rawPreferences) {
  const raw = rawPreferences && typeof rawPreferences === 'object' ? rawPreferences : {}
  const next = cloneDefaultPreferences()

  Object.keys(DEFAULT_PREFERENCES).forEach((key) => {
    const value = raw[key]

    if (key === 'fontSize') {
      next[key] = pickOptionValue(PREFERENCE_CHOICES.find(item => item.key === key).options, value, DEFAULT_PREFERENCES[key])
      return
    }

    if (key === 'layoutMode') { next[key] = value === 'custom' ? 'custom' : 'flow'; return }

    if (key === 'moduleOrder') {
      next[key] = normalizeOrder(value)
      return
    }
    if (key === 'swipeDraftAction') { next[key] = value === 'confirm' ? 'confirm' : 'save'; return }

    // 文本型偏好（考试名称 / 日期）：只接受字符串，非字符串回落默认值
    if (typeof DEFAULT_PREFERENCES[key] === 'string') {
      next[key] = typeof value === 'string' ? value : DEFAULT_PREFERENCES[key]
      return
    }

    if (isBoolean(DEFAULT_PREFERENCES[key])) {
      next[key] = isBoolean(value) ? value : DEFAULT_PREFERENCES[key]
    }
  })

  next.practiceStemPercent = normalizeStemPercent(raw.practiceStemPercent)
  next.examCountdowns = normalizeExamList(raw.examCountdowns)

  Object.assign(next, normalizePresets(raw.practicePresets, raw.defaultPracticePresetId))
  return next
}

// 旧版缓存与服务端升级规则一致。已有等价预设时复用，避免产生重复配置。
function upgradeDefaultCount(raw) {
  const preferences = normalizePreferences(raw)
  const presets = preferences.practicePresets
  const current = presets.find(p => p.id === preferences.defaultPracticePresetId)
  if (current.count !== 'ALL') {
    const equivalent = presets.find(p => p.count === 'ALL' && p.mode === current.mode &&
      p.feedback === current.feedback && p.order === current.order && p.duration === current.duration)
    if (equivalent) preferences.defaultPracticePresetId = equivalent.id
    else current.count = 'ALL'
  }
  return preferences
}

function normalizePracticeOptions(raw, preferences) {
  const defaults = normalizePreferences(preferences)
  const options = {}
  for (const key of ['autoOpenAnalysis', 'autoNextWhenCorrect', 'swipeEnabled']) {
    // 自动跳题与手势跟随当前设置，继续练习时也应用；仅序列化时保留传入值。
    const value = key !== 'autoOpenAnalysis' && preferences ? defaults[key] : raw && raw[key]
    options[key] = value === true || value === '1' ? true : value === false || value === '0' ? false : defaults[key]
  }
  options.swipeDraftAction = !preferences && raw && ['save', 'confirm'].includes(raw.swipeDraftAction) ? raw.swipeDraftAction : defaults.swipeDraftAction
  return options
}

/** 开关型偏好的更新：只接受布尔值 */
function setPreferenceSwitch(preferences, key, value) {
  const current = normalizePreferences(preferences)

  if (!isBoolean(value)) {
    return current
  }

  if (key === 'swipeDraftAction' && current.swipeEnabled) current[key] = value ? 'confirm' : 'save'
  else if (isBoolean(current[key])) current[key] = value

  return current
}

/** 选择型偏好的更新：只接受选项内已有的值 */
function setPreferenceChoice(preferences, key, value) {
  const current = normalizePreferences(preferences)
  const definition = PREFERENCE_CHOICES.find((item) => item.key === key)

  if (!definition || !definition.available) {
    return current
  }

  current[key] = pickOptionValue(definition.options, value, current[key])

  return current
}

/**
 * 构造设置页需要渲染的分组。
 * 把「有哪些开关 / 有哪些选项」收敛在一处，
 * 新增偏好只需改这个文件，页面模板不用动。
 */
function buildPreferenceView(preferences) {
  const current = normalizePreferences(preferences)

  return {
    switches: PREFERENCE_SWITCHES.map((item) => Object.assign({}, item, {
      disabled: item.key === 'swipeDraftAction' && !current.swipeEnabled,
      value: item.key === 'swipeDraftAction' ? current.swipeDraftAction === 'confirm' : current[item.key]
    })),
    choices: PREFERENCE_CHOICES.map((item) => Object.assign({}, item, {
      value: current[item.key],
      options: item.options.map((option) => Object.assign({}, option, {
        selected: option.value === current[item.key]
      }))
    }))
  }
}

/**
 * 取某个选择型偏好的当前文案。
 * 「我的」页右侧的文字大小摘要用它，避免页面自己写死一套标签，
 * 否则选项一改，摘要还停在旧文案上。
 */
function describeChoiceLabel(preferences, key) {
  const current = normalizePreferences(preferences)
  const definition = PREFERENCE_CHOICES.find((item) => item.key === key)

  if (!definition) {
    return ''
  }

  const matched = (definition.options || []).find((option) => option.value === current[key])

  return matched ? matched.label : ''
}

module.exports = {
  DEFAULT_PREFERENCES,
  FONT_SIZE_OPTIONS,
  PREFERENCE_CHOICES,
  PREFERENCE_STORAGE_KEY,
  PREFERENCE_SWITCHES,
  buildPreferenceView,
  cloneDefaultPreferences,
  describeChoiceLabel,
  normalizePreferences,
  upgradeDefaultCount,
  normalizePracticeOptions,
  setPreferenceChoice,
  setPreferenceSwitch
}
