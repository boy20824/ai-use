// @vitest-environment happy-dom
import { confirmedNavigation } from '@/test/confirmedNavigation'
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, type App } from 'vue'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import PizZip from 'pizzip'
import CategoryView from './CategoryView.vue'
import type { CaseCategory } from '@/types/domain'
import { useCategoryStore } from '@/stores/categories'
import { useFieldDictionaryStore } from '@/stores/fieldDictionary'
import { listPlaceholders } from '@/services/docxTemplates'
import { buildDocx, paragraph, run, wordDocument } from '../../shared/docxFixture'

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  downloadBytes: vi.fn(),
  downloadBlob: vi.fn(),
  aliases: {} as Record<string, string>,
  library: [] as { id: string; fileName: string; placeholders: string[]; data: Uint8Array }[],
}))
vi.mock('@/services/api', () => ({
  apiRequest: mocks.request,
  apiErrorMessage: async () => 'Mock API failure',
}))
vi.mock('@/stores/session', () => ({
  useSessionStore: () => ({ authenticated: true, canEditCategory: true, isSysadmin: false }),
}))
vi.mock('@/stores/templates', () => ({
  useTemplateStore: () => ({
    get items() {
      return mocks.library
    },
    byId: (id: string) => mocks.library.find((t) => t.id === id),
    bytesFor: async (id: string) => mocks.library.find((t) => t.id === id)?.data,
    reload: async () => {},
  }),
}))
vi.mock('@/utils/download', () => ({
  downloadBytes: mocks.downloadBytes,
  downloadBlob: mocks.downloadBlob,
}))

let app: App | undefined
let host: HTMLDivElement
afterEach(() => {
  app?.unmount()
  host?.remove()
  vi.clearAllMocks()
})

async function settle() {
  for (let i = 0; i < 3; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await nextTick()
  }
}

// Synthetic Mock templates: one uses the primary name, the other the alias.
async function mountWorkbench() {
  const category: CaseCategory = {
    id: 'mock',
    name: 'Mock 別名',
    summary: '',
    updatedAt: '',
    templateCount: 2,
    steps: [{ id: 'base', body: '製作文件（Mock）', templateIds: ['a', 'b'] }],
    baseSteps: [{ stepId: 'base', sortOrder: 0 }],
    modules: [],
  }
  mocks.library = [
    ['a', '筆錄：{{犯嫌姓名}}'],
    ['b', '通知：{{犯嫌明子}}'],
  ].map(([id, text]) => {
    const data = buildDocx({ document: wordDocument(paragraph(run('', text!))) })
    return { id: id!, fileName: `${id}（Mock）.docx`, placeholders: listPlaceholders(data), data }
  })
  mocks.request.mockImplementation(async (url: string) => {
    if (url === '/api/categories') return Response.json({ categories: [category] })
    if (url === '/api/fields')
      return Response.json({ aliases: mocks.aliases, fields: [], similar: [] })
    throw new Error(`Unexpected mock request ${url}`)
  })
  const pinia = createPinia()
  await useCategoryStore(pinia).load()
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/categories/:id', component: CategoryView },
      { path: '/categories', component: { render: () => h('div') } },
    ],
  })
  await confirmedNavigation(router, '/categories/mock')
  await router.isReady()
  host = document.createElement('div')
  document.body.append(host)
  app = createApp({ render: () => h(RouterView) })
    .use(pinia)
    .use(router)
  app.mount(host)
  await settle()
}

const inputsFor = (key: string) => [
  ...host.querySelectorAll<HTMLElement>(`[data-field-key="${key}"] input`),
]

async function type(element: HTMLInputElement, value: string) {
  element.value = value
  element.dispatchEvent(new Event('input', { bubbles: true }))
  await settle()
}

function documentText(data: Uint8Array) {
  return new PizZip(data).file('word/document.xml')!.asText()
}

it('shows one input for merged fields and fills every alias tag with the same value', async () => {
  mocks.aliases = { 犯嫌明子: '犯嫌姓名' }
  await mountWorkbench()
  expect(inputsFor('犯嫌明子')).toHaveLength(0)
  expect(inputsFor('犯嫌姓名')).toHaveLength(1)
  await type(inputsFor('犯嫌姓名')[0] as HTMLInputElement, '王小明（Mock）')
  const generate = [...host.querySelectorAll('button')].filter(
    (b) => b.textContent?.trim() === '產生',
  )
  expect(generate).toHaveLength(2)
  generate[1]!.click()
  await vi.waitFor(() => expect(mocks.downloadBytes).toHaveBeenCalled())
  const output = mocks.downloadBytes.mock.calls[0]![0] as Uint8Array
  expect(documentText(output)).toContain('通知：王小明（Mock）')
  // Only the dictionary was read; case values never left the browser.
  expect(mocks.request.mock.calls.every(([url, init]) => !init?.body && url !== '/api/cases')).toBe(
    true,
  )
})

it('keeps the fields separate without an alias, then asks before folding different values', async () => {
  mocks.aliases = {}
  await mountWorkbench()
  await type(inputsFor('犯嫌姓名')[0] as HTMLInputElement, '李大華（Mock）')
  await type(inputsFor('犯嫌明子')[0] as HTMLInputElement, '王小明（Mock）')

  // The fields get merged while this draft is open (for example in another tab).
  mocks.aliases = { 犯嫌明子: '犯嫌姓名' }
  await useFieldDictionaryStore().load()
  await settle()
  const panel = host.querySelector('.alias-conflicts')!
  expect(panel.textContent).toContain('合併的欄位有不同的值')
  const generate = [...host.querySelectorAll<HTMLButtonElement>('button')].filter(
    (b) => b.textContent?.trim() === '產生',
  )
  expect(generate.every((b) => b.disabled)).toBe(true)
  // Nothing was overwritten while waiting for the choice.
  expect((inputsFor('犯嫌姓名')[0] as HTMLInputElement).value).toBe('李大華（Mock）')

  const keep = [...panel.querySelectorAll('button')].find((b) =>
    b.textContent?.includes('王小明（Mock）'),
  )!
  keep.click()
  await settle()
  expect(host.querySelector('.alias-conflicts')).toBeNull()
  expect((inputsFor('犯嫌姓名')[0] as HTMLInputElement).value).toBe('王小明（Mock）')

  // Unmerging copies the value to both fields so nothing is lost.
  mocks.aliases = {}
  await useFieldDictionaryStore().load()
  await settle()
  expect((inputsFor('犯嫌明子')[0] as HTMLInputElement).value).toBe('王小明（Mock）')
  expect((inputsFor('犯嫌姓名')[0] as HTMLInputElement).value).toBe('王小明（Mock）')
})
