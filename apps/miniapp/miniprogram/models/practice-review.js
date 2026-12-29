// 筛选只改变回顾位置。题号和标记始终指向交卷时的原题。
function reviewNumbers(items, markedIds) {
  const marked = new Set(markedIds)
  return items.map(item => ({
    number: item.number,
    marked: marked.has(item.id),
    status: !item.answered ? 'pending' : item.isDocument || item.isShortAnswer ? 'done' : item.isCorrect ? 'correct' : 'wrong'
  }))
}

function reviewSummary(data) {
  const { correct, wrong, unanswered, all } = data.resultFilterCounts
  const done = all - correct - wrong - unanswered
  const documents = data.documentCount === all
  const pendingLabel = documents ? '未读' : data.documentCount ? '未完成' : '未答'
  const segments = []
  if (data.objectiveCount) {
    segments.push({ status: 'correct', label: '答对', count: correct }, { status: 'wrong', label: '答错', count: wrong })
  }
  if (all > data.objectiveCount) {
    segments.push({ status: 'done', label: documents ? '已读' : !data.objectiveCount ? '已完成' : '不计分', count: done })
  }
  segments.push({ status: 'pending', label: pendingLabel, count: unanswered })
  const [minutes, seconds] = data.elapsedText.split(':').map(Number)
  const rate = data.objectiveCount ? data.objectiveAccuracyText.replace(/%$/, '') : String(Math.round((all - unanswered) / all * 100))
  return {
    rate, segments, pendingLabel,
    elapsed: minutes >= 60 ? data.elapsedText : (minutes ? minutes + '分' : '') + (seconds || !minutes ? seconds + '秒' : '')
  }
}

// 完整选项只随当前题下发。答案摘要仅引用选项标号，避免长多选题将相同正文发送三遍。
function reviewPage(items, index) {
  const current = Math.max(0, Math.min(index, items.length - 1))
  const rows = []
  if (items.length) {
    const { searchText, assetIds, ...row } = items[current]
    if (row.options && row.options.length) {
      const labels = key => row.options.filter(option => option[key]).map(option => option.label || option.key).join('、')
      row.selectedText = labels('isSelected') || '未作答'
      row.correctText = labels('isCorrectOption') || '—'
    }
    rows.push(row)
  }
  return {
    filteredResultItems: rows, reviewPageIndex: current, reviewPageCount: items.length,
    reviewNumberAnchor: items.length ? 'review-number-' + Math.max(0, current - 2) : ''
  }
}

module.exports = { reviewNumbers, reviewSummary, reviewPage }
