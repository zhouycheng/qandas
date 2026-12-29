// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render, fireEvent, screen, cleanup, within } from '@testing-library/react'
import { App } from './App'

const requests: URLSearchParams[] = []
const bankRequests: URLSearchParams[] = []
let largeDirectory = false
const unrestricted = {id:'common',name:'Python 数据分析',questionCount:12,categories:[]}
const math = {id:'math',name:'高等数学',questionCount:10,categories:[{collegeId:'m',majorId:'applied',grade:1}]}
const other = {id:'other',name:'大学英语',questionCount:10,categories:[{collegeId:'f',majorId:'eng',grade:2}]}
const page = (items: unknown[]) => Response.json({items,total:items.length,page:1,pageSize:100})
beforeEach(() => {
  localStorage.clear()
  requests.length = 0
  bankRequests.length = 0
  largeDirectory = false
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  vi.stubGlobal('fetch', async (url: string) => {
    const {pathname,searchParams} = new URL(url, location.href)
    const p = pathname.slice('/api/v1'.length)
    if (largeDirectory && (p === '/colleges' || p === '/colleges/m/majors')) {
      const first = searchParams.get('page') === '1'
      const items = first ? Array.from({length:100},(_,i) => ({id:'demo'+i,name:'测试选项'+i}))
        : p === '/colleges' ? [{id:'m',name:'数学与统计学院'}] : [{id:'applied',name:'数学与应用数学'}]
      return Response.json({items,total:101,page:first?1:2,pageSize:100})
    }
    if (p === '/colleges') return page([{id:'m',name:'数学与统计学院'},{id:'f',name:'外国语学院'}])
    if (p === '/colleges/m/majors') return page([{id:'applied',name:'数学与应用数学'}])
    if (p === '/colleges/f/majors') return page([{id:'eng',name:'英语'}])
    if (p === '/subjects') {
      requests.push(searchParams)
      const matches = [math,other].filter(s => Object.entries(s.categories[0]).every(([key,value]) =>
        searchParams.get(key)===String(value)))
      return page([unrestricted,...matches])
    }
    if (p === '/question-banks') {
      bankRequests.push(searchParams)
      return page([])
    }
    throw Error('意外请求 ' + p)
  })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
async function open() {
  fireEvent.click(await screen.findByRole('button',{name:'切换科目'}))
  return within(screen.getByRole('dialog'))
}

it('学院与专业按需展开，跨院保留年级并清除旧专业', async () => {
  render(<App/>)
  const modal = await open()
  expect(modal.queryByRole('listbox')).toBeNull()
  expect(modal.getByRole('button',{name:'选择专业'}).hasAttribute('disabled')).toBe(true)
  fireEvent.click(modal.getByRole('button',{name:'选择学院'}))
  fireEvent.click(await modal.findByRole('option',{name:'数学与统计学院'}))
  fireEvent.click(modal.getByRole('button',{name:'选择专业'}))
  fireEvent.click(await modal.findByRole('option',{name:'数学与应用数学'}))
  expect(await modal.findByText('通用')).toBeTruthy()
  expect(modal.queryByText('高等数学')).toBeNull()
  fireEvent.click(modal.getByRole('button',{name:'大一'}))
  expect(await modal.findByText('高等数学')).toBeTruthy()
  expect(modal.getByText('通用')).toBeTruthy()
  expect(Object.fromEntries(requests.at(-1)!)).toMatchObject({collegeId:'m',majorId:'applied',grade:'1'})
  fireEvent.click(modal.getByRole('button',{name:'数学与统计学院'}))
  fireEvent.click(modal.getByRole('option',{name:'外国语学院'}))
  fireEvent.click(modal.getByRole('button',{name:'选择专业'}))
  expect(await modal.findByRole('option',{name:'英语'})).toBeTruthy()
  expect(modal.queryByText('数学与应用数学')).toBeNull()
  expect(modal.queryByText('高等数学')).toBeNull()
  expect(modal.getByRole('button',{name:'大一'}).getAttribute('aria-pressed')).toBe('true')
  expect(requests.at(-1)!.has('majorId')).toBe(false)
  expect(requests.at(-1)!.get('collegeId')).toBe('f')
})

it('关键字无结果可以重置，选定科目后再打开保留筛选范围', async () => {
  render(<App/>)
  const modal = await open()
  fireEvent.click(modal.getByRole('button',{name:'选择学院'}))
  fireEvent.click(await modal.findByRole('option',{name:'外国语学院'}))
  fireEvent.change(modal.getByRole('searchbox'),{target:{value:'微观'}})
  expect(await modal.findByText(/没有找到匹配的科目/)).toBeTruthy()
  fireEvent.click(modal.getByRole('button',{name:'重置筛选'}))
  expect((modal.getByRole('searchbox') as HTMLInputElement).value).toBe('')
  expect(await modal.findByText(unrestricted.name)).toBeTruthy()
  expect(modal.queryByText('高等数学')).toBeNull()
  expect(modal.queryByText('大学英语')).toBeNull()
  fireEvent.click(modal.getByRole('button',{name:'选择学院'}))
  fireEvent.click(await modal.findByRole('option',{name:'外国语学院'}))
  fireEvent.click(modal.getByRole('button',{name:'选择专业'}))
  fireEvent.click(await modal.findByRole('option',{name:'英语'}))
  fireEvent.click(modal.getByRole('button',{name:'大二'}))
  fireEvent.click(await modal.findByText('大学英语'))
  expect(await screen.findByRole('heading',{name:'大学英语'})).toBeTruthy()
  expect(Object.fromEntries(bankRequests.at(-1)!)).toMatchObject({subjectId:'other',collegeId:'f',majorId:'eng',grade:'2'})
  const again = await open()
  expect(again.getByRole('button',{name:'大二'}).getAttribute('aria-pressed')).toBe('true')
  expect(await again.findByRole('button',{name:/大学英语/,pressed:true})).toBeTruthy()
  expect(again.queryByText('高等数学')).toBeNull()
})

it('可搜索第二页的学院与专业，支持中文输入、键盘选择、Esc 与点击外部收起', async () => {
  largeDirectory = true
  render(<App/>)
  const modal = await open()
  const button = modal.getByRole('button',{name:'选择学院'})
  fireEvent.click(button)
  const search = modal.getByRole('combobox',{name:'搜索学院'})
  expect(document.activeElement).toBe(search)
  fireEvent.change(search,{target:{value:'统计'}})
  expect(await modal.findByRole('option',{name:'数学与统计学院'})).toBeTruthy()
  expect(modal.queryByText('测试选项0')).toBeNull()
  fireEvent.keyDown(search,{key:'Enter',isComposing:true})
  expect(modal.getByRole('listbox')).toBeTruthy()
  fireEvent.keyDown(search,{key:'Enter'})
  expect(modal.queryByRole('listbox')).toBeNull()
  expect(document.activeElement).toBe(button)
  const major = modal.getByRole('button',{name:'选择专业'})
  fireEvent.click(major)
  const field = modal.getByRole('combobox',{name:'搜索专业'})
  fireEvent.change(field,{target:{value:'不存在'}})
  expect(await modal.findByText('未找到相关专业')).toBeTruthy()
  fireEvent.change(field,{target:{value:'应用'}})
  expect(await modal.findByRole('option',{name:'数学与应用数学'})).toBeTruthy()
  fireEvent.keyDown(field,{key:'Escape'})
  expect(document.activeElement).toBe(major)
  expect(modal.queryByRole('listbox')).toBeNull()
  fireEvent.click(major)
  fireEvent.pointerDown(modal.getByRole('searchbox'))
  expect(modal.queryByRole('listbox')).toBeNull()
  fireEvent.click(major)
  const next = modal.getByRole('combobox',{name:'搜索专业'})
  fireEvent.keyDown(next,{key:'End'})
  fireEvent.keyDown(next,{key:'Enter'})
  expect(modal.getByRole('button',{name:'数学与应用数学'})).toBeTruthy()
})
