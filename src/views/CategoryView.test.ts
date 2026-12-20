// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive, type App } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import CategoryView from './CategoryView.vue'
import CategoriesView from './CategoriesView.vue'
import AppShell from '@/layouts/AppShell.vue'

const mocks = vi.hoisted(() => ({
  session: { authenticated: true, canEditCategory: true, canDeleteCategory: true, logout: vi.fn() },
}))
vi.mock('@/components/SideNav.vue', () => ({
  default: { template: '<button @click="$emit(\'logout\')">Mock logout</button>' },
}))
const items = ['one', 'two'].map((id) => ({
  id,
  name: `Mock ${id}`,
  summary: '',
  group: 'criminal',
  updatedAt: '',
  templateCount: 1,
  fields: ['姓名', '警局'].map((key) => ({ id: key, key, type: 'text', scope: 'base' })),
  steps: [{ id: 'step', body: 'Mock step', templateIds: ['mock-template'] }],
  baseSteps: [{ stepId: 'step', sortOrder: 0 }],
}))
vi.mock('@/stores/categories', () => ({
  useCategoryStore: () => ({
    ready: true,
    total: 2,
    get items() {
      return items
    },
    byId: (id: string) => items.find((item) => item.id === id),
  }),
}))
vi.mock('@/stores/session', () => ({ useSessionStore: () => mocks.session }))
vi.mock('@/stores/templates', () => ({
  useTemplateStore: () => ({
    load: vi.fn(),
    items: [{ id: 'mock-template', placeholders: ['姓名', '日期'] }],
    byId: () => ({ id: 'mock-template', fileName: 'Mock.docx', placeholders: ['姓名', '日期'] }),
  }),
}))
let app: App
let host: HTMLDivElement
beforeEach(() => {
  mocks.session = reactive({
    authenticated: true,
    canEditCategory: true,
    canDeleteCategory: true,
    logout: vi.fn(async () => {
      mocks.session.authenticated = false
    }),
  })
})
afterEach(() => {
  app?.unmount()
  host?.remove()
  vi.restoreAllMocks()
})
async function mount(path = '/categories/one', shell = false) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/categories', component: CategoriesView },
      { path: '/categories/:id', component: CategoryView },
      { path: '/login', name: 'login', component: { template: '<p>Mock login</p>' } },
      { path: '/away', component: { template: '<p>Mock destination</p>' } },
    ],
  })
  await router.push(path)
  host = document.createElement('div')
  document.body.append(host)
  app = createApp({ render: () => h(shell ? AppShell : RouterView) }).use(router)
  app.mount(host)
  await nextTick()
  return router
}
const nameInput = () => host.querySelector<HTMLInputElement>('[data-field-key="姓名"] input')!
async function fill() {
  nameInput().value = 'Mock draft name'
  nameInput().dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
}
function dialog() {
  return host.querySelector('[role="dialog"]')
}
async function decision(confirm: boolean) {
  await vi.waitFor(() => expect(dialog()).not.toBeNull())
  dialog()!
    .querySelector<HTMLButtonElement>(confirm ? '.btn-primary' : '.btn-secondary')!
    .click()
  await nextTick()
}
it('shows a collapsed placeholder count for documents in the overview', async () => {
  await mount()
  host.querySelector<HTMLButtonElement>('#tab-overview')!.click()
  await nextTick()
  const details = host.querySelector<HTMLDetailsElement>('#panel-overview li details')!
  expect(details.querySelector('summary')?.textContent?.trim()).toBe('2 個欄位')
  expect(details.open).toBe(false)
  expect(details.textContent).toContain('姓名、日期')
  expect(details.closest('label')).toBeNull()
})

