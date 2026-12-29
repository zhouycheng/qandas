// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { api } from '../api'
import Review from './Review'
import { answerText, buildScope, duration } from './model'

vi.mock('../api', async importOriginal => ({
  ...await importOriginal<typeof import('../api')>(),
  api: vi.fn(),
}))

const facet = { subjectId: 'subject', subjectName: '数学', questionBankId: 'bank', questionBankName: '习题集' }
const row = { ...facet, questionId: 'test', stem: '零是偶数吗？', available: true, contentFormat: 'PLAIN_TEXT', type: 'TRUE_FALSE', wrongCount: 1 }
const record = { createdAt: '2025-11-23T00:00:00Z', questionCount: 8, durationSeconds: 30 }
const request = vi.mocked(api)
const props = { loggedIn: true, onResume: vi.fn(), onResult: vi.fn(), onPractice: vi.fn(), onLogin: vi.fn() }

afterEach(() => { cleanup(); vi.resetAllMocks(); vi.restoreAllMocks() })

it('游客访问错题和收藏时提示登录，不发送私有请求', () => {
  const view = render(<Review {...props} section="wrong" loggedIn={false}/>)
  fireEvent.click(screen.getByText('登录账号'))
  expect(props.onLogin).toHaveBeenCalledOnce()
  view.rerender(<Review {...props} section="favorites" loggedIn={false}/>)
  expect(screen.getByText('登录后查看收藏')).toBeTruthy()
  expect(request).not.toHaveBeenCalled()
})

it('进行中和已结束的记录分别指向继续和解析，已发出交卷命令时不允许再次答题', async () => {
  request.mockImplementation(async path => {
    if (path.startsWith('/me/statistics/days')) return []
    if (path.startsWith('/me/statistics')) return { objectiveAccuracy: null, durationSeconds: 3602, practiceCount: 1, answerAttemptCount: 5 }
    return { items: [
      { ...record, status: 'IN_PROGRESS', id: 'a' },
      { ...record, status: 'SUBMITTED', id: 'b', finishIntent: true },
      { ...record, status: 'IN_PROGRESS', id: 'c', finishIntent: true },
    ], page: 1, total: 3, pageSize: 8 }
  })
  render(<Review {...props} section="records"/>)
  fireEvent.click(await screen.findByText('继续答题'))
  fireEvent.click(screen.getByText('查看报告'))
  expect(props.onResume).toHaveBeenCalledWith('a')
  expect(props.onResult).toHaveBeenCalledWith('b')
  expect(screen.getByText('交卷中')).toBeTruthy()
  expect(screen.getByText('—')).toBeTruthy()
})

it('统计时间可以取消键盘选择，确认后才按新时间范围请求数据', async () => {
  const periods: string[] = []
  request.mockImplementation(async path => {
    if (path.startsWith('/me/statistics/days')) return []
    if (path.startsWith('/me/statistics?')) {
      const period = new URL(path, location.href).searchParams.get('period')!
      periods.push(period)
      return { objectiveAccuracy: period === 'WEEK' ? 0.8 : 0.5, durationSeconds: 60, practiceCount: 1, answerAttemptCount: 10 }
    }
    return { items: [], total: 0, page: 1, pageSize: 8 }
  })
  render(<Review {...props} section="records"/>)
  await screen.findByText('50%')
  const time = screen.getByRole('button', { name: '统计时间' })
  fireEvent.click(time)
  const list = screen.getByRole('listbox')
  fireEvent.keyDown(list, { key: 'ArrowDown' })
  fireEvent.keyDown(list, { key: 'Escape' })
  expect(screen.queryByRole('listbox')).toBeNull()
  expect(document.activeElement).toBe(time)
  expect(periods).toEqual(['ALL'])
  fireEvent.click(time)
  fireEvent.click(screen.getByRole('option', { name: '近 7 天' }))
  expect(await screen.findByText('80%')).toBeTruthy()
  expect(periods).toEqual(['ALL', 'WEEK'])
})

