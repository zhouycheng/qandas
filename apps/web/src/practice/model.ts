import { inlineImageIds } from '@qanda/content-format'
import { gradeBlanks, orderedItems, summary } from 'virtual:practice-core'
import type { Answer, Assessment, Feedback, Grading, Item, Mode, Outcome, PracticeOptions, PracticeRecord, SessionState, Summary } from './types'

export interface Writer {
  deviceId: string | null
  writerToken: string | null
  version: number
  epoch: number
  acknowledgedSequence: number
}
export interface Snapshot {
  id: string
  questionBankId: string
  title?: string
  status?: PracticeRecord['status']
  version?: number
  writer?: Writer
  currentIndex?: number
  durationSeconds?: number
  favoriteQuestionIds?: string[]
  createdAt: string
  configuration: Pick<PracticeOptions, 'questionBankIds' | 'chapterIds' | 'questionIds' | 'selectionKind' | 'collectionChip'> & {
    mode: Mode; order: 'SEQUENTIAL' | 'RANDOM'; count: number; timeLimitSeconds: number | null
  }
  feedback: Feedback
  items: Item[]
  offlineGrading?: Array<Grading & { itemId: string; questionId?: string; revisionId?: string; materialRevisionId?: string | null }>
}
export interface Result extends Summary {
  items: Item[]
  submittedAt: string
  version: number
  durationSeconds: number
}

export function hasAnswer(value: Answer | null) {
  return !!(value && (value.optionKeys?.length || value.value != null || value.text?.trim() || value.blanks?.some(s => s.trim())))
}

export function isComplete(item: Item) {
  return item.question.type === 'MARKDOWN' ? item.outcome === 'READ' : hasAnswer(item.answer)
}

export function normalizeAnswer(item: Item, value: Answer | null): Answer | null {
  if (!value) return null
  const q = item.question
  switch (q.type) {
    case 'MARKDOWN': return null
    case 'FILL_BLANK':
      return { blanks: Array.from({length: q.blankCount}, (_, i) => (value.blanks?.[i] ?? '').replaceAll('\0', '').slice(0, 500)) }
    case 'SHORT_ANSWER':
      return { text: (value.text ?? '').replaceAll('\0', '').slice(0, 10000) }
    case 'TRUE_FALSE':
      return typeof value.value === 'boolean' ? { value: value.value } : null
    default: {
      const keys = q.options.map(o => o.key).filter(k => value.optionKeys?.includes(k))
      return keys.length ? { optionKeys: q.type === 'SINGLE_CHOICE' ? keys.slice(0, 1) : keys } : null
    }
  }
}

function grade(item: Item, rule: Grading): Outcome {
  const a = item.answer
  if (!a || !hasAnswer(a)) return 'UNANSWERED'
  let correct: boolean
  switch (item.question.type) {
    case 'SHORT_ANSWER': return 'SELF_RATED'
    case 'FILL_BLANK': correct = gradeBlanks(rule, a.blanks ?? []); break
    case 'TRUE_FALSE': correct = rule.correctValue === a.value; break
    default:
      correct = !!rule.correctAnswer && rule.correctAnswer.length === a.optionKeys?.length &&
        rule.correctAnswer.every(k => a.optionKeys?.includes(k))
  }
  return correct ? 'CORRECT' : 'WRONG'
}

export function reveal(item: Item, grading: Grading, submitted = false): Item {
  if (item.question.type === 'MARKDOWN') {
    const read = item.outcome === 'READ'
    return { ...item, revealed: true, answer: null, confirmed: read, selfAssessment: null,
      outcome: read ? 'READ' : submitted ? 'UNANSWERED' : null }
  }
  const { correctAnswer, correctValue, referenceAnswer, explanation, blanks, blankMatch, scoringPoints } = grading
  // 题干只带可公开的图片。答案独有的插图在揭晓后才进入视图。
  const hidden = inlineImageIds([referenceAnswer ?? '', explanation ?? '', ...(scoringPoints ?? [])], item.question.contentFormat)
  const assetIds = Array.from(new Set([...(item.question.assetIds ?? []), ...hidden]))
  const question = { ...item.question, assetIds, correctAnswer, correctValue, referenceAnswer, explanation, blanks, blankMatch, scoringPoints }
  const confirmed = hasAnswer(item.answer)
  const outcome = confirmed || submitted ? grade(item, grading) : null
  return { ...item, question, confirmed, outcome, answer: confirmed ? item.answer : null, revealed: true }
}

export function getRules(snapshot: Snapshot) {
  const rules = new Map(snapshot.offlineGrading?.map(o => [o.itemId, o]))
  if (!snapshot.items.length || snapshot.items.some(({itemId, question: q}) => {
    const g = rules.get(itemId)
    return !g || (g.questionId && g.questionId !== q.id) || (g.revisionId && g.revisionId !== q.revisionId) ||
      (g.materialRevisionId ?? null) !== (q.material?.revisionId ?? null)
  })) throw new Error('题目下载不完整，请重新打开本次练习')
  return rules
}

