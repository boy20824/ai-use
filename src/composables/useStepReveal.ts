import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue'
import { prefersReducedMotion } from './usePointerMotion'

export type RevealState = 'pending' | 'in'

const STEP_SELECTOR = '[data-field-step-id]'
// A step that sits inside the bottom margin of a page that cannot scroll would never
// intersect, so anything already on screen is shown after this long.
const SAFETY_MS = 900

/**
 * Fades each step of the workbench in once, the first time it scrolls into view.
 * It only hands out a `data-reveal` state for the stylesheet; it never touches the
 * step data. With reduced motion, or without IntersectionObserver, `state()` stays
 * undefined, so no step is ever hidden. The observer is disconnected on unmount.
 */
export function useStepReveal(root: Ref<HTMLElement | null>, active: () => boolean) {
  const enabled = typeof IntersectionObserver !== 'undefined' && !prefersReducedMotion() && active()
  const seen = ref(new Set<string>())
  const order = new Map<string, number>()
  let observer: IntersectionObserver | null = null
  let safety = 0

  function stepId(el: Element) {
    return (el as HTMLElement).dataset.fieldStepId ?? ''
  }
  function show(id: string, rank = 0) {
    if (!enabled || !id || seen.value.has(id)) return
    order.set(id, Math.min(rank, 3))
    seen.value = new Set(seen.value).add(id)
  }
  function state(id: string): RevealState | undefined {
    if (!enabled) return undefined
    return seen.value.has(id) ? 'in' : 'pending'
  }
  function delayIndex(id: string) {
    return order.get(id) ?? 0
  }
  function observe() {
    if (!observer || !root.value) return
    for (const el of root.value.querySelectorAll(STEP_SELECTOR)) {
      if (!seen.value.has(stepId(el))) observer.observe(el)
    }
    window.clearTimeout(safety)
    safety = window.setTimeout(() => {
      for (const el of root.value?.querySelectorAll(STEP_SELECTOR) ?? []) {
        const box = el.getBoundingClientRect()
        if (box.top < window.innerHeight && box.bottom > 0) show(stepId(el))
      }
    }, SAFETY_MS)
  }

  onMounted(() => {
    if (!enabled) return
    observer = new IntersectionObserver(
      (entries) => {
        let rank = 0
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          show(stepId(entry.target), rank++)
          observer?.unobserve(entry.target)
        }
      },
      { rootMargin: '0px 0px -8% 0px' },
    )
    observe()
  })
  onBeforeUnmount(() => {
    window.clearTimeout(safety)
    observer?.disconnect()
    observer = null
  })

  return { state, delayIndex, show, observe }
}
