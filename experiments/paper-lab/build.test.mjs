import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {Script} from 'node:vm';
import {TEXTURES} from '../../extension/textures.js';
import {buildPage} from './build.mjs';

test('inline all eight original PNGs as plain base64 in catalog order', () => {
  const template = readFileSync(new URL('index.html', import.meta.url), 'utf8');
  const page = buildPage(template);
  assert.ok(page.startsWith('<!doctype html>') && page.trimEnd().endsWith('</html>'));
  assert.ok(!page.includes('__PLATES__'));
  const [, script] = page.match(/<script>([\s\S]*?)<\/script>/);
  new Script(script);
  const plates = JSON.parse(script.match(/const plates=(.+);/)[1]);
  assert.equal(plates.length, 8);
  assert.equal(new Set(plates.map(plate => plate.id)).size, 8);
  for (const [index, plate] of plates.entries()) {
    const {id, label, png} = TEXTURES[index];
    assert.deepEqual(Object.keys(plate).sort(), ['id', 'label', 'png']);
    assert.equal(plate.id, id);
    assert.equal(plate.label, label);
    assert.ok(plate.png === png, id);
    const bytes = Buffer.from(plate.png, 'base64');
    assert.ok(bytes.toString('base64') === plate.png, id);
    assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', id);
    assert.equal(bytes.readUInt32BE(16), 512, id);
    assert.equal(bytes.readUInt32BE(20), 512, id);
  }
});

test('reject missing or repeated placeholders', () => {
  assert.throws(() => buildPage('const plates=[]'), /__PLATES__/);
  assert.throws(() => buildPage('__PLATES__ __PLATES__'), /__PLATES__/);
});
