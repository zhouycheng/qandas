import type { QueryClient } from '@tanstack/react-query'
import type { AdminContentGateway } from '../../gateways/admin-content-gateway'
import { nextChapterOrder } from '../../lib/bank-order'

const MAX_CHAPTER_ORDER = 10000

export async function appendChapter(gateway: AdminContentGateway, target: { bankId: string; sortOrder: number }, name: string) {
  if (!name.trim()) throw new Error('请输入章节名称')
  const { bankId } = target
  if (target.sortOrder > MAX_CHAPTER_ORDER) {
    // 先取版本，再读目标题库的完整目录。只消除编号空隙，保留目录顺序。
    const { contentVersion } = await gateway.getQuestionBank(bankId)
    const chapters = await gateway.listChapters(bankId)
    if (chapters.length > MAX_CHAPTER_ORDER) throw new Error('章节数量已达上限')
    const next = nextChapterOrder(chapters)
    if (next > MAX_CHAPTER_ORDER) {
      await gateway.reorderChapters(bankId, chapters.map(chapter => chapter.id), contentVersion)
    }
    // 新增请求若丢失回执，重试必须复用相同序号及幂等键。
    target.sortOrder = next > MAX_CHAPTER_ORDER ? chapters.length : next
  }
  return gateway.saveChapter(undefined, { questionBankId: bankId, name, sortOrder: target.sortOrder })
}

export function refreshWorkbench(client: QueryClient, deletedSubjectId?: string) {
  if (deletedSubjectId) {
    // The previous course can still be mounted during navigation to the list.
    const queryKey = ['subjects', deletedSubjectId]
    void client.cancelQueries({ queryKey, exact: true })
    client.setQueryData(queryKey, null)
  }
  for (const key of ['resource-select', 'scope-college', 'scope-major', 'resource-label', 'bank-detail', 'publication-checks', 'questions', 'question-detail', 'chapters', 'dashboard-summary', 'organization-directory', 'question-banks', 'subjects', 'subject-access']) {
    void client.invalidateQueries({ queryKey: key === 'subjects' && deletedSubjectId ? [key, 'list'] : [key] })
  }
}
