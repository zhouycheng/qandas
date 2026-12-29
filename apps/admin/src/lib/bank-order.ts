import type { BankSort, BankSortField, Chapter } from '../types/admin'

export const bankSortLabels: Record<BankSort, string> = {
  NAME_ASC: '名称升序', NAME_DESC: '名称降序',
  COUNT_ASC: '题数从少到多', COUNT_DESC: '题数从多到少',
  STATUS_ASC: '状态升序', STATUS_DESC: '状态降序',
}

export function parseBankSort(value: string | null) {
  return value && Object.hasOwn(bankSortLabels, value) ? value as BankSort : undefined
}

export function nextBankSort(current: BankSort | undefined, field: BankSortField): BankSort | undefined {
  if (current === field + '_ASC') return `${field}_DESC`
  if (current !== field + '_DESC') return `${field}_ASC`
}

export function moveBank<T>(items: T[], from: number, to: number) {
  if (from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) return items
  const result = [...items]
  result.splice(to, 0, ...result.splice(from, 1))
  return result
}

// 删除章节不会重排余下的序号。与 Excel 和题包导入一样，从最大序号后追加。
export function nextChapterOrder(chapters: Pick<Chapter, 'sortOrder'>[]) {
  return chapters.reduce((next, chapter) => Math.max(next, chapter.sortOrder + 1), 0)
}
