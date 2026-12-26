import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inflateSync} from 'node:zlib';
import {TEXTURES} from '../extension/textures.js';
import {withSite} from './pages-browser.mjs';

// The feature showcase must let readers compare real papers and identify a compatible download.
test('compare source papers, choose a release and reach it even without the preview', async () => {
  await withSite(async ({call, evaluate, open, requests, blocked}) => {
    await call('Emulation.setDeviceMetricsOverride', {width: 1280, height: 800, deviceScaleFactor: 1, mobile: false});
    const prefer = language => call('Page.addScriptToEvaluateOnNewDocument', {
      source: `Object.defineProperty(navigator, 'language', {value: ${JSON.stringify(language)}})`,
    });
    const {identifier} = await prefer('zh-CN');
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
    const strength = value => evaluate(`(() => {
      const slider = document.querySelector('#intensity'); slider.value = ${value};
      slider.dispatchEvent(new Event('input'));
    })()`);
    const fit = () => evaluate('document.querySelector("#fit").innerText');
    await ready();
    assert.deepEqual(requests.filter(p => p.endsWith('.png') && !p.endsWith('/logo.png')), ['/MattePulp/BambooLaid.png']);
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('[aria-pressed=true], input'), e => e.value)`),
      ['50', 'BambooLaid', '80', 'LightWarm']);
    assert.equal(await evaluate('document.querySelector("#language")'), null);
    assert.match(await fit(), /源码构建/);
    await strength(20);
    assert.match(await fit(), /源码构建.*20%.*6%/);
    await strength(51);
    assert.match(await fit(), /源码构建.*51%.*15\.3%/);
    await call('Emulation.setDeviceMetricsOverride', {width: 390, height: 844, deviceScaleFactor: 2, mobile: true});
    assert.equal(await evaluate('document.documentElement.scrollWidth'), 390);
    await select('macOS');
    assert.match(await fit(), /macOS 下载包.*经典哑光.*原色.*15%.*50%/);
    await click('#restore');
    await ready();
    assert.match(await fit(), /源码构建.*51%.*15\.3%/);
    await call('Emulation.setDeviceMetricsOverride', {width: 1280, height: 800, deviceScaleFactor: 1, mobile: false});
    await call('Page.removeScriptToEvaluateOnNewDocument', {identifier});
    await prefer('en-US');
    await open();
    await ready();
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
    assert.match(await fit(), /Only the Chrome.*24%/);
    await evaluate(`document.querySelector('#intensity').focus()`);
    await call('Input.dispatchKeyEvent', {type: 'keyDown', key: 'ArrowRight', windowsVirtualKeyCode: 39});
    assert.match(await fit(), /24\.3%.*whole.*24%/);
    await call('Input.dispatchKeyEvent', {type: 'keyDown', key: 'End', windowsVirtualKeyCode: 35});
    assert.match(await fit(), /30% in all three/);

    // Sample several rows, including the next repeat. Low alpha rounds twice in Canvas;
    // compare premultiplied channels in the same units as the native reference.
    const points = [[7, 12], [21, 54], [95, 200], [220, 151], [519, 12]];
    const sample = () => evaluate(`(${JSON.stringify(points)}).map(([x, y]) =>
      [...document.querySelector('#paper').getContext('2d').getImageData(x, y, 1, 1).data])`);
    function reference(id) {
      const file = Buffer.from(TEXTURES.find(p => p.id === id).png, 'base64');
      const rows = inflateSync(file.subarray(41, 41 + file.readUInt32BE(33)));
      return points.map(([x, y]) => {
        const offset = y * 2049 + 1 + (x % 512) * 4;
        return rows.subarray(offset, offset + 4);
      });
    }
    async function checkTile(id, tone = 'Original') {
      const shifts = {Original: [0, 0, 0], LightWarm: [14, 3, -18], WarmPaper: [30, 6, -38]};
      const observed = await sample();
      for (const [i, pixel] of reference(id).entries()) {
        assert.equal(observed[i][3], pixel[3], `${id} ${tone} alpha at ${points[i]}`);
        for (const [channel, shift] of shifts[tone].entries()) {
          const expected = Math.min(255, Math.max(0, pixel[channel] + shift));
          assert(Math.abs(observed[i][channel] - expected) * pixel[3] / 255 <= 1,
            `${id} ${tone} channel ${channel} at ${points[i]}`);
        }
      }
    }
    await strength(0);
    assert.match(await fit(), /0%.*minimum.*15%/);
    assert((await sample()).every(pixel => pixel[3] === 0));
    for (const [value, opacity] of [[20, 6], [49, 14.7]]) {
      await strength(value);
      assert.equal(await fit(), `Build from source for ${value}% strength (${opacity}% opacity). The minimum opacity in the downloads is 15%.`);
    }
    for (const [value, opacity] of [[50, 15], [100, 30]]) {
      await strength(value);
      assert.equal(await fit(), `Use ${opacity}% in all three downloads.`);
    }
    for (const [value, opacity] of [[60, 18], [70, 21], [80, 24], [90, 27]]) {
      await strength(value);
      assert.match(await fit(), /Only the Chrome/);
      assert((await fit()).includes(`(${opacity}%)`));
    }
    for (const [value, opacity, closest] of [[51, 15.3, 15], [67, 20.1, 20], [83, 24.9, 25]]) {
      await strength(value);
      const hint = await fit();
      assert(hint.includes(`${opacity}% opacity`));
      assert.match(hint, /closest whole setting in all three downloads/);
      assert(hint.endsWith(`is ${closest}%.`));
    }
    await strength(53);
    assert.match(await fit(), /15\.9%.*whole.*Chrome.*16%/);
    await strength(100);
    for (const {id} of TEXTURES) {
      await select(id);
      await checkTile(id);
    }
    await select('Mulberry');
    await strength(20);
    assert.match(await fit(), /from source.*20%.*6%/);
    await strength(67);
    assert.match(await fit(), /from source.*67%.*20\.1%/);
    await select('WarmPaper');
    for (const [value, desktop, chrome] of [[0,15,15], [53,15,16], [67,20,20], [80,25,24], [100,30,30]]) {
      await strength(value);
      for (const [platform, opacity] of [['Windows',desktop], ['macOS',desktop], ['Chrome',chrome]]) {
        await select(platform);
        const hint = await fit();
        assert(hint.includes(platform + ' download · Classic Matte, original tone, ' + opacity + '%'));
        assert.equal(await evaluate('document.querySelector("#intensity").valueAsNumber'), Math.round(opacity * 100 / 30));
        const actual = await evaluate('document.querySelector("#paper").getContext("2d").globalAlpha');
        assert(Math.abs(actual - opacity / 30) < 1e-6, 'Old opacity must survive rounding');
      }
      await click('#restore');
      await ready();
      assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('[aria-pressed=true], input'), e => e.value)`),
        ['50', 'Mulberry', String(value), 'WarmPaper']);
    }
    await strength(67);
    await select('Windows');
    await select('Mulberry');
    await select('LightWarm');
    assert.match(await fit(), /67% strength .*20% opacity/);
    await strength(100);
    for (const tone of ['LightWarm', 'WarmPaper']) {
      await select(tone);
      await checkTile('Mulberry', tone);
    }
    const full = reference('Mulberry');
    for (let value = 0; value <= 100; value++) {
      await strength(value);
      const alpha = await evaluate("document.querySelector('#paper').getContext('2d').globalAlpha");
      assert(Math.abs(alpha - value / 100) < 1e-6);
      const actual = await sample();
      for (const [i, pixel] of actual.entries()) {
        // Compare 8-bit values after rounding. Canvas also quantizes globalAlpha.
        const expected = Math.round(full[i][3] * value / 100);
        assert(Math.abs(pixel[3] - expected) <= 1, `${value}% at ${points[i]}: ${pixel[3]} vs ${expected}`);
      }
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
    assert.equal(await evaluate('document.documentElement.lang'), 'en');
    assert.equal(await evaluate('document.documentElement.scrollWidth'), 390);
    for (const width of [320, 375, 390]) {
      await call('Emulation.setDeviceMetricsOverride', {width, height:844, deviceScaleFactor:2, mobile:true});
      await select('Chrome');
      assert.equal(await evaluate('document.documentElement.scrollWidth'), width);
      assert(await evaluate(`[...document.querySelectorAll('.packages button, .choices button, #restore')]
        .every(button => button.scrollWidth <= button.clientWidth)`));
      await click('#restore');
      await ready();
    }
    await select('Original');
    // All clicks precede completion. Release real decodes in order so
    // a stale first result would populate the pattern cache for the last click.
    await evaluate(`(async () => {
      const decode = HTMLImageElement.prototype.decode;
      const pending = [];
      HTMLImageElement.prototype.decode = function () {
        const ordered = Promise.all([...pending, decode.call(this)]);
        pending.push(ordered);
        return ordered;
      };
      try {
        for (const id of ['RicePaper', 'Parchment', 'CottonRag']) document.querySelector('[value=' + id + ']').click();
        await Promise.all(pending);
      } finally {
        HTMLImageElement.prototype.decode = decode;
      }
    })()`);
    await ready();
    assert.match(await evaluate('document.querySelector("#summary").innerText'), /Cotton Rag/);
    await checkTile('CottonRag');
    await click('.get');
    assert.equal(await evaluate('document.activeElement.id'), 'versions');
    assert.equal(await evaluate(`document.querySelector('.version a[href="download.html"]').pathname`),
      '/MattePulp/download.html');
    await call('Emulation.setScriptExecutionDisabled', {value: true});
    await open();
    const links = await evaluate(`Array.from(document.querySelectorAll('.version a[href^="https:"]'), a => a.offsetWidth && decodeURI(a.href))`);
    assert.deepEqual(links, ['releases/tag/v0.1.0', 'releases/tag/v0.1.1-macos.1', 'releases/tag/chrome-extension-v0.1.5',
      'blob/main/README.zh-CN.md#源码构建', 'blob/main/README.zh-CN.md#离线试纸间'].map(path => `https://github.com/SueBwj/MattePulp/${path}`));
  });
});

test('download guide under the Pages subpath is localized and unavailable even without JavaScript', async () => {
  await withSite(async ({call, evaluate, open}) => {
    for (const [language, expected] of [['ja-JP', 'ja'], ['zh-TW', 'zh-Hant'], ['ru', 'en'], [null, 'en']]) {
      const {identifier} = await call('Page.addScriptToEvaluateOnNewDocument', {
        source: `Object.defineProperty(navigator, 'languages', {value: [${JSON.stringify(language)}]})`,
      });
      if (!language) await call('Emulation.setScriptExecutionDisabled', {value: true});
      await open('download.html');
      assert.equal(await evaluate('document.documentElement.lang'), expected);
      assert.equal(await evaluate('document.querySelectorAll("input, select, #language, .download[href]").length'), 0);
      assert.equal(await evaluate('document.querySelector(".download").getAttribute("aria-disabled")'), 'true');
      if (expected === 'en') {
        assert.match(await evaluate('document.querySelector("#install").innerText'), /not available/);
        assert.match(await evaluate('document.querySelector(".download").innerText'), /Unavailable/);
      }
      await call('Page.removeScriptToEvaluateOnNewDocument', {identifier});
    }
  });
});
