// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, render, fireEvent, screen, cleanup, within } from '@testing-library/react'
import { App } from './App'
import { QuestionBody } from './QuestionBody'
import { Report } from './Report'
import { Configure } from './Configure'
import { addPreset, getPreferences, initialPreset } from './account/preferences'
import type { Item } from './practice'

const question = {id:'one', type:'SINGLE_CHOICE', stem:'布尔值有几种？', contentFormat:'PLAIN_TEXT', options:[{key:'A',content:'一种'},{key:'B',content:'两种'}],explanation:'这是解析',correctAnswer:['B']}
const draft = {question,answer:null,confirmed:false,revealed:false} as unknown as Item
beforeEach(() => {
  localStorage.clear()
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const p = new URL(url, location.href).pathname.slice(7)
    const page = (item: unknown) => ({items:[item],page:1,pageSize:100,total:1})
    if (p === '/subjects') return Response.json(page({id:'s',name:'数学',questionCount:15,bankCount:1}))
    if (p === '/question-banks') return Response.json(page({id:'b',name:'基础练习',subjectId:'s',activeQuestionCount:15}))
    if (p.endsWith('/chapters')) return Response.json([{id:'c',name:'三角函数',questionCount:8}])
    if (p === '/practice/scope-preview') {
      const body = JSON.parse(String(init.body))
      const n = body.chapterIds[0] === 'c' ? 8 : 15
      return Response.json({availableCount:n,selectedCount:Math.min(n,body.count)})
    }
    return Response.json({message:'未找到'}, {status:404})
  })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function renderConfig() {
  const onStart = vi.fn(), onClose = vi.fn()
  render(<Configure setup={{scope:{title:'基础练习',questionBankId:'b'}}}
    loggedIn={false} busy={false} error="" onClose={onClose} onLogin={vi.fn()} onStart={onStart}/>)
  return {onStart, onClose}
}

it('切换练习预设会应用题量、时限和出题规则，确认前不开始练习', async () => {
  await addPreset({...initialPreset, name:'课前测验', mode:'test', count:5, duration:10})
  const {onStart} = renderConfig()
  await screen.findByText('本次共 15 题')
  const presets = screen.getByRole('button', {name:'练习预设'})
  expect(presets.getAttribute('aria-haspopup')).toBe('listbox')
  fireEvent.click(presets)
  const list = within(screen.getByRole('listbox'))
  const daily = list.getByRole('option', {selected:true})
  expect(daily.textContent).toMatch(/日常练习.*顺序.*即时反馈.*全部题目.*不限时/)
  fireEvent.click(list.getByRole('option', {name:/课前测验/}))
  expect(screen.queryByRole('listbox')).toBeNull()
  expect(presets.textContent).toContain('课前测验')
  expect(screen.getByRole('button', {name:'答题时间'}).textContent).toMatch(/10\s*分钟/)
  await screen.findByText('本次共 5 题')
  expect(onStart).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', {name:'开始考试'}))
  expect(onStart).toHaveBeenCalledWith(expect.objectContaining({
    count:5, mode:'test', duration:10, order:'random', feedback:'AFTER_FINISH',
  }))
})

