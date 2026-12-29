const { blankAnswerText } = require('../utils/fill-blank.js')
const { formatTimer } = require('./practice-view-data.js')
const { materialKey } = require('../utils/practice-layout.js')
const { choiceOptions, choiceBreakdown } = require('./answer-choices.js')
function projectPractice(session) {
    const data = Object.assign({}, session.state)
    Object.assign(data, readingProgress(session))
    const question = session.getCurrentBaseQuestion()
    if (data.documentCount) {
      data.unreadCount = data.questions.filter((q, index) => q.isDocument && !session.hasInput(q, data.answers[index])).length
    }
    data.primaryActionDisabled = !!(question && question.isMultiple && data.feedback === 'IMMEDIATE' && !data.isViewMode && !data.hasAnswered && !data.selectedKeys.length)
    data.currentSelectedAnswerText = ''
    if (question && data.shouldRevealAnswer && data.hasAnswered) {
      if (question.isFillBlank) data.currentSelectedAnswerText = (data.answers[data.currentIndex].blanks || []).join('；')
      else if (question.isShortAnswer) data.currentSelectedAnswerText = data.answerText
      else data.currentSelectedAnswerText = optionLabels(question, data.selectedKeys)
    }

    /**
     * 结果页要显示「用时」。
     * 注意它和考试模式的 timerText 不是一回事：那个是**剩余**时间，这个是**已消耗**时长。
     * 一旦交卷就把这一刻的读数冻住 —— 否则每秒 setData 都会重算，
     * 结果页上的「用时」会在用户盯着看的时候继续往上走。
     */
    if (data.isCompleted) {
      if (!session.frozenElapsedText) {
        session.frozenElapsedText = formatTimer(session.getElapsedSeconds())
      }

      data.elapsedText = session.frozenElapsedText
    } else {
      session.frozenElapsedText = ''
      data.elapsedText = formatTimer(session.getElapsedSeconds())
    }

    // 页面只接收展示投影，判题字段留在模型中。
    data.questions = session.state.questions.map(q => ({ id: q.id }))
    if (!data.isCompleted) {
      data.resultItems = []
      data.filteredResultItems = []
      data.answers = []
    }
    if (!data.isCompleted) data.overviewItems = data.overviewItems.map(item => Object.assign({}, item, { isCorrect: false }))
    if (!data.shouldRevealAnswer) {
      data.currentCorrectAnswerText = ''
      data.currentExplanation = ''
      data.isCurrentAnswerCorrect = false
    }
    return data
  }
function readingProgress(session) {
    const data = session.state
    const result = {}
    const key = materialKey(data.currentQuestion)
    const group = key ? session.state.questions.filter(q => materialKey(q) === key) : []
    result.readingGroupTotal = group.length
    result.readingGroupNumber = group.findIndex(q => q.id === (data.currentQuestion && data.currentQuestion.id)) + 1
    result.readingGroupUnansweredCount = 0
    result.readingGroupDraftCount = 0
    session.state.questions.forEach((question, index) => {
      if (!key || materialKey(question) !== key) return
      const answer = session.state.answers[index]
      if (!session.hasInput(question, answer)) result.readingGroupUnansweredCount++
      else if (answer.confirmed === false) result.readingGroupDraftCount++
    })

    result.readingGroupAnsweredCount = result.readingGroupTotal - result.readingGroupUnansweredCount - (data.feedback === 'IMMEDIATE' ? result.readingGroupDraftCount : 0)
    const progress = data.isViewMode ? result.readingGroupNumber : result.readingGroupAnsweredCount
    result.readingProgressDegrees = result.readingGroupTotal ? Math.round(progress / result.readingGroupTotal * 360) : 0
    return result
}

function getQuestionView(question, selectedKeys, revealAnswer) {
    if (!question) {
      return null
    }

    const options = choiceOptions(question, selectedKeys, revealAnswer)
    return {
      isDocument: !!question.isDocument, revisionId: question.revisionId || '',
      contentFormat: question.isDocument ? 'DOCUMENT' : question.contentFormat || 'PLAIN_TEXT',
      presentation: question.presentation || 'STANDARD', codeLanguage: question.codeLanguage || 'text',
      id: question.id, stem: question.stem, typeText: question.typeText, isShortAnswer: !!question.isShortAnswer,
      isMultiple: !!question.isMultiple, isFillBlank: !!question.isFillBlank, material: question.material || null,
      imagePaths: question.imagePaths || [], scoringPoints: revealAnswer ? question.scoringPoints || [] : [],
      assetIds: question.assetIds || [], options,
      choiceBreakdown: revealAnswer && question.isMultiple && selectedKeys.length ? choiceBreakdown(options) : []
    }
  }

function overviewGroup(question) {
  if (question.isDocument) return 'Markdown 文档'
  if (question.material) return '阅读题'
  if (question.isShortAnswer) return '简答题'
  if (question.isFillBlank) return '填空题'
  if (question.isMultiple) return '多选题'
  if (question.isJudge || question.type === 'TRUE_FALSE' || question.type === 'judge') return '判断题'
  return '单选题'
}

function getOverviewItems(session, answers, currentIndex) {
    const favorites = new Set(session.state.favoriteQuestionIds)
    const marks = new Set(session.state.markedQuestionIds)
    return session.state.questions.map((question, index) => {
      const hasInput = session.hasInput(question, answers[index])
      return {
        group: overviewGroup(question),
        number: index + 1,
        index,
        answered: hasInput && answers[index].confirmed !== false,
        isDraft: hasInput && answers[index].confirmed === false,
        isDocument: !!question.isDocument,
        isShortAnswer: !!question.isShortAnswer,
        isCorrect: answers[index] ? !!answers[index].isCorrect : false,
        selectedKeys: answers[index] ? answers[index].selectedKeys : [],
        isCurrent: index === currentIndex,
        isFavorite: favorites.has(question.id),
        isMarked: marks.has(question.id)
      }
    })
  }

function getAnswerText(question, keys) {
    if (!question || !keys || !keys.length) {
      return ''
    }

    return keys
      .map((key) => {
        const option = question.options.find((item) => item.key === key)
        return option ? `${option.label || key}. ${option.text}` : key
      })
      .join('  ')
  }

// 答案摘要沿用选项的可见标号，判断题的存储值为 true / false。
function optionLabels(question, keys) {
  return keys.map(key => {
    const option = question.options.find(item => item.key === key)
    return (option && option.label) || key
  }).join('、')
}

function getCorrectAnswerText(question) {
  if (!question) return ''
  if (question.isFillBlank) return blankAnswerText(question)
  if (question.isShortAnswer) return question.referenceAnswer
  return optionLabels(question, question.answerKeys)
}

function getExplanation(question) {
    return question && question.explanation ? question.explanation : '本题暂无解析。'
  }

module.exports = { projectPractice, readingProgress, getQuestionView, getOverviewItems, getAnswerText, getCorrectAnswerText, getExplanation }
