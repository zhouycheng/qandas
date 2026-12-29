import type { PracticeRecord, Question } from '../practice/types'
import type { Scope } from '../types'

// The history endpoint exposes totals, but no per-session answered count.
export type RecordRow = Pick<PracticeRecord, 'id' | 'createdAt' | 'status' | 'durationSeconds'> & {
  title?: string | null
  mode?: PracticeRecord['mode'] | null
  questionCount: number
  finishIntent?: boolean
}

export type Chip = 'all' | 'repeat' | 'recent' | 'subjective' | 'pending' | 'practiced'
export type CollectionKind = 'WRONG' | 'FAVORITE'
export interface Facet {
  subjectId: string
  subjectName: string
  questionBankId: string
  questionBankName: string
}
interface CollectionFacet extends Facet {
  availableCount: number
  availableRepeatCount: number
  availableRecentCount: number
  availablePracticedCount: number
}
export function availableForPractice(facet: CollectionFacet, chip: Chip) {
  switch (chip) {
    case 'repeat': return facet.availableRepeatCount
    case 'recent': return facet.availableRecentCount
    case 'practiced': return facet.availablePracticedCount
    case 'pending': return facet.availableCount - facet.availablePracticedCount
    default: return facet.availableCount
  }
}
export interface CollectionRow extends Facet {
  questionId: string
  type: Question['type']
  stem: string
  contentFormat: Question['contentFormat']
  lastPracticedAt?: string
  wrongCount?: number
  practiced?: boolean
  createdAt?: string
  available: boolean
}

export interface CollectionSummary {
  facets: CollectionFacet[]
  subjectiveFacets: CollectionFacet[]
  total: number
  repeatCount: number
  recentCount: number
  subjectiveCount: number
  practicedCount: number
  pendingCount: number
}

export function duration(seconds: number) {
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor(seconds / 60) % 60
  const rest = seconds % 60
  if (hours) return hours + '小时' + (minutes ? minutes + '分' : '')
  return (minutes ? minutes + '分' : '') + (rest || !minutes ? rest + '秒' : '')
}

export function dateLabel(value?: string, showTime = false) {
  if (!value) return ''
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('/')
    + (showTime ? ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) : '')
}

export function recordAction(record: Pick<RecordRow, 'status' | 'finishIntent'>) {
  if (record.status === 'SUBMITTED') return 'result'
  if (record.status === 'CANCELLED') return 'cancelled'
  return record.finishIntent ? 'syncing' : 'resume'
}

export function buildScope(kind: CollectionKind, chip: Chip, facets: Facet[], count: number, questionId?: string): Scope | null {
  if (!facets.length || count <= 0) return null
  const bankIds = [...new Set(facets.map(item => item.questionBankId))]
  if (bankIds.length > 100 || facets.some(item => item.subjectId !== facets[0].subjectId)) return null
  const source = bankIds.length > 1 ? facets[0].subjectName : facets[0].questionBankName
  const label = kind === 'FAVORITE' ? '收藏练习' : chip === 'subjective' ? '主观题复习' : '错题重练'
  return {
    questionBankId: bankIds[0],
    ...(bankIds.length > 1 && { questionBankIds: bankIds }),
    ...(questionId && { questionIds: [questionId] }),
    selectionKind: kind,
    collectionChip: chip,
    title: source ? source + ' · ' + label : label,
    count: questionId ? 1 : count,
  }
}

export function answerText(question: Pick<Question, 'correctAnswer' | 'correctValue' | 'referenceAnswer' | 'blanks'>) {
  if (typeof question.correctValue === 'boolean') return question.correctValue ? '正确' : '错误'
  if (question.blanks?.length) return question.blanks.map(({ answers }, i) =>
    '（' + (i + 1) + '）' + answers.join(' 或 ')).join('　')
  return question.correctAnswer?.join('、') || question.referenceAnswer || ''
}
