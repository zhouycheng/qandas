const { readingPreview } = require('../utils/rich-content.js')
const { practiceCount } = require('../utils/practice-presets.js')

const typeNames = { SINGLE_CHOICE: '单选题', MULTIPLE_CHOICE: '多选题', TRUE_FALSE: '判断题', FILL_BLANK: '填空题', SHORT_ANSWER: '简答题', MARKDOWN: '文档' }

// 目录统计和启动范围都以全部分页的摘要为准，下架题仍留在科目中。
function bookSubjects(facets, favorite, configured) {
  const grouped = new Map()
  for (const facet of facets) {
    if (!facet.subjectId || !facet.questionBankId || !facet.count) continue
    const subject = grouped.get(facet.subjectId) || {
      id: facet.subjectId, name: facet.subjectName || '未命名科目', bankIds: [], count: 0, progress: 0, availableCount: 0
    }
    subject.count += facet.count
    subject.progress += (favorite ? facet.practicedCount : facet.lastCorrectCount) || 0
    const available = facet.availableCount == null ? facet.count : facet.availableCount
    if (available > 0) {
      subject.bankIds.push(facet.questionBankId)
      subject.availableCount += available
    }
    grouped.set(subject.id, subject)
  }
  return Array.from(grouped.values(), subject => {
    const count = Math.min(1000, practiceCount(subject.availableCount, configured))
    const action = favorite ? '开始练习' : '开始重练'
    return {
      ...subject,
      practiceCount: count,
      percent: Math.min(100, Math.round(100 * subject.progress / subject.count)),
      progressText: (favorite ? '已练习 ' : '上次答对 ') + subject.progress + ' 题',
      footerText: count ? action + '（' + count + ' 题）' : '暂无可练习的题目'
    }
  })
}

function preview(item, favorite) {
  const stem = item.stem || ''
  const withImage = /!\[[^\]]*\]\(asset:/.test(stem)
  const math = !withImage && stem.length <= 300 && /\$[^$]+\$|\\\(|\\\[/.test(stem)
  const document = item.type === 'MARKDOWN'
  const date = new Date(favorite ? item.createdAt : item.lastPracticedAt || item.createdAt)
  const day = date.getTime() ? (date.getMonth() + 1) + '月' + date.getDate() + '日' : ''
  const correct = item.lastOutcome === 'CORRECT'
  const status = document ? (item.practiced ? '已读' : '未读') : item.practiced ? '已练习' : '待练习'
  return {
    id: item.questionId, bankId: item.questionBankId, subjectId: item.subjectId,
    source: item.questionBankName || '', typeText: typeNames[item.type] || '题目',
    wrongCount: item.wrongCount || 0, correct, practiced: !!item.practiced,
    statusText: favorite ? status : correct ? '上次答对' : '错 ' + item.wrongCount + ' 次',
    actionText: favorite ? document ? '阅读' : '练这题' : '重练',
    date: day, dateText: day && (favorite ? '收藏于 ' : item.lastPracticedAt ? '最近练习 ' : '收录于 ') + day,
    available: item.available !== false, withImage, math, contentFormat: item.contentFormat || 'PLAIN_TEXT',
    stem: math ? stem.replace(/\{\{\d+\}\}/g, '____') :
      readingPreview({ stem, contentFormat: item.contentFormat, isFillBlank: item.type === 'FILL_BLANK' }) || (withImage ? '查看题图' : '查看完整题目')
  }
}

function wrongBookView(state, rows, summary) {
  const favorite = state.type === 'favorite'
  const subjects = bookSubjects(summary.facets || [], favorite, state.practiceCount)
  const directory = !state.subjectId && subjects.length > 1
  const subject = state.subjectId ? subjects.find(s => s.id === state.subjectId) : subjects[0]
  const items = directory || !subject ? [] : rows.filter(item => item.subjectId === subject.id &&
    (favorite || (item.type !== 'SHORT_ANSWER' && item.type !== 'MARKDOWN' && item.lastOutcome !== 'SELF_RATED')))
    .map(item => preview(item, favorite))
  return {
    type: state.type, title: favorite ? '收藏本' : '错题本', readingSize: state.readingSize || 'normal',
    subjects, directory, subject: directory ? null : subject || null, items, totalCount: summary.total || 0,
    empty: state.subjectId ? {
      title: favorite ? '这门课暂无收藏' : '这门课暂无错题', action: '返回科目', back: true
    } : {
      title: favorite ? '还没有收藏' : '暂无错题',
      note: favorite ? '答题时点亮星标，就能在这里找到想再看的题目。' : '答错的客观题会保存在这里，方便按科目重练。',
      action: '去题库练习'
    }
  }
}

module.exports = { wrongBookView }
