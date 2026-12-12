import assert from 'node:assert/strict'
import test from 'node:test'
import { hostPermission, mergeRequestMatch, mergeRequestOrigin, parseOrigin } from '../src/origins'

test('normalizes HTTPS addresses and uses hostname permissions for optional ports', () => {
  assert.equal(parseOrigin(' https://GITLAB.example:443/ '), 'https://gitlab.example')
  assert.equal(parseOrigin('https://gitlab.example:8443'), 'https://gitlab.example:8443')
  assert.equal(hostPermission('https://gitlab.example:8443'), 'https://gitlab.example/*')
  assert.equal(mergeRequestMatch('https://gitlab.example:8443'), 'https://gitlab.example/*/-/merge_requests/*')
  assert.equal(hostPermission('https://another.gitlab.example'), 'https://another.gitlab.example/*')
})

test('rejects insecure, credentialed, wildcard and path-specific addresses', () => {
  for (const address of [
    'http://gitlab.example',
    'https://user:password@gitlab.example',
    'https://*',
    'https://*.gitlab.example',
    'https://%2a.gitlab.example',
    'https://gitlab.example/group',
    'https://gitlab.example/?token=xyz',
    'https://gitlab.example/#page',
    'gitlab.example',
  ]) {
    assert.equal(parseOrigin(address), null)
  }
})

test('recognizes merge requests while preserving their exact origin', () => {
  assert.equal(
    mergeRequestOrigin('https://gitlab.example:8443/relative/group/project/-/merge_requests/12/diffs'),
    'https://gitlab.example:8443',
  )
  assert.equal(
    mergeRequestOrigin('https://another.gitlab.example/group/project/-/merge_requests/123'),
    'https://another.gitlab.example',
  )
  assert.equal(mergeRequestOrigin('https://gitlab.example/group/project/-/issues/12'), null)
  assert.equal(mergeRequestOrigin('https://gitlab.example/group/project/-/merge_requests/123abc'), null)
})
