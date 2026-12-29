import { useState } from 'react'
import { ArrowLeftRight, BookOpen, ChevronDown, ChevronRight, FileText, Layers, ListOrdered, NotebookPen, Play, Settings2, Shuffle, Timer } from 'lucide-react'
import { allPages, api, deviceId } from './api'
import { trialRecords, type PracticeOptions } from './practice'
import { SubjectPicker } from './SubjectPicker'
import type { Bank, Chapter, Filters, Page, Scope, Subject } from './types'
import { Status, useResource } from './useResource'
import './catalog.css'

type Configure = (scope: Scope, mode?: Partial<PracticeOptions>, banks?: Bank[]) => void
type Pending = {id: string; questionBankId: string; status: string; finishIntent?: boolean}
const modes = [
  {label:'顺序练习', detail:'顺序出题，逐题巩固', Icon:ListOrdered, preset:{mode:'practice',order:'order'}},
  {label:'随机练习', detail:'打乱题序，查漏补缺', Icon:Shuffle, preset:{mode:'practice',order:'random'}},
  {label:'模拟考试', detail:'限时作答，交卷后看成绩', Icon:Timer, preset:{mode:'test',duration:45,count:'ALL'}},
  {label:'背题模式', detail:'直接查看答案和解析', Icon:BookOpen, preset:{mode:'view'}},
] as const

function BankCount({ total, answered }: { total: number; answered?: number }) {
  return <span className="bank-count">{!!answered && <>已练 {answered} / </>}{total} 题</span>
}

function BankList({ bank, configure, expanded }: { bank: Bank; configure: Configure; expanded: boolean }) {
  const [open, setOpen] = useState(expanded && bank.chapterCount !== 0)
  const chapters = useResource(open || bank.chapterCount == null ? bank.id : '', signal => api<Chapter[]>('/question-banks/'+bank.id+'/chapters',{signal}))
  const chapterCount = chapters.value?.length ?? bank.chapterCount
  const launch = (chapter?: Chapter) => configure({
    questionBankId:bank.id, title:chapter?.name || bank.name, count:chapter?.questionCount ?? bank.activeQuestionCount,
    ...(chapter && {chapterIds:[chapter.id]}),
  })
  const title = bank.textbook || bank.description || undefined
  const count = <BankCount total={bank.activeQuestionCount} answered={bank.progress?.answeredCount}/>
  if (chapterCount === 0) return <section className="bank">
    <button className="bank-bar bank-direct" title={title} onClick={() => launch()}>
      <FileText size={18}/><span className="bank-name">{bank.name}</span>
      {count}
      <span className="bank-link">练习<ChevronRight size={15}/></span>
    </button>
  </section>
  return <section className="bank">
    <div className="bank-bar">
      <button className="bank-head" title={title} aria-expanded={open} onClick={() => setOpen(!open)}>
        <BookOpen size={18}/><span className="bank-name">{bank.name}</span>
        <span className="bank-toggle">{chapterCount != null && chapterCount + ' 章'}<ChevronDown size={15}/></span>
        {count}
      </button>
      <button className="bank-link" onClick={() => launch()}>整库练习<ChevronRight size={15}/></button>
    </div>
    {open && (!chapters.value ? <Status {...chapters}/> :
      <ol className="chapter-list">{chapters.value.map((c,i) =>
        <li key={c.id}>
          <button disabled={!c.questionCount} onClick={() => launch(c)}>
            <span className="chapter-index">{String(i + 1).padStart(2,'0')}</span>
            <span className="chapter-name">{c.name}</span>
            <BankCount total={c.questionCount} answered={c.progress?.answeredCount}/>
            <span className="bank-link">练习<ChevronRight size={15}/></span>
          </button>
        </li>)}</ol>)}
  </section>
}

