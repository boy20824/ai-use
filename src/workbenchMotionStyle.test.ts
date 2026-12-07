import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const css = readFileSync('src/style.css', 'utf8')
const block = css.slice(css.indexOf('Case workbench page motion'))
const open = block.indexOf('@media (prefers-reduced-motion: no-preference)')
const motion = block.slice(open)
const resting = block.slice(0, open)
const view = readFileSync('src/views/CategoryView.vue', 'utf8')
const reveal = readFileSync('src/composables/useStepReveal.ts', 'utf8')

it('keeps the workbench motion rules free of !important so hover transitions survive', () => {
  expect(block).not.toMatch(/!important/)
})
it('runs every animation and transition of the workbench only without a reduced-motion request', () => {
  expect(resting).not.toMatch(/animation\s*:|transition(-\w+)?\s*:|@keyframes/)
  expect(motion).toMatch(/animation\s*:/)
  expect(motion).toMatch(/transition(-property)?\s*:/)
})
it('hides a step before it scrolls in only when motion is allowed, so reduced motion shows everything', () => {
  expect(resting).not.toMatch(/data-reveal/)
  expect(motion).toMatch(/\[data-reveal='pending'\]\s*{\s*opacity: 0;/)
})
it('moves only transform and opacity', () => {
  for (const [, value] of block.matchAll(/transition(?:-property)?\s*:([^;]+);/g)) {
    expect(value).not.toMatch(/box-shadow|width|height|top|left|margin|padding|all/)
  }
  for (const [, frames] of block.matchAll(/@keyframes wb-[\w-]+\s*\{([\s\S]*?\n {2}\})/g)) {
    expect(frames).not.toMatch(/box-shadow|width|height|top:|left:|margin|padding|background|color/)
  }
})
it('darkens the serial number only on hover or focus inside the row', () => {
  const rule = (sel: string) => [...block.matchAll(new RegExp(`${sel}\\s*{([^}]*)}`, 'g'))]
  expect(rule('\\.step-badge::after')[0]?.[1]).toMatch(/opacity: 0;/)
  expect(block).toMatch(/\.fixed-step:focus-within \.step-badge::after\s*{\s*opacity: 1;/)
  expect(block).toMatch(
    /@media \(hover: hover\)\s*{\s*\.case-workbench:not\(\.embedded\) \.fixed-step:hover \.step-badge::after\s*{\s*opacity: 1;/,
  )
  expect(block).not.toMatch(/is-focus|data-focus/)
})
it('has no scroll-driven focus, progress or strike-through logic', () => {
  for (const source of [view, reveal, block]) {
    expect(source).not.toMatch(/data-focus|dataset\.focus|is-focus|nearest-step/)
  }
  for (const source of [reveal, block]) {
    expect(source).not.toMatch(
      /addEventListener\(\s*['"]scroll|requestAnimationFrame|animation-timeline/,
    )
    expect(source).not.toMatch(/line-through|progress|%\s*complete/i)
  }
})
it('does not number the steps with CSS counters', () => {
  expect(block).not.toMatch(/counter-(increment|reset)|counters?\(/)
})
