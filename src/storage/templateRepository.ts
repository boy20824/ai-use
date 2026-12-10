import type { TemplateOrigin } from '@/types/domain'

interface TemplateUsage {
  categoryId: string
  categoryName: string
  stepId: string
  stepBody: string
  stepTitle?: string
  sortOrder: number
}

export interface TemplateSummary {
  kind: 'docx' | 'pdf'
  id: string
  fileName: string
  mimeType: string
  sizeBytes: number
  addedAt: string
  placeholders: string[]
  origin: TemplateOrigin
  usages: TemplateUsage[]
}

export interface StoredTemplate extends TemplateSummary {
  data: ArrayBuffer
}

interface PutTemplateResult {
  id: string
  formatNotices: string[]
}

export interface TemplateRepository {
  list(): Promise<StoredTemplate[]>
  get(id: string): Promise<StoredTemplate | null>
  put(
    record: StoredTemplate,
    stepId?: string,
    fieldMerges?: { alias: string; primary: string }[],
  ): Promise<PutTemplateResult>
  delete(id: string): Promise<void>
  getMeta(key: string): Promise<string | null>
  setMeta(key: string, value: string): Promise<void>
}