it.each([
  ['wrong', '最近更新', 'recent'],
  ['favorites', '最早收藏', 'old'],
] as const)('%s 支持搜索题库和科目，切换科目清空原题库，排序保留筛选', async (section, label, sort) => {
  const facets = Array.from({ length: 8 }, (_, i) => ({
    subjectId: 's' + i, subjectName: '科目' + i, questionBankId: 'b' + i, questionBankName: '题库' + i,
  }))
  const queries: URLSearchParams[] = []
  request.mockImplementation(async path => {
    if (path.startsWith('/me/question-collections/summary')) return { total: 8, facets }
    queries.push(new URL(path, location.href).searchParams)
    return { items: [row], total: 1, pageSize: 10, page: 1 }
  })
  render(<Review {...props} section={section}/>)
  await screen.findByText(row.stem)
  const bank = screen.getByRole('button', { name: '筛选题库' })
  fireEvent.click(bank)
  const search = screen.getByRole('combobox', { name: '搜索题库' })
  fireEvent.change(search, { target: { value: '题库7' } })
  expect(screen.queryByRole('option', { name: '题库0' })).toBeNull()
  fireEvent.keyDown(search, { key: 'Enter' })
  expect(queries.at(-1)?.get('questionBankId')).toBe('b7')
  fireEvent.click(screen.getByRole('button', { name: '筛选科目' }))
  fireEvent.change(screen.getByRole('combobox', { name: '搜索科目' }), { target: { value: '科目3' } })
  fireEvent.click(screen.getByRole('option', { name: '科目3' }))
  expect(bank.textContent).toContain('全部题库')
  expect(queries.at(-1)?.has('questionBankId')).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: '排序方式' }))
  fireEvent.click(screen.getByRole('option', { name: label }))
  await screen.findByText(row.stem)
  expect(Object.fromEntries(queries.at(-1)!)).toMatchObject({ subjectId: 's3', sort, page: '1' })
})

it.each([
  ['wrong', '错题重练', '反复错', 'repeat'],
  ['favorites', '练习收藏', '待练习', 'pending'],
] as const)('%s 跨页出题包含其他页的可练题库，排除下架和当前筛选无题的题库', async (section, action, label, chip) => {
  const facets = [
    {...facet, questionBankId:'hidden', availableCount:0, availableRepeatCount:0, availablePracticedCount:0},
    {...facet, availableCount:15, availableRepeatCount:11, availablePracticedCount:4},
    {...facet, questionBankId:'other', availableCount:4, availableRepeatCount:0, availablePracticedCount:4},
  ]
  request.mockImplementation(async path => {
    if (path.startsWith('/me/question-collections/summary')) return {total:20, facets}
    const filtered = new URL(path,location.href).searchParams.get('chip') === chip
    return {items:[row], total:filtered ? 11 : 20, pageSize:10, page:1}
  })
  render(<Review {...props} section={section}/>)
  fireEvent.click(await screen.findByRole('button',{name:action}))
  expect(props.onPractice).toHaveBeenLastCalledWith(expect.objectContaining({questionBankIds:['bank','other'], count:19}))
  fireEvent.click(screen.getByRole('button',{name:label}))
  fireEvent.click(await screen.findByRole('button',{name:action}))
  const scope = props.onPractice.mock.lastCall![0]
  expect(scope).toMatchObject({questionBankId:'bank', count:11, collectionChip:chip})
  expect(scope.questionBankIds).toBeUndefined()
  expect(scope.questionIds).toBeUndefined()
})

