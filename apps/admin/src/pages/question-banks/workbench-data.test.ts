import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { HttpAdminContentGateway } from '../../gateways/http-admin-gateway'
import { appendChapter, refreshWorkbench } from './workbench-data'

it('章节达到最大序号时按目标题库的最新顺序消除空隙，追加重试沿用写入键', async () => {
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ contentVersion: 35 }))
    .mockResolvedValueOnce(Response.json([{ id: 'b', sortOrder: 5 }, { id: 'a', sortOrder: 10000 }]))
    .mockResolvedValueOnce(Response.json({ id: 'target', version: 36 }))
    .mockRejectedValueOnce(new Error('回执丢失'))
    .mockResolvedValueOnce(Response.json({ id: 'c', version: 1 }))
  const gateway = new HttpAdminContentGateway('', fetcher, () => 'admin')
  const target = { bankId: 'target', sortOrder: 10001 }
  await expect(appendChapter(gateway, target, '第三章')).rejects.toThrow('回执丢失')
  await expect(appendChapter(gateway, target, '第三章')).resolves.toMatchObject({ id: 'c', sortOrder: 2 })
  const calls = fetcher.mock.calls
  const bank = '/api/v1/admin/question-banks/target'
  expect(calls.map(([path, init]) => [init?.method, path])).toEqual([
    ['GET', bank], ['GET', bank + '/chapters'], ['PUT', bank + '/chapter-order'],
    ['POST', bank + '/chapters'], ['POST', bank + '/chapters'],
  ])
  expect(JSON.parse(String(calls[2][1]?.body))).toEqual({ ids: ['b', 'a'], expectedContentVersion: 35 })
  expect(JSON.parse(String(calls[3][1]?.body))).toEqual({ name: '第三章', sortOrder: 2 })
  expect(new Headers(calls[3][1]?.headers).get('Idempotency-Key')).toEqual(new Headers(calls[4][1]?.headers).get('Idempotency-Key'))
})

it('章节版本冲突不继续追加，正常新增与无效名称不触发重排', async () => {
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ contentVersion: 4 }))
    .mockResolvedValueOnce(Response.json([{ id: 'a', sortOrder: 10000 }]))
    .mockResolvedValueOnce(Response.json({ code: 'VERSION_CONFLICT' }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ id: 'new', version: 1 }))
  const gateway = new HttpAdminContentGateway('', fetcher, () => 'admin')
  const target = { bankId: 'target', sortOrder: 10001 }
  await expect(appendChapter(gateway, target, ' ')).rejects.toThrow('请输入章节名称')
  expect(fetcher).not.toHaveBeenCalled()
  await expect(appendChapter(gateway, target, '追加')).rejects.toMatchObject({ status: 409 })
  expect(fetcher).toHaveBeenCalledTimes(3)
  expect(target.sortOrder).toBe(10001)
  await appendChapter(gateway, { bankId: 'other', sortOrder: 7 }, '新增')
  expect(fetcher).toHaveBeenCalledTimes(4)
  expect(fetcher.mock.calls[3][0]).toBe('/api/v1/admin/question-banks/other/chapters')
})

it('删除后刷新目录与题库，页面切换期间不再读取已删除课程', () => {
  const client = new QueryClient()
  const queryKey = ['subjects', 'removed']
  const load = vi.fn(async () => ({ name: '已停用课程' }))
  client.setQueryData(queryKey, { name: '已停用课程' })
  client.setQueryData(['subjects', 'list', 1, ''], { items: [] })
  client.setQueryData(['question-banks', 'removed'], { items: [] })
  const observer = new QueryObserver(client, { queryKey, queryFn: load, staleTime: Infinity })
  const stop = observer.subscribe(() => {})
  try {
    refreshWorkbench(client, 'removed')
    expect(load).not.toHaveBeenCalled()
    expect(client.getQueryData(queryKey)).toBeNull()
    expect(client.getQueryState(['subjects', 'list', 1, ''])?.isInvalidated).toBe(true)
    expect(client.getQueryState(['question-banks', 'removed'])?.isInvalidated).toBe(true)
  } finally {
    stop()
    client.clear()
  }
})
