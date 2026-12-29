import { useRef, useState } from 'react'
import { ArrowRight, ArrowUpDown, BookOpen, ChevronDown, ChevronUp, Layers, RotateCw, Star } from 'lucide-react'
import { inlineImageIds, parseContent, plainText } from '@qanda/content-format'
import { api, query } from '../api'
import { Content, DocumentContent } from '../Content'
import { questionNames } from '../QuestionBody'
import { fontPx, getPreferences } from '../account/preferences'
import { Modal } from '../Modal'
import { SelectMenu } from '../SelectMenu'
import type { Question } from '../practice/types'
import type { Page, Scope } from '../types'
import { answerText, availableForPractice, buildScope, dateLabel, type Chip, type CollectionKind, type CollectionRow, type CollectionSummary } from './model'
import { Notebook, Pagination, Pending, useRead } from './shared'

const tabs: Record<CollectionKind, [Chip, string, keyof CollectionSummary][]> = {
  WRONG: [['all', '客观错题', 'total'], ['repeat', '反复错', 'repeatCount'], ['recent', '近 7 天', 'recentCount'], ['subjective', '主观待复习', 'subjectiveCount']],
  FAVORITE: [['all', '全部收藏', 'total'], ['pending', '待练习', 'pendingCount'], ['practiced', '已练习', 'practicedCount']],
}

function excerpt(row: CollectionRow) {
  if (row.type === 'MARKDOWN') return plainText(parseContent(row.stem, 'DOCUMENT')).trim() || '查看文档'
  const text = plainText(parseContent(row.stem, row.contentFormat)).replace(/\{\{\d+\}\}/g, '______')
  return text.trim() || '查看完整题目'
}

function Explanation({ row, reveal }: { row: CollectionRow; reveal: boolean }) {
  const [show, setShow] = useState(reveal)
  const detail = useRead<Question>('/questions/' + row.questionId + '?includeAnswers=true')
  const q = detail.data
  if (!q) return <Pending {...detail}/>
  if (q.type === 'MARKDOWN') return <div className="rv-detail" style={{ fontSize: fontPx[getPreferences().fontSize] }}>
    <DocumentContent question={q}/>
  </div>
  const format = q.contentFormat
  const stemImages = inlineImageIds([q.stem], format)
  const embedded = inlineImageIds([...q.options.map(o => o.content), q.explanation ?? '', q.referenceAnswer ?? '', ...(q.scoringPoints ?? [])], format)
  return <article className="rv-detail" style={{ fontSize: fontPx[getPreferences().fontSize] }}>
    {q.material && <section className="rv-material">
      <h3>阅读材料</h3>
      <Content text={q.material.passage} format={q.material.contentFormat} assetIds={q.material.assetIds}/>
    </section>}
    <Content text={q.stem} format={format} assetIds={q.assetIds.filter(id => stemImages.includes(id) || !embedded.includes(id))}/>
    {q.options.length > 0 && <ol className="rv-options">
      {q.options.map(o => <li className={show && q.correctAnswer?.includes(o.key) ? 'rv-correct' : ''} key={o.key}>
        <span>{o.key}</span><Content text={o.content} format={format} assetIds={q.assetIds} attachments={false}/>
      </li>)}
    </ol>}
    {show ? <section className="rv-solution">
      <h3>{q.type === 'SHORT_ANSWER' ? '参考答案' : '正确答案'}</h3>
      <Content text={answerText(q)} format={q.type === 'SHORT_ANSWER' ? format : 'PLAIN_TEXT'} assetIds={q.assetIds} attachments={false}/>
      {!!q.scoringPoints?.length && <><h3>得分要点</h3><ul>
        {q.scoringPoints.map((text, i) => <li key={i}><Content text={text} format={format} assetIds={q.assetIds} attachments={false}/></li>)}
      </ul></>}
      {q.explanation && <><h3>试题详解</h3><Content text={q.explanation} format={format} assetIds={q.assetIds} attachments={false}/></>}
    </section> : <button className="btn" onClick={() => setShow(true)}>查看答案与解析</button>}
  </article>
}