it('限时菜单支持键盘选中和取消，点击外部只收起菜单', async () => {
  const {onStart, onClose} = renderConfig()
  await screen.findByText('本次共 15 题')
  const time = screen.getByRole('button', {name:'答题时间'})
  const press = (key:string) => fireEvent.keyDown(document.activeElement!, {key})
  time.focus()
  fireEvent.click(time)
  expect(time.getAttribute('aria-expanded')).toBe('true')
  const list = screen.getByRole('listbox')
  expect(document.activeElement).toBe(list)
  expect(screen.getByRole('option',{selected:true}).textContent).toContain('不限时')
  press('ArrowDown')
  expect(list.getAttribute('aria-activedescendant')).toBe(screen.getByRole('option', {name:/10\s*分钟/}).id)
  expect(press('Escape')).toBe(false)
  expect(document.activeElement).toBe(time)
  expect(time.textContent).toContain('不限时')
  expect(time.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(time)
  press('ArrowDown')
  press('Enter')
  expect(document.activeElement).toBe(time)
  expect(time.textContent).toMatch(/10\s*分钟/)
  expect(screen.queryByRole('listbox')).toBeNull()
  press('ArrowUp')
  press('End')
  fireEvent.keyDown(screen.getByRole('listbox'), {key:'Tab', shiftKey:true})
  expect(screen.queryByRole('listbox')).toBeNull()
  expect(time.textContent).toMatch(/10\s*分钟/)
  fireEvent.click(time)
  fireEvent.pointerDown(screen.getByLabelText('练习题量'))
  expect(screen.queryByRole('listbox')).toBeNull()
  expect(onStart).not.toHaveBeenCalled()
  expect(onClose).not.toHaveBeenCalled()
})

it('自定义分钟保存为预设后可以切换到不限时，再切回来开始练习', async () => {
  const {onStart} = renderConfig()
  const time = screen.getByRole('button', {name:'答题时间'})
  const presets = screen.getByRole('button', {name:'练习预设'})
  fireEvent.click(time)
  fireEvent.click(screen.getByRole('option', {name:/自定义/}))
  fireEvent.change(screen.getByLabelText('自定义分钟'), {target:{value:'27'}})
  expect(presets.textContent).toContain('自定义')
  fireEvent.click(screen.getByRole('button', {name:'保存为预设'}))
  await screen.findByText(/已保存为/)
  fireEvent.click(presets)
  fireEvent.click(screen.getByRole('option', {name:/日常练习/}))
  expect(screen.queryByLabelText('自定义分钟')).toBeNull()
  expect(time.textContent).toContain('不限时')
  fireEvent.click(presets)
  fireEvent.click(screen.getByRole('option', {name:/27\s*分钟/}))
  expect((screen.getByLabelText('自定义分钟') as HTMLInputElement).value).toBe('27')
  await screen.findByText('本次共 15 题')
  fireEvent.click(screen.getByRole('button', {name:'开始练习'}))
  expect(onStart).toHaveBeenCalledTimes(1)
  expect(onStart).toHaveBeenCalledWith(expect.objectContaining({duration:27}))
})

it('旧练习的联合题库列表为空时可按单个题库重练', async () => {
  const start = vi.fn()
  render(<Configure setup={{scope:{title:'基础练习',questionBankId:'b',questionBankIds:[]}}}
    loggedIn={false} busy={false} error="" onClose={vi.fn()} onLogin={vi.fn()} onStart={start}/>)
  expect(await screen.findByText('本次共 15 题')).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:'开始练习'}))
  expect(start).toHaveBeenCalledWith(expect.objectContaining({questionBankId:'b'}))
})

it('背题时直接在填空位置展示一个参考答案，完整答案仍可查看', () => {
  const item: Item = {...draft,revealed:true,question:{...draft.question,type:'FILL_BLANK',stem:'甲 {{1}}',options:[],correctAnswer:null,blankCount:1,blanks:[{answers:['二','2']}]}}
  render(<QuestionBody item={item} onAnswer={vi.fn()} reading/>)
  expect((screen.getByLabelText('第 1 空') as HTMLInputElement).value).toBe('二')
  expect(screen.getByText('二 / 2')).toBeTruthy()
})

it('从章节进入配置时只使用该章的范围，并在开始前展示试答额度', async () => {
  render(<App />)
  fireEvent.click(await screen.findByText('三角函数'))
  const modal = within(await screen.findByRole('dialog'))
  expect(await modal.findByText(/本次共 8 题/)).toBeTruthy()
  expect(modal.getByText(/剩余 2 次/)).toBeTruthy()
  expect((modal.getByLabelText('练习题量') as HTMLInputElement).value).toBe('8')
  fireEvent.click(modal.getByRole('button', { name: '模拟考试' }))
  expect(modal.queryByText('即时反馈')).toBeNull()
})
it('未揭晓的选项不暴露解析，点击后传回选项键', () => {
  const answers: unknown[] = []
  const ui = render(<QuestionBody item={draft} onAnswer={a => answers.push(a)} />)
  expect(screen.queryByText('这是解析')).toBeNull()
  fireEvent.click(screen.getByText('两种'))
  expect(answers).toEqual([{optionKeys:['B']}])
  ui.rerender(<QuestionBody item={{...draft,answer:{optionKeys:['B']},confirmed:true,revealed:true,outcome:'CORRECT'}} onAnswer={() => {}} />)
  expect(screen.getByText('这是解析')).toBeTruthy()
})
it('更改第二空不会丢失第一空的草稿', () => {
  const item: Item = {...draft,question:{...draft.question,type:'FILL_BLANK',stem:'甲 {{1}} 乙 {{2}}',blankCount:2},answer:{blanks:['a','']}}
  let answer
  render(<QuestionBody item={item} onAnswer={a => { answer = a }} />)
  fireEvent.change(screen.getByRole('textbox', { name: '第 2 空' }), {target:{value:'b'}})
  expect(answer).toEqual({blanks:['a','b']})
})

