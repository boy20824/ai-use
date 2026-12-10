import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import PizZip from 'pizzip'
import { afterEach, describe, expect, it } from 'vitest'
import { docxMimeType } from '../../shared/templateUpload.ts'
import {
  buildDocx,
  differentRPr,
  kaiBoldRPr,
  paragraph,
  run,
  wordDocument,
  wordHeader,
} from '../../shared/docxFixture.ts'
import { buildApp } from './app.ts'
import { createQueries, migrate, openDatabase, type AppDatabase } from './db.ts'
import { listPlaceholders, renameTagInDocx, TagRenameError } from './docxXml.ts'
import { createFieldQueries, migrateFieldDictionary } from './fieldDictionary.ts'
import { loginWithCsrf } from './loginTestHelper.ts'
import { seedReferenceData } from './seed.ts'
import { makeConfig, testOrigin as origin, testPasswords, testSamplePath } from './testSupport.ts'

const scratch = mkdtempSync(path.join(tmpdir(), 'ai-use-field-dict-'))

// All documents below are synthetic Mock templates.
function mockTemplate(...tags: string[]) {
  return buildDocx({
    document: wordDocument(
      paragraph(run('', 'Mock 範本：')) +
        tags.map((tag) => paragraph(run(kaiBoldRPr, `{{${tag}}}`))).join(''),
    ),
  })
}

function splitRunTemplate() {
  // Word often stores one tag as several runs: "{{犯嫌" + "明" + "子}}".
  return buildDocx({
    document: wordDocument(
      paragraph(
        run('', '姓名：') +
          run(kaiBoldRPr, '{{犯嫌') +
          run(differentRPr, '明') +
          run(kaiBoldRPr, '子}}') +
          run('', '（Mock）'),
      ) + paragraph(run('', '地址：{{地址}}')),
    ),
    header: wordHeader(paragraph(run('', '{{ 犯嫌') + run('', '明子 }}'))),
  })
}

function partXml(data: Uint8Array, name: string) {
  return new PizZip(data).file(name)!.asText()
}

