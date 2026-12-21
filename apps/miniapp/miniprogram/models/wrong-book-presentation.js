const { readingPreview } = require('../utils/rich-content.js')

const filters = [
  { key: 'all', text: '全部错题', hint: '上次答错的客观题' },
  { key: 'repeat', text: '反复答错', hint: '累计答错至少两次' },
  { key: 'recent', text: '近 7 天', hint: '最近 7 天内练习过的错题' }
]
const sorts = [
  { key: 'urgent', text: '错次优先', hint: '答错次数多的排在前面' },
  { key: 'recent', text: '最近练习', hint: '按最后一次练习时间排列' }
]

const favoriteFilters = [
  { key: 'all', text: '全部' }, { key: 'pending', text: '待练习' }, { key: 'practiced', text: '已练习' }
]
const favoriteSorts = [
  { key: 'recent', text: '最近收藏', hint: '新收藏的题目排在前面' },
  { key: 'old', text: '最早收藏', hint: '从最早收藏的题目开始看' }
]

function groupSubjects(facets) {
  const subjects = new Map()
  for (const facet of facets) {
    if (!facet.subjectId || !facet.questionBankId) continue
    const subject = subjects.get(facet.subjectId) || {
      id: facet.subjectId, name: facet.subjectName || '未命名科目', banks: [], count: 0, practicedCount: 0
    }
    subject.count += facet.count
    subject.practicedCount += facet.practicedCount || 0
    subject.banks.push({ id: facet.questionBankId, name: facet.questionBankName || '未命名题库', count: facet.count,
      practicedCount: facet.practicedCount, availablePracticedCount: facet.availablePracticedCount,
      availableCount: facet.availableCount, availableRepeatCount: facet.availableRepeatCount, availableRecentCount: facet.availableRecentCount })
    subjects.set(subject.id, subject)
  }
  return Array.from(subjects.values())
}

// 摘要覆盖所有分页。保留下架题库的历史统计，重练只用当前筛选下可练习的题库。
function practiceSubjects(subjects, options, items, complete) {
  function available(bank) {
    if (options.chip === 'repeat') return bank.availableRepeatCount
    if (options.chip === 'recent') return bank.availableRecentCount
    if (bank.availablePracticedCount != null) {
      if (options.chip === 'practiced') return bank.availablePracticedCount
      if (options.chip === 'pending') return bank.availableCount - bank.availablePracticedCount
    }
    return bank.availableCount
  }
  const visible = complete ? new Set(items.filter(item => item.available).map(item => item.bankId)) : null
  return subjects.filter(subject => !options.subjectId || subject.id === options.subjectId).map(subject => {
    const banks = subject.banks.filter(bank => available(bank) !== 0 && (!options.questionBankId || bank.id === options.questionBankId) &&
      (!visible || visible.has(bank.id)))
    const result = { id: subject.id, name: subject.name, bankIds: banks.map(bank => bank.id) }
    if (options.kind === 'FAVORITE') result.availableCount = banks.reduce((n, bank) => n + (available(bank) || 0), 0)
    return result
  }).filter(subject => subject.bankIds.length)
}

