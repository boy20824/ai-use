import type { AppDatabase } from './db.ts'

/**
 * Field dictionary storage. Every table is new and created with IF NOT EXISTS, so
 * existing templates, categories and the audit trail are never rewritten.
 */
export function migrateFieldDictionary(db: AppDatabase) {
  db.exec(`CREATE TABLE IF NOT EXISTS field_aliases (
      alias TEXT PRIMARY KEY,
      primary_name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      created_by TEXT NOT NULL DEFAULT '');
    CREATE INDEX IF NOT EXISTS field_aliases_by_primary ON field_aliases(primary_name);
    CREATE TABLE IF NOT EXISTS template_versions (
      template_id TEXT NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
      version INTEGER NOT NULL,
      file_name TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      placeholders TEXT NOT NULL,
      data BLOB NOT NULL,
      created_at TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      actor_username TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (template_id, version));
    CREATE TABLE IF NOT EXISTS field_audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      actor_username TEXT NOT NULL,
      action TEXT NOT NULL,
      result TEXT NOT NULL DEFAULT 'allowed',
      detail TEXT NOT NULL DEFAULT '');
    CREATE INDEX IF NOT EXISTS field_audit_time ON field_audit_log(created_at, id);`)
}

export type FieldAuditAction =
  'field_merge' | 'field_unmerge' | 'tag_rename' | 'template_restore' | 'similar_check'

export interface TemplateVersionRecord {
  templateId: string
  version: number
  fileName: string
  sizeBytes: number
  placeholders: string[]
  createdAt: string
  note: string
  by: string
}

interface VersionRow {
  template_id: string
  version: number
  file_name: string
  size_bytes: number
  placeholders: string
  created_at: string
  note: string
  actor_username: string
}

function parseTags(raw: string): string[] {
  try {
    const value = JSON.parse(raw) as unknown
    return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : []
  } catch {
    return []
  }
}

const mapVersion = (row: VersionRow): TemplateVersionRecord => ({
  templateId: row.template_id,
  version: row.version,
  fileName: row.file_name,
  sizeBytes: row.size_bytes,
  placeholders: parseTags(row.placeholders),
  createdAt: row.created_at,
  note: row.note,
  by: row.actor_username,
})

export const maxTemplateVersions = 30

export function createFieldQueries(db: AppDatabase) {
  const listAliases = db.prepare('SELECT alias, primary_name FROM field_aliases ORDER BY alias')
  const deleteAlias = db.prepare('DELETE FROM field_aliases WHERE alias = ?')
  const insertAlias = db.prepare(
    'INSERT INTO field_aliases (alias, primary_name, created_at, created_by) VALUES (?, ?, ?, ?)',
  )
  const insertAudit = db.prepare(
    'INSERT INTO field_audit_log (created_at, actor_username, action, result, detail) VALUES (?, ?, ?, ?, ?)',
  )
  const listVersions = db.prepare(
    `SELECT template_id, version, file_name, size_bytes, placeholders, created_at, note, actor_username
     FROM template_versions WHERE template_id = ? ORDER BY version DESC`,
  )
  const getVersion = db.prepare(
    'SELECT data, file_name, placeholders FROM template_versions WHERE template_id = ? AND version = ?',
  )
  const lastVersion = db.prepare(
    'SELECT COALESCE(MAX(version), 0) AS version, COUNT(*) AS count FROM template_versions WHERE template_id = ?',
  )
  const insertVersion = db.prepare(
    `INSERT INTO template_versions
     (template_id, version, file_name, size_bytes, placeholders, data, created_at, note, actor_username)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  const allTemplateTags = db.prepare(
    "SELECT id, file_name, placeholders FROM templates WHERE kind = 'docx' ORDER BY added_at DESC, id DESC",
  )
  const usageRows = db.prepare(
    `SELECT st.template_id, s.id AS step_id, s.body, s.details, c.name AS category_name
     FROM step_templates st JOIN category_steps s ON s.id = st.step_id
     JOIN categories c ON c.id = s.category_id`,
  )

  function aliases(): Record<string, string> {
    const map: Record<string, string> = {}
    for (const row of listAliases.all() as { alias: string; primary_name: string }[])
      map[row.alias] = row.primary_name
    return map
  }

  return {
    aliases,
    /** Apply the new alias map in one transaction so no partial merge is ever visible. */
    saveAliases(next: Record<string, string>, actor: string, now = new Date().toISOString()) {
      const previous = aliases()
      db.transaction(() => {
        for (const alias of Object.keys(previous))
          if (previous[alias] !== next[alias]) deleteAlias.run(alias)
        for (const [alias, primary] of Object.entries(next))
          if (previous[alias] !== primary) insertAlias.run(alias, primary, now, actor)
      })()
    },
    audit(actor: string, action: FieldAuditAction, result: 'allowed' | 'denied', detail: unknown) {
      insertAudit.run(
        new Date().toISOString(),
        actor,
        action,
        result,
        JSON.stringify(detail).slice(0, 4000),
      )
    },
    auditRows() {
      return db.prepare('SELECT * FROM field_audit_log ORDER BY id').all() as {
        actor_username: string
        action: string
        result: string
        detail: string
      }[]
    },
    templateTags() {
      return (
        allTemplateTags.all() as { id: string; file_name: string; placeholders: string }[]
      ).map((row) => ({ id: row.id, fileName: row.file_name, tags: parseTags(row.placeholders) }))
    },
    usages() {
      return (
        usageRows.all() as {
          template_id: string
          step_id: string
          body: string
          details: string
          category_name: string
        }[]
      ).map((row) => {
        let title = ''
        try {
          const details = JSON.parse(row.details) as { title?: unknown }
          if (typeof details.title === 'string') title = details.title
        } catch {
          // Legacy rows without details still list the step body.
        }
        return {
          templateId: row.template_id,
          stepId: row.step_id,
          stepLabel: title || row.body,
          categoryName: row.category_name,
        }
      })
    },
    versions(templateId: string) {
      return (listVersions.all(templateId) as VersionRow[]).map(mapVersion)
    },
    version(templateId: string, version: number) {
      const row = getVersion.get(templateId, version) as
        { data: Buffer; file_name: string; placeholders: string } | undefined
      return row
        ? { data: row.data, fileName: row.file_name, placeholders: parseTags(row.placeholders) }
        : null
    },
    versionStats(templateId: string) {
      return lastVersion.get(templateId) as { version: number; count: number }
    },
    addVersion(entry: {
      templateId: string
      fileName: string
      placeholders: string[]
      data: Buffer
      note: string
      by: string
    }) {
      const { version } = lastVersion.get(entry.templateId) as { version: number }
      insertVersion.run(
        entry.templateId,
        version + 1,
        entry.fileName,
        entry.data.byteLength,
        JSON.stringify(entry.placeholders),
        entry.data,
        new Date().toISOString(),
        entry.note,
        entry.by,
      )
      return version + 1
    },
    transaction<T>(work: () => T): T {
      return db.transaction(work)()
    },
  }
}

export type FieldQueries = ReturnType<typeof createFieldQueries>
