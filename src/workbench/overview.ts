import { photoFields } from '../../server/src/photoBlocks'
import { isDerivedDateTag, parseRocDate } from '@/utils/rocDate'

export interface OverviewTemplate {
  kind?: 'docx' | 'pdf'
  id: string
  fileName: string
  placeholders: string[]
}

export function dedupedIds(steps: { templateIds: string[] }[]): string[] {
  const ids: string[] = []
  const seen = new Set<string>()
  for (const step of steps) {
    for (const id of step.templateIds) {
      if (seen.has(id)) continue
      seen.add(id)
      ids.push(id)
    }
  }
  return ids
}

export function checkedTemplates<T extends { id: string }>(
  templates: T[],
  unchecked: Readonly<Record<string, boolean>>,
): T[] {
  return templates.filter((item) => unchecked[item.id] !== true)
}

export function manualFieldsFromPlaceholders(
  placeholders: string[],
  base: string[] = [],
): string[] {
  const names = base.filter((name) => name !== '案次編號')
  const seen = new Set(names)
  let needsDate = names.includes('日期')
  for (const placeholder of placeholders) {
    const name = placeholder.trim()
    if (!name || name === '案次編號' || /^[#/!@]/.test(name) || photoFields.has(name)) continue
    if (name === '日期' || isDerivedDateTag(name)) {
      needsDate = true
      continue
    }
    if (seen.has(name)) continue
    seen.add(name)
    names.push(name)
  }
  if (!needsDate || seen.has('日期')) return names
  const nameIndex = names.indexOf('姓名')
  names.splice(nameIndex >= 0 ? nameIndex + 1 : 0, 0, '日期')
  return names
}

export function inputFields(
  templates: { kind?: 'docx' | 'pdf'; placeholders: string[] }[],
): string[] {
  return manualFieldsFromPlaceholders(
    templates
      .filter((template) => template.kind !== 'pdf')
      .flatMap((template) => template.placeholders),
  )
}

export function valuesForFields(
  values: Record<string, string>,
  fields: string[],
): Record<string, string> {
  const next: Record<string, string> = {}
  for (const field of fields) next[field] = values[field] ?? ''
  return next
}

// 空白欄位只提醒、不擋產生（輸出留白）；只有已填但格式錯誤的日期會擋。
export function blocksGeneration(missing: string[]): boolean {
  return missing.includes('日期格式')
}

export function missingOverviewFields(fields: string[], values: Record<string, string>): string[] {
  const missing: string[] = []
  for (const name of new Set(fields)) {
    if (name === '案次編號') continue
    const raw = (values[name] ?? '').trim()
    if (!raw) {
      missing.push(name)
      continue
    }
    if (name === '日期' && !parseRocDate(raw)) missing.push('日期格式')
  }
  return missing
}
