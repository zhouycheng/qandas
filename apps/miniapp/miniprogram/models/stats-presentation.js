const { getRecentDays } = require('../utils/daily-log.js')
const { trendWindow } = require('../utils/stats-period.js')

function count(value) { return Math.max(0, Math.floor(Number(value) || 0)) }

function metrics(stats) {
  const seconds = count(stats.durationSeconds)
  const duration = seconds >= 36000 ? [Number((seconds / 3600).toFixed(1)), '小时']
    : seconds > 0 && seconds < 60 ? [seconds, '秒'] : [Math.floor(seconds / 60), '分钟']
  return [
    { label: '答题次数', value: count(stats.answerAttemptCount), unit: '次' },
    { label: '学习时长', value: duration[0], unit: duration[1] },
    { label: '完成练习', value: count(stats.practiceCount), unit: '次' }
  ]
}

function performance(stats) {
  const answered = count(stats.objectiveAnsweredCount)
  const correct = Math.min(count(stats.objectiveCorrectCount), answered)
  return {
    answered, correct, wrong: answered - correct,
    accuracy: answered ? Math.round(100 * correct / answered) + '%' : '—',
    mastered: count(stats.selfRatedCorrectCount), review: count(stats.selfRatedWrongCount),
    distinct: count(stats.distinctQuestionCount)
  }
}

function series(log, period, now) {
  const { count, today } = trendWindow(period, now)
  const days = getRecentDays(log, count, today)
  const activeDays = days.filter(day => day.answered || day.seconds).length
  if (period !== 'ALL') return { activeDays, points: days.map(day => ({
    label: day.isToday ? '今天' : day.monthDayText, answered: day.answered, seconds: day.seconds
  })) }
  const months = []
  for (const day of days) {
    const label = Number(day.key.slice(5, 7)) + '月'
    if (!months.length || months[months.length - 1].label !== label) months.push({ label, answered: 0, seconds: 0 })
    const month = months[months.length - 1]
    month.answered += day.answered
    month.seconds += day.seconds
  }
  return { activeDays, points: months }
}

// 用整数刻度，并给小样本留下足够的柱高。
function scale(peak) {
  const step = Math.max(1, peak / 3)
  const factor = 10 ** Math.floor(Math.log10(step))
  const interval = Math.ceil([1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(n => n * factor >= step) * factor)
  const lines = Math.ceil(peak / interval)
  return Array.from({ length: lines + 1 }, (_, i) => (lines - i) * interval)
}

function trend(log, period, mode, now) {
  const { activeDays, points } = series(log, period, now)
  const isTime = mode === 'duration'
  const values = points.map(p => isTime ? p.seconds : p.answered)
  const peak = Math.max(...values)
  const empty = (period === 'ALL' ? '近 6 个月' : '这段时间') + (isTime ? '还没有学习时长记录' : '还没有答题记录')
  if (!peak) return { activeDays, empty, bars: [] }

  const divisor = !isTime || peak < 60 ? 1 : peak >= 3600 ? 3600 : 60
  const unit = !isTime ? '次' : divisor === 3600 ? '小时' : divisor === 60 ? '分钟' : '秒'
  const ticks = scale(peak / divisor)
  const bars = points.map(({ label }, i) => {
    const value = values[i] / divisor
    const amount = value > 0 && value < 0.1 ? '<0.1' : String(Number(value.toFixed(1)))
    return {
      date: label, amount, height: value / ticks[0] * 100,
      showDate: period !== 'MONTH' || [0, 7, 14, 21, 29].includes(i)
    }
  })
  return { activeDays, unit, ticks, bars, focus: values.lastIndexOf(peak) }
}

module.exports = { metrics, performance, trend }
