import test from 'node:test';
import assert from 'node:assert/strict';
import {createDecipheriv, pbkdf2Sync} from 'node:crypto';
import {parseRule, matches, deriveRuleKey, newSalt, openRules, sealRules} from './rules.js';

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

test('the stored envelope decrypts with an independent AES-256-GCM implementation', async () => {
  const password = 'isolated fixture for key derivation';
  const salt = newSalt();
  const rules = [parseRule('https://example.test/artificial-path/', 'directory')];
  const key = await deriveRuleKey(password, salt);
  const vault = await sealRules(rules, key, salt);
  const bytes = Buffer.from(vault.ciphertext, 'base64');
  const independentKey = pbkdf2Sync(password, Buffer.from(salt, 'base64'), 600_000, 32, 'sha256');
  const decrypt = createDecipheriv('aes-256-gcm', independentKey, Buffer.from(vault.iv, 'base64'));
  decrypt.setAAD(Buffer.from('MattePulp rules v1'));
  decrypt.setAuthTag(bytes.subarray(-16));
  assert.deepEqual(JSON.parse(Buffer.concat([decrypt.update(bytes.subarray(0, -16)), decrypt.final()])), rules);
  assert.notEqual((await sealRules(rules, key, salt)).iv, vault.iv);
  bytes[0] ^= 1;
  await assert.rejects(openRules({...vault, ciphertext: bytes.toString('base64')}, key), {name:'OperationError'});
});
