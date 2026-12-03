import { onBeforeUnmount, ref } from 'vue'
import { prefersReducedMotion } from './usePointerMotion'

export type MovePhase = 'lift' | 'settle'

const SLIDE_MS = 300
const SETTLE_MS = 720
// A moved row is never held in its lifted look longer than this, even if the
// request that moves it never answers.
const GIVE_UP_MS = 8000

/**
 * Tracks the one row that was just moved with a button (or by drag and drop),
 * so the stylesheet can lift it above its neighbours while it slides and flash
 * its background once it lands. Purely visual: it never changes the order, the
 * focus or any text. With reduced motion it does nothing at all, so no motion
 * class is ever added.
 */
export function useMoveFeedback() {
  const movedId = ref<string | null>(null)
  const phase = ref<MovePhase>('lift')
  const timers: number[] = []

  function clearTimers() {
    while (timers.length) window.clearTimeout(timers.pop())
  }
  function begin(id: string) {
    clearTimers()
    if (prefersReducedMotion()) {
      movedId.value = null
      return
    }
    movedId.value = id
    phase.value = 'lift'
    timers.push(window.setTimeout(cancel, GIVE_UP_MS))
  }
  /** The row now has its new place: let it slide, then settle, then rest. */
  function landed() {
    if (movedId.value === null) return
    clearTimers()
    timers.push(
      window.setTimeout(() => {
        phase.value = 'settle'
      }, SLIDE_MS),
      window.setTimeout(cancel, SLIDE_MS + SETTLE_MS),
    )
  }
  /** The move did not happen (for example the server refused): drop the lift quietly. */
  function cancel() {
    clearTimers()
    movedId.value = null
  }
  function rowClass(id: string) {
    if (movedId.value !== id) return undefined
    return phase.value === 'lift' ? 'is-moving' : 'is-settle'
  }

  onBeforeUnmount(clearTimers)
  return { movedId, begin, landed, cancel, rowClass }
}
