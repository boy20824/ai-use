import { describe, expect, it } from 'vitest'
import {
  canonicalTags,
  editDistance,
  expandAliasValues,
  findNearMatches,
  mergeAliases,
  nearMatchReason,
  reconcileAliasValues,
  removeAlias,
  resolveAliasConflict,
  splitAliasValues,
  tagNameError,
} from '../../shared/fieldDictionary'

describe('near-match rules', () => {
  it('flags same prefix with one or two different characters', () => {
    expect(nearMatchReason('犯嫌明子', '犯嫌姓名')).toBe('prefix')
    expect(nearMatchReason('姓名', '姓別')).toBe('prefix')
    expect(nearMatchReason('甲乙丙丁', '戊乙丙丁')).not.toBe('prefix')
  })

  it('flags edit distance up to two for names of three or more characters', () => {
    expect(editDistance('被害人姓名', '被害姓名')).toBe(1)
    expect(nearMatchReason('甲被害人姓名', '被害人姓')).toBe('distance')
    expect(nearMatchReason('地址', '案號')).toBeNull()
  })

  it('flags names that contain each other', () => {
    expect(nearMatchReason('姓名', '員警姓名')).toBe('contains')
    expect(nearMatchReason('地址', '案發地點地址')).toBe('contains')
  })

  it('never suggests the date fields or a name against itself', () => {
    expect(nearMatchReason('日期', '日期_民國')).toBeNull()
    expect(nearMatchReason('姓名', '姓名')).toBeNull()
  })

  it('lists only unknown new tags with primary-name candidates', () => {
    const matches = findNearMatches(['犯嫌明子', '犯嫌姓名', '案號'], ['犯嫌姓名', '嫌犯姓名'], {
      嫌犯姓名: '犯嫌姓名',
    })
    expect(matches).toEqual([{ tag: '犯嫌明子', candidates: ['犯嫌姓名'] }])
  })
})

describe('tag names', () => {
  it('rejects braces, angle brackets, control characters and long names', () => {
    expect(tagNameError('犯嫌姓名')).toBeNull()
    expect(tagNameError('{{x}}')).not.toBeNull()
    expect(tagNameError('<b>')).not.toBeNull()
    expect(tagNameError('a\u0007')).not.toBeNull()
    expect(tagNameError('字'.repeat(31))).not.toBeNull()
    expect(tagNameError(' 姓名')).not.toBeNull()
  })
})

describe('alias resolution', () => {
  it('shows one field per primary and fills every alias tag on output', () => {
    const aliases = { 犯嫌明子: '犯嫌姓名' }
    expect(canonicalTags(['犯嫌明子', '地址', '犯嫌姓名'], aliases)).toEqual(['犯嫌姓名', '地址'])
    expect(
      expandAliasValues({ 犯嫌姓名: '王小明（Mock）', 地址: '' }, ['犯嫌明子', '地址'], aliases),
    ).toEqual({ 犯嫌姓名: '王小明（Mock）', 犯嫌明子: '王小明（Mock）', 地址: '' })
  })

  it('never chains aliases and moves aliases of a merged field', () => {
    let map = mergeAliases({}, '犯嫌明子', '犯嫌姓名')
    expect(map).toEqual({ aliases: { 犯嫌明子: '犯嫌姓名' }, primary: '犯嫌姓名' })
    map = mergeAliases({ 犯嫌明子: '犯嫌姓名' }, '嫌犯', '犯嫌明子')
    expect(map).toMatchObject({ aliases: { 犯嫌明子: '犯嫌姓名', 嫌犯: '犯嫌姓名' } })
    map = mergeAliases({ 甲: '乙' }, '乙', '丙')
    expect(map).toMatchObject({ aliases: { 甲: '丙', 乙: '丙' } })
    expect(mergeAliases({ 甲: '乙' }, '甲', '丙')).toEqual({ error: 'already-alias' })
    expect(mergeAliases({ 甲: '乙' }, '乙', '甲')).toEqual({ error: 'same-name' })
    expect(mergeAliases({}, '日期', '甲')).toEqual({ error: 'reserved' })
    expect(removeAlias({ 甲: '乙' }, '丙')).toBeNull()
  })
})

describe('value conflicts', () => {
  const aliases = { 犯嫌明子: '犯嫌姓名' }

  it('folds a single value into the primary field', () => {
    expect(reconcileAliasValues({ 犯嫌明子: '王小明' }, aliases)).toEqual({
      values: { 犯嫌姓名: '王小明' },
      conflicts: [],
    })
    expect(
      reconcileAliasValues({ 犯嫌明子: '王小明', 犯嫌姓名: '王小明' }, aliases).conflicts,
    ).toEqual([])
  })

  it('lists different values and changes nothing until the user picks one', () => {
    const values = { 犯嫌明子: '王小明', 犯嫌姓名: '李大華' }
    const result = reconcileAliasValues(values, aliases)
    expect(result.values).toEqual(values)
    expect(result.conflicts).toEqual([
      {
        primary: '犯嫌姓名',
        options: [
          { tag: '犯嫌姓名', value: '李大華' },
          { tag: '犯嫌明子', value: '王小明' },
        ],
      },
    ])
    expect(resolveAliasConflict(values, result.conflicts[0]!, '王小明')).toEqual({
      犯嫌姓名: '王小明',
    })
  })

  it('copies the value to both fields when an alias is removed', () => {
    expect(splitAliasValues({ 犯嫌姓名: '王小明' }, aliases, {})).toEqual({
      犯嫌姓名: '王小明',
      犯嫌明子: '王小明',
    })
    expect(splitAliasValues({ 犯嫌姓名: '王小明', 犯嫌明子: '舊值' }, aliases, {})).toMatchObject({
      犯嫌明子: '舊值',
    })
  })
})
