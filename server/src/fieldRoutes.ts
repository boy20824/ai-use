import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import {
  canonicalName,
  findNearMatches,
  isNearMatch,
  isReservedTag,
  mergeAliases,
  removeAlias,
  tagNameError,
  type AliasChangeError,
  type FieldAliases,
} from '../../shared/fieldDictionary.ts'
import type { AppConfig } from './config.ts'
import type { AppQueries } from './db.ts'
import {
  listPlaceholders,
  normalizeDocx,
  renameTagInDocx,
  TagRenameError,
  type ZipLimits,
} from './docxXml.ts'
import { maxTemplateVersions, type FieldAuditAction, type FieldQueries } from './fieldDictionary.ts'
import { readTemplateBytes, writeTemplateFile } from './files.ts'
import { hasZipHeader } from '../../shared/templateUpload.ts'

interface SessionUser {
  username: string
  role: string
  canManageCategories: boolean
}

export interface FieldRouteDeps {
  queries: AppQueries
  fields: FieldQueries
  config: AppConfig
  fail: (reply: FastifyReply, status: number, error: string, message: string) => unknown
  requireUser: (request: FastifyRequest, reply: FastifyReply) => SessionUser | null
}

const templateIdSchema = z.string().regex(/^[a-zA-Z0-9-]{1,64}$/)
const tagSchema = z.string().superRefine((value, context) => {
  const error = tagNameError(value)
  if (error) context.addIssue({ code: 'custom', message: error })
})
const mergeSchema = z.object({ primary: tagSchema, alias: tagSchema }).strict()
const renameSchema = z
  .object({
    from: tagSchema,
    to: tagSchema,
    templateIds: z.array(templateIdSchema).min(1).max(100),
  })
  .strict()
const fieldMergesSchema = z.array(mergeSchema).max(50)

export const aliasErrorMessages: Record<AliasChangeError, string> = {
  'same-name': '不能把欄位合併到自己。',
  reserved: '日期相關欄位由系統產生，不能合併或改名。',
  'invalid-name': '欄位名稱格式不正確。',
  'already-alias': '這個名稱已經是其他欄位的別名，請先解除別名。',
  'primary-is-alias': '主名稱已經是別名。',
}

const deniedMessage = '只有系統管理員或被授權的使用者可以維護欄位字典與範本。'

function firstIssue(error: z.ZodError, fallback = '輸入格式不正確。'): string {
  const issue = error.issues.find((item) => item.code === 'custom')
  return issue?.message ?? fallback
}

export function zipLimitsFor(config: AppConfig): ZipLimits {
  return {
    maxEntries: config.maxZipEntries,
    maxCompressedBytes: config.maxUploadBytes,
    maxUncompressedBytes: config.maxZipUncompressedBytes,
  }
}

/** Every tag or alias name already known to the dictionary, optionally ignoring one template. */
export function knownTags(fields: FieldQueries, aliases: FieldAliases, exceptTemplateId = '') {
  const known = new Set<string>()
  for (const template of fields.templateTags())
    if (template.id !== exceptTemplateId) for (const tag of template.tags) known.add(tag)
  for (const [alias, primary] of Object.entries(aliases)) known.add(alias).add(primary)
  return known
}

/**
 * Checks merges chosen in the upload dialog. Returns the next alias map, or an error
 * message; nothing is written here.
 */
export function planUploadMerges(
  fields: FieldQueries,
  raw: unknown,
  placeholders: string[],
  exceptTemplateId: string,
): { aliases: Record<string, string>; merges: { alias: string; primary: string }[] } | string {
  let parsedJson: unknown = []
  if (typeof raw === 'string' && raw.trim()) {
    try {
      parsedJson = JSON.parse(raw) as unknown
    } catch {
      return '欄位合併選項格式不正確。'
    }
  }
  const parsed = fieldMergesSchema.safeParse(parsedJson)
  if (!parsed.success) return firstIssue(parsed.error, '欄位合併選項格式不正確。')
  let aliases: Record<string, string> = fields.aliases()
  const known = knownTags(fields, aliases, exceptTemplateId)
  const merges: { alias: string; primary: string }[] = []
  for (const merge of parsed.data) {
    if (!placeholders.includes(merge.alias)) return `範本裡沒有標記 {{${merge.alias}}}。`
    if (!known.has(merge.primary)) return `欄位字典裡沒有「${merge.primary}」。`
    const result = mergeAliases(aliases, merge.alias, merge.primary)
    if ('error' in result) return aliasErrorMessages[result.error]
    aliases = result.aliases
    merges.push({ alias: merge.alias, primary: result.primary })
  }
  return { aliases, merges }
}

function displayName(fileName: string) {
  return fileName.replace(/\.(docx|pdf)$/i, '')
}

