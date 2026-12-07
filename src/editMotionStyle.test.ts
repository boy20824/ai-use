import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const css = readFileSync('src/style.css', 'utf8')
const fromEdit = css.slice(css.indexOf('Edit-category page motion'))
// The workbench page has its own block after this one and its own test.
const block = fromEdit.slice(0, fromEdit.indexOf('Case workbench page motion'))
const motion = block.slice(block.indexOf('@media (prefers-reduced-motion: no-preference)'))
const motionOnly = motion.slice(0, motion.indexOf('/* Resting look'))

it('keeps the edit-page motion rules free of !important so hover transitions survive', () => {
  expect(block).not.toMatch(/!important/)
})
it('runs every animation and transition of the edit page only without a reduced-motion request', () => {
  const outside = block.replace(motionOnly, '')
  expect(outside).not.toMatch(/animation\s*:|transition(-\w+)?\s*:/)
  expect(motionOnly).toMatch(/animation\s*:/)
})
it('moves only transform and opacity (including scale/translate), never box-shadow or layout', () => {
  for (const [, value] of block.matchAll(/transition(?:-property)?\s*:([^;]+);/g)) {
    expect(value).not.toMatch(/box-shadow|width|height|top|left|margin|padding|all/)
  }
  for (const [, frames] of block.matchAll(/@keyframes edit-[\w-]+\s*\{([\s\S]*?\n {2}\})/g)) {
    expect(frames).not.toMatch(/box-shadow|width|height|top:|left:|margin|padding|background/)
  }
})
it('does not number the rows with CSS counters', () => {
  expect(block).not.toMatch(/counter-(increment|reset)|counters?\(/)
})
it('keeps the global reduced-motion switch that turns every transition and animation off', () => {
  expect(css).toMatch(
    /@media \(prefers-reduced-motion: reduce\)\s*{[^}]*\*::after\s*{[^}]*transition: none !important;[^}]*animation: none !important/,
  )
})