function preview(item, selected, options) {
  const stem = item.stem || ''
  const withImage = /!\[[^\]]*\]\(asset:/.test(stem)
  const math = !withImage && stem.length <= 300 && /\$[^$]+\$|\\\(|\\\[/.test(stem)
  return {
    id: item.id, bankId: item.bankId, subjectId: item.subjectId,
    source: options.questionBankId ? '' : [!options.subjectId && item.subjectName, item.bankName].filter(Boolean).join(' / '),
    typeText: item.typeText || '题目', wrongCount: item.wrongCount,
    dateText: item.dateText, date: item.dateText.replace(/^最近练习 /, ''), available: item.available !== false,
    selected: item.available !== false && selected.has(item.id), withImage, math, contentFormat: item.contentFormat,
    stem: math ? stem.replace(/\{\{\d+\}\}/g, '____') :
      readingPreview({ stem, contentFormat: item.contentFormat, isFillBlank: !!item.blankInputs }) || (withImage ? '查看题图' : '查看完整题目')
  }
}

function emptyState(subjective, filtered, summary) {
  if (filtered) return { title: '没有符合条件的题目', note: '试试其他科目或练习范围。', action: '清除筛选', target: 'reset' }
  if (subjective) return { title: '暂无待复习的主观题', note: '交卷后选择「还需复习」，题目就会出现在这里。', action: summary.total ? '查看客观错题' : '去题库练习', target: summary.total ? 'all' : 'catalog' }
  return { title: '暂无待复习的错题', note: '答错自动收录，答对自动移出。', action: summary.subjectiveCount ? '查看主观题' : '去题库练习', target: summary.subjectiveCount ? 'subjective' : 'catalog' }
}

function wrongBookView(state, data, summary, options, selected) {
  const favorite = options.kind === 'FAVORITE'
  const subjective = options.chip === 'subjective'
  const subjects = groupSubjects(subjective ? summary.subjectiveFacets || [] : summary.facets || [])
  const subject = subjects.find(s => s.id === options.subjectId)
  const bank = subject && subject.banks.find(b => b.id === options.questionBankId)
  const items = data.items.map(item => preview(item, selected, options))
  const eligible = practiceSubjects(subjects, options, items, items.length > 0 && !data.hasMore && !data.loadMoreError)
  const chosen = items.filter(item => item.selected)
  const selectionSubject = chosen.length && subjects.find(s => s.id === chosen[0].subjectId)
  const canPractice = eligible.length > 0 && (items.some(item => item.available) || data.hasMore)
  const filtered = !!options.subjectId || (options.chip !== 'all' && !subjective)
  const common = {
    readingSize: state.readingSize || 'normal', items, subjective, subjects, eligible, filtered, canPractice,
    bankFilter: options.questionBankId || '',
    scopeText: bank ? bank.name : subject ? subject.name : options.subjectId ? '已选范围' : '全部科目',
    pickHint: selectionSubject ? selectionSubject.name + '，可跨题库选择' : '点选同一科目的题目',
    picking: state.picking && !!items.length, pickedCount: chosen.length, pickedSubject: chosen[0] && chosen[0].subjectId || ''
  }
  if (favorite) {
    const scope = options.questionBankId ? bank : subject
    const total = scope ? scope.count : options.subjectId ? 0 : summary.total
    const practiced = (scope ? scope.practicedCount : options.subjectId ? 0 : summary.practicedCount) || 0
    const counts = { all: total, practiced, pending: Math.max(0, total - practiced) }
    const chip = favoriteFilters.find(item => item.key === options.chip)
    return {
      ...common, sorts: favoriteSorts, sort: options.sort,
      sortText: favoriteSorts.find(item => item.key === options.sort).text,
      chips: favoriteFilters.map(item => ({ ...item, count: counts[item.key] })),
      scopePath: [subject && subject.name, bank && bank.name, chip.key !== 'all' && chip.text].filter(Boolean).join(' / '),
      items: items.map((item, index) => {
        const practiced = data.items[index].practiced
        const document = item.contentFormat === 'DOCUMENT'
        return { ...item, practiced, actionText: document ? '阅读' : '练这题',
          statusText: document ? (practiced ? '已读' : '未读') : practiced ? '已练习' : '待练习' }
      }),
      empty: filtered ? emptyState(false, true, summary) : {
        title: '还没有收藏', note: '答题时点亮星标，就能在这里找到它。', action: '去题库练习', target: 'catalog'
      },
      footerText: !canPractice ? '暂无可练习的收藏' : state.picking ? '练习所选' :
        eligible.length > 1 ? '选择科目练习' : '开始收藏练习'
    }
  }
  const sort = sorts.find(item => item.key === options.sort) || sorts[0]
  const filter = filters.find(item => item.key === options.chip) || filters[0]
  const judged = (summary.rightCount || 0) + (summary.wrongCount || 0)
  return {
    ...common, filters, sorts, sortText: sort.text, sort: sort.key, filterText: filter.text,
    scopePath: [subject && subject.name, bank && bank.name, !subjective && filter.key !== 'all' && filter.text].filter(Boolean).join(' / '),
    objectiveCount: summary.total || 0, subjectiveCount: summary.subjectiveCount || 0,
    repeatCount: summary.repeatCount || 0, recentCount: summary.recentCount || 0,
    accuracy: judged ? Math.round((summary.rightCount || 0) * 100 / judged) + '%' : '—',
    attempts: judged, correct: summary.rightCount || 0,
    empty: emptyState(subjective, filtered, summary),
    footerText: !canPractice ? '暂无可练习的题目' : state.picking ? '重练所选' :
      eligible.length > 1 ? '选择科目重练' : subjective ? '开始复习' : '开始重练'
  }
}

module.exports = { wrongBookView, filters, sorts, favoriteFilters, favoriteSorts }
