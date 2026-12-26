import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {inflateSync} from 'node:zlib';
import {TEXTURES} from '../../extension/textures.js';
import {withSite} from '../../tests/pages-browser.mjs';
import {buildPage} from './build.mjs';

const url = new URL('paper-lab.html', import.meta.url);
const points = [[7, 12], [21, 54], [95, 200], [220, 151], [519, 12]];

// The project's PNG exporter writes one IDAT with unfiltered RGBA scanlines.
function checkPixels(observed, {id, png}, shifts) {
  const file = Buffer.from(png, 'base64');
  const rows = inflateSync(file.subarray(41, 41 + file.readUInt32BE(33)));
  for (const [i, [x, y]] of points.entries()) {
    const offset = y * (1 + 512 * 4) + 1 + (x % 512) * 4;
    const alpha = rows[offset + 3];
    assert.equal(observed[i][3], alpha, id);
    for (const [c, shift] of shifts.entries()) {
      const expected = Math.max(0, Math.min(255, rows[offset + c] + shift));
      // Canvas rounds when converting to and from premultiplied color.
      assert.ok(Math.abs(observed[i][c] - expected) * alpha / 255 <= 1, `${id} at ${x},${y} channel ${c}`);
    }
  }
}

test('use the standalone lab in an offline Chrome profile', async t => {
  const template = readFileSync(new URL('index.html', import.meta.url), 'utf8');
  assert.ok(readFileSync(url, 'utf8') === buildPage(template), 'Rebuild paper-lab.html first');
  await withSite(async ({call, evaluate}) => {
    const resize = (width, deviceScaleFactor) => call('Emulation.setDeviceMetricsOverride', {
      width, height: 844, deviceScaleFactor, mobile: width <= 760,
    });
    await resize(1280, 1);
    await call('Network.enable');
    await call('Network.emulateNetworkConditions', {
      offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0,
    });
    const navigation = await call('Page.navigate', {url: url.href});
    assert.ifError(navigation.errorText);
    await evaluate(`new Promise(resolve => {
      function ready() {
        if (document.querySelectorAll('#papers canvas[width="144"]').length === 8) resolve(true);
        else requestAnimationFrame(ready);
      }
      ready();
    })`);
    const act = (action = '') => evaluate(`new Promise(resolve => {
      ${action};
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
    })`);
    const click = selector => act(`document.querySelector('${selector}').click()`);
    const set = (id, value, event = 'input') => act(`
      const field = document.getElementById('${id}');
      field.${event === 'input' ? 'value' : 'selectedIndex'} = ${value};
      field.dispatchEvent(new Event('${event}'))`);
    const sample = id => evaluate(`${JSON.stringify(points)}.map(([x,y]) =>
      [...document.getElementById('${id}').getContext('2d').getImageData(x,y,1,1).data])`);
    await act();
    const initialRecipe = await evaluate("document.querySelector('#recipe').textContent");

    await t.test('eight repeating source tiles, three tones, matched B and zero strength', async () => {
      await click('#same');
      await set('level', 100);
      for (const [i, paper] of TEXTURES.entries()) {
        await click(`#papers button:nth-child(${i + 1})`);
        for (const [j, shift] of [[0,0,0], [14,3,-18], [30,6,-38]].entries()) {
          await set('tone', j, 'change');
          const a = await sample('a');
          checkPixels(a, paper, shift);
          assert.deepEqual(await sample('b'), a);
        }
      }
      await set('level', 0);
      for (const id of ['a', 'b']) assert.ok((await sample(id)).every(pixel => pixel[3] === 0));
    });

    await t.test('presets, dark adaptation and independent controls', async () => {
      await click('#reset');
      const baseline = await sample('a');
      for (const [i, name] of ['明暗适配', '细腻低噪', '粗颗粒', '自然长纤'].entries()) {
        await click(`#presets button:nth-child(${i + 1})`);
        assert.equal(await evaluate("document.querySelector('#state').textContent"), name);
        assert.notDeepEqual(await sample('b'), baseline);
      }
      await click('#presets button');
      const light = await sample('b');
      await click('#night');
      assert.ok((await sample('b')).every((p, i) => p[0] < light[i][0]));
      for (const [id, value] of Object.entries({scale: 150, grain: 0, base: 40, fiber: 100, adapt: 70, soften: 100})) {
        await click('#same');
        await set(id, value);
        assert.deepEqual(await sample('a'), baseline, id);
        assert.equal(await evaluate("document.querySelector('#state').textContent"), '自定义');
        assert.equal(await evaluate(`(() => {
          const pixels = id => document.getElementById(id).getContext('2d').getImageData(0,0,100,100).data;
          const b = pixels('b');
          return pixels('a').some((v,i) => v !== b[i]);
        })()`), true, id);
      }
    });

    await t.test('view modes, pointer capture, keyboard and clip paths', async () => {
      await click('#reset');
      for (const [i, visible] of [[0, ''], [1, 'a'], [3, 'b'], [2, 'ab']]) {
        await click(`#modes button:nth-child(${i + 1})`);
        assert.equal(await evaluate(`[...document.querySelectorAll('.layer:not([hidden])')].map(c=>c.id).join('')`), visible);
        assert.equal(await evaluate("document.querySelector('#split').hidden"), i !== 2);
      }
      const {left, top, width} = await evaluate("document.querySelector('#page').getBoundingClientRect().toJSON()");
      for (const [type, ratio] of [['mousePressed', .5], ['mouseMoved', .25], ['mouseReleased', .25]]) {
        await call('Input.dispatchMouseEvent', {type, x: left + width * ratio, y: top + 80, button: 'left'});
      }
      const position = () => evaluate("document.querySelector('#split').ariaValueNow");
      assert.equal(await position(), '25');
      assert.equal(await evaluate("document.querySelector('#a').style.clipPath"), 'inset(0px 75% 0px 0px)');
      assert.match(await evaluate("document.querySelector('#b').style.clipPath"), /25%/);
      for (const [key, value] of [['Home', 0], ['ArrowRight', 2], ['End', 100], ['ArrowLeft', 98]]) {
        await call('Input.dispatchKeyEvent', {type: 'keyDown', key});
        assert.equal(await position(), String(value));
      }
    });

    await t.test('editing, switching samples, parameter record, reset and restore', async () => {
      const body = () => evaluate("document.querySelector('#copy').innerText");
      const original = await body();
      await evaluate("document.querySelector('#copy').focus()");
      await call('Input.insertText', {text: '试读 <b> & 字距'});
      const draft = await body();
      assert.match(draft, /试读 <b>/);
      await set('sample', 1, 'change');
      assert.match(await body(), /^At dawn/);
      await set('sample', 2, 'change');
      assert.match(await body(), /function blend/);
      await click('#night');
      await set('tone', 2, 'change');
      await set('level', 41);
      await click('#papers button:last-child');
      await click('#save');
      assert.match(await evaluate('getSelection().toString()'), /桑皮纸.*暖纸.*深底[\s\S]*41%/);
      await click('#reset');
      assert.equal(await evaluate("document.querySelector('#recipe').textContent"), initialRecipe);
      assert.equal(await evaluate("document.querySelector('#split').ariaValueNow"), '50');
      assert.equal(await evaluate("document.querySelector('#info').open"), false);
      assert.equal(await body(), draft);
      await click('#restore');
      assert.equal(await body(), original);
    });

    await t.test('phone and tablet layout at high pixel density', async () => {
      for (const width of [320, 375, 390, 768]) {
        await resize(width, 2);
        await act();
        assert.equal(await evaluate('document.documentElement.scrollWidth'), width);
        assert.equal(await evaluate(`(() => {
          const $ = id => document.getElementById(id);
          const handle = $('split').firstElementChild.getBoundingClientRect();
          const art = $('land').getBoundingClientRect();
          return $('za').clientWidth === $('zb').clientWidth &&
            handle.top >= art.top && handle.bottom <= art.bottom &&
            $('a').width === Math.round($('sheet').getBoundingClientRect().width * devicePixelRatio);
        })()`), true, String(width));
        assert.equal(await evaluate("document.querySelector('#jump').offsetWidth > 0"), width < 761);
      }
    });

    await t.test('return from the phone controls and drag with touch', async () => {
      await resize(390, 3);
      await call('Emulation.setTouchEmulationEnabled', {enabled: true});
      await act('window.scrollTo(0, document.body.scrollHeight)');
      await click('#jump');
      const {left, top, width} = await evaluate("document.querySelector('#page').getBoundingClientRect().toJSON()");
      assert.ok(top > 0 && top < 160);
      const finger = ratio => ({x: left + width * ratio, y: top + 80});
      await call('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: [finger(.5)]});
      await call('Input.dispatchTouchEvent', {type: 'touchMove', touchPoints: [finger(.75)]});
      await call('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
      assert.equal(await evaluate("document.querySelector('#split').ariaValueNow"), '75');
    });
  });
});