import { Quiz } from './Quiz'
import { getRules, initialState, type Snapshot } from './practice/model'
import { saveTrial } from './practice/trial'
import { PracticeSession } from './practice/session'

function mixedSnapshot():Snapshot {
  return {
    id:'mixed', createdAt:new Date().toISOString(), questionBankId:'b', feedback:'IMMEDIATE',
    configuration:{mode:'order',order:'SEQUENTIAL',count:2,timeLimitSeconds:null},
    items:[
      {...draft,itemId:'1',question:{...draft.question,questionBankId:'b'},outcome:'WRONG'},
      {...draft,itemId:'2',question:{...draft.question,id:'two',questionBankId:'b',type:'SHORT_ANSWER'},outcome:'SELF_RATED',selfAssessment:'WRONG'},
    ],
  }
}

function readingQuiz(revisions: (string|null)[], currentIndex: number) {
  const snapshot = mixedSnapshot()
  snapshot.currentIndex = currentIndex
  snapshot.feedback = 'AFTER_FINISH'
  snapshot.items = revisions.map((revisionId,i) => ({
    ...draft, position:i, itemId:String(i),
    question:{...draft.question, id:'q'+i, stem:'问题 '+(i+1), material:revisionId ? {
      id:'passage', revisionId, passage:'原文 '+revisionId, assetIds:[], contentFormat:'PLAIN_TEXT',
    } : null},
  }))
  const state = initialState(snapshot,true)
  saveTrial(state,true)
  const session = new PracticeSession(state,new Map())
  render(<Quiz session={session} prefs={getPreferences()} settings={vi.fn()} onExit={vi.fn()} onRecords={vi.fn()} practice={vi.fn()}/>)
  return session
}

it('阅读题区分本篇小题与全卷题号，组内跳转保留材料和草稿，答题卡可跨组跳转', () => {
  const session = readingQuiz([null,'a','a','a',null],1)
  try {
    const passage = screen.getByText('原文 a')
    expect(screen.getByText('第 2–4 题共用')).toBeTruthy()
    expect(screen.getByText('本篇第 1 小题')).toBeTruthy()
    expect(screen.getByRole('button',{name:'上一题'})).toBeTruthy()
    fireEvent.click(screen.getByText('两种'))
    fireEvent.click(screen.getByRole('button',{name:'下一小题'}))
    expect(screen.getByText('本篇第 2 小题')).toBeTruthy()
    expect(screen.getByText('原文 a')).toBe(passage)
    const nav = within(screen.getByRole('navigation',{name:'阅读材料的小题导航'}))
    expect(nav.getByRole('button',{name:'第 2 小题，全卷第 3 题，未答'}).getAttribute('aria-current')).toBe('step')
    fireEvent.click(nav.getByRole('button',{name:'第 1 小题，全卷第 2 题，已答'}))
    expect(screen.getByText('问题 2')).toBeTruthy()
    expect(screen.getByRole('radio',{name:/两种/}).getAttribute('aria-checked')).toBe('true')
    expect(screen.queryByText('这是解析')).toBeNull()
    fireEvent.click(screen.getByRole('button',{name:'答题卡'}))
    const card = within(screen.getByRole('dialog'))
    expect(card.getByText('阅读材料')).toBeTruthy()
    fireEvent.click(card.getByRole('button',{name:/第 4 题，阅读材料，第 3 小题/}))
    fireEvent.click(screen.getByRole('button',{name:'下一题'}))
    expect(screen.getByText('问题 5')).toBeTruthy()
    expect(screen.queryByText('原文 a')).toBeNull()
  } finally { session.dispose() }
})

it('同一材料的不同修订各自编号，题号不连续时只跳到本次选中的小题', () => {
  const session = readingQuiz(['a','b',null,'a'],0)
  try {
    expect(screen.getByText('本次共 2 小题')).toBeTruthy()
    const nav = within(screen.getByRole('navigation',{name:'阅读材料 1的小题导航'}))
    expect(nav.getAllByRole('button')).toHaveLength(2)
    fireEvent.click(nav.getByRole('button',{name:/第 2 小题，全卷第 4 题/}))
    expect(screen.getByText('问题 4')).toBeTruthy()
    fireEvent.click(screen.getByRole('button',{name:'上一题'}))
    fireEvent.click(screen.getByRole('button',{name:'上一题'}))
    expect(screen.getByText('原文 b')).toBeTruthy()
    expect(screen.getByText('本次选中 1 小题')).toBeTruthy()
  } finally { session.dispose() }
})

