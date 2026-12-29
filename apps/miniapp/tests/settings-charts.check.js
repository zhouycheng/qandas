/**
 * 学习偏好 / 每日日志 / 图表 / 统计页 / 设置页 —— Node 自检脚本。
 * 运行：node apps/miniapp/tests/settings-charts.check.js
 *
 * 覆盖三件容易「看起来对、其实没接上」的事：
 *   1. 偏好开关是否真的改变了答题行为（而不是只存了值）；
 *   2. 每日日志的数据是否能一路走到复盘页的柱状图；
 *   3. 未开放的选项（发音音色）是否真的不改数据。
 */
const path = require('path')

const MINIPROGRAM = path.resolve(__dirname, '../miniprogram')
const base64Utils = require(path.join(MINIPROGRAM, 'utils/base64.js'))
const preferenceUtils = require(path.join(MINIPROGRAM, 'utils/preferences.js'))
const dailyLogUtils = require(path.join(MINIPROGRAM, 'utils/daily-log.js'))
const { trendWindow } = require('../miniprogram/utils/stats-period.js')
const { metrics, performance, trend } = require('../miniprogram/models/stats-presentation.js')
const { SettingsViewModel } = require(path.join(MINIPROGRAM, 'viewmodels/settings-viewmodel.js'))
const { StatsViewModel } = require(path.join(MINIPROGRAM, 'viewmodels/stats-viewmodel.js'))

const results = []

function assert(name, condition, detail) {
  results.push({
    name,
    passed: !!condition,
    detail: condition ? '' : detail || ''
  })
}

function createMemoryStorage(initial) {
  const map = Object.assign({}, initial || {})

  return {
    get(key) {
      return map[key] === undefined ? null : map[key]
    },

    set(key, value) {
      map[key] = value
    },

    remove(key) {
      delete map[key]
    },

    keys() {
      return Object.keys(map)
    },

    raw: map
  }
}

/** 固定本地时间，避免测试受运行机器时区与当前时钟影响 */
function localTime(year, month, day, hour) {
  return new Date(year, month - 1, day, hour || 10, 0, 0, 0).getTime()
}

const DAY_MS = 24 * 60 * 60 * 1000
const TODAY = localTime(2026, 9, 19, 16)

// ---------- 一、base64 ----------
function checkBase64() {
  const samples = [
    '<svg></svg>',
    '完成度 62',
    'a',
    'ab',
    'abc',
    '语音·测试✓',
    '🎯 目标'
  ]

  samples.forEach((sample) => {
    const mine = base64Utils.encodeBase64Utf8(sample)
    const node = Buffer.from(sample, 'utf8').toString('base64')

    assert(`base64 - 与 Node Buffer 一致（${sample}）`, mine === node, `${mine} / ${node}`)
  })

  assert('base64 - 空串输出空串', base64Utils.encodeBase64Utf8('') === '')
  assert('base64 - 不含换行', base64Utils.encodeBase64Utf8('完成度'.repeat(50)).indexOf('\n') === -1)
}