function validIndex(index: number, items: Item[]) {
  return Number.isInteger(index) && index >= 0 && index < items.length
}

export function initialState(snapshot: Snapshot, guest: boolean, options?: PracticeOptions): SessionState {
  const c = snapshot.configuration
  const mode = c.mode || (c.order === 'RANDOM' ? 'practice' : 'order')
  const items = orderedItems(snapshot.items).map(item => ({ ...item,
    revealed: item.question.type === 'MARKDOWN' || mode === 'view' || snapshot.status === 'SUBMITTED' ||
      (item.confirmed && snapshot.feedback === 'IMMEDIATE' && item.question.type !== 'SHORT_ANSWER')
  }))
  const index = snapshot.currentIndex ?? 0
  const title = options?.title || snapshot.title || items[0]?.question.questionBankName || '题库练习'
  return {
    id: snapshot.id, questionBankId: snapshot.questionBankId, title, mode,
    guest, totalQuestions: items.length, items, feedback: snapshot.feedback,
    currentIndex: validIndex(index, items) ? index : 0, durationSeconds: snapshot.durationSeconds ?? 0,
    timeLimitSeconds: c.timeLimitSeconds, favoriteQuestionIds: snapshot.favoriteQuestionIds || [],
    createdAt: snapshot.createdAt, answeredCount: items.filter(isComplete).length,
    status: snapshot.status ?? 'IN_PROGRESS', summary: null,
    finishing: false, paused: false, error: '',
    options: options ?? {
      title, questionBankId: snapshot.questionBankId, chapterIds: c.chapterIds, questionBankIds: c.questionBankIds,
      selectionKind: c.selectionKind, collectionChip: c.collectionChip, count: c.count,
      // Normal snapshots also contain the sampled IDs. Re-sample within the original scope.
      questionIds: c.selectionKind === 'WRONG' || c.selectionKind === 'FAVORITE' ? c.questionIds : undefined,
      mode: mode === 'order' ? 'practice' : mode, order: mode === 'practice' || mode === 'test' ? 'random' : 'order',
      feedback: snapshot.feedback, duration: (c.timeLimitSeconds || 0) / 60,
    },
  }
}

export function toRecord(s: SessionState): PracticeRecord {
  const {id, questionBankId, title, status, mode, totalQuestions, answeredCount, createdAt, durationSeconds} = s
  return {id, questionBankId, title, status, mode, totalQuestions, answeredCount, createdAt, durationSeconds}
}

export function evaluate(s: SessionState, rules: Map<string, Grading>) {
  const items = s.items.map(item => reveal(item, rules.get(item.itemId)!, true))
  return { items, summary: summary(items, items) as Summary }
}
export function rate(items: Item[], itemId: string, value: Assessment) {
  const next = items.map(item => item.itemId === itemId ? { ...item, selfAssessment: value } : item)
  return { items: next, summary: summary(next, next) as Summary }
}

export function progress(s: SessionState) {
  return {
    currentIndex: s.currentIndex, durationSeconds: s.durationSeconds,
    items: s.items.map(({itemId, question, answer, confirmed, marked, outcome, selfAssessment}) => ({
      itemId, revisionId: question.revisionId, materialRevisionId: question.material?.revisionId ?? null,
      answer: hasAnswer(answer) ? answer : null, confirmed, marked, outcome, selfAssessment,
    })),
  }
}
export type Progress = ReturnType<typeof progress>

export function applyProgress(s: SessionState, p: Progress, rules: Map<string, Grading>) {
  const changes = new Map(p.items.map(i => [i.itemId, i]))
  const items = s.items.map(item => {
    const change = changes.get(item.itemId)
    if (!change || change.revisionId !== item.question.revisionId) return item
    const { answer, confirmed, marked, outcome, selfAssessment } = change
    const next = { ...item, answer, confirmed, marked, outcome, selfAssessment }
    return confirmed && s.feedback === 'IMMEDIATE' && item.question.type !== 'SHORT_ANSWER'
      ? reveal(next, rules.get(item.itemId)!) : next
  })
  // 本机完整草稿的游标指向保存时的数组，旧版可能按乱序响应保存，需跟随条目回到原卷位置。
  const cursor = p.items.length === items.length && validIndex(p.currentIndex, items) ? p.items[p.currentIndex] : undefined
  const index = cursor ? items.findIndex(item => item.itemId === cursor.itemId) : p.currentIndex
  return { ...s, items, currentIndex: validIndex(index, items) ? index : s.currentIndex, durationSeconds: p.durationSeconds,
    answeredCount: items.filter(isComplete).length }
}
