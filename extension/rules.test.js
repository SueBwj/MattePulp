import test from 'node:test';
import assert from 'node:assert/strict';
import {parseRule, matches} from './rules.js';

const reader = 'https://weread.qq.com/web/reader/8cb322605e2c008cb4c4217';

test('Research specification: exact pages do not match other paths, origins, queries or fragments', () => {
  const rule = parseRule(reader, 'page');
  assert.equal(matches(rule, reader), true);
  assert.equal(matches(rule, 'https://weread.qq.com/web/category/rising'), false);
  assert.equal(matches(rule, 'https://www.iana.org/web/reader/8cb322605e2c008cb4c4217'), false);
  assert.equal(matches(rule, `${reader}?chapter=1`), false);
  assert.equal(matches(rule, `${reader}#chapter`), false);
  assert.equal(matches(rule, `${reader}?`), false);
  assert.equal(matches(rule, `${reader}#`), false);
  assert.equal(matches(rule, 'https://reader:password@weread.qq.com/web/reader/8cb322605e2c008cb4c4217'), false);
  assert.equal(matches({...rule, enabled:false}, reader), false);
});

test('Research specification: directory is explicit and limited to its path boundary', () => {
  const rule = parseRule('https://weread.qq.com/web/reader/', 'directory');
  assert.equal(matches(rule, reader), true);
  assert.equal(matches(rule, 'https://weread.qq.com/web/category/rising'), false);
  assert.equal(matches(rule, 'https://weread.qq.com/web/readers/'), false);
  assert.throws(() => parseRule('https://weread.qq.com/web/reader', 'directory'));
});

test('Research specification: unsafe configured URLs are rejected rather than broadened', () => {
  for (const url of [`${reader}?chapter=1`, `${reader}#chapter`, `${reader}?`, `${reader}#`, 'http://weread.qq.com/', 'https://reader:password@weread.qq.com/']) {
    assert.throws(() => parseRule(url, 'page'));
  }
});
