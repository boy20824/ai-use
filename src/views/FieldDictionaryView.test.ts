// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import FieldMergeDialog from '@/components/FieldMergeDialog.vue'
import { useFieldDictionaryStore } from '@/stores/fieldDictionary'
import FieldDictionaryView from './FieldDictionaryView.vue'

// Mock dictionary only: tag names and Mock template names, no case values.
const dictionary = {
  aliases: { 犯嫌明子: '犯嫌姓名' },
  fields: [
    {
      name: '犯嫌姓名',
      aliases: ['犯嫌明子'],
      templates: [
        { id: 'mock-a', fileName: '筆錄A（Mock）.docx', tag: '犯嫌姓名' },
        { id: 'mock-b', fileName: '筆錄B（Mock）.docx', tag: '犯嫌明子' },
      ],
      locations: ['竊盜（Mock）－製作筆錄－筆錄A（Mock）'],
      stepCount: 1,
      reserved: false,
    },
    {
      name: '員警姓名',
      aliases: [],
      templates: [{ id: 'mock-c', fileName: '報告（Mock）.docx', tag: '員警姓名' }],
      locations: [],
      stepCount: 0,
      reserved: false,
    },
    { name: '姓名', aliases: [], templates: [], locations: [], stepCount: 0, reserved: false },
  ],
  similar: [['員警姓名', '姓名']],
}
const mocks = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('@/services/api', () => ({
  apiRequest: mocks.request,
  apiErrorMessage: async () => 'Mock error',
}))
vi.mock('@/stores/templates', () => ({
  useTemplateStore: () => ({ reloadFiles: vi.fn(async () => {}) }),
}))

let app: App | undefined
let host: HTMLDivElement
afterEach(() => {
  app?.unmount()
  app = undefined
  host?.remove()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

async function mount(component: object, ready = 'table, [role="status"]') {
  mocks.request.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === '/api/fields') return Response.json(dictionary)
    if (url === '/api/fields/merge') return Response.json(dictionary)
    if (url.startsWith('/api/fields/aliases/')) return Response.json({ ...dictionary, aliases: {} })
    if (url === '/api/templates/rename-tag')
      return init?.body?.toString().includes('已存在')
        ? Response.json({ message: 'Mock error' }, { status: 400 })
        : Response.json({ versions: [], merged: true })
    return Response.json({})
  })
  host = document.createElement('div')
  document.body.append(host)
  app = createApp(component)
  app.mount(host)
  if (ready) await vi.waitFor(() => expect(host.querySelector(ready)).not.toBeNull())
}
const button = (label: string) =>
  [...document.querySelectorAll('button')].find(
    (element) =>
      element.getAttribute('aria-label') === label || element.textContent?.trim() === label,
  )!

it('lists primary names with aliases and copies the full tag with braces', async () => {
  const writeText = vi.fn(async () => {})
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  await mount(FieldDictionaryView)
  const rows = [...host.querySelectorAll('tbody tr')]
  expect(rows).toHaveLength(3)
  expect(rows[0]!.textContent).toContain('犯嫌明子')
  expect(rows[0]!.textContent).toContain('竊盜（Mock）－製作筆錄－筆錄A（Mock）')
  button('複製標記 {{犯嫌姓名}}').click()
  await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('{{犯嫌姓名}}'))
  await nextTick()
  expect(button('複製標記 {{犯嫌姓名}}').textContent).toContain('已複製')
})

it('filters by name or alias and by possible duplicates', async () => {
  await mount(FieldDictionaryView)
  const search = host.querySelector<HTMLInputElement>('#field-search')!
  search.value = '明子'
  search.dispatchEvent(new Event('input'))
  // Leaving rows fade out for a moment before they are removed.
  await vi.waitFor(() => expect(host.querySelectorAll('tbody tr')).toHaveLength(1))
  search.value = ''
  search.dispatchEvent(new Event('input'))
  const only = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!
  only.checked = true
  only.dispatchEvent(new Event('change'))
  await vi.waitFor(() =>
    expect(
      [...host.querySelectorAll('tbody tr > td:first-child')].map((cell) => cell.textContent),
    ).toEqual([expect.stringContaining('員警姓名'), expect.stringContaining('姓名')]),
  )
})

