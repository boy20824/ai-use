import { expect, it } from 'vitest'
import { differingChars } from './nameDiff'

it('marks only the characters outside the common subsequence', () => {
  expect(differingChars('發生時間點', '發生時間')).toEqual([false, false, false, false, true])
  expect(differingChars('發生地點', '發生時間')).toEqual([false, false, true, true])
  expect(differingChars('姓名', '姓名')).toEqual([false, false])
  expect(differingChars('', '姓名')).toEqual([])
  expect(differingChars('姓名', '')).toEqual([true, true])
})