it('展开错题显示当前题干与解析，单题练习保留筛选范围', async () => {
  request.mockImplementation(async path => {
    if (path.startsWith('/me/question-collections/summary')) return { total: 1, facets: [facet] }
    if (path.startsWith('/me/wrong-questions')) return { items: [row], total: 1, pageSize: 10, page: 1 }
    if (path === '/questions/test?includeAnswers=true') return { ...row, options: [], assetIds: [], correctValue: true, explanation: '零能被二整除。' }
    throw Error(path)
  })
  render(<Review {...props} section="wrong"/>)
  fireEvent.click(await screen.findByText('零是偶数吗？'))
  expect(await screen.findByText('零能被二整除。')).toBeTruthy()
  expect(screen.getAllByText('零是偶数吗？')).toHaveLength(1)
  fireEvent.click(screen.getByText('单题练习'))
  expect(props.onPractice).toHaveBeenCalledWith(expect.objectContaining({
    questionBankId: 'bank', selectionKind: 'WRONG', questionIds: ['test'], count: 1,
  }))
})

it('收藏文档直接展示正文，无答案或解析入口，可单独开始阅读', async () => {
  const doc = { ...row, type: 'MARKDOWN', contentFormat: 'MARKDOWN', stem: '# 链表概念', practiced: true }
  request.mockImplementation(async path => {
    if (path.startsWith('/me/question-collections/summary')) return { total: 1, facets: [facet] }
    if (path.startsWith('/questions/test')) return { ...doc, options: [], assetIds: [] }
    return { items: [doc], total: 1, pageSize: 10, page: 1 }
  })
  render(<Review {...props} section="favorites"/>)
  fireEvent.click(await screen.findByText('链表概念'))
  expect(await screen.findByRole('heading', { name: '链表概念' })).toBeTruthy()
  expect(screen.getByText('已读')).toBeTruthy()
  expect(screen.queryByText(/答案|解析/)).toBeNull()
  fireEvent.click(screen.getByText('阅读文档'))
  expect(props.onPractice).toHaveBeenCalledWith(expect.objectContaining({ selectionKind: 'FAVORITE', questionIds: ['test'] }))
})

it('取消收藏需确认，接口成功后同步刷新数量及列表', async () => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  let saved = true
  request.mockImplementation(async (path, opts) => {
    if (path === '/me/favorites/test' && opts?.method === 'DELETE') { saved = false; return {} }
    if (path.startsWith('/me/question-collections/summary')) return { total: Number(saved), facets: saved ? [facet] : [] }
    return { items: saved ? [row] : [], total: Number(saved), pageSize: 10, page: 1 }
  })
  render(<Review {...props} section="favorites"/>)
  fireEvent.click(await screen.findByRole('button', { name: '取消收藏' }))
  expect(saved).toBe(true)
  fireEvent.click(within(screen.getByRole('dialog')).getByText('取消收藏'))
  expect(await screen.findByText('还没有收藏')).toBeTruthy()
  expect(saved).toBe(false)
})

it('跨题库练习只允许同科目，筛选条件及阅读小题范围可传给引擎', () => {
  const second = { ...facet, questionBankId: 'new' }
  expect(buildScope('WRONG', 'subjective', [facet, second, facet], 5)).toMatchObject({
    questionBankIds: ['bank', 'new'], collectionChip: 'subjective', selectionKind: 'WRONG', count: 5,
  })
  expect(buildScope('WRONG', 'all', [facet, { ...second, subjectId: 'other' }], 5)).toBeNull()
  expect(buildScope('FAVORITE', 'pending', [facet], 1, 'sub')).toMatchObject({ questionIds: ['sub'] })
})

it('正确显示否定答案、多选、多空匹配和时长', () => {
  expect(answerText({ correctValue: false })).toBe('错误')
  expect(answerText({ correctAnswer: ['A', 'C'] })).toBe('A、C')
  expect(answerText({ blanks: [{ answers: ['5', '五'] }, { answers: ['6'] }] })).toBe('（1）5 或 五　（2）6')
  expect(duration(125)).toBe('2分5秒')
  expect(duration(3600)).toBe('1小时')
})