// ---------- 二、偏好规范化 ----------
function checkPreferences() {
  const defaults = preferenceUtils.normalizePreferences(null)
  assert('偏好 - 已移除错题收录开关', !preferenceUtils.PREFERENCE_SWITCHES.some(item => item.key === 'autoAddWrongBook') && preferenceUtils.normalizePreferences({ autoAddWrongBook: false }).autoAddWrongBook === undefined)
  assert('偏好 - 外框开关使用指定文案', preferenceUtils.PREFERENCE_SWITCHES.some(item => item.key === 'optionOutline' && item.label === '答题卡选项显示外框' && item.description === '更清楚的看清楚选项范围'))

  // vibrateOnAnswer 默认必须是 false：vibrateShort 会让整台设备震一下，
  // 答题时被感知成「整个页面在颤抖」，用户无法与「点击动效」区分开。
  assert('偏好 - 空值给全套默认', defaults.autoOpenAnalysis === true &&
    defaults.optionOutline === false &&
    defaults.autoNextWhenCorrect === false &&
    defaults.vibrateOnAnswer === false &&
    defaults.fontSize === 'normal' &&
    defaults.moduleOrder.length === 4,
    JSON.stringify(defaults))

  const dirty = preferenceUtils.normalizePreferences({
    fontSize: 'huge',
    voice: 'unknown',
    autoOpenAnalysis: 'yes',
    autoNextWhenCorrect: true
  })

  assert('偏好 - 非法枚举回落默认', dirty.fontSize === 'normal' && !('voice' in dirty))
  assert('偏好 - 非布尔值回落默认', dirty.autoOpenAnalysis === true)
  assert('偏好 - 合法布尔被采纳', dirty.autoNextWhenCorrect === true)

  const usingSwitch = preferenceUtils.setPreferenceSwitch(defaults, 'autoNextWhenCorrect', true)

  assert('偏好 - 开关可改', usingSwitch.autoNextWhenCorrect === true)
  assert('偏好 - 开关拒绝非布尔值',
    preferenceUtils.setPreferenceSwitch(defaults, 'autoNextWhenCorrect', 1).autoNextWhenCorrect === false)

  const choice = preferenceUtils.setPreferenceChoice(defaults, 'fontSize', 'large')

  assert('偏好 - 字号可改', choice.fontSize === 'large')
  assert('偏好 - 字号拒绝非法值',
    preferenceUtils.setPreferenceChoice(defaults, 'fontSize', 'xxl').fontSize === 'normal')

  const view = preferenceUtils.buildPreferenceView({ fontSize: 'large' })
  const fontChoice = view.choices.find((item) => item.key === 'fontSize')

  assert('偏好 - 设置视图包含五个开关', view.switches.length === 5, `实际 ${view.switches.length}`)
  assert('偏好 - 设置视图提供字号选择',
    view.choices.length === 1 && fontChoice, `实际 ${view.choices.length}`)
  assert('偏好 - 答题操作与通用设置分组', view.switches.filter(item => item.heading).map(item => item.heading).join(',') === '即时答题设置,通用设置')
  assert('偏好 - 详解直接显示，设置中移除自动展开', !view.switches.some(item => item.key === 'autoOpenAnalysis'))
  assert('偏好 - 出题顺序由本次配置提供', !view.switches.some(item => item.key === 'practiceOrder'))
  assert('偏好 - 字号选中态唯一',
    fontChoice.options.filter((option) => option.selected).length === 1)
  assert('偏好 - 音色配置已移除', !view.choices.some(item => item.key === 'voice'))
}

// ---------- 三、每日日志 ----------
function checkDailyLog() {
  assert('日志 - 空值归一化', Object.keys(dailyLogUtils.normalizeDailyLog(null)).length === 0)

  assert('日志 - 丢弃非法键',
    dailyLogUtils.normalizeDailyLog({ 'not-a-date': { answered: 1 } })['not-a-date'] === undefined)

  let log = null

  log = dailyLogUtils.addDailyResult(log, { answered: 20, objectiveAnswered: 20, correct: 16, seconds: 600 }, TODAY)
  log = dailyLogUtils.addDailyResult(log, { answered: 10, objectiveAnswered: 10, correct: 5, seconds: 300 }, TODAY)
  log = dailyLogUtils.addDailyResult(log, { answered: 8, objectiveAnswered: 8, correct: 8, seconds: 200 }, TODAY - 3 * DAY_MS)
  log = dailyLogUtils.addDailyResult(log, { answered: 12, objectiveAnswered: 12, correct: 6, seconds: 400 }, TODAY - DAY_MS)

  const todayKey = dailyLogUtils.formatDateKey(TODAY)

  assert('日志 - 同一天累加而不是覆盖',
    log[todayKey].answered === 30 && log[todayKey].correct === 21 && log[todayKey].seconds === 900,
    JSON.stringify(log[todayKey]))

  assert('日志 - 答对数不超过答题数',
    dailyLogUtils.addDailyResult(null, { answered: 3, correct: 9 }, TODAY)[todayKey].correct === 3)

  assert('日志 - 全零结果不写库',
    Object.keys(dailyLogUtils.addDailyResult(null, { answered: 0, correct: 0, seconds: 0 }, TODAY)).length === 0)

  const recent = dailyLogUtils.getRecentDays(log, 7, TODAY)

  assert('日志 - 近 7 天刚好 7 个点', recent.length === 7, `实际 ${recent.length}`)
  assert('日志 - 序列按时间正序且末位是今天',
    recent[6].key === todayKey && recent[6].isToday === true, JSON.stringify(recent[6]))
  assert('日志 - 空缺日期补 0 而不是缺项',
    recent[0].answered === 0 && recent[0].key === dailyLogUtils.formatDateKey(TODAY - 6 * DAY_MS))

  assert('日志 - 连续天数（今天+昨天）', dailyLogUtils.calcStreak(log, TODAY) === 2,
    `实际 ${dailyLogUtils.calcStreak(log, TODAY)}`)
  assert('日志 - 今天还没练时从昨天回溯',
    dailyLogUtils.calcStreak(log, TODAY + DAY_MS) === 2,
    `实际 ${dailyLogUtils.calcStreak(log, TODAY + DAY_MS)}`)
  assert('日志 - 活跃天数', dailyLogUtils.countActiveDays(log, 7, TODAY) === 3,
    `实际 ${dailyLogUtils.countActiveDays(log, 7, TODAY)}`)

  const summary = dailyLogUtils.summarizeRecentDays(log, 7, TODAY)

  assert('日志 - 汇总题量', summary.answered === 50, `实际 ${summary.answered}`)
  assert('日志 - 汇总正确率', summary.accuracyText === '70%', summary.accuracyText)
  assert('日志 - 汇总峰值日', summary.peakAnswered === 30, `实际 ${summary.peakAnswered}`)

  // 保留期裁剪：只留最近 3 天
  const pruned = dailyLogUtils.pruneDailyLog(log, TODAY, 3)

  assert('日志 - 裁剪丢弃过期记录',
    Object.keys(pruned).length === 2 && pruned[dailyLogUtils.formatDateKey(TODAY - 3 * DAY_MS)] === undefined,
    Object.keys(pruned).join(','))
}

