const { INITIAL_PRESET, MODES, feedbackForMode, orderForMode, practiceCount } = require('../utils/practice-presets.js')
const MODE_OPTIONS = MODES
const DEFAULT_SHEET = { count: INITIAL_PRESET.count, mode: 'practice', feedback: 'IMMEDIATE', order: 'order', duration: 0, onlyWrong: false }
function resolveModeValue(value) { return MODE_OPTIONS.some(option => option.value === value) ? value : 'practice' }
function resolveRouteMode(sheet) { return sheet.mode === 'practice' ? sheet.order === 'random' ? 'practice' : 'order' : sheet.mode }

function availableCount(sheet, target, selected, wrongCount) {
  if (sheet.availableCount !== undefined) return sheet.availableCount
  if (sheet.onlyWrong) return wrongCount
  if (!target) return 0
  if (target.banks) return selected.reduce((sum, bank) => sum + bank.activeQuestionCount, 0)
  const chapter = (target.chapters || []).find(item => item.id === sheet.chapterId)
  return chapter ? chapter.questionCount : target.questionCount || 0
}

function startAction(sheet, count, noBanks) {
  const amount = practiceCount(count, sheet.count)
  let reason = ''
  if (noBanks) reason = '请先选择题库'
  else if (sheet.scopeLoading) reason = '正在核对题量…'
  else if (sheet.scopeError) reason = '请重新核对题量'
  else if (!count) reason = sheet.onlyWrong ? '当前范围暂无可练错题' : '当前范围暂无可练题目'
  else if (amount > 1000) reason = '每次最多 1000 题，请缩小范围'
  if (reason) return { sheetStartDisabled: true, sheetStartText: reason, sheetStartSummary: '' }

  // 选取部分题目时，完整阅读题组可能使最终题数略有变化。
  const quantity = (amount < count ? '预计 ' : '') + amount + ' 题'
  const time = sheet.mode !== 'view' && sheet.duration ? ' · ' + sheet.duration + ' 分钟' : ''
  return {
    sheetStartDisabled: false,
    sheetStartText: sheet.mode === 'test' ? '开始模拟考' : sheet.mode === 'view' ? '开始背题' : '开始练习',
    sheetStartSummary: quantity + time
  }
}

function buildPracticeConfig(sheet, target, selected, wrongCount) {
  const count = availableCount(sheet, target, selected, wrongCount)
  const banks = target && target.banks || []
  const total = sheet.onlyWrong ? '错题 ' + count + ' 题' : '共 ' + count + ' 题'
  return {
    configTitle: sheet.mockSelection ? '模拟考配置' : '答题配置',
    sheetRangeText: banks.length ? '已选 ' + selected.length + ' 个题库 · ' + total : '',
    sheetBanks: banks.map(bank => ({ id: bank.id, name: bank.name, count: bank.activeQuestionCount, selected: (sheet.bankIds || []).includes(bank.id) })),
    sheetAllBanksSelected: banks.length > 0 && selected.length === banks.length,
    sheetSomeBanksSelected: selected.length > 0 && selected.length < banks.length,
    ...startAction(sheet, count, banks.length > 0 && !selected.length),
    sheetMode: sheet.mode, sheetFeedback: feedbackForMode(sheet), sheetOrder: orderForMode(sheet),
    sheetScopeLoading: !!sheet.scopeLoading, sheetScopeError: sheet.scopeError || '',
    sheetOnlyWrong: sheet.onlyWrong, sheetWrongCount: sheet.onlyWrong ? count : wrongCount,
    sheetIsCustom: !sheet.presetId, sheetPresets: sheet.presets || [], sheetPresetName: sheet.presetName || '自定义',
    sheetPresetIndex: Math.max(0, (sheet.presets || []).findIndex(p => p.id === sheet.presetId)),
    mockSelection: !!sheet.mockSelection, modeOptions: MODE_OPTIONS,
    mode: resolveRouteMode(sheet), isViewMode: sheet.mode === 'view'
  }
}
module.exports = { MODE_OPTIONS, DEFAULT_SHEET, resolveModeValue, resolveRouteMode, buildPracticeConfig }
