import { expect, test } from 'claude-code/testing'

import { LineBuffer } from '../hooks/lines'

test('joins a line split across two pieces', () => {
  const b = new LineBuffer()
  expect(b.push('{"port":')).toEqual([])
  expect(b.push('8123}\n')).toEqual(['{"port":8123}'])
})

test('returns several lines from one piece', () => {
  const b = new LineBuffer()
  expect(b.push('one\ntwo\r\nthr')).toEqual(['one', 'two'])
  expect(b.push('ee\n')).toEqual(['three'])
})

test('drops a partial line over 64 KB', () => {
  const b = new LineBuffer()
  expect(b.push('x'.repeat(40 * 1024))).toEqual([])
  expect(b.push('x'.repeat(30 * 1024))).toEqual([])
  // The rest of the long line is dropped too. The next line comes through.
  expect(b.push('tail\nok\n')).toEqual(['ok'])
})
