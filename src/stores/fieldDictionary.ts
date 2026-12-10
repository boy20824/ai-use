import { apiErrorMessage, apiRequest } from '@/services/api'
import { reactive, ref, shallowRef } from 'vue'

export interface DictionaryField {
  name: string
  aliases: string[]
  templates: { id: string; fileName: string; tag: string }[]
  locations: string[]
  stepCount: number
  reserved: boolean
}

export interface FieldDictionary {
  aliases: Record<string, string>
  fields: DictionaryField[]
  similar: [string, string][]
}

export interface SimilarMatch {
  tag: string
  candidates: { name: string; stepCount: number }[]
}

export interface FieldMerge {
  alias: string
  primary: string
}

export interface TemplateVersion {
  templateId: string
  version: number
  fileName: string
  sizeBytes: number
  placeholders: string[]
  createdAt: string
  note: string
  by: string
}

interface PendingMergeQuestion {
  fileName: string
  matches: SimilarMatch[]
  resolve: (merges: FieldMerge[] | null) => void
}

function isDictionary(value: unknown): value is FieldDictionary {
  if (!value || typeof value !== 'object') return false
  const body = value as Partial<FieldDictionary>
  return (
    !!body.aliases &&
    typeof body.aliases === 'object' &&
    Array.isArray(body.fields) &&
    Array.isArray(body.similar)
  )
}

// A plain shared reactive object (not Pinia) so views keep working where tests stub stores.
function createFieldDictionary() {
  const aliases = ref<Record<string, string>>({})
  const fields = ref<DictionaryField[]>([])
  const similar = ref<[string, string][]>([])
  const ready = ref(false)
  const error = ref('')
  const question = shallowRef<PendingMergeQuestion | null>(null)
  // Set by the dialog host; without it uploads keep every field separate (the default).
  const dialogHosts = ref(0)

  function apply(body: FieldDictionary) {
    aliases.value = { ...body.aliases }
    fields.value = body.fields
    similar.value = body.similar
    ready.value = true
    error.value = ''
  }

  async function load() {
    try {
      const response = await apiRequest('/api/fields')
      if (!response.ok) throw new Error(await apiErrorMessage(response, '無法讀取欄位字典。'))
      const body = (await response.json()) as unknown
      if (!isDictionary(body)) throw new Error('無法讀取欄位字典。')
      apply(body)
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '無法讀取欄位字典。'
    }
  }

  async function write(path: string, init: RequestInit, fallback: string) {
    const response = await apiRequest(path, init)
    if (!response.ok) throw new Error(await apiErrorMessage(response, fallback))
    return (await response.json()) as unknown
  }

  async function merge(alias: string, primary: string) {
    const body = await write(
      '/api/fields/merge',
      { method: 'POST', body: JSON.stringify({ alias, primary }) },
      '無法合併欄位。',
    )
    if (isDictionary(body)) apply(body)
    else await load()
  }

  async function unmerge(alias: string) {
    const body = await write(
      `/api/fields/aliases/${encodeURIComponent(alias)}`,
      { method: 'DELETE' },
      '無法解除別名。',
    )
    if (isDictionary(body)) apply(body)
    else await load()
  }

  async function renameTag(from: string, to: string, templateIds: string[]) {
    const body = (await write(
      '/api/templates/rename-tag',
      { method: 'POST', body: JSON.stringify({ from, to, templateIds }) },
      '無法在範本中改名。',
    )) as { merged?: boolean }
    await load()
    return { merged: body.merged === true }
  }

  async function versions(templateId: string): Promise<TemplateVersion[]> {
    const response = await apiRequest(`/api/templates/${encodeURIComponent(templateId)}/versions`)
    if (!response.ok) throw new Error(await apiErrorMessage(response, '無法讀取版本紀錄。'))
    const body = (await response.json()) as { versions?: TemplateVersion[] }
    return Array.isArray(body.versions) ? body.versions : []
  }

  async function restore(templateId: string, version: number) {
    await write(
      `/api/templates/${encodeURIComponent(templateId)}/versions/${version}/restore`,
      { method: 'POST' },
      '無法還原這個版本。',
    )
    await load()
  }

  /** Asks the server which new tags look like known fields. Never writes anything. */
  async function similarCheck(file: File, replaceId?: string): Promise<SimilarMatch[]> {
    const form = new FormData()
    form.append('file', file)
    const path = replaceId
      ? `/api/templates/${encodeURIComponent(replaceId)}/similar-check`
      : '/api/templates/similar-check'
    const response = await apiRequest(path, { method: 'POST', body: form })
    if (!response.ok) return []
    const body = (await response.json()) as { matches?: SimilarMatch[] }
    return Array.isArray(body.matches) ? body.matches : []
  }

  /** Resolves with the chosen merges, an empty list to keep all, or null to cancel. */
  function askMerges(fileName: string, matches: SimilarMatch[]): Promise<FieldMerge[] | null> {
    if (matches.length === 0 || dialogHosts.value === 0) return Promise.resolve([])
    question.value?.resolve(null)
    return new Promise((resolve) => {
      question.value = {
        fileName,
        matches,
        resolve: (merges) => {
          question.value = null
          resolve(merges)
        },
      }
    })
  }

  return reactive({
    aliases,
    fields,
    similar,
    ready,
    error,
    question,
    dialogHosts,
    load,
    merge,
    unmerge,
    renameTag,
    versions,
    restore,
    similarCheck,
    askMerges,
  })
}

let shared: ReturnType<typeof createFieldDictionary> | null = null
export function useFieldDictionaryStore() {
  shared ??= createFieldDictionary()
  return shared
}
