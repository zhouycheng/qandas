const { formatDateKey, shiftDays } = require('./daily-log.js')

const ranges = [
  { value: '7d', label: '近 7 天', period: 'WEEK' },
  { value: '30d', label: '近 30 天', period: 'MONTH' },
  { value: 'all', label: '累计', period: 'ALL' }
]

// 学习日期与服务端一致，按北京时间划分。累计的图表展示本月及前五个自然月。
function trendWindow(period, now = Date.now()) {
  const clock = new Date(now + 8 * 3600000)
  const today = new Date(clock.getUTCFullYear(), clock.getUTCMonth(), clock.getUTCDate()).getTime()
  const start = period === 'ALL'
    ? new Date(clock.getUTCFullYear(), clock.getUTCMonth() - 5, 1).getTime()
    : shiftDays(today, period === 'MONTH' ? -29 : -6)
  return {
    today, count: Math.round((today - start) / 86400000) + 1,
    startDate: formatDateKey(start), endDateExclusive: formatDateKey(shiftDays(today, 1))
  }
}
module.exports = { ranges, trendWindow }