it('lines a hovered row up with its similar rows without changing any text', async () => {
  await mount(FieldDictionaryView)
  const rows = [...host.querySelectorAll<HTMLElement>('tbody tr')]
  const before = rows.map((row) => row.textContent)
  const hover = (row: HTMLElement, type: string) =>
    row.dispatchEvent(Object.assign(new Event(type), { pointerType: 'mouse' }))
  hover(rows[1]!, 'pointerenter')
  await nextTick()
  expect(rows[1]!.classList.contains('is-align')).toBe(true)
  expect(rows[2]!.classList.contains('is-pair')).toBe(true)
  expect(rows[0]!.classList.contains('is-pair')).toBe(false)
  expect(rows[2]!.querySelectorAll('.fd-ch.is-diff')).toHaveLength(0)
  expect(rows.map((row) => row.textContent)).toEqual(before)
  hover(rows[1]!, 'pointerleave')
  await nextTick()
  expect(host.querySelectorAll('.is-align, .is-pair')).toHaveLength(0)
  // Touch and pen taps never leave a row stuck in the hover state.
  rows[1]!.dispatchEvent(Object.assign(new Event('pointerenter'), { pointerType: 'touch' }))
  await nextTick()
  expect(host.querySelectorAll('.is-align')).toHaveLength(0)
})

it('merges, unmerges and renames through confirmation dialogs', async () => {
  await mount(FieldDictionaryView)
  button('合併其他欄位到 員警姓名').click()
  await nextTick()
  const select = document.querySelector<HTMLSelectElement>('#merge-source')!
  expect(select.value).toBe('姓名')
  button('合併').click()
  await vi.waitFor(() =>
    expect(mocks.request).toHaveBeenCalledWith('/api/fields/merge', {
      method: 'POST',
      body: JSON.stringify({ alias: '姓名', primary: '員警姓名' }),
    }),
  )
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull())

  button('解除別名 犯嫌明子').click()
  await nextTick()
  ;[...document.querySelectorAll('[role="dialog"] button')]
    .find((element) => element.textContent?.trim() === '解除別名')!
    .dispatchEvent(new MouseEvent('click'))
  await vi.waitFor(() =>
    expect(mocks.request).toHaveBeenCalledWith(
      `/api/fields/aliases/${encodeURIComponent('犯嫌明子')}`,
      { method: 'DELETE' },
    ),
  )
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull())

  await vi.waitFor(() => expect(button('在範本中改名 犯嫌姓名')).toBeTruthy())
  button('在範本中改名 犯嫌姓名').click()
  await nextTick()
  const to = document.querySelector<HTMLInputElement>('#rename-to')!
  to.value = '{{壞}}'
  to.dispatchEvent(new Event('input'))
  button('改名並存新版本').click()
  await nextTick()
  expect(document.querySelector('#rename-error')!.textContent).toContain('大括號')
  expect(mocks.request).not.toHaveBeenCalledWith('/api/templates/rename-tag', expect.anything())
  to.value = '嫌疑人姓名'
  to.dispatchEvent(new Event('input'))
  button('改名並存新版本').click()
  await vi.waitFor(() =>
    expect(mocks.request).toHaveBeenCalledWith('/api/templates/rename-tag', {
      method: 'POST',
      body: JSON.stringify({ from: '犯嫌姓名', to: '嫌疑人姓名', templateIds: ['mock-a'] }),
    }),
  )
  await vi.waitFor(() => expect(host.textContent).toContain('已視同合併'))
})

it('asks about near matches on upload with 保留 selected by default', async () => {
  await mount(FieldMergeDialog, '')
  const store = useFieldDictionaryStore()
  const answer = store.askMerges('筆錄（Mock）.docx', [
    { tag: '犯嫌明子', candidates: [{ name: '犯嫌姓名', stepCount: 2 }] },
  ])
  await nextTick()
  const dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.textContent).toContain('可能重複的欄位')
  expect(dialog.textContent).toContain('合併為 犯嫌姓名')
  expect(dialog.textContent).toContain('已用在 2 個步驟')
  const radios = [...dialog.querySelectorAll<HTMLInputElement>('input[type="radio"]')]
  expect(radios.map((radio) => radio.checked)).toEqual([true, false])
  button('確認上傳').click()
  await expect(answer).resolves.toEqual([])

  const merged = store.askMerges('筆錄（Mock）.docx', [
    { tag: '犯嫌明子', candidates: [{ name: '犯嫌姓名', stepCount: 2 }] },
  ])
  await nextTick()
  const choice = document.querySelectorAll<HTMLInputElement>(
    '[role="dialog"] input[type="radio"]',
  )[1]!
  choice.checked = true
  choice.dispatchEvent(new Event('change'))
  button('確認上傳').click()
  await expect(merged).resolves.toEqual([{ alias: '犯嫌明子', primary: '犯嫌姓名' }])

  const cancelled = store.askMerges('筆錄（Mock）.docx', [
    { tag: '犯嫌明子', candidates: [{ name: '犯嫌姓名', stepCount: 2 }] },
  ])
  await nextTick()
  button('取消').click()
  await expect(cancelled).resolves.toBeNull()
})