// ---------- 四、复盘柱状图与统计口径 ----------
function checkCharts() {
  const now = Date.parse('2026-12-31T16:00:00Z')
  const week = trendWindow('WEEK', now), month = trendWindow('MONTH', now), all = trendWindow('ALL', now)
  assert('复盘 - 北京时间跨年含今天', week.startDate === '2026-12-26' && week.endDateExclusive === '2027-01-02' && week.count === 7)
  assert('复盘 - 北京时间零点前一天', trendWindow('WEEK', now - 1).endDateExclusive === '2027-01-01')
  assert('复盘 - 近 30 天为滚动范围', month.count === 30 && month.startDate === '2026-12-03')
  assert('复盘 - 累计趋势含本月和之前五个自然月', all.startDate === '2026-08-01' && all.endDateExclusive === '2027-01-02')
  const log = {
    '2026-07-31': { answered: 100 }, '2026-08-01': { answered: 1 },
    '2026-12-03': { answered: 2 }, '2026-12-26': { answered: 3, seconds: 45 },
    '2026-12-30': { seconds: 5 }, '2026-12-31': { answered: 4, seconds: 3600 },
    '2027-01-01': { answered: 4, seconds: 90 }, '2027-01-02': { answered: 99 }
  }
  const daily = trend(log, 'WEEK', 'answered', now)
  assert('复盘 - 每日一柱，空缺日保持为零', daily.bars.length === 7 && daily.bars[0].date === '12/26' && daily.bars[1].height === 0)
  assert('复盘 - 含仅记录时长的学习日', daily.activeDays === 4)
  assert('复盘 - 默认聚焦最近峰值', daily.focus === 6 && daily.bars[6].date === '今天' && daily.bars[6].amount === '4')
  assert('复盘 - 刻度和柱高匹配', daily.ticks.at(-1) === 0 && daily.bars[0].height === 300 / daily.ticks[0])
  const dense = trend(log, 'MONTH', 'answered', now)
  const labels = dense.bars.filter(bar => bar.showDate)
  assert('复盘 - 30 天保留各日柱和首尾日期', dense.bars.length === 30 && labels.length === 5 && labels[0].date === '12/3' && labels.at(-1).date === '今天')
  const cumulative = trend(log, 'ALL', 'answered', now)
  assert('复盘 - 跨年按月汇总', cumulative.bars.map(b => b.date).join() === '8月,9月,10月,11月,12月,1月' &&
    cumulative.bars.map(b => b.amount).join() === '1,0,0,0,9,4')
  const duration = trend(log, 'ALL', 'duration', now)
  assert('复盘 - 时长保留非零小数', duration.unit === '小时' && duration.bars.at(-1).amount === '<0.1')
  assert('复盘 - 分钟刻度', trend({ '2027-01-01': { seconds: 90 } }, 'WEEK', 'duration', now).bars.at(-1).amount === '1.5')
  const seconds = trend({ '2027-01-01': { seconds: 1 } }, 'WEEK', 'duration', now)
  assert('复盘 - 仅一秒也能显示', seconds.unit === '秒' && seconds.ticks.join() === '1,0' && seconds.bars.at(-1).height === 100)
  assert('复盘 - 没有答题记录时不绘制虚构柱子', trend({}, 'WEEK', 'answered', now).bars.length === 0)
  const stats = { answerAttemptCount: 11, distinctQuestionCount: 8, objectiveAnsweredCount: 8, objectiveCorrectCount: 6, selfRatedCorrectCount: 3, durationSeconds: 36000, practiceCount: 2 }
  const summary = performance(stats)
  assert('复盘 - 客观正确率排除主观题', summary.accuracy === '75%' && summary.correct === 6 && summary.wrong === 2 && summary.mastered === 3)
  assert('复盘 - 无客观题与全错分别展示', performance({}).accuracy === '—' && performance({ objectiveAnsweredCount: 2 }).accuracy === '0%')
  assert('复盘 - 答题次数和不同题数分开统计', metrics(stats)[0].value === 11 && summary.distinct === 8 && metrics(stats)[2].value === 2)
  assert('复盘 - 时长单位自适应', metrics(stats)[1].unit === '小时' && metrics({ durationSeconds: 40 })[1].unit === '秒')
  const initial = StatsViewModel.getInitialData()
  const markup = require('node:fs').readFileSync(path.join(MINIPROGRAM, 'page/stats/index.wxml'), 'utf8')
  assert('复盘 - 移除热力图及错题、收藏入口', !initial.activity && !initial.entries && !/热力图|学习活动|错题本|收藏本|wrong-book/.test(markup))
}

