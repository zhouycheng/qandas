import { useRef, useState } from 'react'
import { Alert, Button, Checkbox, Message, Modal, Spin, Tag } from '@arco-design/web-react'
import { IconArrowDown, IconArrowUp, IconDragDotVertical, IconToTop } from '@arco-design/web-react/icon'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ErrorState } from '../../components/error-state'
import { ApiError } from '../../gateways/api-error'
import { useAdminGateway } from '../../gateways/gateway-context'
import { moveBank } from '../../lib/bank-order'
import { publicationColors, publicationLabels } from '../../lib/recommendations'
import type { BankOrder, Subject } from '../../types/admin'
import { refreshWorkbench } from './workbench-data'

interface CourseBanksProps {
  course: Subject
  mode: 'order' | 'delete'
  onClose: () => void
  onSaved: () => void
}

export function CourseBanksModal({ course, mode, onClose, onSaved }: CourseBanksProps) {
  const gateway = useAdminGateway(), client = useQueryClient()
  const deleting = mode === 'delete'
  const [confirmed, setConfirmed] = useState(false)
  const [draft, setDraft] = useState<BankOrder['items']>()
  const [dragging, setDragging] = useState<number>()
  const [target, setTarget] = useState<number>()
  const list = useRef<HTMLOListElement>(null)
  // Keep the draft and the confirmation tied to the same snapshot until an explicit reload.
  const query = useQuery({
    queryKey: ['bank-order', course.id], queryFn: () => gateway.getBankOrder(course.id),
    gcTime: 0, refetchOnMount: 'always', refetchOnWindowFocus: false, refetchOnReconnect: false,
  })
  const items = draft ?? query.data?.items ?? []
  const changed = items.some((item, i) => item.id !== query.data?.items[i]?.id)
  const save = useMutation({
    mutationFn: (snapshot: string) => deleting
      ? gateway.deleteSubject(course.id, course.version, snapshot)
      : gateway.reorderBanks(course.id, items.map(item => item.id), snapshot),
    onSuccess: () => {
      onSaved()
      if (deleting) refreshWorkbench(client, course.id)
      else void client.invalidateQueries({ queryKey: ['question-banks'] })
      Message.success(deleting ? '课程已删除' : '题库顺序已保存')
    },
    onError: error => {
      if (error instanceof ApiError && [404, 409].includes(error.status)) refreshWorkbench(client)
    },
  })
  const conflict = save.error instanceof ApiError && [404, 409].includes(save.error.status)
  const listChanged = save.error instanceof ApiError && save.error.code === 'BANK_LIST_CHANGED'
  const canSave = !save.isPending && !query.isFetching && !query.error && !conflict && !!query.data &&
    (deleting ? course.status === 'INACTIVE' && (!items.length || confirmed) : changed)
  function reload() {
    setDraft(undefined)
    setConfirmed(false)
    save.reset()
    void query.refetch()
  }
  function move(from: number, to: number) {
    if (save.isPending || conflict) return
    setDraft(moveBank(items, from, to))
    requestAnimationFrame(() => list.current?.children[to]?.scrollIntoView({ block: 'nearest' }))
  }
  function endDrag() {
    setDragging(undefined)
    setTarget(undefined)
  }

  return <Modal visible className="course-banks-modal" style={{ width: deleting ? 480 : 600, maxWidth: 'calc(100vw - 24px)' }}
    title={deleting ? '删除课程' : '调整题库顺序'} maskClosable={false}
    onCancel={() => { if (!save.isPending) onClose() }} cancelButtonProps={{ disabled: save.isPending }}
    onOk={() => { if (canSave && query.data) save.mutate(query.data.snapshot) }}
    okText={deleting ? '删除课程' : '保存顺序'} cancelText="取消"
    okButtonProps={{ disabled: !canSave, status: deleting ? 'danger' : undefined }} confirmLoading={save.isPending}>
    {query.error ? <ErrorState message={query.error.message} onRetry={reload} />
      : query.isFetching || !query.data ? <div className="course-banks-loading"><Spin /></div>
      : <>
        {deleting ? <p className="course-banks-hint">确定删除「{course.name}」{items.length > 0 && <>及其全部 <strong>{items.length}</strong> 个题库</>}？删除后无法在后台恢复。学生已有的练习记录和成绩会保留。</p>
          : <>
            <div className="course-banks-summary"><strong>{course.name}</strong><span>共 {items.length} 个题库</span></div>
            <p className="course-banks-hint">{items.length < 2 ? '至少有两个题库时才能调整顺序。' : '拖动题库或用箭头调整顺序。保存后，学生会按此顺序看到可用的题库。'}</p>
          </>}
        {items.length > 0 && <ol ref={list} className={deleting ? 'course-bank-rows deleting' : 'course-bank-rows'} aria-label="本课程全部题库">
          {items.map((item, i) => {
            const disabled = save.isPending || conflict || items.length < 2
            const indicator = target === i && dragging !== undefined && dragging !== i ? (dragging < i ? 'drop-after' : 'drop-before') : ''
            return <li key={item.id} draggable={!deleting && !disabled} className={dragging === i ? 'dragging' : indicator}
              onDragStart={event => {
                event.dataTransfer.effectAllowed = 'move'
                event.dataTransfer.setData('text/plain', item.id)
                setDragging(i)
              }}
              onDragOver={event => {
                if (dragging === undefined) return
                event.preventDefault()
                event.dataTransfer.dropEffect = 'move'
                setTarget(i)
              }}
              onDragEnd={endDrag}
              onDrop={event => {
                if (dragging === undefined) return
                event.preventDefault()
                move(dragging, i)
                endDrag()
              }}>
              {!deleting && <IconDragDotVertical className="course-bank-grip" />}
              <span className="course-bank-number">{i + 1}</span>
              <span className="course-bank-label"><strong title={item.name}>{item.name}</strong>
                {item.textbook && <small title={item.textbook}>{item.textbook}</small>}</span>
              <Tag size="small" color={publicationColors[item.publicationStatus]}>{publicationLabels[item.publicationStatus]}</Tag>
              {!deleting && <div className="course-bank-moves">
                <Button type="text" size="small" title="置顶" aria-label={'置顶 ' + item.name} disabled={disabled || !i} icon={<IconToTop />} onClick={() => move(i, 0)} />
                <Button type="text" size="small" title="上移" aria-label={'上移 ' + item.name} disabled={disabled || !i} icon={<IconArrowUp />} onClick={() => move(i, i - 1)} />
                <Button type="text" size="small" title="下移" aria-label={'下移 ' + item.name} disabled={disabled || i === items.length - 1} icon={<IconArrowDown />} onClick={() => move(i, i + 1)} />
              </div>}
            </li>
          })}
        </ol>}
        {deleting && items.length > 0 && <Checkbox checked={confirmed} disabled={save.isPending || conflict} onChange={setConfirmed}>
          我确认同时删除以上 {items.length} 个题库
        </Checkbox>}
        {save.error && <Alert type="error" content={save.error.message}
          action={conflict && <Button size="small" onClick={listChanged ? reload : onClose}>
            {listChanged ? '重新加载' : '返回列表'}
          </Button>} />}
      </>}
  </Modal>
}
