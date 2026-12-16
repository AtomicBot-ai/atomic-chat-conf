import test from 'node:test'
import assert from 'node:assert/strict'
import { matchRevision, sources } from './modelscope.mjs'

const file = { path: 'q/part.gguf', size: 12, sha256: 'a'.repeat(64) }
const remote = { Type: 'blob', Path: file.path, Size: 12, Sha256: file.sha256, Revision: 'b'.repeat(40) }

test('a mirror pin requires an immutable revision of exactly the same bytes and path', () => {
  assert.equal(matchRevision(file, remote), remote.Revision)
  for (const change of [{ Type: 'tree' }, { Size: 11 }, { Path: 'part.gguf' }, { Sha256: 'c'.repeat(64) }, { Revision: 'master' }])
    assert.equal(matchRevision(file, { ...remote, ...change }), undefined)
})

test('exclude restricted repositories before listing, including nested components', () => {
  const definition = { model_name: 'owner/public', revision: 'd'.repeat(40) }
  const entry = { definition, files: [file] }
  assert.equal(sources(entry).length, 1)
  for (const patch of [{ gated: true }, { private: true }, { model_name: 'owner/Uncensored' }, { model_name: 'owner/ABLITERATED' }])
    assert.deepEqual(sources({ ...entry, definition: { ...definition, ...patch } }), [])
  assert.deepEqual(sources({ definition: { transformer: { ...definition, repo: 'owner/uncensored', model_name: undefined, files: [file] } } }), [])
})