it('43 道交错题型按发卷位置显示，侧栏、弹窗与报告跳转使用同一题号', async () => {
  const judges = new Set([2,13,14,19,20,25,26,27,30,33])
  const issued: Item[] = Array.from({length:43}, (_,position) => ({
    ...draft, itemId:'i'+position, position,
    question:{...draft.question, id:'q'+(43-position), stem:'题干 '+(position+1),
      type:judges.has(position+1) ? 'TRUE_FALSE' : 'SINGLE_CHOICE'},
  }))
  const snapshot: Snapshot = {
    ...mixedSnapshot(), feedback:'AFTER_FINISH',
    configuration:{mode:'test', order:'RANDOM', count:43, timeLimitSeconds:null},
    items:issued.slice().reverse(),
    offlineGrading:issued.map(({itemId}) => ({itemId,correctValue:false,correctAnswer:['B']})),
  }
  const state = initialState(snapshot,true)
  saveTrial(state,true)
  const session = new PracticeSession(state,getRules(snapshot))
  const checkNumbers = (scope: HTMLElement) => {
    const buttons = within(scope).getAllByRole('button',{name:/^第 \d+ 题/})
    expect(buttons.map(b => b.textContent)).toEqual(issued.map(q => String(q.position+1)))
    return buttons
  }
  try {
    render(<Quiz session={session} prefs={getPreferences()} settings={vi.fn()} onExit={vi.fn()} onRecords={vi.fn()} practice={vi.fn()}/>)
    expect(screen.getByText('题干 1')).toBeTruthy()
    fireEvent.click(checkNumbers(screen.getByRole('complementary'))[1])
    expect(screen.getByText('题干 2')).toBeTruthy()
    fireEvent.click(screen.getByRole('radio',{name:/错误/}))
    fireEvent.click(screen.getByRole('button',{name:'标记'}))
    fireEvent.click(screen.getByRole('button',{name:'答题卡'}))
    const card = checkNumbers(screen.getByRole('dialog'))
    expect(card[1].getAttribute('aria-current')).toBe('step')
    expect(card[1].getAttribute('aria-label')).toBe('第 2 题，已答，已标记')
    fireEvent.click(card[42])
    expect(screen.getByText('题干 43')).toBeTruthy()
    fireEvent.click(screen.getByRole('button',{name:'上一题'}))
    expect(screen.getByText('题干 42')).toBeTruthy()
    fireEvent.click(screen.getByRole('button',{name:'交卷'}))
    fireEvent.click(screen.getByRole('button',{name:'确认交卷'}))
    await screen.findByText('练习报告')
    const report = checkNumbers(screen.getByRole('main'))
    expect(report[1].getAttribute('aria-label')).toBe('第 2 题，答对，已标记')
    fireEvent.click(report[1])
    expect(screen.getByText('题干 2')).toBeTruthy()
    expect(session.getState().items[1].question.id).toBe('q42')
  } finally {session.dispose()}
})

it('答对后手动标记当前题会取消自动下一题', () => {
  vi.useFakeTimers()
  const snapshot = mixedSnapshot()
  snapshot.offlineGrading = [{itemId:'1',correctAnswer:['B']},{itemId:'2'}]
  const state = initialState(snapshot,true)
  saveTrial(state,true)
  const session = new PracticeSession(state,getRules(snapshot))
  try {
    render(<Quiz session={session} prefs={{...getPreferences(),autoNextWhenCorrect:true}} settings={vi.fn()} onExit={vi.fn()} onRecords={vi.fn()} practice={vi.fn()}/>)
    fireEvent.click(screen.getByText('两种'))
    expect(session.getState().items[0].outcome).toBe('CORRECT')
    fireEvent.click(screen.getByRole('button',{name:'标记'}))
    act(() => { vi.advanceTimersByTime(900) })
    expect(session.getState().currentIndex).toBe(0)
    expect(session.getState().items[0].marked).toBe(true)
  } finally {session.dispose(); vi.useRealTimers()}
})

