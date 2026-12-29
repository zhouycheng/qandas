import { useEffect, useSyncExternalStore } from 'react'
import { api, getAuth } from '../api'

export type Preset = {
  id: string
  name: string
  mode: 'practice' | 'test' | 'view'
  feedback: 'IMMEDIATE' | 'AFTER_FINISH'
  order: 'order' | 'random'
  count: number | 'ALL'
  duration: number
}
export type Preferences = {
  fontSize: 'small' | 'normal' | 'large' | 'xlarge' | 'xxlarge'
  autoNextWhenCorrect: boolean
  optionOutline: boolean
  practicePresets: Preset[]
  defaultPracticePresetId: string
  autoOpenAnalysis: boolean
  vibrateOnAnswer: boolean
  swipeEnabled: boolean
  swipeDraftAction: 'save' | 'confirm'
  moduleOrder: string[]
  layoutMode: 'flow' | 'custom'
  practiceStemPercent: number
  examCountdowns: { id: string; examName: string; examDate: string }[]
}

export const fontPx = { small: 14, normal: 18, large: 20, xlarge: 22, xxlarge: 24 } as const
export const initialPreset: Preset = {
  id: 'daily', name: '日常练习', mode: 'practice', feedback: 'IMMEDIATE',
  order: 'order', count: 'ALL', duration: 0,
}
const initial: Preferences = {
  fontSize: 'normal', autoNextWhenCorrect: false, optionOutline: false,
  practicePresets: [initialPreset], defaultPracticePresetId: initialPreset.id,
  autoOpenAnalysis: true, vibrateOnAnswer: false, swipeEnabled: true, swipeDraftAction: 'save',
  moduleOrder: ['info', 'stem', 'response', 'tools'], layoutMode: 'flow',
  practiceStemPercent: 50, examCountdowns: [],
}

export function normalizePreset(preset: Preset): Preset {
  const p = { ...preset, name: preset.name.trim() }
  if (p.mode === 'test') return { ...p, feedback: 'AFTER_FINISH', order: 'random' }
  if (p.mode === 'view') return { ...p, feedback: 'IMMEDIATE', order: 'order', duration: 0 }
  return p
}

export function samePreset(a: Preset, b: Preset) {
  return a.mode === b.mode && a.feedback === b.feedback && a.order === b.order &&
    a.duration === b.duration && a.count === b.count
}

export function validatePreset(p: Preset) {
  if (!p.name.trim() || p.name !== p.name.trim() || p.name.length > 30 || /[\x00-\x1f\x7f]/.test(p.name)) throw new Error('预设名称需在 1 到 30 个字之间')
  if (!samePreset(p, normalizePreset(p))) throw new Error('出题顺序与反馈设置不符合当前模式')
  if (p.count !== 'ALL' && (!Number.isInteger(p.count) || p.count < 1 || p.count > 1000)) throw new Error('请输入 1 至 1000 的整数题量')
  if (!Number.isInteger(p.duration) || p.duration < 0 || p.duration > 1440) throw new Error('请输入 0 至 1440 的整数分钟')
}

type Version = { version: number; preferences: Preferences }
// A pending command's body and key never change, even if the user edits another setting mid-flight.
type State = Version & {
  pending?: { key: string; preferences: Preferences }
  conflict?: Version
  error?: string
}
const empty: State = { version: 1, preferences: initial }
const storageKey = () => 'qanda.web.preferences.' + (getAuth()?.userId ?? 'guest')
const listeners = new Set<() => void>()
const flights = new Map<string, Promise<Preferences>>()
let cache: { key: string; raw: string | null; state: State } | undefined

function read(): State {
  const key = storageKey()
  try {
    const raw = localStorage.getItem(key)
    if (cache?.key === key && cache.raw === raw) return cache.state
    const state = raw && JSON.parse(raw) as State | null
    if (!state || !state.preferences?.practicePresets?.length || !Number.isInteger(state.version)) return empty
    cache = { key, raw, state }
    return state
  } catch { return empty }
}

function write(state: State) {
  const key = storageKey()
  const raw = JSON.stringify(state)
  try { localStorage.setItem(key, raw) }
  catch { throw new Error('无法保存答题设置，请检查浏览器存储空间') }
  cache = { key, raw, state }
  listeners.forEach(fn => fn())
}

