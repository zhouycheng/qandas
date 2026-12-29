// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Account from './Account'
import { defaultPreset, getPreferences } from './preferences'
import { getAuth } from '../api'

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('登录表单根据账号切换凭据，并在更换账号时清除已输入内容', () => {
  render(<Account mode="login" onClose={vi.fn()} onChange={vi.fn()} />)
  const email = screen.getByLabelText('邮箱地址')
  fireEvent.change(email, { target: { value: 'qandatest003@qanda.mail' } })
  const test = screen.getByLabelText('测试登录码')
  expect(test.getAttribute('type')).toBe('password')
  expect(screen.queryByText('获取验证码')).toBeNull()
  fireEvent.change(test, { target: { value: '1234567890abcdef' } })
  fireEvent.change(email, { target: { value: 'student@example.invalid' } })
  expect((screen.getByLabelText('邮箱验证码') as HTMLInputElement).value).toBe('')
  expect(screen.getByText('获取验证码')).toBeTruthy()
})

it('验证码倒计时防止重复发送，登录时通过新凭据读取学生资料', async () => {
  const onClose = vi.fn()
  const onChange = vi.fn()
  const request = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('/auth/email-challenges')) return Response.json({
      id: 'challenge', expiresAt: new Date(Date.now() + 300000).toISOString(), resendAfterSeconds: 60,
    })
    if (url.endsWith('/auth/email-code-sessions')) return Response.json({ accessToken: 'temporary' })
    if (url.endsWith('/me') && new Headers(init.headers).get('Authorization') === 'Bearer temporary') return Response.json({ id: 'student' })
    return Response.json({}, { status: 400 })
  })
  vi.stubGlobal('fetch', request)
  render(<Account mode="login" onClose={onClose} onChange={onChange} />)
  fireEvent.change(screen.getByLabelText('邮箱地址'), { target: { value: 'reader@example.invalid' } })
  fireEvent.click(screen.getByText('获取验证码'))
  expect((await screen.findByText(/秒后重发/) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.change(screen.getByLabelText('邮箱验证码'), { target: { value: '006789' } })
  fireEvent.click(screen.getByRole('button', { name: '登录' }))
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  expect(onChange).toHaveBeenCalledOnce()
  expect(getAuth()).toEqual({ token: 'temporary', userId: 'student' })
  expect(sessionStorage.length).toBe(0)
  expect(JSON.stringify(localStorage)).not.toContain('006789')
})

it('预设管理支持单独保存练习模式，重置阅读设置不会覆盖新建预设', async () => {
  render(<Account mode="settings" onClose={vi.fn()} onChange={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: '特大' }))
  expect(getPreferences().fontSize).toBe('xlarge')
  fireEvent.click(screen.getByText('练习预设'))
  fireEvent.click(screen.getByText('新建预设'))
  fireEvent.change(screen.getByLabelText('预设名称'), { target: { value: '期末模拟' } })
  fireEvent.click(screen.getByText('模拟考'))
  expect((screen.getByLabelText('全部') as HTMLInputElement).checked).toBe(true)
  fireEvent.change(screen.getByLabelText('答题时间'), { target: { value: 45 } })
  fireEvent.click(screen.getByText('添加预设'))
  fireEvent.click(await screen.findByText('期末模拟'))
  fireEvent.click(screen.getByText('阅读与答题'))
  fireEvent.click(screen.getByText('恢复默认阅读与答题设置'))
  expect(getPreferences().fontSize).toBe('normal')
  expect(defaultPreset()).toMatchObject({
    name: '期末模拟', mode: 'test', feedback: 'AFTER_FINISH', order: 'random', count: 'ALL', duration: 45,
  })
})
