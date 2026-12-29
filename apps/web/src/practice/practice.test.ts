import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setAuth } from '../api'
import { applyProgress, evaluate, getRules, initialState, progress } from './model'
import type { Snapshot, Writer } from './model'
import { PracticeSession } from './session'
import { createSnapshot, preview, Sync } from './remote'
import { remainingTrials, saveTrial, trialRecords } from './trial'
import type { Item, PracticeOptions, Question } from './types'

function fixture(): Snapshot {
  const types: Question['type'][] = ['SINGLE_CHOICE', 'MULTIPLE_CHOICE', 'TRUE_FALSE', 'SHORT_ANSWER', 'FILL_BLANK']
  const items = types.map((type, i) => ({
    itemId: 'item-' + i, position: i, answer: null, marked: false, confirmed: false, selfAssessment: null, outcome: null,
    question: { id: 'q-' + i, revisionId: 'rev-' + i, type, options: [{ key: 'A' }, { key: 'B' }], blankCount: 2 },
  })) as unknown as Item[]
  return {
    id: 's', questionBankId: 'bank', feedback: 'IMMEDIATE', createdAt: new Date().toISOString(), items,
    configuration: { mode: 'order', order: 'SEQUENTIAL', count: 5, timeLimitSeconds: null },
    offlineGrading: items.map(({itemId}, i) => ({
      itemId, correctAnswer: i === 0 ? ['A'] : ['B', 'A'], correctValue: false,
      blanks: [{ answers: ['Python'] }, { answers: ['2', '二'] }], referenceAnswer: '参考答案',
    })),
  }
}
const sessions: PracticeSession[] = []
function start(snapshot = fixture()) {
  const state = initialState(snapshot, true)
  saveTrial(state, true)
  const session = new PracticeSession(state, getRules(snapshot))
  sessions.push(session)
  return session
}
beforeEach(() => {
  const data = new Map()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, v: string) => data.set(key, v),
    removeItem: (key: string) => data.delete(key),
  })
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }))
})
afterEach(() => {
  sessions.splice(0).forEach(s => s.dispose())
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('答题与揭晓', () => {
  it('从云端重练保留错题和收藏的具体选题，普通练习仍按原章节抽题', () => {
    const snapshot = fixture()
    const questionIds = ['q-2', 'q-3']
    for (const selectionKind of ['WRONG', 'FAVORITE', 'NORMAL'] as const) {
      Object.assign(snapshot.configuration, { selectionKind, questionIds, chapterIds: ['unit'] })
      const options = initialState(snapshot, false).options
      expect(options.chapterIds).toEqual(['unit'])
      expect(options.questionIds).toEqual(selectionKind === 'NORMAL' ? undefined : questionIds)
    }
  })
  it('单选确认后锁定，多选保留草稿后按集合判题，判断题支持 false', () => {
    const s = start()
    s.answer({optionKeys: ['A']})
    s.answer({optionKeys: ['B']})
    expect(s.getState().items[0]).toMatchObject({ outcome: 'CORRECT', confirmed: true, revealed: true })
    s.go(1)
    s.answer({optionKeys: ['A', 'B']})
    expect(s.getState().items[1].question.correctAnswer).toBeUndefined()
    s.confirm()
    expect(s.getState().items[1].outcome).toBe('CORRECT')
    s.go(2)
    s.answer({value: false})
    expect(s.getState().items[2].outcome).toBe('CORRECT')
  })
  it('交卷统一确认其他题的非空草稿，支持填空别名和主观题自评', async () => {
    const s = start({ ...fixture(), feedback: 'AFTER_FINISH' })
    s.answer({optionKeys: ['A']})
    s.confirm()
    expect(s.getState().items[0].revealed).toBe(false)
    s.go(3)
    s.answer({text: '内容'})
    s.go(4)
    s.answer({blanks: [' python ', '二']})
    s.go(1)
    await s.finish()
    expect(s.getState().summary).toMatchObject({ answeredCount: 3, objective: {correct: 2, unanswered: 2, score: 50, accuracy: 1} })
    expect(s.getState().items.every(i => i.revealed)).toBe(true)
    await s.assess('item-3', 'WRONG')
    expect(s.getState().summary?.shortAnswer.wrong).toBe(1)
    await expect(s.assess('item-4', 'CORRECT')).rejects.toThrow('简答题')
  })
  it('仅主观题时没有客观得分，纯空格不计入作答', async () => {
    const snap = fixture()
    snap.items = [{...snap.items[3], position: 0}]
    const s = start(snap)
    s.answer({text: '  '})
    await s.finish()
    expect(s.getState().summary).toMatchObject({ answeredCount: 0, objective: {score: null, accuracy: null} })
  })
  it('背题不计成绩，同一设备只允许两次试答', async () => {
    const a = fixture()
    a.configuration.mode = 'view'
    const s = start(a)
    expect(s.getState().items.every(i => i.revealed)).toBe(true)
    await s.finish()
    expect(s.getState()).toMatchObject({status: 'CANCELLED', summary: null})
    expect(remainingTrials()).toBe(1)
    start({ ...fixture(), id: 'other' })
    expect(trialRecords()).toHaveLength(1)
    expect(() => start({ ...fixture(), id: 'third' })).toThrow('两次')
  })
  it('恢复时保留题号、标记、草稿和已揭晓的正确答案，拒绝错误修订', () => {
    const snap = fixture()
    const s = start(snap)
    s.answer({optionKeys: ['A']})
    s.go(1)
    s.mark()
    s.answer({optionKeys: ['B']})
    const rules = getRules(snap)
    const next = applyProgress(initialState(snap, true), progress(s.getState()), rules)
    expect(next.currentIndex).toBe(1)
    expect(next.items[0].question.correctAnswer).toEqual(['A'])
    expect(next.items[1]).toMatchObject({marked: true, revealed: false, answer: { optionKeys: ['B'] }})
    expect(evaluate(next, rules).summary.objective.wrong).toBe(1)
    snap.offlineGrading![0].revisionId = 'different'
    expect(() => getRules(snap)).toThrow('不完整')
  })
  it('续答和历史按发卷位置还原，草稿按条目匹配，损坏的题序不能串题', () => {
    const snap = fixture()
    const s = start(snap)
    s.go(1)
    s.answer({optionKeys:['A']})
    s.mark()
    const saved = progress(s.getState())
    snap.items.reverse()
    snap.currentIndex = 3
    const initial = initialState(snap,false)
    const rules = getRules(snap)
    const resumed = applyProgress(initial,saved,rules)
    expect(resumed.items[resumed.currentIndex]).toMatchObject({
      itemId:'item-1', marked:true, answer:{optionKeys:['A']}, confirmed:false,
    })
    expect(applyProgress(initial,{...saved,currentIndex:0},rules).currentIndex).toBe(0)
    expect(applyProgress(initial,{...saved,currentIndex:99},rules).currentIndex).toBe(3)
    const legacy = {...saved, items:[...saved.items].reverse(), currentIndex:3}
    const restored = applyProgress(initial,legacy,rules)
    expect(restored.currentIndex).toBe(1)
    expect(restored.items[restored.currentIndex]).toEqual(resumed.items[1])
    expect(applyProgress(initial,{...legacy,currentIndex:0},rules).currentIndex).toBe(4)
    const report = initialState({...snap,status:'SUBMITTED',currentIndex:-1},false)
    expect(report.currentIndex).toBe(0)
    expect(report.items.map(i => i.itemId)).toEqual(s.getState().items.map(i => i.itemId))
    snap.items[0].position = snap.items[1].position
    expect(() => initialState(snap,false)).toThrow('题序')
  })
  it('计时练习在后台暂停，恢复并到时后自动交卷', async () => {
    vi.useFakeTimers()
    const snap = fixture()
    snap.configuration.timeLimitSeconds = 5
    const s = start(snap)
    await vi.advanceTimersByTimeAsync(2000)
    Object.assign(document,{hidden:true})
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(12000)
    expect(s.getState().durationSeconds).toBe(2)
    Object.assign(document,{hidden:false})
    await s.retry()
    await vi.advanceTimersByTimeAsync(3000)
    expect(s.getState().status).toBe('SUBMITTED')
  })
})

describe('进度同步', () => {
  const writer: Writer = { deviceId: 'device', epoch: 1, version: 1, acknowledgedSequence: 0, writerToken: 'writer' }
  it('随机练习只抽取一次，开始时固定预览中的题组和修订版本', async () => {
    const options = { questionBankId: 'bank', mode: 'test', count: 1 } as const
    const requests: Array<{scope?: unknown; expectedContentVersion?: number}> = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      requests.push(JSON.parse(String(init.body)))
      if (url.endsWith('scope-preview')) return Response.json({
        selectedCount: 2, availableCount: 8, selectedQuestionIds: ['sub-1', 'sub-2'],
        contentVersion: 3, contentVersions: { bank: 3 },
      })
      return Response.json(fixture())
    })
    await preview(options)
    await createSnapshot(options, '')
    expect(requests).toHaveLength(2)
    expect(requests[0]).toMatchObject({ count: 1, order: 'RANDOM', completeFirstGroup: true })
    expect(requests[1]).toMatchObject({
      mode: 'test', feedback: 'AFTER_FINISH', expectedContentVersion: 3,
      scope: { order: 'SEQUENTIAL', count: 2, questionIds: ['sub-1', 'sub-2'] },
    })
  })
  it('选全部时，超过 1000 题必须缩小范围，不能截掉部分题目', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ selectedCount: 1000, availableCount: 1001 }))
    await expect(createSnapshot({ questionBankId: 'bank', count: 'ALL' }, '')).rejects.toThrow('1000')
  })
  it.each(['WRONG', 'FAVORITE'] as const)('%s 限定题目随机预览后，登录发卷锁定本次预览顺序', async selectionKind => {
    setAuth({ userId: 'learner', token: 'test' })
    const requested: PracticeOptions = { questionBankId: 'bank', selectionKind, order: 'random', questionIds: ['q-1', 'q-2'] }
    const bodies: unknown[] = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)))
      if (url.endsWith('scope-preview')) return Response.json({
        selectedCount: 2, availableCount: 2, selectedQuestionIds: ['q-2', 'q-1'],
        contentVersion: 3, contentVersions: { bank: 3 },
      })
      return Response.json(fixture())
    })
    await preview(requested)
    await createSnapshot(requested, 'learner')
    expect(bodies).toHaveLength(2)
    expect(bodies[0]).toMatchObject({ selectionKind, questionIds: ['q-1', 'q-2'], order: 'RANDOM', completeFirstGroup: false })
    expect(bodies[1]).toMatchObject({
      mode: 'practice', scope: { selectionKind, order: 'SEQUENTIAL', count: 2, questionIds: ['q-2', 'q-1'] },
    })
  })
  it('请求未收到回执时使用原幂等键重发，并在收到回执后发送新的草稿', async () => {
    const sync = new Sync('session', writer)
    const s = initialState(fixture(), false)
    const calls: Array<{key: string; sequence: number; index: number}> = []
    vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
      const key = new Headers(init.headers).get('Idempotency-Key')!
      const body = JSON.parse(String(init.body))
      const sequence = body.clientSequence
      calls.push({key, sequence, index:body.currentIndex})
      if (calls.length === 1) throw new Error('断线')
      return Response.json({state: 'COMMITTED', acknowledgement: {
        acknowledgedSequence: sequence, version: sequence + 1,
        writer: {...writer, version: sequence + 1, acknowledgedSequence: sequence},
      }})
    })
    sync.save(s)
    await expect(sync.flush()).rejects.toThrow('网络')
    sync.save({ ...s, currentIndex: 3 })
    await sync.flush()
    expect(calls[0]).toEqual(calls[1])
    expect(calls[2]).toMatchObject({sequence: 2, index: 3})
    expect(calls[2].key).not.toBe(calls[1].key)
  })
  it('写入代次变化后不覆盖新设备进度', () => {
    const sync = new Sync('session', writer)
    sync.save(initialState(fixture(), false))
    expect(new Sync('session', {...writer, epoch: 2}).restored()).toBeUndefined()
  })
  it('交卷回执丢失后可从本机意图恢复，相同序号和幂等键只交一次', async () => {
    const snapshot = fixture()
    const s = initialState(snapshot, false)
    const final = evaluate(s, getRules(snapshot))
    const sync = new Sync('session', writer)
    const now = new Date().toISOString()
    sync.save({ ...s, ...final }, now)
    const posts: Array<{ key: string | null; body: string }> = []
    vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
      posts.push({ key: new Headers(init.headers).get('Idempotency-Key'), body: String(init.body) })
      if (posts.length === 1) throw new Error('断线')
      return Response.json({ state: 'COMMITTED', resultId: 'done', acknowledgement: {
        version: 2, acknowledgedSequence: 1, writer: { ...writer, version: 2, acknowledgedSequence: 1 },
      }})
    })
    await expect(sync.flush(final.summary)).rejects.toThrow('网络')
    const recovery = new Sync('session', writer)
    expect(recovery.restored()?.finishAt).toBe(now)
    await recovery.flush(final.summary)
    expect(posts).toHaveLength(2)
    expect(posts[0]).toEqual(posts[1])
    expect(JSON.parse(posts[1].body)).toMatchObject({
      kind: 'FINISH', submittedAt: now, clientSequence: 1, clientResult: final.summary,
    })
  })
})
