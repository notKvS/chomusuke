import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { LoadResult } from '../../shared/types.ts'
import { openFirst } from './open-first.ts'

const ok = { ok: true, album: { infoHash: 'h' } } as unknown as LoadResult
const gone: LoadResult = { ok: false, error: 'gone' }

function opener(answers: Record<string, LoadResult>) {
  const asked: string[] = []
  const open = async (id: string) => {
    asked.push(id)
    return answers[id]
  }
  return { asked, open }
}

test('openFirst falls back to the same song on the next source, and stops once nobody waits', async () => {
  const first = opener({ a: gone, b: ok, c: ok })
  assert.equal(await openFirst(['a', 'b', 'c'], first.open, () => true), ok)
  assert.deepEqual(first.asked, ['a', 'b'])

  const abandoned = opener({ a: gone, b: ok })
  assert.deepEqual(await openFirst(['a', 'b'], abandoned.open, () => false), gone)
  assert.deepEqual(abandoned.asked, ['a'])
})
