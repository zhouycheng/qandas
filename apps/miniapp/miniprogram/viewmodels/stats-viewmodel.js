const practiceRepository = require('../repositories/practice-repository.js')
const { ranges } = require('../utils/stats-period.js')
const { metrics, performance, trend } = require('../models/stats-presentation.js')

class StatsViewModel {
  constructor({ storage, repository = practiceRepository } = {}) {
    this.repository = repository
    this.storage = storage
    this.request = 0
    this.reset()
  }

  reset() {
    this.range = ranges[0]
    this.mode = 'answered'
    this.error = ''
    this.request++
  }

  static getInitialData() {
    return {
      requiresLogin: true, statsLoading: false, statsError: '', hasStats: false,
      range: ranges[0].value, rangeOptions: ranges, mode: 'answered',
      metrics: metrics({}), performance: performance({}), trend: { bars: [] }
    }
  }

  syncOwner() {
    const auth = this.repository.getAuth(this.storage)
    const owner = auth.loggedIn ? auth.userId : null
    if (this.owner !== owner) {
      this.reset()
      this.owner = owner
    }
    return auth
  }

  projectRemote() {
    if (!this.syncOwner().loggedIn) return StatsViewModel.getInitialData()

    const { value, period } = this.range
    const stats = this.repository.getRemoteStatistics(this.storage, period)
    const log = this.repository.getDailyLog(this.storage, period)
    const hasStats = !!stats && !!log
    return {
      requiresLogin: false, statsLoading: !hasStats && !this.error, statsError: this.error,
      hasStats, range: value, mode: this.mode, rangeOptions: ranges,
      metrics: metrics(stats || {}), performance: performance(stats || {}),
      trend: hasStats ? trend(log, period, this.mode) : { bars: [] }
    }
  }

  load() { return { data: this.projectRemote() } }

  async refreshRemote(options) {
    const auth = this.syncOwner()
    if (!auth.loggedIn) return this.load()
    const range = this.range
    const request = ++this.request
    this.error = ''
    let message = ''
    try {
      await this.repository.refreshRemote(this.storage, 'stats', { ...options, period: range.period })
    } catch (error) {
      message = error.message || '统计加载失败'
    }
    if (request !== this.request || range !== this.range) return null
    const current = this.syncOwner()
    if (!current.loggedIn || current.userId !== auth.userId || current.token !== auth.token) return this.load()
    this.error = message
    return this.load()
  }

  setRange(value) {
    const range = ranges.find(item => item.value === value)
    if (!this.syncOwner().loggedIn || !range || range === this.range) return null
    this.range = range
    this.error = ''
    return this.load()
  }

  setMode(value) {
    if (!this.syncOwner().loggedIn || !['answered', 'duration'].includes(value) || this.mode === value) return null
    this.mode = value
    return { data: { mode: value, trend: trend(this.repository.getDailyLog(this.storage, this.range.period), this.range.period, value) } }
  }
}
module.exports = { StatsViewModel }