it.each(['/categories/one', '/categories'])(
  'leaves an empty workbench at %s without prompting for automatic defaults',
  async (path) => {
    const router = await mount(path)
    expect(host.querySelector<HTMLInputElement>('[data-field-key="警局"] input')!.value).not.toBe(
      '',
    )
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
    await router.push('/away')
    expect(router.currentRoute.value.path).toBe('/away')
    expect(dialog()).toBeNull()
  },
)
it.each(['/categories/one', '/categories'])(
  'keeps a filled draft at %s until leave is confirmed, including cancel and refresh protection',
  async (path) => {
    const storage = vi.spyOn(Storage.prototype, 'setItem')
    const router = await mount(path)
    await fill()
    const navigation = router.push('/away')
    await vi.waitFor(() => expect(dialog()).not.toBeNull())
    expect(nameInput().value).toBe('Mock draft name')
    expect(router.currentRoute.value.path).toBe(path)
    await decision(false)
    await navigation
    expect(router.currentRoute.value.path).toBe(path)
    expect(nameInput().value).toBe('Mock draft name')
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect(nameInput().value).toBe('Mock draft name')
    const accepted = router.push('/away')
    await decision(true)
    await accepted
    expect(router.currentRoute.value.path).toBe('/away')
    const after = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(after)
    expect(after.defaultPrevented).toBe(false)
    await router.push(path)
    expect(nameInput().value).toBe('')
    expect(storage).not.toHaveBeenCalled()
  },
)
it('guards reused workbench route updates', async () => {
  const router = await mount()
  await fill()
  const canceled = router.push('/categories/two')
  await decision(false)
  await canceled
  expect(router.currentRoute.value.path).toBe('/categories/one')
  expect(nameInput().value).toBe('Mock draft name')
  const accepted = router.push('/categories/two')
  await decision(true)
  await accepted
  expect(router.currentRoute.value.path).toBe('/categories/two')
  expect(nameInput().value).toBe('')
})
it('guards switching and filtering the embedded workbench without clearing on cancel', async () => {
  await mount('/categories')
  const originalWorkbench = host.querySelector('.case-workbench')
  await fill()
  host.querySelectorAll<HTMLButtonElement>('.case-select-row')[1]!.click()
  await decision(false)
  expect(nameInput().value).toBe('Mock draft name')
  expect(host.querySelector('.case-select-row.selected')?.textContent).toContain('Mock one')
  expect([...host.querySelectorAll('.case-workbench')]).toEqual([originalWorkbench])
  expect(host.querySelector('.case-detail-leave-active')).toBeNull()
  const search = host.querySelector<HTMLInputElement>('#category-search')!
  search.value = 'two'
  search.dispatchEvent(new Event('input', { bubbles: true }))
  await decision(false)
  expect(search.value).toBe('')
  expect(nameInput().value).toBe('Mock draft name')
  host.querySelectorAll<HTMLButtonElement>('.case-select-row')[1]!.click()
  await decision(true)
  await nextTick()
  expect(nameInput().value).toBe('')
  expect(host.querySelector('.case-select-row.selected')?.textContent).toContain('Mock two')
})

it.each([false, true])('keeps case controls intact with reduced motion %s', async (reduce) => {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query) =>
      ({ matches: query === '(prefers-reduced-motion: reduce)' && reduce }) as MediaQueryList,
  )
  await mount('/categories')
  const buttons = (selector: string) =>
    [...host.querySelectorAll<HTMLButtonElement>(selector)].map((button) =>
      button.textContent?.trim().replace(/\s+/g, ' '),
    )
  const rows = [...host.querySelectorAll<HTMLButtonElement>('.case-select-row')]
  const nav = '.category-group-tabs button, .workbench-content [role="tab"]'
  const labels = buttons(nav)
  const rowLabels = buttons('.case-select-row')
  const allButtonLabels = buttons('button, a.btn-primary')
  expect(rowLabels).toEqual(['Mock one1 個範本步驟›', 'Mock two1 個範本步驟›'])
  expect(labels).toEqual(['刑案', '一般行政', '內部申請', '範本步驟', '全部文件總覽'])
  const glide = host.querySelector('.case-selector > .sel-glide')
  if (reduce) expect(glide).toBeNull()
  else expect(glide?.getAttribute('aria-hidden')).toBe('true')
  expect(rows.map((row) => row.getAttribute('aria-pressed'))).toEqual(['true', 'false'])

  rows[1]!.click()
  await vi.waitFor(() => {
    const workbenches = host.querySelectorAll('.case-workbench')
    expect(workbenches).toHaveLength(1)
    expect(workbenches[0]?.querySelector('h1')?.textContent).toBe('Mock two')
  })
  expect(rows.map((row) => row.getAttribute('aria-pressed'))).toEqual(['false', 'true'])
  expect(rows.map((row) => row.classList.contains('selected'))).toEqual([false, true])
  expect(buttons(nav)).toEqual(labels)
  expect(buttons('.case-select-row')).toEqual(rowLabels)
  expect(buttons('button, a.btn-primary')).toEqual(allButtonLabels)
  if (reduce) expect(host.querySelector('.case-detail-enter-active')).toBeNull()
})

