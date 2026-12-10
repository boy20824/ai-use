import { validateTemplateFile } from '@/services/templateUpload'
import { pdfMimeType } from '../../shared/templateUpload'
import { apiErrorMessage, apiRequest } from '@/services/api'
import { docxZipLimits, normalizeDocx, splitFormatNotice } from '../../server/src/docxXml'
import { listPlaceholders, templateMimeType } from '@/services/docxTemplates'
import {
  createTemplateRepository,
  templateStorageMode,
  type StoredTemplate,
  type TemplateSummary,
} from '@/storage'
import { formatStamp } from '@/utils/format'
import { PhotoBlockError } from '../../server/src/photoBlocks'
import { useFieldDictionaryStore, type FieldMerge } from '@/stores/fieldDictionary'
import { defineStore } from 'pinia'
import { computed, ref, shallowRef } from 'vue'

const templateLimit = 30

export interface AddTemplatesResult {
  added: number
  skipped: number
  rejected: string[]
  ids: string[]
  formatNotices: string[]
  formatNotice: string
}

function toSummary(record: StoredTemplate): TemplateSummary {
  return {
    id: record.id,
    kind: record.kind ?? 'docx',
    fileName: record.fileName,
    mimeType: record.mimeType,
    sizeBytes: record.sizeBytes,
    addedAt: record.addedAt,
    placeholders:
      record.kind === 'pdf' || !Array.isArray(record.placeholders) ? [] : [...record.placeholders],
    origin: record.origin,
    usages: record.usages.map((usage) => ({ ...usage })),
  }
}

function sortNewest(records: StoredTemplate[]) {
  return [...records].sort(
    (left, right) => right.addedAt.localeCompare(left.addedAt) || right.id.localeCompare(left.id),
  )
}

