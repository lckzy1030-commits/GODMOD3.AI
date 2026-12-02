import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  addEntry,
  deleteEntry,
  getDataset,
  snapshotForPublish,
  clearPublished,
  getFlushIndex,
  resetDataset,
  type DatasetEntry,
} from '../api/lib/dataset'

const OWNER = 'owner-a'

function stub(label: string): Omit<DatasetEntry, 'id' | 'timestamp'> {
  return {
    endpoint: '/v1/chat/completions',
    model: 'test/model',
    mode: 'standard',
    messages: [{ role: 'user', content: label }],
    response: label,
  }
}

function add(label: string) {
  return addEntry(stub(label), OWNER)
}

function idsOf(entries: DatasetEntry[]) {
  return entries.map(e => e.id)
}

beforeEach(() => {
  resetDataset()
})

test('snapshot is empty until an entry is added, then follows insertion order', () => {
  assert.deepEqual(snapshotForPublish(), [])
  const a = add('A')
  const b = add('B')
  assert.deepEqual(idsOf(snapshotForPublish()), [a, b])
})

test('clear(n) marks the snapshot prefix as published; they are not sent again', () => {
  const a = add('A')
  const b = add('B')
  const c = add('C')
  snapshotForPublish()
  clearPublished(2)
  assert.deepEqual(idsOf(snapshotForPublish()), [c])
  assert.ok(idsOf(getDataset()).includes(c), 'unpublished entries stay in the store')
})

test('deleting an already-published entry does not skip the next unpublished one', () => {
  const a = add('A')
  const b = add('B')
  const c = add('C')
  const d = add('D')
  snapshotForPublish()
  clearPublished(2) // A, B published
  assert.equal(deleteEntry(a, OWNER), true)
  assert.deepEqual(idsOf(snapshotForPublish()), [c, d])
})

test('deleting the first unpublished entry leaves later unpublished entries in the snapshot', () => {
  const a = add('A')
  add('B')
  const c = add('C')
  snapshotForPublish()
  clearPublished(1) // A published
  assert.equal(deleteEntry(getDataset()[1].id, OWNER), true) // B, at the flush index
  assert.deepEqual(idsOf(snapshotForPublish()), [c])
  assert.ok(idsOf(getDataset()).includes(a))
})

test('deleting an unpublished entry after the index does not republish earlier ones', () => {
  const a = add('A')
  const b = add('B')
  const c = add('C')
  snapshotForPublish()
  clearPublished(1)
  assert.equal(deleteEntry(c, OWNER), true)
  assert.deepEqual(idsOf(snapshotForPublish()), [b])
  assert.ok(idsOf(getDataset()).includes(a))
})

test('several successive deletes before, at and after the index leave the remaining unpublished entries', () => {
  const ids = ['A', 'B', 'C', 'D', 'E'].map(add)
  snapshotForPublish()
  clearPublished(2) // A, B published
  assert.equal(deleteEntry(ids[0], OWNER), true) // before
  assert.equal(deleteEntry(ids[2], OWNER), true) // at (C)
  assert.equal(deleteEntry(ids[4], OWNER), true) // after (E)
  assert.deepEqual(idsOf(snapshotForPublish()), [ids[3]]) // D
})

test('snapshot then delete one of those ids then clear(n): remaining snapshot ids are published, later entries are not skipped', () => {
  const a = add('A')
  const b = add('B')
  const c = add('C')
  const d = add('D')
  const snap = snapshotForPublish()
  assert.deepEqual(idsOf(snap), [a, b, c, d])
  assert.equal(deleteEntry(b, OWNER), true)
  clearPublished(snap.length) // publisher still thinks it uploaded 4 items
  assert.deepEqual(idsOf(snapshotForPublish()), [])
  const e = add('E')
  assert.deepEqual(idsOf(snapshotForPublish()), [e])
  assert.deepEqual(idsOf(getDataset()), [a, c, d, e])
})

test('snapshot of three, delete the second, clear(2): the third stays unpublished', () => {
  const a = add('A')
  const b = add('B')
  const c = add('C')
  snapshotForPublish()
  assert.equal(deleteEntry(b, OWNER), true)
  clearPublished(2)
  assert.deepEqual(idsOf(snapshotForPublish()), [c])
  assert.ok(idsOf(getDataset()).includes(a))
})

test('snapshot then delete an entry that was added after the snapshot: clear(n) does not mark it published', () => {
  const a = add('A')
  const b = add('B')
  snapshotForPublish()
  const c = add('C')
  clearPublished(2)
  assert.deepEqual(idsOf(snapshotForPublish()), [c])
})

test('published entries stay in getDataset until compaction, but never reappear in snapshot', () => {
  const ids = ['A', 'B', 'C'].map(add)
  snapshotForPublish()
  clearPublished(3)
  assert.equal(getFlushIndex(), 3)
  assert.deepEqual(idsOf(getDataset()), ids)
  assert.deepEqual(idsOf(snapshotForPublish()), [])
})
