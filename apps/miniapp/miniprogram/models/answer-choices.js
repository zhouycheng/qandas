const stateLabels = { idle: '未选', selected: '已选', correct: '正确选项', wrong: '错选', missed: '漏选' }

function choiceOptions(question, selectedKeys, reveal) {
  // 未揭晓时只读用户当前的选择。背题和没有作答记录的详情只标出正确答案。
  const answers = reveal ? question.answerKeys : null
  const checkMissing = question.isMultiple && selectedKeys.length > 0
  return (question.options || []).map(option => {
    const selected = selectedKeys.includes(option.key)
    const isCorrectOption = !!answers && answers.includes(option.key)
    let state = selected ? 'selected' : 'idle'
    if (isCorrectOption) state = checkMissing && !selected ? 'missed' : 'correct'
    else if (answers && selected) state = 'wrong'
    return {
      key: option.key, label: option.label || option.key, text: option.text || '',
      selected, isCorrectOption, isWrongOption: state === 'wrong', state,
      stateLabel: state === 'correct' && selected ? '选对' : stateLabels[state]
    }
  })
}

function choiceBreakdown(options) {
  if (!options.some(option => option.state === 'missed' || option.state === 'wrong')) return []
  return ['correct', 'wrong', 'missed'].flatMap(state => {
    const matches = options.filter(option => option.state === state)
    return matches.length ? [{ state, label: matches[0].stateLabel, keys: matches.map(option => option.label).join('、') }] : []
  })
}

module.exports = { choiceOptions, choiceBreakdown }
