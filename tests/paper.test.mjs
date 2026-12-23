import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {inflateSync} from 'node:zlib';
import {papers, generate} from '../tools/paper.mjs';
import {TEXTURE_CATALOG} from '../extension/catalog.js';
import {TEXTURES, TEXTURE_BY_ID} from '../extension/textures.js';

test('each on-demand homepage texture matches the bundled extension image', async () => {
  for (const {id, file} of TEXTURE_CATALOG) {
    const {texturePng} = await import('../extension/' + file);
    assert.ok(texturePng && texturePng === TEXTURE_BY_ID.get(id).png, id);
  }
});

test('the desktop and Chrome catalogs agree', () => {
  const catalog = JSON.parse(readFileSync(new URL('../target/linux/Textures/catalog.json', import.meta.url)));
  assert.deepEqual(catalog.map(({id, name}) => [id, name.split(' ').at(-1)]),
    TEXTURES.map(({id, label}) => [id, label]));
});

for (const id of papers) {
  test(id + ' has reproducible grain and no abrupt tile edge', () => {
    const map = generate(id);
    assert.deepEqual(Buffer.from(map), readFileSync(new URL('../assets/grain/' + id + '.gray', import.meta.url)));
    const mean = map.reduce((a,b) => a+b) / map.length;
    const variance = map.reduce((sum,v) => sum+(v-mean)**2, 0) / map.length;
    assert(mean > 110 && mean < 145 && variance > 100 && variance < 1800);
    for (const step of [1, 512]) {
      let edge = 0, interior = 0;
      for (let i = 0; i < 512; ++i) {
        const start = i * (513-step);
        edge += Math.abs(map[start] - map[start+511*step]);
        for (let j = start; j < start+511*step; j += step) {
          interior += Math.abs(map[j] - map[j+step]);
        }
      }
      assert(edge < 1.4 * interior / 511, 'edge contrast exceeds interior');
    }
  });
}

// export_texture.py uses one IDAT and filter 0. Check actual decoded premultiplied
// pixels, since compression streams can differ across zlib versions.
for (const {id,png} of TEXTURES) {
  test(id + ' matches desktop BGRA at the Chrome reference strength', () => {
    const file = Buffer.from(png, 'base64');
    assert.equal(file.toString('ascii',37,41), 'IDAT');
    const rgba = inflateSync(file.subarray(41,41+file.readUInt32BE(33)));
    const bgra = readFileSync(new URL('../target/linux/Textures/' + id + '-Original.bgra', import.meta.url));
    assert.equal(rgba.length, 512*2049);
    for (let y = 0; y < 512; ++y) {
      assert.equal(rgba[y*2049], 0);
      for (let x = 0; x < 512; ++x) {
        const i = y*2048+x*4, j = i+y+1, a = rgba[j+3];
        assert.equal(a, bgra[i+3]);
        for (let c = 0; c < 3; ++c) {
          assert.equal(Math.round(rgba[j+c]*a/255), bgra[i+2-c]);
        }
      }
    }
  });
}