function multipart(fileName: string, data: Uint8Array, fields: Record<string, string> = {}) {
  const boundary = '----fielddict'
  const chunks: Uint8Array[] = []
  for (const [name, value] of Object.entries(fields))
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
      ),
    )
  chunks.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: ${docxMimeType}\r\n\r\n`,
    ),
    data,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  )
  return {
    payload: Buffer.concat(chunks),
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
  }
}

describe('renameTagInDocx', () => {
  it('renames a tag split across runs, keeps the first run format and everything else', () => {
    const source = splitRunTemplate()
    expect(listPlaceholders(source)).toEqual(['犯嫌明子', '地址'])
    const result = renameTagInDocx(source, '犯嫌明子', '犯嫌姓名')
    expect(result.count).toBe(2)
    expect(listPlaceholders(result.data)).toEqual(['犯嫌姓名', '地址'])
    const xml = partXml(result.data, 'word/document.xml')
    expect(xml).toContain(`<w:r>${kaiBoldRPr}<w:t>{{犯嫌姓名}}</w:t></w:r>`)
    // The middle and last runs only held the old tag and are gone; nearby runs stay byte for byte.
    expect(xml).not.toContain(differentRPr)
    expect(xml).toContain(run('', '姓名：'))
    expect(xml).toContain(run('', '（Mock）'))
    expect(xml).toContain(run('', '地址：{{地址}}'))
    expect(partXml(result.data, 'word/header1.xml')).toContain('{{犯嫌姓名}}')
    expect(partXml(result.data, 'word/footer1.xml')).toBe(partXml(source, 'word/footer1.xml'))
    expect(partXml(result.data, '[Content_Types].xml')).toBe(partXml(source, '[Content_Types].xml'))
  })

  it('only touches runs that hold the renamed tag', () => {
    const source = buildDocx({
      document: wordDocument(
        paragraph(run(differentRPr, '{{姓') + run(kaiBoldRPr, '名}}') + run('', '{{犯嫌明子}}')),
      ),
    })
    const xml = partXml(renameTagInDocx(source, '犯嫌明子', '犯嫌姓名').data, 'word/document.xml')
    expect(xml).toContain(run(differentRPr, '{{姓') + run(kaiBoldRPr, '名}}'))
    expect(xml).toContain(run('', '{{犯嫌姓名}}'))
  })

  it('fails without changes when the tag is missing or the file is broken', () => {
    expect(() => renameTagInDocx(mockTemplate('姓名'), '犯嫌明子', '犯嫌姓名')).toThrow(
      TagRenameError,
    )
    try {
      renameTagInDocx(new Uint8Array([0x50, 0x4b, 3, 4, 1, 2, 3]), 'a', 'b')
    } catch (error) {
      expect((error as TagRenameError).reason).toBe('unreadable')
    }
  })
})

describe('field dictionary API', () => {
  const databases: AppDatabase[] = []
  afterEach(() => {
    for (const db of databases.splice(0)) db.close()
  })

  async function boot() {
    const db = openDatabase(':memory:')
    databases.push(db)
    migrate(db)
    const config = makeConfig({ scratch })
    seedReferenceData(createQueries(db), testPasswords, testSamplePath, config.uploadDir, false)
    const app = await buildApp(db, config)
    const login = async (username: string) => {
      const response = await loginWithCsrf(app, {
        method: 'POST',
        url: '/api/auth/login',
        payload: { username },
      })
      expect(response.statusCode).toBe(200)
      const session = response.cookies.find((cookie) => cookie.name === 'session')!.value
      const csrf = response.cookies.find((cookie) => cookie.name === 'csrf')!.value
      return { cookies: { session, csrf }, headers: { origin, 'x-csrf-token': csrf } }
    }
    const upload = async (
      who: Awaited<ReturnType<typeof login>>,
      name: string,
      data: Uint8Array,
      fields: Record<string, string> = {},
    ) => {
      const body = multipart(name, data, fields)
      return app.inject({
        method: 'POST',
        url: '/api/templates',
        cookies: who.cookies,
        headers: { ...who.headers, ...body.headers },
        payload: body.payload,
      })
    }
    return { app, db, login, upload, fields: createFieldQueries(db) }
  }

  it('suggests near matches on upload and merges only when chosen', async () => {
    const { app, login, upload, fields } = await boot()
    const admin = await login('admin')
    expect((await upload(admin, '筆錄A（Mock）.docx', mockTemplate('犯嫌姓名'))).statusCode).toBe(
      201,
    )

    const check = multipart('筆錄B（Mock）.docx', mockTemplate('犯嫌明子', '案號'))
    const similar = await app.inject({
      method: 'POST',
      url: '/api/templates/similar-check',
      cookies: admin.cookies,
      headers: { ...admin.headers, ...check.headers },
      payload: check.payload,
    })
    expect(similar.statusCode).toBe(200)
    expect(similar.json().matches).toEqual([
      { tag: '犯嫌明子', candidates: [{ name: '犯嫌姓名', stepCount: 0 }] },
    ])
    // The check never writes anything.
    expect(fields.templateTags()).toHaveLength(1)

    const kept = await upload(admin, '筆錄B（Mock）.docx', mockTemplate('犯嫌明子'))
    expect(kept.statusCode).toBe(201)
    expect(fields.aliases()).toEqual({})

    const merged = await upload(admin, '筆錄C（Mock）.docx', mockTemplate('犯嫌明子', '案號'), {
      fieldMerges: JSON.stringify([{ alias: '犯嫌明子', primary: '犯嫌姓名' }]),
    })
    expect(merged.statusCode).toBe(201)
    expect(fields.aliases()).toEqual({ 犯嫌明子: '犯嫌姓名' })
    const dictionary = (
      await app.inject({ method: 'GET', url: '/api/fields', cookies: admin.cookies })
    ).json()
    const entry = dictionary.fields.find((item: { name: string }) => item.name === '犯嫌姓名')
    expect(entry.aliases).toEqual(['犯嫌明子'])
    expect(entry.templates).toHaveLength(3)
    expect(dictionary.fields.some((item: { name: string }) => item.name === '犯嫌明子')).toBe(false)
    expect(fields.auditRows().at(-1)).toMatchObject({ action: 'field_merge', result: 'allowed' })
  })

  it('rejects an invalid upload merge without storing the template', async () => {
    const { upload, login, fields } = await boot()
    const admin = await login('admin')
    const before = fields.templateTags().length
    const response = await upload(admin, 'X（Mock）.docx', mockTemplate('犯嫌明子'), {
      fieldMerges: JSON.stringify([{ alias: '犯嫌明子', primary: '不存在的欄位' }]),
    })
    expect(response.statusCode).toBe(400)
    expect(fields.templateTags()).toHaveLength(before)
    expect(fields.aliases()).toEqual({})
  })

  it('merges and unmerges manually, rejecting chains and bad names', async () => {
    const { app, login, upload, fields } = await boot()
    const admin = await login('admin')
    await upload(admin, 'A（Mock）.docx', mockTemplate('犯嫌姓名', '犯嫌明子', '嫌犯姓名'))
    const merge = (payload: object) =>
      app.inject({ method: 'POST', url: '/api/fields/merge', ...admin, payload })
    expect((await merge({ primary: '犯嫌姓名', alias: '犯嫌明子' })).statusCode).toBe(200)
    // Merging into an alias resolves to its primary, so the map never chains.
    expect((await merge({ primary: '犯嫌明子', alias: '嫌犯姓名' })).statusCode).toBe(200)
    expect(fields.aliases()).toEqual({ 犯嫌明子: '犯嫌姓名', 嫌犯姓名: '犯嫌姓名' })
    expect((await merge({ primary: '犯嫌姓名', alias: '<script>' })).statusCode).toBe(400)
    expect((await merge({ primary: '犯嫌姓名', alias: '{{x}}' })).statusCode).toBe(400)
    expect((await merge({ primary: '日期', alias: '犯嫌姓名' })).statusCode).toBe(409)
    expect((await merge({ primary: '犯嫌姓名', alias: 'a'.repeat(31) })).statusCode).toBe(400)

    const removed = await app.inject({
      method: 'DELETE',
      url: `/api/fields/aliases/${encodeURIComponent('犯嫌明子')}`,
      ...admin,
    })
    expect(removed.statusCode).toBe(200)
    expect(fields.aliases()).toEqual({ 嫌犯姓名: '犯嫌姓名' })
    const missing = await app.inject({
      method: 'DELETE',
      url: `/api/fields/aliases/${encodeURIComponent('犯嫌明子')}`,
      ...admin,
    })
    expect(missing.statusCode).toBe(404)
  })

  it('denies writes without the template permission and records the denial', async () => {
    const { app, login, upload, fields } = await boot()
    const admin = await login('admin')
    const created = await upload(admin, 'A（Mock）.docx', mockTemplate('犯嫌明子'))
    const id = created.json().template.id as string
    const clerk = await login('clerk')
    const attempts = [
      {
        method: 'POST' as const,
        url: '/api/fields/merge',
        payload: { primary: '犯嫌明子', alias: '姓名' },
      },
      { method: 'DELETE' as const, url: `/api/fields/aliases/${encodeURIComponent('犯嫌明子')}` },
      {
        method: 'POST' as const,
        url: '/api/templates/rename-tag',
        payload: { from: '犯嫌明子', to: '犯嫌姓名', templateIds: [id] },
      },
      { method: 'POST' as const, url: `/api/templates/${id}/versions/1/restore` },
    ]
    for (const attempt of attempts) {
      const response = await app.inject({ ...attempt, ...clerk })
      expect(response.statusCode).toBe(403)
    }
    const denied = fields.auditRows().filter((row) => row.result === 'denied')
    expect(denied.map((row) => [row.actor_username, row.action])).toEqual([
      ['clerk', 'field_merge'],
      ['clerk', 'field_unmerge'],
      ['clerk', 'tag_rename'],
      ['clerk', 'template_restore'],
    ])
    // Reading the dictionary needs only a login.
    expect(
      (await app.inject({ method: 'GET', url: '/api/fields', cookies: clerk.cookies })).statusCode,
    ).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/api/fields' })).statusCode).toBe(401)
    expect(
      listPlaceholders(
        new Uint8Array(
          (
            await app.inject({
              method: 'GET',
              url: `/api/templates/${id}/file`,
              cookies: admin.cookies,
            })
          ).rawPayload,
        ),
      ),
    ).toEqual(['犯嫌明子'])
  })

  it('renames tags into a new version, restores the old one and fails cleanly', async () => {
    const { app, login, upload, fields } = await boot()
    const admin = await login('admin')
    const created = await upload(admin, 'A（Mock）.docx', splitRunTemplate())
    const other = await upload(admin, 'B（Mock）.docx', mockTemplate('地址'))
    const id = created.json().template.id as string
    const otherId = other.json().template.id as string
    const file = async () =>
      new Uint8Array(
        (
          await app.inject({
            method: 'GET',
            url: `/api/templates/${id}/file`,
            cookies: admin.cookies,
          })
        ).rawPayload,
      )
    const original = await file()

    const failed = await app.inject({
      method: 'POST',
      url: '/api/templates/rename-tag',
      ...admin,
      payload: { from: '犯嫌明子', to: '犯嫌姓名', templateIds: [id, otherId] },
    })
    expect(failed.statusCode).toBe(400)
    expect(failed.json().message).toContain('找不到標記')
    expect(fields.versions(id)).toEqual([])
    expect(await file()).toEqual(original)

    const renamed = await app.inject({
      method: 'POST',
      url: '/api/templates/rename-tag',
      ...admin,
      payload: { from: '犯嫌明子', to: '犯嫌姓名', templateIds: [id] },
    })
    expect(renamed.statusCode).toBe(200)
    expect(renamed.json()).toEqual({ versions: [{ id, version: 2 }], merged: false })
    expect(listPlaceholders(await file())).toEqual(['犯嫌姓名', '地址'])
    const versions = (
      await app.inject({
        method: 'GET',
        url: `/api/templates/${id}/versions`,
        cookies: admin.cookies,
      })
    ).json().versions
    expect(
      versions.map((item: { version: number; note: string }) => [item.version, item.note]),
    ).toEqual([
      [2, '改名 犯嫌明子→犯嫌姓名'],
      [1, '改名前原始版本'],
    ])

    const restored = await app.inject({
      method: 'POST',
      url: `/api/templates/${id}/versions/1/restore`,
      ...admin,
    })
    expect(restored.statusCode).toBe(200)
    expect(await file()).toEqual(original)
    const listed = (
      await app.inject({ method: 'GET', url: '/api/templates', cookies: admin.cookies })
    )
      .json()
      .templates.find((item: { id: string }) => item.id === id)
    expect(listed.placeholders).toEqual(['犯嫌明子', '地址'])
    expect(fields.versions(id)[0]).toMatchObject({ version: 3, note: '還原至第 1 版', by: 'admin' })
    expect(fields.auditRows().map((row) => row.action)).toEqual(['tag_rename', 'template_restore'])
  })

  it('treats renaming into an existing field as a merge', async () => {
    const { app, login, upload, fields } = await boot()
    const admin = await login('admin')
    await upload(admin, 'A（Mock）.docx', mockTemplate('犯嫌姓名'))
    const created = await upload(admin, 'B（Mock）.docx', mockTemplate('犯嫌明子'))
    const response = await app.inject({
      method: 'POST',
      url: '/api/templates/rename-tag',
      ...admin,
      payload: { from: '犯嫌明子', to: '犯嫌姓名', templateIds: [created.json().template.id] },
    })
    expect(response.json().merged).toBe(true)
    expect(fields.aliases()).toEqual({ 犯嫌明子: '犯嫌姓名' })
  })
})

describe('field dictionary migration', () => {
  it('adds its tables without changing existing rows', () => {
    const db = openDatabase(':memory:')
    try {
      // A database from before this feature: the regular migration only.
      migrate(db)
      const queries = createQueries(db)
      seedReferenceData(
        queries,
        testPasswords,
        testSamplePath,
        makeConfig({ scratch }).uploadDir,
        false,
      )
      const data = Buffer.from(mockTemplate('犯嫌明子'))
      queries.insertTemplate({
        id: 'mock-old-template',
        fileName: '舊範本（Mock）.docx',
        kind: 'docx',
        mimeType: docxMimeType,
        sizeBytes: data.byteLength,
        addedAt: '2026-12-01',
        placeholders: ['犯嫌明子'],
        origin: 'upload',
        usages: [],
        data,
      })
      queries.insertAudit('admin', 'upload', 'mock-old-template', '舊範本（Mock）.docx', '')
      const oldTables = [
        'templates',
        'categories',
        'category_steps',
        'step_templates',
        'audit_log',
        'users',
      ]
      const snapshot = () =>
        Object.fromEntries(
          oldTables.map((table) => [table, db.prepare(`SELECT * FROM ${table}`).all()]),
        )
      const before = snapshot()
      expect(before.templates.length).toBeGreaterThan(0)
      migrate(db)
      migrateFieldDictionary(db)
      migrateFieldDictionary(db)
      expect(snapshot()).toEqual(before)
      const created = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('field_aliases','template_versions','field_audit_log') ORDER BY name",
        )
        .all()
      expect(created).toEqual([
        { name: 'field_aliases' },
        { name: 'field_audit_log' },
        { name: 'template_versions' },
      ])
      expect(createFieldQueries(db).aliases()).toEqual({})
    } finally {
      db.close()
    }
  })
})
