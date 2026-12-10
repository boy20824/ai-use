/**
 * Field dictionary rules shared by the browser and the server.
 * Aliases map a tag name to its primary name: { "犯嫌明子": "犯嫌姓名" }.
 */
export type FieldAliases = Readonly<Record<string, string>>

export const tagNameMaxLength = 30
// Dates are generated from one shared date; they are never merged or renamed.
const reservedTags = new Set(['日期', '日期_民國', '年', '月', '日'])

export function tagNameError(raw: unknown): string | null {
  if (typeof raw !== 'string') return '欄位名稱格式不正確。'
  const name = raw.trim()
  if (!name) return '請輸入欄位名稱。'
  if (name !== raw) return '欄位名稱前後不可有空白。'
  if ([...name].length > tagNameMaxLength) return `欄位名稱最多 ${tagNameMaxLength} 個字。`
  if (/[{}<>&"'\\/\u0000-\u001f\u007f]/.test(name))
    return '欄位名稱不可包含大括號、角括號、引號、斜線或控制字元。'
  if (/^[#/!@^]/.test(name)) return '欄位名稱不可用 # / ! @ ^ 開頭。'
  return null
}

export const isReservedTag = (name: string) => reservedTags.has(name)

export function editDistance(left: string, right: string): number {
  const a = [...left]
  const b = [...right]
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i++) {
    const current = [i]
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + cost)
    }
    previous = current
  }
  return previous[b.length]!
}

/** Which near-match rule made two names look alike, or null when they do not. */
export function nearMatchReason(
  left: string,
  right: string,
): 'prefix' | 'distance' | 'contains' | null {
  if (left === right || isReservedTag(left) || isReservedTag(right)) return null
  const a = [...left]
  const b = [...right]
  if (a.length === b.length && a[0] === b[0]) {
    const different = a.filter((char, index) => char !== b[index]).length
    if (different >= 1 && different <= 2) return 'prefix'
  }
  if (Math.min(a.length, b.length) >= 3 && editDistance(left, right) <= 2) return 'distance'
  if (Math.min(a.length, b.length) >= 2 && (left.includes(right) || right.includes(left)))
    return 'contains'
  return null
}

export const isNearMatch = (left: string, right: string) => nearMatchReason(left, right) !== null

export function canonicalName(tag: string, aliases: FieldAliases): string {
  return Object.hasOwn(aliases, tag) ? aliases[tag]! : tag
}

/** Same order as the template, aliases replaced by their primary name, duplicates removed. */
export function canonicalTags(tags: readonly string[], aliases: FieldAliases): string[] {
  return [...new Set(tags.map((tag) => canonicalName(tag, aliases)))]
}

export interface NearMatch {
  tag: string
  candidates: string[]
}

/**
 * For each new tag that is not already known, list known primary names that look alike.
 * `known` holds every existing tag and alias; results only suggest primary names.
 */
export function findNearMatches(
  newTags: readonly string[],
  known: readonly string[],
  aliases: FieldAliases,
): NearMatch[] {
  const knownSet = new Set(known)
  for (const [alias, primary] of Object.entries(aliases)) knownSet.add(alias).add(primary)
  const result: NearMatch[] = []
  for (const tag of new Set(newTags)) {
    if (knownSet.has(tag) || isReservedTag(tag)) continue
    const candidates = new Set<string>()
    for (const name of knownSet) {
      if (isNearMatch(tag, name)) candidates.add(canonicalName(name, aliases))
    }
    candidates.delete(tag)
    if (candidates.size) result.push({ tag, candidates: [...candidates].sort() })
  }
  return result
}

export type AliasChangeError =
  'same-name' | 'reserved' | 'invalid-name' | 'already-alias' | 'primary-is-alias'

/**
 * Merge `alias` into `primary`. A primary that is itself an alias resolves to its own
 * primary; aliases of the merged name follow it, so the map never chains.
 */
export function mergeAliases(
  aliases: FieldAliases,
  alias: string,
  primary: string,
): { aliases: Record<string, string>; primary: string } | { error: AliasChangeError } {
  if (tagNameError(alias) || tagNameError(primary)) return { error: 'invalid-name' }
  if (isReservedTag(alias) || isReservedTag(primary)) return { error: 'reserved' }
  const target = canonicalName(primary, aliases)
  if (Object.hasOwn(aliases, alias)) {
    return aliases[alias] === target
      ? { aliases: { ...aliases }, primary: target }
      : { error: 'already-alias' }
  }
  if (target === alias) return { error: 'same-name' }
  const next: Record<string, string> = {}
  for (const [name, value] of Object.entries(aliases)) next[name] = value === alias ? target : value
  next[alias] = target
  return { aliases: next, primary: target }
}

export function removeAlias(aliases: FieldAliases, alias: string): Record<string, string> | null {
  if (!Object.hasOwn(aliases, alias)) return null
  const next = { ...aliases }
  delete next[alias]
  return next
}

/** Output values: every alias tag in the template gets its primary's value. */
export function expandAliasValues(
  values: Readonly<Record<string, string>>,
  templateTags: readonly string[],
  aliases: FieldAliases,
): Record<string, string> {
  const result = { ...values }
  for (const tag of templateTags) {
    const primary = canonicalName(tag, aliases)
    if (primary !== tag && Object.hasOwn(values, primary)) result[tag] = values[primary]!
  }
  return result
}

export interface AliasConflict {
  primary: string
  options: { tag: string; value: string }[]
}

/**
 * Fold values typed under an alias into the primary field. Different non-empty values
 * are never overwritten silently: they are returned as conflicts and left untouched.
 */
export function reconcileAliasValues(
  values: Readonly<Record<string, string>>,
  aliases: FieldAliases,
): { values: Record<string, string>; conflicts: AliasConflict[] } {
  const groups = new Map<string, string[]>()
  for (const [alias, primary] of Object.entries(aliases)) {
    if (!Object.hasOwn(values, alias)) continue
    groups.set(primary, [...(groups.get(primary) ?? []), alias])
  }
  const next = { ...values }
  const conflicts: AliasConflict[] = []
  for (const [primary, names] of groups) {
    const options = [primary, ...names]
      .filter((tag) => Object.hasOwn(values, tag) && values[tag]!.trim() !== '')
      .map((tag) => ({ tag, value: values[tag]! }))
    const distinct = [...new Set(options.map((option) => option.value))]
    if (distinct.length > 1) {
      conflicts.push({ primary, options })
      continue
    }
    if (distinct.length === 1) next[primary] = distinct[0]!
    for (const alias of names) delete next[alias]
  }
  return { values: next, conflicts }
}

/** The user picked one value: the primary keeps it and the alias copies are folded away. */
export function resolveAliasConflict(
  values: Readonly<Record<string, string>>,
  conflict: AliasConflict,
  chosen: string,
): Record<string, string> {
  const next = { ...values, [conflict.primary]: chosen }
  for (const option of conflict.options)
    if (option.tag !== conflict.primary) delete next[option.tag]
  return next
}

/** Unmerged aliases become separate fields again and start with the primary's value. */
export function splitAliasValues(
  values: Readonly<Record<string, string>>,
  before: FieldAliases,
  after: FieldAliases,
): Record<string, string> {
  const next = { ...values }
  for (const [alias, primary] of Object.entries(before)) {
    if (Object.hasOwn(after, alias)) continue
    if ((next[alias] ?? '') === '' && Object.hasOwn(values, primary)) next[alias] = values[primary]!
  }
  return next
}