export function fieldDictionary(fields: FieldQueries) {
  const aliases = fields.aliases()
  const usagesByTemplate = new Map<string, ReturnType<FieldQueries['usages']>>()
  for (const usage of fields.usages())
    usagesByTemplate.set(usage.templateId, [
      ...(usagesByTemplate.get(usage.templateId) ?? []),
      usage,
    ])
  const entries = new Map<
    string,
    {
      name: string
      aliases: Set<string>
      templates: { id: string; fileName: string; tag: string }[]
      locations: string[]
      steps: Set<string>
    }
  >()
  const entry = (name: string) => {
    let item = entries.get(name)
    if (!item) {
      item = { name, aliases: new Set(), templates: [], locations: [], steps: new Set() }
      entries.set(name, item)
    }
    return item
  }
  for (const template of fields.templateTags()) {
    for (const tag of new Set(template.tags)) {
      const item = entry(canonicalName(tag, aliases))
      if (tag !== item.name) item.aliases.add(tag)
      item.templates.push({ id: template.id, fileName: template.fileName, tag })
      for (const usage of usagesByTemplate.get(template.id) ?? []) {
        item.steps.add(usage.stepId)
        const location = `${usage.categoryName}－${usage.stepLabel}－${displayName(template.fileName)}`
        if (!item.locations.includes(location)) item.locations.push(location)
      }
    }
  }
  for (const [alias, primary] of Object.entries(aliases)) entry(primary).aliases.add(alias)
  const list = [...entries.values()]
    .map((item) => ({
      name: item.name,
      aliases: [...item.aliases].sort(),
      templates: item.templates,
      locations: item.locations,
      stepCount: item.steps.size,
      reserved: isReservedTag(item.name),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'))
  const similar: [string, string][] = []
  for (const [index, item] of list.entries())
    for (const other of list.slice(index + 1))
      if (isNearMatch(item.name, other.name)) similar.push([item.name, other.name])
  return { aliases, fields: list, similar }
}

export function registerFieldRoutes(app: FastifyInstance, deps: FieldRouteDeps) {
  const { queries, fields, config, fail, requireUser } = deps

  function requireFieldManager(
    request: FastifyRequest,
    reply: FastifyReply,
    action: FieldAuditAction,
    detail: unknown,
  ) {
    const user = requireUser(request, reply)
    if (!user) return null
    if (user.role === 'sysadmin' || user.canManageCategories) return user
    fields.audit(user.username, action, 'denied', detail)
    fail(reply, 403, 'forbidden', deniedMessage)
    return null
  }

  app.get('/api/fields', async (request, reply) => {
    if (!requireUser(request, reply)) return
    return fieldDictionary(fields)
  })

  const similarCheck = async (request: FastifyRequest, reply: FastifyReply) => {
    const rawId = (request.params as { id?: unknown }).id
    const user = requireFieldManager(request, reply, 'similar_check', {})
    if (!user) return
    const exceptId = typeof rawId === 'string' ? rawId : ''
    if (
      exceptId &&
      (!templateIdSchema.safeParse(exceptId).success || !queries.getTemplateFile(exceptId))
    )
      return fail(reply, 404, 'not-found', '找不到範本。')
    const file = await request.file()
    if (!file) return fail(reply, 400, 'invalid-input', '請選擇 .docx 檔案。')
    const data = await file.toBuffer()
    if (data.byteLength > config.maxUploadBytes)
      return fail(
        reply,
        413,
        'payload-too-large',
        `Word 超過大小上限（${config.maxUploadBytes} bytes）。`,
      )
    let placeholders: string[]
    try {
      if (!hasZipHeader(data)) throw new Error('not-zip')
      const limits = zipLimitsFor(config)
      placeholders = listPlaceholders(normalizeDocx(data, limits).data, limits)
    } catch {
      // Upload gives the detailed reason; the check only answers when it can read the file.
      return { placeholders: [], matches: [] }
    }
    const aliases = fields.aliases()
    const known = knownTags(fields, aliases, exceptId)
    const summary = fieldDictionary(fields)
    const steps = new Map(summary.fields.map((item) => [item.name, item.stepCount]))
    return {
      placeholders,
      matches: findNearMatches(placeholders, [...known], aliases).map((match) => ({
        tag: match.tag,
        candidates: match.candidates.map((name) => ({ name, stepCount: steps.get(name) ?? 0 })),
      })),
    }
  }
  app.post('/api/templates/similar-check', similarCheck)
  app.post('/api/templates/:id/similar-check', similarCheck)

  app.post('/api/fields/merge', async (request, reply) => {
    const body = (request.body ?? {}) as Record<string, unknown>
    const user = requireFieldManager(request, reply, 'field_merge', {
      primary: String(body.primary ?? '').slice(0, 40),
      alias: String(body.alias ?? '').slice(0, 40),
    })
    if (!user) return
    const parsed = mergeSchema.safeParse(request.body)
    if (!parsed.success) return fail(reply, 400, 'invalid-input', firstIssue(parsed.error))
    const before = fields.aliases()
    const result = mergeAliases(before, parsed.data.alias, parsed.data.primary)
    if ('error' in result) return fail(reply, 409, result.error, aliasErrorMessages[result.error])
    if (!knownTags(fields, before).has(parsed.data.primary))
      return fail(reply, 400, 'invalid-input', `欄位字典裡沒有「${parsed.data.primary}」。`)
    fields.saveAliases(result.aliases, user.username)
    fields.audit(user.username, 'field_merge', 'allowed', {
      alias: parsed.data.alias,
      primary: result.primary,
      before: before[parsed.data.alias] ?? null,
      movedAliases: Object.keys(before).filter((name) => before[name] === parsed.data.alias),
    })
    return fieldDictionary(fields)
  })

  app.delete('/api/fields/aliases/:alias', async (request, reply) => {
    const alias = String((request.params as { alias?: unknown }).alias ?? '')
    const user = requireFieldManager(request, reply, 'field_unmerge', { alias: alias.slice(0, 40) })
    if (!user) return
    if (tagNameError(alias)) return fail(reply, 400, 'invalid-input', '欄位名稱格式不正確。')
    const before = fields.aliases()
    const next = removeAlias(before, alias)
    if (!next) return fail(reply, 404, 'not-found', '找不到這個別名。')
    fields.saveAliases(next, user.username)
    fields.audit(user.username, 'field_unmerge', 'allowed', { alias, primary: before[alias] })
    return fieldDictionary(fields)
  })

  app.post('/api/templates/rename-tag', async (request, reply) => {
    const body = (request.body ?? {}) as Record<string, unknown>
    const user = requireFieldManager(request, reply, 'tag_rename', {
      from: String(body.from ?? '').slice(0, 40),
      to: String(body.to ?? '').slice(0, 40),
    })
    if (!user) return
    const parsed = renameSchema.safeParse(request.body)
    if (!parsed.success) return fail(reply, 400, 'invalid-input', firstIssue(parsed.error))
    const { from, to } = parsed.data
    const templateIds = [...new Set(parsed.data.templateIds)]
    if (from === to) return fail(reply, 400, 'invalid-input', '新名稱與原標記相同。')
    if (isReservedTag(from) || isReservedTag(to))
      return fail(reply, 400, 'reserved', aliasErrorMessages.reserved)
    const limits = zipLimitsFor(config)
    const aliasesBefore = fields.aliases()
    const knownBefore = knownTags(fields, aliasesBefore)
    const plans: {
      id: string
      fileName: string
      before: Buffer
      beforeTags: string[]
      after: Buffer
      afterTags: string[]
      record: NonNullable<ReturnType<AppQueries['getTemplateFile']>>
    }[] = []
    for (const id of templateIds) {
      const record = queries.getTemplateFile(id)
      if (!record) return fail(reply, 404, 'not-found', '找不到範本。')
      const name = displayName(record.fileName)
      if (record.kind !== 'docx')
        return fail(reply, 400, 'invalid-input', `「${name}」不是 Word 範本，不能改標記。`)
      if (!record.placeholders.includes(from))
        return fail(
          reply,
          400,
          'not-found',
          `「${name}」裡找不到標記 {{${from}}}，沒有產生新版本。`,
        )
      if (fields.versionStats(id).count >= maxTemplateVersions - 1)
        return fail(
          reply,
          409,
          'too-many-versions',
          `「${name}」的版本紀錄已達上限，沒有產生新版本。`,
        )
      const before = readTemplateBytes(config.uploadDir, id, record.data, 'docx')
      if (!before)
        return fail(reply, 400, 'unreadable', `「${name}」檔案無法讀取，沒有產生新版本。`)
      try {
        const renamed = renameTagInDocx(before, from, to, limits)
        const after = Buffer.from(renamed.data)
        const afterTags = listPlaceholders(after, limits)
        if (!afterTags.includes(to) || afterTags.includes(from))
          throw new TagRenameError('unreadable')
        plans.push({
          id,
          fileName: record.fileName,
          before,
          beforeTags: record.placeholders,
          after,
          afterTags,
          record,
        })
      } catch (cause) {
        const reason = cause instanceof TagRenameError ? cause.reason : 'unreadable'
        return fail(
          reply,
          400,
          reason,
          reason === 'not-found'
            ? `「${name}」裡找不到標記 {{${from}}}，沒有產生新版本。`
            : `「${name}」檔案無法讀取或已損毀，沒有產生新版本。`,
        )
      }
    }
    // Renaming into a name that already exists counts as a merge, so open drafts and
    // templates that were not renamed keep sharing one value.
    const mergesInto = knownBefore.has(to) && !Object.hasOwn(aliasesBefore, from)
    const merged = mergesInto ? mergeAliases(aliasesBefore, from, to) : null
    const written: typeof plans = []
    const versions: { id: string; version: number }[] = []
    try {
      for (const plan of plans) {
        writeTemplateFile(config.uploadDir, plan.id, plan.after, 'docx')
        written.push(plan)
      }
      fields.transaction(() => {
        for (const plan of plans) {
          if (fields.versionStats(plan.id).count === 0)
            fields.addVersion({
              templateId: plan.id,
              fileName: plan.fileName,
              placeholders: plan.beforeTags,
              data: plan.before,
              note: '改名前原始版本',
              by: user.username,
            })
          queries.replaceTemplate({
            ...plan.record,
            data: plan.after,
            sizeBytes: plan.after.byteLength,
            placeholders: plan.afterTags,
          })
          versions.push({
            id: plan.id,
            version: fields.addVersion({
              templateId: plan.id,
              fileName: plan.fileName,
              placeholders: plan.afterTags,
              data: plan.after,
              note: `改名 ${from}→${to}`,
              by: user.username,
            }),
          })
        }
        if (merged && !('error' in merged)) fields.saveAliases(merged.aliases, user.username)
      })
    } catch (error) {
      for (const plan of written) writeTemplateFile(config.uploadDir, plan.id, plan.before, 'docx')
      throw error
    }
    fields.audit(user.username, 'tag_rename', 'allowed', { from, to, versions })
    if (merged && !('error' in merged))
      fields.audit(user.username, 'field_merge', 'allowed', {
        alias: from,
        primary: merged.primary,
        via: 'rename',
      })
    return { versions, merged: Boolean(merged && !('error' in merged)) }
  })

  app.get('/api/templates/:id/versions', async (request, reply) => {
    if (!requireUser(request, reply)) return
    const parsed = templateIdSchema.safeParse((request.params as { id?: unknown }).id)
    if (!parsed.success) return fail(reply, 400, 'invalid-input', '輸入格式不正確。')
    if (!queries.getTemplateFile(parsed.data))
      return fail(reply, 404, 'not-found', '找不到這份範本。')
    return { versions: fields.versions(parsed.data) }
  })

  app.post('/api/templates/:id/versions/:version/restore', async (request, reply) => {
    const params = request.params as { id?: unknown; version?: unknown }
    const user = requireFieldManager(request, reply, 'template_restore', {
      templateId: String(params.id ?? '').slice(0, 64),
      version: String(params.version ?? '').slice(0, 12),
    })
    if (!user) return
    const id = templateIdSchema.safeParse(params.id)
    const version = z.coerce.number().int().min(1).max(1_000_000).safeParse(params.version)
    if (!id.success || !version.success)
      return fail(reply, 400, 'invalid-input', '輸入格式不正確。')
    const record = queries.getTemplateFile(id.data)
    const snapshot = record ? fields.version(id.data, version.data) : null
    if (!record || !snapshot) return fail(reply, 404, 'not-found', '找不到這個版本。')
    if (record.kind !== 'docx')
      return fail(reply, 400, 'invalid-input', '只有 Word 範本有版本紀錄。')
    if (fields.versionStats(id.data).count >= maxTemplateVersions)
      return fail(reply, 409, 'too-many-versions', '版本紀錄已達上限。')
    const previous = readTemplateBytes(config.uploadDir, id.data, record.data, 'docx')
    writeTemplateFile(config.uploadDir, id.data, snapshot.data, 'docx')
    let restored = 0
    try {
      fields.transaction(() => {
        queries.replaceTemplate({
          ...record,
          fileName: snapshot.fileName,
          data: snapshot.data,
          sizeBytes: snapshot.data.byteLength,
          placeholders: snapshot.placeholders,
        })
        restored = fields.addVersion({
          templateId: id.data,
          fileName: snapshot.fileName,
          placeholders: snapshot.placeholders,
          data: snapshot.data,
          note: `還原至第 ${version.data} 版`,
          by: user.username,
        })
      })
    } catch (error) {
      if (previous) writeTemplateFile(config.uploadDir, id.data, previous, 'docx')
      throw error
    }
    fields.audit(user.username, 'template_restore', 'allowed', {
      templateId: id.data,
      restoredFrom: version.data,
      version: restored,
    })
    return { version: restored, versions: fields.versions(id.data) }
  })
}
