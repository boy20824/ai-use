// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive, type App } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import CategoryView from './CategoryView.vue'

const mocks = vi.hoisted(() => ({
  session: { authenticated: true, canEditCategory: true, canDeleteCategory: true, logout: vi.fn() },
}))
const items = [
  {
    id: 'one',
    name: 'Mock one',
    summary: '',
    group: 'criminal',
    updatedAt: '',
    templateCount: 0,
    fields: [],
    steps: [
      { id: 's1', title: 'Mock step A', body: 'A', templateIds: [] },
      { id: 's2', title: 'Mock step B', body: 'B', templateIds: [] },
    ],
    baseSteps: [
      { stepId: 's1', sortOrder: 0 },
      { stepId: 's2', sortOrder: 1 },
    ],
  },
]
vi.mock('@/stores/categories', () => ({
  useCategoryStore: () => ({
    ready: true,
    total: 1,
    get items() {
      return items
    },
    byId: (id: string) => items.find((item) => item.id === id),
  }),
}))
vi.mock('@/stores/session', () => ({ useSessionStore: () => mocks.session }))
vi.mock('@/stores/templates', () => ({
  useTemplateStore: () => ({ load: vi.fn(), items: [], byId: () => undefined }),
}))

type Callback = (entries: Partial<IntersectionObserverEntry>[]) => void
class FakeObserver {
  static all: FakeObserver[] = []
  observed = new Set<Element>()
  disconnect = vi.fn(() => this.observed.clear())
  constructor(
    public callback: Callback,
    public options?: IntersectionObserverInit,
  ) {
    FakeObserver.all.push(this)
  }
  observe(el: Element) {
    this.observed.add(el)
  }
  unobserve(el: Element) {
    this.observed.delete(el)
  }
}
function setMotion(reduce: boolean, observer = true) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: reduce && query.includes('reduce'),
    media: query,
  }))
  if (observer) vi.stubGlobal('IntersectionObserver', FakeObserver)
  else vi.stubGlobal('IntersectionObserver', undefined)
}

let app: App
let host: HTMLDivElement
beforeEach(() => {
  FakeObserver.all = []
  mocks.session = reactive({
    authenticated: true,
    canEditCategory: true,
    canDeleteCategory: true,
    logout: vi.fn(),
  })
})
afterEach(() => {
  app?.unmount()
  host?.remove()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
async function mount() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/categories/:id', component: CategoryView }],
  })
  await router.push('/categories/one')
  host = document.createElement('div')
  document.body.append(host)
  app = createApp({ render: () => h(RouterView) }).use(router)
  app.mount(host)
  await nextTick()
}
const rows = () => [...host.querySelectorAll<HTMLElement>('.fixed-step')]

it('hides steps until they scroll into view, reveals them once and stops watching them', async () => {
  setMotion(false)
  await mount()
  const io = FakeObserver.all[0]!
  expect(io.options?.rootMargin).toBe('0px 0px -8% 0px')
  expect(rows().map((row) => row.dataset.reveal)).toEqual(['pending', 'pending'])
  expect(io.observed.size).toBe(2)
  io.callback([{ isIntersecting: true, target: rows()[0]! }])
  await nextTick()
  expect(rows().map((row) => row.dataset.reveal)).toEqual(['in', 'pending'])
  expect(io.observed.has(rows()[0]!)).toBe(false)
  expect(io.observed.has(rows()[1]!)).toBe(true)
})

it('reveals a step that receives keyboard focus even if the observer has not fired', async () => {
  setMotion(false)
  await mount()
  rows()[1]!.dispatchEvent(new Event('focusin', { bubbles: true }))
  await nextTick()
  expect(rows()[1]!.dataset.reveal).toBe('in')
})

it('shows everything on screen after a short wait when the observer never reports it', async () => {
  vi.useFakeTimers()
  setMotion(false)
  await mount()
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    top: 100,
    bottom: 180,
  } as DOMRect)
  vi.advanceTimersByTime(1000)
  await nextTick()
  expect(rows().map((row) => row.dataset.reveal)).toEqual(['in', 'in'])
})

it('disconnects the observer when the page is left', async () => {
  setMotion(false)
  await mount()
  const io = FakeObserver.all[0]!
  app.unmount()
  expect(io.disconnect).toHaveBeenCalledTimes(1)
})

it('never hides or observes a step with reduced motion', async () => {
  setMotion(true)
  await mount()
  expect(FakeObserver.all).toHaveLength(0)
  expect(rows()).toHaveLength(2)
  expect(rows().every((row) => !row.hasAttribute('data-reveal'))).toBe(true)
})

it('never hides a step when IntersectionObserver is missing', async () => {
  setMotion(false, false)
  await mount()
  expect(rows().every((row) => !row.hasAttribute('data-reveal'))).toBe(true)
})

it('keeps the texts and aria-labels of the step controls', async () => {
  setMotion(false)
  await mount()
  const first = rows()[0]!
  expect(first.querySelector('.step-badge')?.textContent?.trim()).toBe('01')
  expect(first.querySelector('h3')?.textContent?.trim()).toBe('Mock step A')
  const link = first.querySelector('a')!
  expect(link.textContent?.trim()).toBe('編輯此步驟')
  expect(link.getAttribute('aria-label')).toBe('編輯此步驟：Mock step A')
  const box = first.querySelector<HTMLInputElement>('input[type="checkbox"]')!
  expect(box.getAttribute('aria-label')).toBe('Mock step A：已完成')
  expect(box.closest('label')?.textContent?.trim()).toBe('已完成')
  expect(first.querySelector('summary')?.textContent?.trim()).toBe('步驟說明 / 列印')
  expect(host.querySelector('.back-link')?.textContent?.trim()).toBe('回到全部流程')
  expect(host.querySelector('.check-tick')?.getAttribute('aria-hidden')).toBe('true')
})

it('flashes the label once when a step is ticked, not when it is unticked', async () => {
  vi.useFakeTimers()
  setMotion(false)
  await mount()
  const box = rows()[0]!.querySelector<HTMLInputElement>('input[type="checkbox"]')!
  const label = box.closest('label')!
  box.click()
  await nextTick()
  expect(label.classList.contains('is-flash')).toBe(true)
  vi.advanceTimersByTime(800)
  await nextTick()
  expect(label.classList.contains('is-flash')).toBe(false)
  box.click()
  await nextTick()
  expect(label.classList.contains('is-flash')).toBe(false)
})

it('does not flash when motion is reduced', async () => {
  setMotion(true)
  await mount()
  const box = rows()[0]!.querySelector<HTMLInputElement>('input[type="checkbox"]')!
  box.click()
  await nextTick()
  expect(box.closest('label')!.classList.contains('is-flash')).toBe(false)
})