it('slides to a taller selection and places the highlight instantly after layout changes', async () => {
  vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: false } as MediaQueryList)
  let secondRowTop = 150
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.textContent?.includes('Mock two') ? secondRowTop : 80
  })
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.textContent?.includes('Mock two') ? 84 : 60
  })
  await mount('/categories')
  const glide = host.querySelector<HTMLElement>('.sel-glide')!
  expect(glide.style.getPropertyValue('--gy')).toBe('80px')
  expect(glide.style.getPropertyValue('--gh')).toBe('60px')

  host.querySelectorAll<HTMLButtonElement>('.case-select-row')[1]!.click()
  await vi.waitFor(() => expect(glide.style.getPropertyValue('--gy')).toBe('150px'))
  expect(glide.style.getPropertyValue('--gh')).toBe('84px')
  expect(glide.classList.contains('sel-glide-slide')).toBe(true)

  secondRowTop = 180
  window.dispatchEvent(new Event('resize'))
  expect(glide.style.getPropertyValue('--gy')).toBe('180px')
  expect(glide.classList.contains('sel-glide-slide')).toBe(false)

  const search = host.querySelector<HTMLInputElement>('#category-search')!
  search.value = 'no matches'
  search.dispatchEvent(new Event('input', { bubbles: true }))
  await vi.waitFor(() => expect(glide.style.opacity).toBe('0'))
  expect(glide.classList.contains('sel-glide-slide')).toBe(false)
})
it('protects date overrides even without text input and preserves the edit entry', async () => {
  const router = await mount()
  expect(host.querySelector('a[href="/categories/one/edit"]')?.textContent?.trim()).toBe(
    '編輯這個案件範本',
  )
  const toggle = host.querySelector<HTMLInputElement>('[role="switch"]')!
  toggle.checked = true
  toggle.dispatchEvent(new Event('change', { bubbles: true }))
  await nextTick()
  const navigation = router.push('/away')
  await decision(false)
  await navigation
  expect(toggle.checked).toBe(true)
})
it('still clears values and refresh protection on logout', async () => {
  await mount()
  await fill()
  mocks.session.authenticated = false
  await nextTick()
  expect(nameInput().value).toBe('')
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(false)
})

it.each(['/categories/one', '/categories'])(
  'asks before logout at %s and keeps the session and draft on cancel',
  async (path) => {
    const router = await mount(path, true)
    await fill()
    const logout = host.querySelector<HTMLButtonElement>('.desktop-sidebar button')!
    logout.click()
    await vi.waitFor(() => expect(dialog()?.textContent).toContain('離開工作台？'))
    expect(mocks.session.logout).not.toHaveBeenCalled()
    await decision(false)
    expect(mocks.session.logout).not.toHaveBeenCalled()
    expect(mocks.session.authenticated).toBe(true)
    expect(nameInput().value).toBe('Mock draft name')
    logout.click()
    await decision(true)
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('login'))
    expect(mocks.session.logout).toHaveBeenCalledTimes(1)
    expect(mocks.session.authenticated).toBe(false)
  },
)
it.each(['/categories/one', '/categories', '/away'])(
  'logs out immediately at %s without a draft or leave handler',
  async (path) => {
    const router = await mount(path, true)
    host.querySelector<HTMLButtonElement>('.desktop-sidebar button')!.click()
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('login'))
    expect(dialog()).toBeNull()
    expect(mocks.session.logout).toHaveBeenCalledTimes(1)
  },
)
it('uses the shared danger modal to delete a category, with Escape and focus restoration', async () => {
  await mount()
  const opener = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent?.trim() === '刪除案件範本',
  )!
  opener.focus()
  opener.click()
  await nextTick()
  expect(dialog()?.textContent).toContain('刪除「Mock one」')
  expect(dialog()?.querySelector('.btn-danger')?.textContent).toContain('確定刪除')
  expect(dialog()?.parentElement?.classList.contains('fixed')).toBe(true)
  expect(dialog()?.contains(document.activeElement)).toBe(true)
  document.activeElement!.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
  )
  await nextTick()
  expect(dialog()).toBeNull()
  expect(document.activeElement).toBe(opener)
})