// ---------- 五、设置页 ViewModel ----------
function checkSettingsViewModel() {
  const storage = createMemoryStorage()
  const vm = new SettingsViewModel({ storage })
  const initial = vm.load()

  assert('设置 - 初始开关非空', initial.data.switches.length === 5)
  assert('设置 - 目录统计由其他页面负责', initial.data.catalog === undefined)
  // 改版后账户分组迁到「我的 → 账号管理」（设计稿 781:2123），设置页不该再有第二份账号状态
  assert('设置 - 账户分组已迁出',
    initial.data.accountActions === undefined && initial.data.auth === undefined,
    JSON.stringify(Object.keys(initial.data)))

  assert('设置 - 布局由独立页面编辑', !initial.data.choices.some(item => item.key === 'answerLayout'))

  vm.toggleSwitch('optionOutline', true)

  const stored = storage.get(preferenceUtils.PREFERENCE_STORAGE_KEY)

  assert('设置 - 开关切换落盘', stored.optionOutline === true, JSON.stringify(stored))

  const afterToggle = vm.toggleSwitch('optionOutline', true)

  assert('设置 - 切换后回传最新视图',
    afterToggle.data.switches.find((item) => item.key === 'optionOutline').value === true)

  assert('设置 - 非法 key 返回空', vm.toggleSwitch('', true) === null)

  const explanation = vm.toggleSwitch('autoOpenAnalysis', false)
  assert('设置 - 旧字段兼容读取，视图不再提供开关',
    !explanation.data.switches.some(item => item.key === 'autoOpenAnalysis') &&
    storage.get(preferenceUtils.PREFERENCE_STORAGE_KEY).autoOpenAnalysis === false)

  const fontSize = vm.selectChoice('fontSize', 'large')

  assert('设置 - 字号选择落盘',
    fontSize.data.choices.find((item) => item.key === 'fontSize').value === 'large')

  const reset = vm.resetPreferences()

  assert('设置 - 恢复默认把字号还原',
    reset.data.choices.find((item) => item.key === 'fontSize').value === 'normal')
  assert('设置 - 恢复默认带提示', reset.command.type === 'toast')


}

// ---------- 输出 ----------
checkBase64()
checkPreferences()
checkDailyLog()
checkCharts()
checkSettingsViewModel()


const failed = results.filter((item) => !item.passed)

results.forEach((item) => {
  if (!item.passed) {
    console.log(`FAIL  ${item.name}${item.detail ? `  → ${item.detail}` : ''}`)
  }
})

console.log('')

if (failed.length) {
  console.log(`总计 ${results.length} 项，通过 ${results.length - failed.length} 项，失败 ${failed.length} 项`)
  process.exitCode = 1
} else {
  console.log(`总计 ${results.length} 项，通过 ${results.length} 项，失败 0 项`)
}
