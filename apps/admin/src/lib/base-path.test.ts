import { describe, expect, it } from 'vitest'
import { basePath } from './base-path'

describe('admin subpath base', () => {
  it('prefixes internal links and public files with the configured base', () => {
    expect(import.meta.env.BASE_URL).toBe('/admin/')
    expect(basePath('/security')).toBe('/admin/security')
    expect(basePath('qanda-bank-skills.zip')).toBe('/admin/qanda-bank-skills.zip')
    expect(basePath('/agent-authorize')).toBe('/admin/agent-authorize')
  })
})
