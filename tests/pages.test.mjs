import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inflateSync} from 'node:zlib';
import {TEXTURES} from '../extension/textures.js';
import {withSite} from './pages-browser.mjs';

// The feature showcase must let readers compare real papers and identify a compatible download.
test('compare source papers, choose a release and reach it even without the preview', async () => {
  await withSite(async ({call, evaluate, open, requests, blocked}) => {
    await call('Emulation.setDeviceMetricsOverride', {width: 1280, height: 800, deviceScaleFactor: 1, mobile: false});
    await open();
    const waitFor = condition => evaluate(`new Promise(resolve => {
      function check() { if (${condition}) resolve(true); else requestAnimationFrame(check); }
      check();
    })`);
    const ready = () => waitFor('!document.querySelector("#paper").hidden');
    const click = selector => evaluate(`document.querySelector('${selector}').click()`);
    const select = async id => {
      await click(`[value="${id}"]`);
      await ready();
    };
    const fit = () => evaluate('document.querySelector("#fit").innerText');
    await ready();
    assert.deepEqual(requests.filter(p => p.endsWith('.png') && !p.endsWith('/logo.png')), ['/MattePulp/BambooLaid.png']);
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('[aria-pressed=true], input'), e => e.value)`),
      ['50', 'BambooLaid', '24', 'LightWarm']);
    if (await evaluate('document.documentElement.lang === "en"')) await click('#language');
    assert.match(await fit(), /源码构建/);
    await click('#language');
    assert.match(await fit(), /from source/);
    // Exercise failure before the first decode: a document can reuse its decoded
    // image even after the server stops serving the file.
    blocked.add('RicePaper.png');
    await click('[value="RicePaper"]');
    await waitFor('document.querySelector("#hint").innerText.includes("unavailable")');
    assert.equal(await evaluate('document.querySelector("#paper").hidden'), true);
    blocked.clear();
    await select('ClassicMatte');
    await select('Original');
    assert.match(await fit(), /Only the Chrome/);
    await evaluate(`document.querySelector('#intensity').focus()`);
    await call('Input.dispatchKeyEvent', {type: 'keyDown', key: 'ArrowRight', windowsVirtualKeyCode: 39});
    assert.match(await fit(), /all three/);

    // Sample several rows, including the next repeat. Low alpha rounds twice in Canvas;
    // compare premultiplied channels in the same units as the native reference.
    const points = [[7, 12], [21, 54], [95, 200], [220, 151], [519, 12]];
    const sample = () => evaluate(`(${JSON.stringify(points)}).map(([x, y]) =>
      [...document.querySelector('#paper').getContext('2d').getImageData(x, y, 1, 1).data])`);
    const strength = value => evaluate(`(() => {
      const slider = document.querySelector('#intensity'); slider.value = ${value};
      slider.dispatchEvent(new Event('input'));
    })()`);
    await strength(30);
    for (const {id, png} of TEXTURES) {
      await select(id);
      const file = Buffer.from(png, 'base64');
      const rows = inflateSync(file.subarray(41, 41 + file.readUInt32BE(33)));
      const observed = await sample();
      for (const [i, [x, y]] of points.entries()) {
        const offset = y * 2049 + 1 + (x % 512) * 4;
        const a = rows[offset + 3];
        assert.equal(observed[i][3], a, id);
        for (let c = 0; c < 3; c++) assert(Math.abs(observed[i][c] - rows[offset + c]) * a / 255 <= 1, id);
      }
    }
    const original = await sample();
    for (const [id, blue] of [['LightWarm', 18], ['WarmPaper', 38]]) {
      await select(id);
      const toned = await sample();
      assert(toned.some((pixel, i) => original[i][2] - pixel[2] >= blue - 4), id);
    }
    const full = await sample();
    for (let value = 15; value <= 30; value++) {
      await strength(value);
      const actual = await sample();
      assert(actual.every((pixel, i) => Math.abs(pixel[3] - full[i][3] * value / 30) <= 1), `${value}%`);
    }
    await evaluate(`document.querySelector('#split').focus()`);
    for (const [key, code, end] of [['End', 35, 100], ['Home', 36, 0]]) {
      await call('Input.dispatchKeyEvent', {type: 'keyDown', key, windowsVirtualKeyCode: code});
      assert.equal(await evaluate(`document.querySelector('#split').valueAsNumber`), end);
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('#paper')).clipPath`),
        end === 100 ? 'inset(0px 0px 0px 100%)' : 'inset(0px 0px 0px 0%)');
    }
    await click('#dark');
    assert.equal(await evaluate(`document.querySelector('#sheet').classList.contains('dark')`), true);
    await call('Emulation.setDeviceMetricsOverride', {width: 390, height: 844, deviceScaleFactor: 2, mobile: true});
    for (const lang of ['en', 'zh-Hans']) {
      assert.equal(await evaluate('document.documentElement.lang'), lang);
      assert.equal(await evaluate('document.documentElement.scrollWidth'), 390);
      await click('#language');
    }
    await evaluate(`['RicePaper', 'Parchment', 'CottonRag'].forEach(id => document.querySelector('[value=' + id + ']').click())`);
    await ready();
    assert.match(await evaluate('document.querySelector("#summary").innerText'), /Cotton Rag/);
    await click('.get');
    assert.equal(await evaluate('document.activeElement.id'), 'versions');
    await call('Emulation.setScriptExecutionDisabled', {value: true});
    await open();
    const links = await evaluate(`Array.from(document.querySelectorAll('.version a'), a => a.offsetWidth && decodeURI(a.href))`);
    assert.deepEqual(links, ['releases/tag/v0.1.0', 'releases/tag/v0.1.1-macos.1', 'releases/tag/chrome-extension-v0.1.5',
      'blob/main/README.zh-CN.md#源码构建', 'blob/main/README.zh-CN.md#离线试纸间'].map(path => `https://github.com/SueBwj/MattePulp/${path}`));
  });
});
