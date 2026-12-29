import { useRef, useState } from 'react'
import { Check, CircleX, RotateCcw, Search } from 'lucide-react'
import { allPages } from './api'
import { DirectorySelect } from './DirectorySelect'
import { Modal } from './Modal'
import { Status, useResource } from './useResource'
import type { Filters, Named, Subject } from './types'
import './subject-picker.css'

const grades = ['大一','大二','大三','大四','已毕业'].map((name,i) => ({id:String(i+1),name}))

export function SubjectPicker({ filters, active, close, pick }: {
  filters: Filters
  active?: string
  close: () => void
  pick: (id:string, filters:Filters) => void
}) {
  const [draft,setDraft] = useState(filters)
  const [keyword,setKeyword] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const colleges = useResource('colleges', signal => allPages<Named>('/colleges',{},signal))
  const majors = useResource(draft.collegeId || '', signal => allPages<Named>('/colleges/'+draft.collegeId+'/majors',{},signal))
  const subjects = useResource(JSON.stringify(draft), signal => allPages<Subject>('/subjects',draft,signal))
  const rows = subjects.value?.filter(s => s.name.toLowerCase().includes(keyword.trim().toLowerCase()))
  const filtered = !!(draft.collegeId || draft.majorId || draft.grade)
  function reset() {
    setDraft({})
    setKeyword('')
  }
  return <Modal title="切换科目" onClose={close} width={688}>
    <div className="subject-picker">
      <div className="scope-selectors">
        <DirectorySelect label="学院" value={draft.collegeId} items={colleges.value}
          change={collegeId => {
            if (draft.collegeId !== collegeId) setDraft({collegeId,grade:draft.grade})
          }}/>
        <DirectorySelect key={draft.collegeId} label="专业" value={draft.majorId} items={majors.value}
          disabled={!draft.collegeId} change={majorId => setDraft({...draft,majorId})}/>
      </div>
      {colleges.error && <Status {...colleges}/>}
      {majors.error && <Status {...majors}/>}
      <div className="scope-options" role="group" aria-label="年级">
        <span>年级</span>
        <button aria-label="不选年级" aria-pressed={!draft.grade} onClick={() => setDraft({...draft,grade:undefined})}>不选年级</button>
        {grades.map(grade => <button key={grade.id} aria-pressed={draft.grade===grade.id}
          onClick={() => setDraft({...draft,grade:grade.id})}>{grade.name}</button>)}
      </div>
      <div className="scope-search">
        <Search size={18}/>
        <input ref={input} type="search" aria-label="查找科目" placeholder="搜索科目名称" value={keyword}
          onChange={event => setKeyword(event.target.value)}
          onKeyDown={event => {
            if (event.key==='Enter' && !event.nativeEvent.isComposing && rows?.length===1) pick(rows[0].id,draft)
          }}/>
        {keyword && <button className="icon-btn" aria-label="清空关键词" onClick={() => {
          setKeyword(''); input.current?.focus()
        }}><CircleX size={17}/></button>}
      </div>
      <div className="scope-summary">
        <h3 aria-live="polite">{filtered ? '可选科目' : '通用科目'}{rows && <span>{rows.length}</span>}</h3>
        <button onClick={reset} disabled={!filtered && !keyword}><RotateCcw size={14}/>重置筛选</button>
      </div>
      {!rows ? <Status {...subjects}/> : rows.length ?
        <div className="scope-results">
          {rows.map(s => <button className="scope-subject" aria-pressed={s.id === active} key={s.id} onClick={() => pick(s.id,draft)}>
            <span className="scope-book" aria-hidden="true"/>
            <strong>{s.name}</strong>
            {filtered && s.categories?.length === 0 && <small>通用</small>}
            <span className="scope-count">{s.questionCount} 题</span>
            {s.id === active && <Check size={17} strokeWidth={2.6}/>}
          </button>)}
        </div> : <div className="scope-empty" role="status">
          <strong>没有找到匹配的科目</strong>
          <span>请更换关键词或调整学院、专业和年级</span>
        </div>}
    </div>
  </Modal>
}