export const useTemplateStore = defineStore('templates', () => {
  const repository = createTemplateRepository()
  const items = ref<TemplateSummary[]>([])
  const bytes = shallowRef(new Map<string, ArrayBuffer>())
  const ready = ref(false)
  const error = ref('')
  let pending: Promise<void> | null = null
  let listRequest = 0
  let appliedListRequest = 0
  const dictionary = useFieldDictionaryStore()

  /** Near-match question before a Word upload; null means the user cancelled. */
  async function chooseMerges(file: File, fileName: string, replaceId?: string) {
    if (templateStorageMode() !== 'api' || dictionary.dialogHosts === 0) return []
    let matches: Awaited<ReturnType<typeof dictionary.similarCheck>> = []
    try {
      matches = await dictionary.similarCheck(file, replaceId)
    } catch {
      matches = []
    }
    return dictionary.askMerges(fileName, matches)
  }

  const total = computed(() => items.value.length)

  function remember(records: StoredTemplate[]) {
    const next = new Map<string, ArrayBuffer>()
    for (const record of records) {
      if (record.data.byteLength > 0) next.set(record.id, record.data)
    }
    bytes.value = next
    items.value = sortNewest(records).map(toSummary)
  }

  async function reload() {
    const request = ++listRequest
    const records = await repository.list()
    if (request < appliedListRequest) return
    appliedListRequest = request
    remember(records)
  }

  function load({ refresh = false } = {}) {
    if (ready.value && !refresh) return Promise.resolve()
    pending ??= (async () => {
      try {
        if (!ready.value && import.meta.env.DEV && templateStorageMode() === 'indexeddb') {
          const { ensureSampleTemplates } = await import('@/dev/sampleSeed')
          await ensureSampleTemplates(repository)
        }
        await reload()
        error.value = ''
        ready.value = true
      } catch {
        if (!ready.value) error.value = '無法讀取範本文件。'
      } finally {
        pending = null
      }
    })()
    return pending
  }

  function byId(id: string) {
    return items.value.find((item) => item.id === id)
  }

  async function addFiles(files: File[], stepId?: string): Promise<AddTemplatesResult> {
    await load()
    const rejected: string[] = []
    const ids: string[] = []
    const formatNotices: string[] = []
    const seenNotices = new Set<string>()
    const note = (tags: string[]) => {
      for (const tag of tags) {
        if (!tag || seenNotices.has(tag)) continue
        seenNotices.add(tag)
        formatNotices.push(tag)
      }
    }
    const room = templateLimit - items.value.length
    if (room <= 0) {
      return {
        added: 0,
        skipped: files.length,
        rejected,
        ids,
        formatNotices,
        formatNotice: '',
      }
    }

    const accepted = files.slice(0, room)
    const skipped = files.length - accepted.length
    let added = 0
    let mergedAny = false

    for (const file of accepted) {
      let validated: Awaited<ReturnType<typeof validateTemplateFile>>
      try {
        validated = await validateTemplateFile(file)
      } catch (cause) {
        rejected.push(cause instanceof Error ? cause.message : '無法讀取檔案。')
        continue
      }
      const { fileName, kind, data } = validated
      let payload = data
      let sizeBytes = data.byteLength
      let placeholders: string[] = []
      const localNotices: string[] = []
      try {
        if (kind === 'docx' && templateStorageMode() === 'indexeddb') {
          const normalized = normalizeDocx(new Uint8Array(data), docxZipLimits)
          localNotices.push(...normalized.notices)
          const copy = new Uint8Array(normalized.data.byteLength)
          copy.set(normalized.data)
          payload = copy.buffer
          sizeBytes = copy.byteLength
          placeholders = listPlaceholders(copy)
        }
      } catch (cause) {
        rejected.push(
          cause instanceof PhotoBlockError
            ? `${fileName}：${cause.message}`
            : `${fileName} 無法讀取`,
        )
        continue
      }
      let fieldMerges: FieldMerge[] = []
      if (kind === 'docx') {
        const chosen = await chooseMerges(file, fileName)
        if (chosen === null) {
          rejected.push(`${fileName}：已取消上傳，沒有存檔。`)
          continue
        }
        fieldMerges = chosen
      }
      if (fieldMerges.length) mergedAny = true
      try {
        const created = await repository.put(
          {
            id: crypto.randomUUID(),
            fileName,
            kind,
            mimeType: kind === 'pdf' ? pdfMimeType : templateMimeType,
            sizeBytes,
            addedAt: formatStamp(new Date()),
            placeholders,
            origin: 'upload',
            usages: [],
            data: payload,
          },
          stepId,
          fieldMerges,
        )
        ids.push(created.id)
        note([...localNotices, ...created.formatNotices])
        added += 1
      } catch (cause) {
        rejected.push(cause instanceof Error ? cause.message : `${fileName} 無法上傳`)
      }
    }

    if (added > 0) await reload()
    if (mergedAny) void dictionary.load()
    return {
      added,
      skipped,
      rejected,
      ids,
      formatNotices,
      formatNotice: splitFormatNotice(formatNotices),
    }
  }

  async function replace(id: string, file: File) {
    const { kind, data } = await validateTemplateFile(file)
    if (kind !== (byId(id)?.kind ?? 'docx'))
      throw new Error('替換檔案必須維持相同類型（Word 或 PDF）。')
    if (kind === 'docx' && templateStorageMode() === 'indexeddb') listPlaceholders(data)
    const form = new FormData()
    let mergedOnReplace = false
    if (kind === 'docx') {
      const merges = await chooseMerges(file, file.name, id)
      if (merges === null) return null
      if (merges.length) {
        form.append('fieldMerges', JSON.stringify(merges))
        mergedOnReplace = true
      }
    }
    form.append('file', file)
    const response = await apiRequest(`/api/templates/${encodeURIComponent(id)}/file`, {
      method: 'PUT',
      body: form,
    })
    if (!response.ok) throw new Error(await apiErrorMessage(response, '無法替換範本。'))
    const result = (await response.json()) as {
      linkedCategoryCount: number
      formatNotices: string[]
    }
    // Drop all cached file bytes so every linked workflow gets the replacement.
    bytes.value = new Map()
    await reload()
    if (mergedOnReplace) void dictionary.load()
    return result
  }

  /** After a server-side rewrite (tag rename, version restore) cached bytes are stale. */
  async function reloadFiles() {
    bytes.value = new Map()
    await reload()
  }

  async function remove(id: string) {
    await load()
    await repository.delete(id)
    await reload()
  }

  async function bytesFor(id: string): Promise<ArrayBuffer | null> {
    const cached = bytes.value.get(id)
    if (cached && cached.byteLength > 0) return cached.slice(0)
    const record = await repository.get(id)
    if (!record || record.data.byteLength === 0) return null
    const next = new Map(bytes.value)
    next.set(id, record.data)
    bytes.value = next
    return record.data.slice(0)
  }

  void load()

  return {
    items,
    total,
    ready,
    error,
    limit: templateLimit,
    load,
    reload,
    byId,
    addFiles,
    remove,
    replace,
    reloadFiles,
    bytesFor,
  }
})
