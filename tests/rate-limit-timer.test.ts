import { test } from 'node:test'
import assert from 'node:assert/strict'
import '../api/middleware/rateLimit'

test('the rate-limiter cleanup interval does not keep the process alive', () => {
  const handles = (process as NodeJS.Process & {
    _getActiveHandles?: () => Array<{ constructor: { name: string }; hasRef?: () => boolean }>
  })._getActiveHandles?.() ?? []
  const timers = handles.filter(h => h.constructor.name === 'Timeout' && typeof h.hasRef === 'function')
  const referenced = timers.filter(h => h.hasRef!())
  assert.equal(referenced.length, 0, `${referenced.length} Timeout handle(s) still keep the process alive`)
})
