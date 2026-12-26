import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {inflateSync} from 'node:zlib';
import {TEXTURE_BY_ID} from '../extension/textures.js';
import {createFinishRenderer, finishControls, readFinish, withFinish} from '../extension/finish.js';

const vectors = JSON.parse(readFileSync(new URL('finish.json', import.meta.url)));
const {paper, points} = vectors;
const png = Buffer.from(TEXTURE_BY_ID.get(paper).png, 'base64');
const rows = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
const neutral = new Uint8ClampedArray(512 * 2048);
for (let y = 0; y < 512; y++) {
  assert.equal(rows[y * 2049], 0);
  neutral.set(rows.subarray(y * 2049 + 1, (y + 1) * 2049), y * 2048);
}

function premultiply(rgba) {
  const out = Buffer.alloc(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    const a = out[i + 3] = rgba[i + 3];
    for (let c = 0; c < 3; c++) out[i + c] = Math.round(rgba[i + 2 - c] * a / 255);
  }
  return out;
}

test('fallback, local drafts and restoring one paper', () => {
  for (const bad of vectors.fallbacks) assert.equal(readFinish(bad).preset, 'original');
  const custom = vectors.cases[5].entry;
  const old = {ClassicMatte: {...custom, future: 5}, RicePaper: {preset: 'fine'}};
  const coarse = withFinish(old, paper, {preset: 'coarse'});
  const reset = withFinish(coarse, paper, {preset: 'original', appearance: 'auto'});
  assert.deepEqual(reset[paper].custom, custom.custom);
  assert.equal(reset[paper].future, 5);
  assert.deepEqual(reset.RicePaper, old.RicePaper);
  assert.equal(old[paper].preset, 'custom');
  assert.throws(() => withFinish(old, paper, {preset: 'custom', custom: [0]}));
});

test('original bypasses decode, scale and irrelevant appearance changes reuse pixels', () => {
  const render = createFinishRenderer();
  const fail = () => assert.fail('decoded original or missed cache');
  assert.equal(render(paper, fail, 'WarmPaper', {}, true), null);
  const pixels = render(paper, () => neutral, 'Original', {preset: 'coarse'}, false);
  const entry = {preset: 'custom', custom: [50, 150, 100, 0, 0, 0]};
  assert.equal(render(paper, fail, 'Original', entry, true), pixels);
  assert.notEqual(render(paper, fail, 'LightWarm', entry, true), pixels);
});

for (const [index, row] of vectors.cases.entries()) {
  test('finish vector ' + index + ' ' + row.entry.preset, () => {
    assert.deepEqual(finishControls(row.entry), row.controls);
    const render = createFinishRenderer();
    for (const dark of [false, true]) {
      const result = render(paper, () => neutral, row.tone ?? 'Original', row.entry, dark);
      const out = premultiply(result ?? neutral);
      const hex = points.map(([x, y]) => {
        const i = (y * 512 + x) * 4;
        return out.toString('hex', i, i + 4);
      }).join('');
      assert.equal(hex, row.bgra[Number(dark)]);
      if (process.env.MATTEPULP_NATIVE_TILES) {
        const native = readFileSync(new URL('../target/finish/' + index + '-' + dark + '.bgra', import.meta.url));
        const first = out.findIndex((value, i) => value !== native[i]);
        assert.equal(first, -1, 'first differing BGRA byte ' + first);
        assert.equal(out.length, native.length);
      }
    }
  });
}
