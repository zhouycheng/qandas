import { describe, expect, it } from 'vitest'
import { moveBank, nextBankSort, nextChapterOrder, parseBankSort } from './bank-order'

describe('题库列表排序', () => {
  it('表头切换升序、降序和默认顺序，换列从升序开始', () => {
    expect(nextBankSort(undefined, 'NAME')).toBe('NAME_ASC')
    expect(nextBankSort('NAME_ASC', 'NAME')).toBe('NAME_DESC')
    expect(nextBankSort('NAME_DESC', 'NAME')).toBeUndefined()
    expect(nextBankSort('NAME_DESC', 'COUNT')).toBe('COUNT_ASC')
    expect(parseBankSort('STATUS_DESC')).toBe('STATUS_DESC')
    expect(parseBankSort('toString')).toBeUndefined()
    expect(parseBankSort('invalid')).toBeUndefined()
  })

  it('移动跨页题库不改变初始清单，其余题库保持相对位置', () => {
    const initial = Array.from({ length: 24 }, (_, i) => i)
    const moved = moveBank(initial, 23, 0)
    expect(moved).toEqual([23, ...initial.slice(0, 23)])
    expect(moveBank(moved, 0, 23)).toEqual(initial)
    expect(moveBank(initial, 1, 3).slice(0, 5)).toEqual([0, 2, 3, 1, 4])
    expect(moveBank(initial, 0, -1)).toBe(initial)
    expect(moveBank(initial, 23, 24)).toBe(initial)
  })

  it('新章节排在最后，删除中间章节后不会挤到已有章节前面', () => {
    expect(nextChapterOrder([])).toBe(0)
    expect(nextChapterOrder([{ sortOrder: 0 }, { sortOrder: 1 }])).toBe(2)
    expect(nextChapterOrder([{ sortOrder: 0 }, { sortOrder: 5 }])).toBe(6)
  })
})
