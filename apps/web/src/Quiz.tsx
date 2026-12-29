import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { ArrowLeft, BookOpen, ChevronDown, ChevronLeft, ChevronRight, Clock3, Flag, Grid2X2, LoaderCircle, Settings2, Star, X } from 'lucide-react'
import { hasAnswer, type Session, type PracticeOptions, type Answer } from './practice'
import { fontPx, type Preferences } from './account/preferences'
import { api } from './api'
import { Content } from './Content'
import { QuestionBody, questionNames } from './QuestionBody'
import { AnswerCard, clock, ReadingNav, useDocumentProgress, useReadingGroups } from './AnswerCard'
import { Report } from './Report'
import { Modal } from './Modal'
import './quiz.css'

const modes = {test:'模拟考试',practice:'随机练习',order:'顺序练习',view:'背题模式'}

function passageRange(indices:number[]) {
  const first = indices[0]+1
  const last = indices[indices.length-1]+1
  if (first === last) return '第 '+first+' 题'
  if (last-first+1 === indices.length) return '第 '+first+'–'+last+' 题共用'
  return '本次共 '+indices.length+' 小题'
}

type QuizProps = {session:Session; prefs:Preferences; settings:()=>void; onExit:()=>void; onRecords:()=>void; practice:(options:PracticeOptions)=>void}
export function Quiz({session, prefs, settings, onExit, onRecords, practice}:QuizProps) {
  const state = useSyncExternalStore(session.subscribe, session.getState)
  const {currentIndex,items, mode,answeredCount, durationSeconds, timeLimitSeconds, finishing, paused} = state
  const review = state.status === 'SUBMITTED'
  const [detail,setDetail] = useState(false)
  const [modal,setModal] = useState<'finish'|'card'|'trial'>()
  const [leaving,setLeaving] = useState(false)
  const [message,setMessage] = useState('')
  const [favorites,setFavorites] = useState(new Set(state.favoriteQuestionIds))
  const [changing,setChanging] = useState(false)
  const advance = useRef<number>()
  const touch = useRef<{x:number;y:number}>()
  const item = items[currentIndex]
  const q = item.question
  const material = q.material
  const docs = useDocumentProgress(items)
  const groups = useReadingGroups(items)
  const group = groups[currentIndex]
  const prevLabel = docs.only ? '上一篇' : group && groups[currentIndex-1] === group ? '上一小题' : '上一题'
  const nextLabel = docs.only ? '下一篇' : group && groups[currentIndex+1] === group ? '下一小题' : '下一题'
  const view = mode === 'view'
  const report = review && !detail
  const last = currentIndex === items.length - 1
  const marked = favorites.has(q.id)
  const blocked = leaving || finishing || paused
  const confirm = !item.revealed && state.feedback === 'IMMEDIATE' && ['MULTIPLE_CHOICE','FILL_BLANK'].includes(q.type)
  const time = !review && timeLimitSeconds ? timeLimitSeconds - durationSeconds : durationSeconds
  const canAnswer = hasAnswer(item.answer)
  const clearAdvance = () => window.clearTimeout(advance.current)
  const open = (kind:typeof modal) => { clearAdvance(); setModal(kind) }
  const go = (i:number) => {
    if (i<0 || i>=items.length || blocked) return
    open(undefined)
    if (review) setDetail(true)
    session.go(i)
  }
  useLayoutEffect(() => { document.documentElement.scrollTop = 0 },[currentIndex,report])
  // Mark only the currently displayed document, after restoration and before any navigation.
  useLayoutEffect(() => {
    if (!blocked && !review && q.type === 'MARKDOWN') session.readDocument(item.itemId)
  },[session,item.itemId,q.type,blocked,review])
  useEffect(() => {
    if (state.status === 'CANCELLED') onExit()
    if (review || finishing) setModal(undefined)
  },[state.status,finishing])
  useEffect(() => () => window.clearTimeout(advance.current),[])
  useEffect(() => {
    if (!message) return
    const timer = window.setTimeout(() => setMessage(''),3000)
    return () => clearTimeout(timer)
  }, [message])
  const answer = (value?: Answer) => {
    if (blocked || view || review || item.revealed) return
    if (value) session.answer(value)
    else session.confirm()
    const next = session.getState().items[currentIndex]
    if (next.confirmed && prefs.autoNextWhenCorrect && next.outcome === 'CORRECT' && !last) {
      advance.current = window.setTimeout(() => {
        if (session.getState().currentIndex === currentIndex && !document.hidden && !document.querySelector('dialog[open]')) go(currentIndex+1)
      },800)
    }
  }
  useEffect(() => {
    if (blocked || modal || report) return
    const handle = (e:KeyboardEvent) => {
      if (e.altKey || e.metaKey || e.ctrlKey || e.isComposing || e.defaultPrevented || document.querySelector('dialog[open]')) return
      if ((e.target as HTMLElement)?.closest?.('input,textarea,select,pre,[contenteditable]')) return
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault()
        go(currentIndex+(e.key === 'ArrowLeft' ? -1 : 1))
      }
    }
    window.addEventListener('keydown',handle)
    return () => window.removeEventListener('keydown',handle)
  },[blocked,modal,report,currentIndex,review])
  async function exit() {
    clearAdvance()
    if (review && detail) { setDetail(false); return }
    setLeaving(true)
    try { await session.leave(); onExit() }
    catch(e) { setMessage((e as Error).message); setLeaving(false) }
  }
  async function favorite() {
    clearAdvance()
    if (state.guest) { open('trial'); return }
    if (changing) return
    setChanging(true)
    try {
      await api('/me/favorites/'+q.id,{method:marked?'DELETE':'PUT'})
      setFavorites(old => {
        const next = new Set(old)
        if (marked) next.delete(q.id); else next.add(q.id)
        return next
      })
    } catch (e) { setMessage((e as Error).message) }
    finally { setChanging(false) }
  }
  function submit() {
    open(undefined)
    void session.finish().catch(e => setMessage(e.message))
  }
  if (report) return <Report state={state} exit={onExit} go={go} records={onRecords} practice={practice}/>
  const finishLabel = view ? '结束背题' : docs.only ? '结束阅读' : '交卷'
  const unanswered = items.length - answeredCount - docs.unread
  const remaining = [unanswered > 0 && unanswered+' 题未答', docs.unread > 0 && docs.unread+' 篇文档未读'].filter(Boolean).join('、')
  const back = review ? '返回报告' : '保存退出'
  return <div className={'quiz' + (material ? ' has-material' : '') + (prefs.optionOutline ? ' outlined' : '')} style={{'--qsize':fontPx[prefs.fontSize]+'px'} as CSSProperties}>
    <header className="quiz-bar">
      <div className="container">
        <button className="back" disabled={blocked} onClick={exit} aria-label={back}><ArrowLeft size={19}/><span>{back}</span></button>
        <h1>{state.title}</h1>
        <span className="quiz-mode">{review ? q.type === 'MARKDOWN' ? '文档回看' : '答案解析' : modes[mode]}</span>
        <span className={'watch'+(timeLimitSeconds && time<=60 && !review?' urgent':'')}><Clock3 size={17}/>{clock(time)}</span>
        <button className="icon-btn" onClick={() => {clearAdvance();settings()}} aria-label="答题偏好"><Settings2 size={21}/></button>
        {!review && <button className="btn primary" disabled={blocked} onClick={() => open('finish')}>{finishLabel}</button>}
      </div>
    </header>
    <main className="container answer-desk">
      {material && group && <details key={material.revisionId} className="panel passage" open>
        <summary><BookOpen size={18}/>{group.title}<span>{passageRange(group.indices)}</span><ChevronDown size={17}/></summary>
        <Content text={material.passage} format={material.contentFormat} assetIds={material.assetIds}/>
      </details>}
      <section className="panel question-paper" onTouchStart={e => {
        const el = e.target as HTMLElement
        touch.current = prefs.swipeEnabled && e.touches.length === 1 && !el.closest('input, textarea, pre, .q-table, .q-image, .reading-nav, a')
          ? {x:e.touches[0].clientX,y:e.touches[0].clientY} : undefined
      }} onTouchEnd={e => {
        if (!touch.current || e.changedTouches.length !== 1) return
        const dx = e.changedTouches[0].clientX - touch.current.x
        const dy = e.changedTouches[0].clientY - touch.current.y
        touch.current = undefined
        if (Math.abs(dx) < 75 || Math.abs(dx) < Math.abs(dy)*2 || window.getSelection()?.toString()) return
        if (dx < 0 && confirm && canAnswer && prefs.swipeDraftAction === 'confirm') answer()
        else go(currentIndex+(dx>0?-1:1))
      }}>
        {group && <ReadingNav group={group} state={state} disabled={blocked} go={go}/>}
        <header className="paper-meta">
          <span className="type-tag">{questionNames[q.type]}</span>
          <span className="position">{group && '全卷 '}<strong>{currentIndex+1}</strong> / {items.length}</span>
          <div className="paper-tools">
            {!review && <button aria-pressed={item.marked} onClick={() => { clearAdvance(); session.mark() }} disabled={blocked}><Flag fill={item.marked?'currentColor':'none'}/>{item.marked?'已标记':'标记'}</button>}
            <button aria-pressed={marked} disabled={changing} onClick={favorite}><Star fill={marked?'currentColor':'none'}/>{marked?'已收藏':'收藏'}</button>
          </div>
        </header>
        <div className="paper-body">
          <QuestionBody item={item} onAnswer={answer} reading={view} disabled={blocked}>
            <nav className="pager" aria-label="题目导航">
              <button type="button" className="btn" disabled={currentIndex===0 || blocked} onClick={() => go(currentIndex-1)}><ChevronLeft size={17}/>{prevLabel}</button>
              <button type="button" className="btn primary" disabled={blocked || (confirm && !canAnswer)} onClick={() => {
                if (confirm) answer()
                else if (!last) go(currentIndex+1)
                else if (review) setDetail(false)
                else open('finish')
              }}>{confirm ? '确认答案' : last ? review ? '查看报告' : finishLabel : <>{nextLabel}<ChevronRight size={17}/></>}</button>
              {confirm && <button type="button" className="skip" disabled={blocked} onClick={() => last ? open('finish') : go(currentIndex+1)}>{last ? '交卷' : '跳过'}</button>}
              <button type="button" className="card-trigger" onClick={() => open('card')}><Grid2X2 size={18}/>答题卡</button>
            </nav>
          </QuestionBody>
          {review && q.type === 'SHORT_ANSWER' && item.outcome === 'SELF_RATED' && <div className="self-rate">
            <strong>这道题掌握了吗？</strong>
            {(['CORRECT','WRONG'] as const).map(v => <button key={v} className="btn" aria-pressed={item.selfAssessment===v}
              onClick={() => session.assess(item.itemId,v).catch(e => setMessage(e.message))}>{v==='CORRECT'?'已掌握':'还需复习'}</button>)}
          </div>}
        </div>
      </section>
      {!material && <aside className="panel card-aside"><AnswerCard state={state} go={go}/>
        {!review && !view && <div className="feedback-info">{q.type === 'MARKDOWN' ? '打开即已读，文档不计分' : state.feedback==='IMMEDIATE'?'即时反馈':'交卷后统一揭晓'}{state.guest && <span>游客试答</span>}</div>}
      </aside>}
    </main>
    {modal === 'card' && <Modal title="切换题目" onClose={() => open(undefined)}><AnswerCard state={state} go={go}/></Modal>}
    {modal === 'trial' && <Modal title="收藏题目" onClose={() => open(undefined)}>
      <p>收藏需要登录。游客试答只保存在本机，登录后开始新的练习即可收藏题目。</p>
      <div className="modal-actions"><button className="btn primary" onClick={() => open(undefined)}>继续试答</button></div>
    </Modal>}
    {modal === 'finish' && <Modal title={view || docs.only ? finishLabel : '准备交卷'} onClose={() => open(undefined)}>
      <p>{view ? '结束后本次背题不会计入成绩。'
        : docs.only ? (remaining ? '还有 '+remaining : '已阅读全部 '+docs.count+' 篇文档')+'，结束后可在学习记录中回看。'
        : (remaining ? '还有 '+remaining : '已完成全部 '+items.length+(docs.count ? ' 项' : ' 题'))+'，交卷后将无法修改答案。'}</p>
      {!view && items.some(i => hasAnswer(i.answer) && !i.confirmed) && <p className="draft-note">已填写的草稿会随试卷一起提交。</p>}
      <div className="modal-actions"><button className="btn" onClick={() => open(undefined)}>继续检查</button>
        <button className="btn primary" onClick={submit}>{view || docs.only ? '确认结束' : '确认交卷'}</button></div>
    </Modal>}
    {state.error && <Modal title="答题已暂停">
      <p role="alert">{state.error}</p><div className="modal-actions"><button className="btn" onClick={onExit}>返回</button>
        <button className="btn primary" onClick={() => session.retry().catch(e => setMessage(e.message))}>重试</button></div>
    </Modal>}
    {!state.error && (finishing || leaving) && <div className="busy"><span><LoaderCircle className="spin"/>{finishing?'正在提交…':'正在保存…'}</span></div>}
    {message && <div className="toast" role="alert">{message}<button onClick={() => setMessage('')} aria-label="关闭"><X size={16}/></button></div>}
  </div>
}