function Unsave({ row, onClose, onSuccess }: { row: CollectionRow; onClose: () => void; onSuccess: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function remove() {
    setError('')
    setBusy(true)
    try {
      await api('/me/favorites/' + row.questionId, { method: 'DELETE' })
      onSuccess()
    } catch (e) {
      setError(e instanceof Error ? e.message : '取消收藏失败，请重试')
      setBusy(false)
    }
  }
  return <Modal title="取消收藏这道题？" onClose={() => { if (!busy) onClose() }} width={420}>
    <p className="rv-excerpt">{excerpt(row)}</p>
    {error && <p role="alert" className="rv-notice">{error}</p>}
    <div className="rv-actions">
      <button className="btn" onClick={onClose} disabled={busy}>保留收藏</button>
      <button className="btn primary" onClick={remove} disabled={busy}>{busy ? '处理中…' : '取消收藏'}</button>
    </div>
  </Modal>
}

interface CollectionProps {
  kind: CollectionKind
  onPractice: (scope: Scope) => void
}

export function Collection({ kind, onPractice }: CollectionProps) {
  const wrong = kind === 'WRONG'
  const [chip, setChip] = useState<Chip>('all')
  const [sort, setSort] = useState(wrong ? 'urgent' : 'recent')
  const [subjectId, setSubject] = useState('')
  const [bankId, setBank] = useState('')
  const [page, setPage] = useState(1)
  const [expanded, setExpanded] = useState('')
  const [removing, setRemoving] = useState<CollectionRow>()
  const [revision, setRevision] = useState(0)
  const ref = useRef<HTMLDivElement>(null)

  const summary = useRead<CollectionSummary>(query('/me/question-collections/summary', { kind }), revision)
  const results = useRead<Page<CollectionRow>>(query(wrong ? '/me/wrong-questions' : '/me/favorites', {
    chip, sort, subjectId, questionBankId: bankId, page, pageSize: 10,
  }), revision)
  const list = results.data
  const filters = summary.data
  const allFacets = [...(filters?.facets ?? []), ...(filters?.subjectiveFacets ?? [])]
  const subjects = new Map(allFacets.map(f => [f.subjectId, f.subjectName]))
  const banks = new Map(allFacets.filter(f => !subjectId || subjectId === f.subjectId).map(f => [f.questionBankId, f.questionBankName]))
  const facets = (chip === 'subjective' ? filters?.subjectiveFacets : filters?.facets) ?? []
  // 分页时按服务端给出的可练题数选库。历史条目可以保留，已下架题库不能发卷。
  const complete = list && list.total === list.items.length
  const eligible = facets.filter(f => (!subjectId || subjectId === f.subjectId) &&
    (!bankId || bankId === f.questionBankId) && availableForPractice(f, chip) > 0)
  const candidates = complete ? list.items.filter(row => row.available) : eligible
  const count = complete ? candidates.length : eligible.reduce((sum, f) => sum + availableForPractice(f, chip), 0)
  const scope = list && buildScope(kind, chip, candidates, count)
  const resetPage = (n = 1) => { setExpanded(''); setPage(n) }
  function removed() {
    setRemoving(undefined)
    if (list?.total === 1) {
      setSubject('')
      setBank('')
    }
    resetPage(page > 1 && list?.items.length === 1 ? page - 1 : page)
    setRevision(v => v + 1)
  }

  return <div className="panel rv-list" ref={ref}>
    <div className="rv-line rv-toolbar">
      <div className="rv-tabs" role="group" aria-label="题目筛选">
        {tabs[kind].map(([key, label, metric]) => {
          const count = filters?.[metric]
          return <button key={key} aria-pressed={chip === key} onClick={() => { setChip(key); if (key === 'subjective') setSort('recent'); resetPage() }}>
            {label}{!subjectId && !bankId && typeof count === 'number' && <span>{count}</span>}
          </button>
        })}
      </div>
      <button aria-label="刷新列表" className="icon-btn" onClick={() => { resetPage(); setRevision(v => v + 1) }}><RotateCw size={16}/></button>
    </div>
    {summary.error && <Pending {...summary}/>}
    <div className="rv-filters">
      <SelectMenu label="筛选科目" icon={BookOpen} value={subjectId} filtered={!!subjectId}
        search={subjects.size > 6 ? '科目' : undefined}
        choices={[{value:'',label:'全部科目'}, ...Array.from(subjects, ([value,label]) => ({value,label}))]}
        onChange={id => { setSubject(id); setBank(''); resetPage() }}/>
      <SelectMenu label="筛选题库" icon={Layers} value={bankId} filtered={!!bankId}
        search={banks.size > 6 ? '题库' : undefined}
        choices={[{value:'',label:'全部题库'}, ...Array.from(banks, ([value,label]) => ({value,label}))]}
        onChange={id => { setBank(id); resetPage() }}/>
      <SelectMenu label="排序方式" icon={ArrowUpDown} value={sort}
        choices={[
          ...(wrong && chip !== 'subjective' ? [{value:'urgent',label:'最需复习'}] : []),
          {value:'recent',label:wrong ? '最近更新' : '最近收藏'},
          ...(!wrong ? [{value:'old',label:'最早收藏'}] : []),
        ]}
        onChange={next => { setSort(next); resetPage() }}/>
      {list && <span className="rv-total">共 {list.total} 题</span>}
      {scope ? <button className="btn primary" onClick={() => onPractice(scope)}>
        {wrong ? chip === 'subjective' ? '复习简答题' : '错题重练' : '练习收藏'}<ArrowRight size={16}/>
      </button> : !!list?.total && !!candidates.length && <span className="rv-help">请先选择同一科目或题库再练习</span>}
    </div>

    {!list ? <Pending {...results}/> : !list.items.length ? <div className="rv-empty">
      <Notebook saved={!wrong}/>
      <h2>{subjectId || bankId || chip !== 'all' ? '当前筛选下没有题目' : wrong ? '暂无客观错题' : '还没有收藏'}</h2>
      {subjectId || bankId || chip !== 'all' ? <button className="btn" onClick={() => { setChip('all'); setSubject(''); setBank(''); resetPage() }}>重置筛选</button>
        : <p>{wrong ? '练习中答错的客观题会自动加入这里。' : '在答题时点亮星标，就能随时回看这道题。'}</p>}
    </div> : <>
      <ul className="rv-questions">
        {list.items.map(row => {
          const open = expanded === row.questionId
          const one = row.available && buildScope(kind, chip, [row], 1, row.questionId)
          const caption = !row.available ? '暂不可练' : row.type === 'MARKDOWN' ? (row.practiced ? '已读' : '未读') : !wrong ? (row.practiced ? '已练习' : '待练习')
            : chip === 'subjective' ? '待复习' : '错 ' + row.wrongCount + ' 次'
          return <li key={row.questionId} className={open ? 'rv-expanded' : ''}>
            <div className="rv-question-bar">
              <span className="rv-kind">{questionNames[row.type]}</span>
              <span className={wrong && row.available ? 'rv-error-count' : ''}>{caption}</span>
              <span className="rv-source">{[row.subjectName, row.questionBankName].filter(Boolean).join(' · ')}</span>
              <time>{dateLabel(row.lastPracticedAt ?? row.createdAt)}</time>
              {!wrong && <button className="icon-btn rv-star" title="取消收藏" aria-label="取消收藏" onClick={() => setRemoving(row)}>
                <Star fill="currentColor" size={18}/>
              </button>}
            </div>
            <button className="rv-toggle" disabled={!row.available} aria-expanded={open}
              onClick={() => setExpanded(open ? '' : row.questionId)}>
              {open ? <span>收起详情</span> : <span className="rv-excerpt">{excerpt(row)}</span>}
              {row.available && (open ? <ChevronUp size={17}/> : <ChevronDown size={17}/>)}
            </button>
            {open && <div className="rv-read">
              <Explanation row={row} reveal={wrong}/>
              {one && <button className="rv-link" onClick={() => onPractice(one)}>{row.type === 'MARKDOWN' ? '阅读文档' : '单题练习'}<ArrowRight size={15}/></button>}
            </div>}
          </li>
        })}
      </ul>
      <Pagination {...list} change={n => { resetPage(n); ref.current?.scrollIntoView({ block: 'start' }) }}/>
    </>}
    {removing && <Unsave row={removing} onClose={() => setRemoving(undefined)} onSuccess={removed}/>}
  </div>
}