export type CatalogSelection = {id: string; filters: Filters}
export function Catalog({ loggedIn, selection, onSelect, configure, onResume, onSettings }: {
  loggedIn: boolean; selection: CatalogSelection; onSelect: (s:CatalogSelection)=>void
  configure: Configure; onResume: (id:string)=>void; onSettings: ()=>void
}) {
  const [picker,setPicker] = useState(false)
  const {id, filters} = selection
  const subjects = useResource(JSON.stringify([loggedIn,filters,id]), signal =>
    allPages<Subject>('/subjects',{...filters,includeProgress:loggedIn || undefined},signal))
  const subject = subjects.value?.find(s => s.id === id) || subjects.value?.[0]
  const banks = useResource(subject ? JSON.stringify([loggedIn,filters,subject.id]) : '', signal =>
    allPages<Bank>('/question-banks',{...filters,subjectId:subject!.id,includeProgress:loggedIn || undefined},signal))
  const recent = useResource<Pending[]>(loggedIn ? 'online' : 'trial', async signal => loggedIn
    ? (await api<Page<Pending>>('/me/recent-learning?deviceId='+deviceId(),{signal})).items : trialRecords())
  const pending = recent.value?.find(r => r.status === 'IN_PROGRESS' && !r.finishIntent && banks.value?.some(b => b.id === r.questionBankId))
  const launch = (mode?: Partial<PracticeOptions>) => {
    if (banks.value?.length && subject) configure({title:subject.name,questionBankId:banks.value[0].id,
      count:subject.questionCount,...(banks.value.length > 1 && {questionBankIds:banks.value.map(b => b.id)})},mode,banks.value)
  }
  const disabled = !banks.value?.length
  const singleBank = banks.value?.length === 1
  return <>
    {picker && <SubjectPicker active={subject?.id} filters={filters} close={() => setPicker(false)} pick={(id,filters) => {
      onSelect({id,filters}); setPicker(false)
    }}/>}
    {!subjects.value ? <Status {...subjects}/> : !subject ? <div className="status panel">当前范围没有可用题库<button className="btn" onClick={() => setPicker(true)}>切换科目</button></div> : <>
      <section className="cover">
        <div className="cover-copy">
          <h1>{subject.name}</h1>
          <div className="subject-meta">
            <span><Layers/>{subject.bankCount} 个题库</span><span><FileText/>{subject.questionCount} 道题</span>
            {loggedIn && subject.progress && <span><NotebookPen/>已练 {subject.progress.answeredCount} 题</span>}
          </div>
          <div className="cover-buttons">
            <button className="btn primary" disabled={disabled} onClick={() => pending ? onResume(pending.id) : launch()}>
              <Play size={15} fill="currentColor"/>{pending ? '继续练习' : '开始练习'}
            </button>
            <button className="btn switch-subject" onClick={() => setPicker(true)}><ArrowLeftRight size={16}/>切换科目</button>
          </div>
        </div>
      </section>
      <div className="catalog-grid">
        <section className="panel directory">
          <header className="catalog-title"><h2>题库目录</h2>
            {!!banks.value && banks.value.length > 1 && <button className="bank-action" onClick={() => launch()}><Layers size={16}/>联合练习</button>}
          </header>
          {!banks.value ? <Status {...banks}/> : banks.value.length
            ? banks.value.map(b => <BankList key={b.id} bank={b} configure={configure} expanded={singleBank}/>)
            : <p className="status">当前科目暂无题库，请切换科目。</p>}
        </section>
        <aside className="panel modes">
          <header className="catalog-title"><h2>练习模式</h2><button className="icon-btn" aria-label="答题偏好" title="答题偏好" onClick={onSettings}><Settings2 size={20}/></button></header>
          {modes.map(({label,detail,Icon,preset},i) => <button key={label} className={'mode-row mode-'+i} disabled={disabled} onClick={() => launch(preset)}>
            <span className="mode-icon"><Icon size={23} strokeWidth={2.1}/></span>
            <span><strong>{label}</strong><small>{detail}</small></span>
            <ChevronRight size={17}/>
          </button>)}
        </aside>
      </div>
    </>}
  </>
}
