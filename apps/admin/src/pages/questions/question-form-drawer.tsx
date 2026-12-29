import { ManagementDrawer as Drawer } from '../../components/management-drawer'
import { ResourceSelect } from '../../components/resource-select'
import { useQuery } from '@tanstack/react-query'
import { useAdminGateway } from '../../gateways/gateway-context'
import { QuestionContentView } from './question-content-view'
import { memo, useDeferredValue, useRef, useState } from 'react'
import { Alert, Button, Form, Message, Radio, Select, Space } from '@arco-design/web-react'
import { validateQuestion } from '../../lib/content-rules'
import { contentFingerprint, createQuestionContent, cleanDraft } from '../../lib/question-content'
import { closeDraft, formHasChanges } from '../../lib/unsaved-changes'
import type { Chapter, ContentStatus, CreateQuestionInput, Question, QuestionBank, QuestionContent } from '../../types/admin'
import { QuestionContentEditor } from './question-content-editor'
import { inlineImageIds } from '@qanda/content-format'
import './markdown-editor.css'

interface Metadata { questionBankId: string; chapterId?: string; status: ContentStatus }
const Preview = memo(QuestionContentView)

export function QuestionFormDrawer({ visible, editing, newChapter, questionBanks, saving, error, onCancel, onSave, defaultQuestionBankId, defaultChapterId, initialPreview = false }: {
  newChapter: (afterCreate: (id: string) => void, bankId: string, chapters: Chapter[]) => void
  defaultQuestionBankId?: string
  defaultChapterId?: string
  initialPreview?: boolean
  visible: boolean
  editing: Question | null
  questionBanks: QuestionBank[]
  saving: boolean
  error?: string
  onCancel: () => void
  onSave: (input: CreateQuestionInput) => void
}) {
  const [form] = Form.useForm<Metadata>()
  const [initialContent] = useState<QuestionContent>(() => editing ?? createQuestionContent())
  const [content, setContent] = useState(initialContent)
  const isDocument = content.type === 'MARKDOWN'
  const deferred = useDeferredValue(content)
  const previewContent = isDocument && deferred.type === 'MARKDOWN' ? deferred : content
  const [initialMetadata] = useState<Metadata>(() => ({
    questionBankId: editing?.questionBankId ?? defaultQuestionBankId ?? questionBanks[0]?.id,
    chapterId: editing?.chapterId ?? defaultChapterId, status: editing?.status ?? 'ACTIVE',
  }))
  const gateway = useAdminGateway()
  const [bankId, setBankId] = useState(initialMetadata.questionBankId)
  const chapters = useQuery({ queryKey: ['chapters', bankId], enabled: !!bankId, queryFn: () => gateway.listChapters(bankId!) })
  const [preview, setPreview] = useState(initialPreview)
  const previewPane = useRef<HTMLElement>(null)
  const [previewStage, setPreviewStage] = useState<'answer' | 'feedback' | 'review'>('review')
  const [uploads, setUploads] = useState(0)
  const busy = saving || uploads > 0
  const [validationError, setValidationError] = useState('')
  const submit = (metadata: Metadata) => {
    if (busy) return
    try {
      const input = validateQuestion({ ...cleanDraft(content), ...metadata })
      if (isDocument && inlineImageIds([content.stem], 'DOCUMENT').some(id => !content.assetIds?.includes(id))) {
        throw new Error('文档引用了未关联的图片，请在对应位置重新插入图片。')
      }
      onSave(input)
    }
    catch (error) { const message = (error as Error).message; setValidationError(message); Message.error(message) }
  }
  const cancel = () => {
    if (saving) return onCancel()
    closeDraft(uploads > 0 || formHasChanges(initialMetadata, form.getFieldsValue()) ||
      contentFingerprint(content) !== contentFingerprint(initialContent), onCancel)
  }
  return <Drawer width="min(1240px, 100vw)" style={{ maxWidth: '100vw' }} className={isDocument ? 'bw-question-editor markdown-drawer' : 'bw-question-editor'}
    title={isDocument ? (editing ? '编辑 Markdown 文档' : '新建 Markdown 文档') : editing ? (content.type === 'READING' ? '编辑阅读题组' : '编辑题目') : '新建题目'} visible={visible} afterOpen={() => { if (initialPreview) previewPane.current?.focus() }} onCancel={cancel} unmountOnExit
    footer={<Space><Button className={isDocument ? undefined : 'question-view-toggle'} onClick={() => setPreview(!preview)}>{preview ? '继续编辑' : '完整预览'}</Button><Button onClick={cancel}>取消</Button><Button type="primary" loading={busy} onClick={() => form.submit()}>{isDocument ? '保存文档' : content.type === 'READING' ? '保存题组' : '保存题目'}</Button></Space>}>
    {(validationError || error) && <Alert type="error" content={validationError || error} className="bw-form-error" />}
    <div className={'question-panes' + (preview ? ' viewing-preview' : '') + (isDocument ? ' markdown-panes' : '')}>
    <div className="question-fields"><Form form={form} initialValues={initialMetadata} layout="vertical" onSubmit={submit} disabled={busy}>
      <div className="question-location"><Form.Item field="questionBankId" label="所属题库" rules={[{ required: true, message: '请选择题库' }]}><ResourceSelect kind="bank" placeholder="所属题库" disabled={busy} onChange={value => { setBankId(value as string); form.setFieldValue('chapterId', undefined) }} initialOptions={questionBanks.map(bank => ({ label: bank.name, value: bank.id }))} /></Form.Item>
      {chapters.error && <Alert type="error" content={chapters.error.message} />}
      <Form.Item shouldUpdate noStyle>{(values) => <Form.Item field="chapterId" label={<Space>所属章节<Button size="mini" type="text" disabled={busy || !bankId || !chapters.data} onClick={() => newChapter(id => form.setFieldValue('chapterId', id), bankId!, chapters.data!)}>＋ 新建章节</Button></Space>}><Select aria-label="所属章节" allowClear placeholder="未分章" options={(chapters.data ?? []).filter((c) => c.questionBankId === values.questionBankId).map((c) => ({ label: c.name, value: c.id }))} /></Form.Item>}</Form.Item></div>
      <Form.Item shouldUpdate noStyle>{values => <QuestionContentEditor value={content} onChange={(next) => { setContent(next); setValidationError('') }} disabled={busy} bankId={values.questionBankId} onBusyChange={delta => setUploads(count => count + delta)} />}</Form.Item>
      <Form.Item field="status" label="状态" rules={[{ required: true, message: '请选择状态' }]}><Radio.Group><Radio value="ACTIVE">启用</Radio><Radio value="INACTIVE">停用</Radio></Radio.Group></Form.Item>
    </Form></div>
    <aside className="question-preview" ref={previewPane} tabIndex={-1} aria-label="学生预览">
      {isDocument ? <div className="markdown-preview-label">{preview ? '完整预览' : '实时预览'}<span>仅供阅读 · 不计分</span></div>
        : <Radio.Group type="button" value={previewStage} onChange={setPreviewStage} options={[{ value: 'answer', label: '学生作答' }, { value: 'feedback', label: '即时反馈' }, { value: 'review', label: '交卷复盘' }]} />}
      {previewContent.type === 'MARKDOWN' && previewContent.stem.length > 40000
        ? <Alert type="warning" content="正文超出 40000 字，请分成多篇文档后再预览和保存。" />
        : <Preview question={previewContent} stage={previewStage} />}
    </aside>
    </div>
  </Drawer>
}
