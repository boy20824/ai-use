// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'
import MembersView from './MembersView.vue'

const request = vi.hoisted(() => vi.fn())
vi.mock('@/services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/api')>()),
  apiRequest: request,
}))
vi.mock('@/stores/session', () => ({ useSessionStore: () => ({ user: { id: 'me' } }) }))

let app: App | undefined
let host: HTMLDivElement
const member = (id: string, username: string, active: boolean) => ({
  id,
  username,
  displayName: username,
  nickname: username,
  role: 'user',
  active,
  canManageCategories: false,
  createdAt: '2026-01-01T00:00:00.000Z',
})
let rows = [
  member('me', 'mock-admin', true),
  member('a', 'mock-a', true),
  member('b', 'mock-b', false),
]

async function mount() {
  request.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body)) as { active?: boolean }
      rows = rows.map((row) =>
        url.endsWith('/' + row.id) && body.active !== undefined
          ? { ...row, active: body.active }
          : row,
      )
    }
    return Response.json({ members: rows })
  })
  host = document.createElement('div')
  document.body.append(host)
  app = createApp(MembersView)
  app.mount(host)
  await vi.waitFor(() => expect(host.textContent).not.toContain('正在讀取會員'))
}
const patches = () => request.mock.calls.filter((call) => call[1]?.method === 'PATCH')
const rowButton = (username: string, label: string) => {
  const row = [...host.querySelectorAll('tbody tr')].find(
    (tr) => tr.children[2]?.textContent?.trim() === username,
  )!
  return [...row.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent?.trim() === label,
  )!
}
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
const dialogButton = (label: string) =>
  [...dialog()!.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent?.trim() === label,
  )!
const settle = async () => {
  for (let i = 0; i < 4; i++) await nextTick()
}

afterEach(() => {
  app?.unmount()
  host?.remove()
  rows = [
    member('me', 'mock-admin', true),
    member('a', 'mock-a', true),
    member('b', 'mock-b', false),
  ]
  vi.resetAllMocks()
})

it('opens a confirm dialog for 停用 and sends no PATCH before confirming', async () => {
  await mount()
  const opener = rowButton('mock-a', '停用')
  opener.focus()
  opener.click()
  await settle()
  expect(dialog()).not.toBeNull()
  expect(dialog()!.querySelector('h2')?.textContent).toBe('停用「mock-a」？')
  expect(dialog()!.textContent).toContain(
    '停用後，這個帳號會立即無法登入，已登入的階段也會立即失效。之後可以再按「啟用」恢復。',
  )
  expect(dialogButton('確定停用').classList.contains('btn-danger')).toBe(true)
  expect(dialogButton('取消')).toBeTruthy()
  expect(document.activeElement).toBe(dialogButton('取消'))
  expect(patches()).toHaveLength(0)
})

it.each(['cancel', 'escape', 'backdrop'] as const)(
  'closes the disable dialog on %s without PATCH and restores focus',
  async (how) => {
    await mount()
    const opener = rowButton('mock-a', '停用')
    opener.focus()
    opener.click()
    await settle()
    if (how === 'cancel') dialogButton('取消').click()
    else if (how === 'escape')
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      )
    else dialog()!.parentElement!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await settle()
    expect(dialog()).toBeNull()
    expect(patches()).toHaveLength(0)
    expect(document.activeElement).toBe(opener)
  },
)

it('keeps Tab focus inside the disable dialog', async () => {
  await mount()
  rowButton('mock-a', '停用').click()
  await settle()
  for (let i = 0; i < 4; i++) {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, shiftKey: i % 2 === 1 }),
    )
    expect(dialog()!.contains(document.activeElement)).toBe(true)
  }
})

it('disables the member after 確定停用 with one PATCH and shows 已停用帳號。', async () => {
  await mount()
  rowButton('mock-a', '停用').click()
  await settle()
  dialogButton('確定停用').click()
  await vi.waitFor(() => expect(host.textContent).toContain('已停用帳號。'))
  expect(patches()).toHaveLength(1)
  expect(patches()[0]![0]).toBe('/api/members/a')
  expect(JSON.parse(String(patches()[0]![1].body))).toEqual({ active: false })
  await settle()
  expect(dialog()).toBeNull()
  expect(rowButton('mock-a', '啟用')).toBeTruthy()
})

it('still enables a disabled member immediately without a dialog', async () => {
  await mount()
  rowButton('mock-b', '啟用').click()
  await vi.waitFor(() => expect(host.textContent).toContain('已啟用帳號。'))
  expect(dialog()).toBeNull()
  expect(patches()).toHaveLength(1)
  expect(JSON.parse(String(patches()[0]![1].body))).toEqual({ active: true })
})