function subscribe(fn: () => void) {
  const update = (event: StorageEvent) => {
    if (!event.key || event.key === storageKey()) fn()
  }
  listeners.add(fn)
  window.addEventListener('storage', update)
  return () => {
    listeners.delete(fn)
    window.removeEventListener('storage', update)
  }
}

export function getPreferences() { return read().preferences }

export function defaultPreset(p: Preferences = getPreferences()): Preset {
  return p.practicePresets.find(entry => entry.id === p.defaultPracticePresetId) ?? p.practicePresets[0] ?? initialPreset
}

async function synchronize(token: string) {
  const active = () => getAuth()?.token === token
  const request = () => api<Version>('/me/preferences')
  try {
    if (!read().pending && !read().conflict) {
      const cloud = await request()
      if (!active()) return getPreferences()
      const current = read()
      if (!current.pending && !current.conflict && current.version <= cloud.version) write(cloud)
    }
    while (active()) {
      const { version, pending, conflict } = read()
      if (!pending || conflict) break
      let cloud: Version
      try {
        cloud = await api<Version>('/me/preferences', {
          method: 'PUT', key: pending.key, body: { expectedVersion: version, preferences: pending.preferences },
        })
      } catch (error) {
        if ((error as { status?: number }).status !== 409 || !active()) throw error
        const remote = await request()
        if (active() && read().pending?.key === pending.key) {
          write({ ...read(), pending: undefined, conflict: remote, error: undefined })
        }
        break
      }
      if (!active()) break
      const current = read()
      if (current.pending?.key !== pending.key) continue
      if (JSON.stringify(current.preferences) === JSON.stringify(pending.preferences)) write(cloud)
      else write({ ...current, version: cloud.version, pending: command(current.preferences), error: undefined })
    }
  } catch (error) {
    if (active()) write({ ...read(), error: error instanceof Error ? error.message : '同步失败，请稍后重试' })
  }
  return getPreferences()
}

function command(preferences: Preferences) {
  return { key: crypto.randomUUID(), preferences }
}

export function refreshPreferences(): Promise<Preferences> {
  const token = getAuth()?.token
  if (!token) return Promise.resolve(getPreferences())
  const flight = flights.get(token)
  if (flight) return flight
  const task = synchronize(token).finally(() => flights.delete(token))
  flights.set(token, task)
  return task
}

export function usePreferenceState() {
  const state = useSyncExternalStore(subscribe, read)
  const token = getAuth()?.token
  useEffect(() => {
    if (!token) return
    const refresh = () => { void refreshPreferences().catch(() => {}) }
    refresh()
    window.addEventListener('online', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      window.removeEventListener('online', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [token])
  return state
}

export function usePreferences() { return usePreferenceState().preferences }

export async function savePreferences(patch: Partial<Preferences>): Promise<Preferences> {
  const state = read()
  const preferences = { ...state.preferences, ...patch }
  if (preferences.practicePresets.length < 1 || preferences.practicePresets.length > 100) throw new Error('请保留 1 至 100 个预设')
  if (!preferences.practicePresets.some(p => p.id === preferences.defaultPracticePresetId)) throw new Error('请先更换默认预设')
  if (patch.practicePresets) {
    patch.practicePresets.forEach((p, i, list) => {
      validatePreset(p)
      const match = list.slice(0, i).find(other => p.id === other.id || samePreset(p, other))
      if (match) throw new Error('已有相同配置的预设，请调整设置')
    })
  }
  const pending = getAuth() && !state.conflict ? state.pending ?? command(preferences) : undefined
  write({ ...state, preferences, pending, error: undefined })
  if (pending) void refreshPreferences().catch(() => {})
  return preferences
}

export async function resolveConflict(keepLocal: boolean) {
  const { preferences, conflict } = read()
  if (!conflict || !getAuth()) return
  write(keepLocal ? { version: conflict.version, preferences, pending: command(preferences) } : conflict)
  if (keepLocal) await refreshPreferences()
}

export async function addPreset(input: Omit<Preset, 'id'>): Promise<Preset> {
  const preset = normalizePreset({ ...input, id: crypto.randomUUID() })
  const { practicePresets } = getPreferences()
  const found = practicePresets.find(entry => samePreset(entry, preset))
  if (found) return found
  await savePreferences({ practicePresets: [...practicePresets, preset] })
  return preset
}