it.each([
  [true, false, 'smooth'],
  [true, true, 'instant'],
  [false, false, undefined],
])(
  'only scrolls the workbench after a mobile selection (mobile %s, reduced motion %s)',
  async (mobile, reducedMotion, behavior) => {
    const media = vi.spyOn(window, 'matchMedia').mockImplementation(
      (query) =>
        ({
          matches: query === '(max-width: 767px)' ? mobile : reducedMotion,
        }) as MediaQueryList,
    )
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView')
    await mount('/categories')
    const listButton = host.querySelectorAll<HTMLButtonElement>('.case-select-row')[1]!
    listButton.focus()
    listButton.click()
    await vi.waitFor(() =>
      expect(host.querySelector('.case-workbench h1')?.textContent).toContain('Mock two'),
    )
    expect(media).toHaveBeenCalledWith('(max-width: 767px)')
    if (behavior) {
      expect(scroll.mock.contexts).toContain(host.querySelector('.case-workbench'))
      expect(scroll).toHaveBeenCalledWith({ block: 'start', behavior })
    } else {
      expect(scroll.mock.contexts).not.toContain(host.querySelector('.case-workbench'))
      expect(document.activeElement).toBe(listButton)
    }
  },
)

it('keeps per-step edit links behind the existing edit permission', async () => {
  mocks.session.canEditCategory = false
  await mount()
  expect(host.querySelector('.fixed-step')).not.toBeNull()
  expect(host.querySelector('[aria-label^="編輯此步驟"]')).toBeNull()
})

it('scrolls to the first action row when mobile browser chrome would cover it', async () => {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query) =>
      ({
        matches: query === '(max-width: 767px)',
      }) as MediaQueryList,
  )
  const mockBounds = { x: 0, y: 0, height: 0, width: 0, top: 0, left: 0, right: 0 }
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const bottom = this.classList.contains('case-edit-actions') ? window.innerHeight + 50 : 0
    return { ...mockBounds, bottom, toJSON: () => ({ ...mockBounds, bottom }) }
  })
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView')
  await mount('/categories')
  host.querySelectorAll<HTMLButtonElement>('.case-select-row')[1]!.click()
  await vi.waitFor(() =>
    expect(host.querySelector('.case-workbench h1')?.textContent).toContain('Mock two'),
  )
  expect(scroll.mock.contexts).toContain(host.querySelector('.case-edit-actions'))
  expect(scroll).toHaveBeenCalledWith({ block: 'start', behavior: 'smooth' })
})

async function settleTicks() {
  for (let i = 0; i < 4; i++) await nextTick()
}
function mockTabGeometry(tabTop: number, tabBottom: number, navTop: number) {
  const nav = document.createElement('nav')
  nav.className = 'mobile-bottom-nav'
  document.body.append(nav)
  const bounds = { x: 0, y: 0, width: 0, left: 0, right: 0 }
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const [top, bottom] =
      this === nav
        ? [navTop, navTop + 65]
        : this.getAttribute('role') === 'tablist'
          ? [tabTop, tabBottom]
          : [0, 0]
    return { ...bounds, top, bottom, height: bottom - top, toJSON: () => ({}) }
  })
  return nav
}
const phoneMedia = (mobile: boolean, reducedMotion = false) =>
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query) =>
      ({
        matches:
          query === '(max-width: 767px)'
            ? mobile
            : query === '(prefers-reduced-motion: reduce)' && reducedMotion,
      }) as MediaQueryList,
  )

it.each([
  [false, 'smooth'],
  [true, 'instant'],
])(
  'scrolls a directly opened phone workbench until the tabs clear the bottom nav (reduced motion %s)',
  async (reducedMotion, behavior) => {
    phoneMedia(true, reducedMotion)
    const nav = mockTabGeometry(760, 804, 779)
    const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
    try {
      await mount('/categories/one')
      await settleTicks()
      expect(scrollBy).toHaveBeenCalledWith({ top: 25, behavior })
    } finally {
      nav.remove()
    }
  },
)

it('does not scroll a directly opened phone workbench when the tabs are already visible', async () => {
  phoneMedia(true)
  const nav = mockTabGeometry(700, 744, 779)
  const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
  try {
    await mount('/categories/one')
    await settleTicks()
    expect(scrollBy).not.toHaveBeenCalled()
  } finally {
    nav.remove()
  }
})

it.each([
  ['/categories/one', false],
  ['/categories', true],
] as const)('does not auto-scroll tabs on load at %s (mobile %s)', async (path, mobile) => {
  phoneMedia(mobile)
  const nav = mockTabGeometry(760, 804, 700)
  const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
  try {
    await mount(path)
    await settleTicks()
    expect(scrollBy).not.toHaveBeenCalled()
  } finally {
    nav.remove()
  }
})