it('同场客观错题与自评需复习的简答题用各自的重练范围', () => {
  const practice = vi.fn()
  const state = initialState(mixedSnapshot(),false)
  state.summary = {totalCount:2,answeredCount:2,
    objective:{count:1,answered:1,correct:0,wrong:1,unanswered:0,accuracy:0,score:0},
    shortAnswer:{count:1,answered:1,correct:0,wrong:1,rated:1,unrated:0}}
  render(<Report state={state} exit={vi.fn()} records={vi.fn()} go={vi.fn()} practice={practice}/>)
  fireEvent.click(screen.getByRole('button',{name:'客观错题重练'}))
  expect(practice).toHaveBeenLastCalledWith(expect.objectContaining({selectionKind:'WRONG',collectionChip:'all',questionIds:['one']}))
  fireEvent.click(screen.getByRole('button',{name:'简答错题重练'}))
  expect(practice).toHaveBeenLastCalledWith(expect.objectContaining({selectionKind:'WRONG',collectionChip:'subjective',questionIds:['two']}))
})

it('即时反馈时翻题按钮紧跟选项，切题再返回可在按钮下方查看解析', () => {
  const snapshot = mixedSnapshot()
  snapshot.offlineGrading = [{itemId:'1',correctAnswer:['B'],explanation:'这是解析'},{itemId:'2'}]
  const state = initialState(snapshot,true)
  saveTrial(state,true)
  const session = new PracticeSession(state,getRules(snapshot))
  try {
    render(<Quiz session={session} prefs={getPreferences()} settings={vi.fn()} onExit={vi.fn()} onRecords={vi.fn()} practice={vi.fn()}/>)
    expect(screen.queryByText('这是解析')).toBeNull()
    fireEvent.click(screen.getByText('两种'))
    const prev = screen.getByRole('button',{name:'上一题'})
    const next = screen.getByRole('button',{name:'下一题'})
    const analysis = screen.getByRole('heading',{name:'试题详解'})
    const order = [...screen.getAllByRole('radio'), prev, next, analysis]
    order.slice(1).forEach((el,i) => {
      const before = order[i]
      expect(before.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING,
        `「${before.textContent}」应在「${el.textContent}」前面`).toBeTruthy()
    })
    fireEvent.click(next)
    expect(screen.queryByText('这是解析')).toBeNull()
    fireEvent.click(screen.getByRole('button',{name:'上一题'}))
    expect(screen.getByText('这是解析')).toBeTruthy()
  } finally { session.dispose() }
})

it('网络暂停时只显示可用的返回和重试操作', () => {
  const session = new PracticeSession({...initialState(mixedSnapshot(),false),paused:true,error:'连接中断'},new Map())
  try {
    render(<Quiz session={session} prefs={getPreferences()} settings={vi.fn()} onExit={vi.fn()} onRecords={vi.fn()} practice={vi.fn()}/>)
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getAllByRole('button').map(b => b.textContent)).toEqual(['返回','重试'])
  } finally { session.dispose() }
})

it('答题卡可跳转，交卷会提示未答数，交卷后可回看解析和重练原范围', async () => {
  const snapshot:Snapshot = {
    id:'trial',createdAt:new Date().toISOString(),questionBankId:'b',feedback:'AFTER_FINISH',
    configuration:{mode:'test',order:'RANDOM',count:2,chapterIds:['c'],timeLimitSeconds:null},
    items:[{...draft,itemId:'1'}, {...draft,itemId:'2',question:{...draft.question,id:'two',stem:'另一个问题'}}],
    offlineGrading:[{itemId:'1',correctAnswer:['B'],explanation:'交卷后的解析'},{itemId:'2',correctAnswer:['A']}],
  }
  const state = initialState(snapshot,true)
  saveTrial(state,true)
  const session = new PracticeSession(state,getRules(snapshot))
  let next
  try {
    render(<Quiz session={session} prefs={getPreferences()} settings={()=>{}} onExit={()=>{}} onRecords={()=>{}} practice={o=>{next=o}}/>)
    fireEvent.click(screen.getByText('两种'))
    expect(screen.queryByText('交卷后的解析')).toBeNull()
    fireEvent.click(screen.getByRole('button',{name:/第 2 题/}))
    expect(screen.getByText('另一个问题')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button',{name:'交卷'})[0])
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getByText(/还有 1 题未答/)).toBeTruthy()
    fireEvent.click(dialog.getByRole('button',{name:'确认交卷'}))
    expect(await screen.findByText('练习报告')).toBeTruthy()
    fireEvent.click(screen.getByRole('button',{name:'查看解析'}))
    expect(screen.getByText('交卷后的解析')).toBeTruthy()
    fireEvent.click(screen.getByRole('button',{name:'返回报告'}))
    fireEvent.click(screen.getByRole('button',{name:'再练一次'}))
    expect(next).toMatchObject({chapterIds:['c'],questionBankId:'b',mode:'test'})
  } finally {session.dispose()}
})
