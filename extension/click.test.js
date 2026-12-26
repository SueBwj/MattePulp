import test from 'node:test';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {
  applyOverlay,
  closeOverlay,
  inspectOverlay,
  setOverlayIntensity,
} from './overlay.js';
import {
  DEFAULT_INTENSITY,
  DEFAULT_TEXTURE,
  TEXTURES,
  TEXTURE_BY_ID,
  normalizePreferences,
} from './textures.js';
import {initPopup} from './popup.js';

function catalog(locale) {
  return JSON.parse(readFileSync(new URL(`./_locales/${locale}/messages.json`, import.meta.url)));
}
const chinese = catalog('zh_CN');
const i18n = {getMessage: key => key === '@@ui_locale' ? 'zh_CN' : chinese[key].message};

test('All Chrome locales render the popup in the browser language', async () => {
  for (const locale of ['en', 'zh_CN', 'zh_TW', 'ja', 'ko', 'es', 'fr', 'de', 'ru']) {
    const resolved = locale === 'ru' ? 'en' : locale;
    const messages = catalog(resolved);
    const dom = popupDomHarness();
    const controller = initPopup(dom.root, {
      i18n: {getMessage: key => key === '@@ui_locale' ? locale : messages[key].message},
      tabs: {query: async () => []},
    });
    assert.equal(dom.statusPill.textContent, messages.loading.message);
    await controller.ready;
    assert.equal(dom.root.documentElement.lang, resolved.replace('_', '-'));
    assert.equal(dom.root.getElementById('texture-label').textContent, messages.texture.message);
    assert.equal(dom.toggleBtn.textContent, messages.enable.message);
    assert.equal(dom.toggleBtn.getAttribute('aria-checked'), 'false');
    assert.equal(dom.root.getElementById('tab-scope').textContent, messages.tabScope.message);
    assert.equal(dom.root.getElementById('auto-save').textContent, messages.autoSave.message);
    for (const button of dom.toneButtons) {
      assert.equal(button.textContent, messages[button.dataset.tone].message);
      assert.equal(button.disabled, true);
    }
    assert.equal(dom.noticeText.textContent, messages.blocked.message);
    assert.deepEqual(Object.keys(messages).sort(), Object.keys(chinese).sort());
    for (const key of [...Object.keys(messages), ...TEXTURES.map(item => item.id)]) {
      assert.ok(messages[key].message.trim(), locale + ': ' + key);
    }
  }
});

const classicPng = TEXTURE_BY_ID.get('ClassicMatte').png;
const weavePng = TEXTURE_BY_ID.get('WhisperWeave').png;
const parchmentPng = TEXTURE_BY_ID.get('Parchment').png;
const vellumPng = TEXTURE_BY_ID.get('VellumMist').png;

function documentHarness(t) {
  const listeners = new Map();
  const nodes = new Set();
  const operations = [];
  const paints = [];
  const resizeCallbacks = [];
  let decodeCount = 0;
  let failPaint = false;
  const decode = () => {
    decodeCount += 1;
    return {width: 512, height: 512, close() { operations.push('release tile'); }};
  };
  const restricted = (kind, value) => new Proxy(value, {get(target, key) {
    if (!Object.hasOwn(target, key)) throw Error(`unexpected ${kind} property ${String(key)}`);
    return target[key];
  }});
  const events = prefix => ({
    addEventListener: (name, fn) => listeners.set(prefix + name, fn),
    removeEventListener: name => listeners.delete(prefix + name),
  });
  const documentElement = {append(node) { nodes.add(node); }};
  const globals = {
    window: restricted('window', {scrollX: 0, scrollY: 0, navigation: restricted('navigation', events('nav:')), ...events('')}),
    devicePixelRatio: 1,
    document: restricted('document', {
      documentElement,
      createElement(tag) {
        assert.equal(tag, 'canvas');
        const canvas = {
          width: 0,
          height: 0,
          clientWidth: 1000,
          clientHeight: 700,
          style: {},
          setAttribute() {},
          get isConnected() { return nodes.has(this); },
          remove() { nodes.delete(this); },
          getContext() {
            const ctx = {
              globalAlpha: 1,
              fillStyle: null,
              createPattern() {
                return {id: Symbol('pattern'), setTransform(matrix) { this.transform = matrix; }};
              },
              clearRect(x, y, w, h) { operations.push(['clear', x, y, w, h]); },
              fillRect(x, y, w, h) {
                if (failPaint) throw Error('draw blocked');
                operations.push('paint');
                paints.push({alpha: ctx.globalAlpha, width: w, height: h, pattern: ctx.fillStyle});
              },
            };
            return ctx;
          },
        };
        return canvas;
      },
    }),
    createImageBitmap: async () => decode(),
    ResizeObserver: class {
      constructor(callback) { resizeCallbacks.push(callback); }
      observe() { operations.push('observe'); }
      disconnect() { operations.push('disconnect'); }
    },
    location: undefined,
  };
  const saved = Object.fromEntries(
    Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]),
  );
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, {configurable: true, writable: true, value});
  }
  Object.defineProperty(globalThis, 'location', {get() { throw Error('unexpected location read'); }});
  t.after(() => {
    globalThis.__mattepulp_overlay_controller__?.remove?.();
    delete globalThis.__mattepulp_order__;
    for (const [name, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  const delayDecode = () => {
    const {promise, resolve} = Promise.withResolvers();
    t.mock.method(globalThis, 'createImageBitmap', () => promise);
    return () => resolve(decode());
  };
  return {
    listeners,
    nodes,
    operations,
    paints,
    documentElement,
    delayDecode,
    restricted,
    resizeCallbacks,
    getDecodeCount: () => decodeCount,
    setFailPaint: value => { failPaint = value; },
  };
}

function makeFakeElement(tag, initial = {}) {
  const attrs = new Map(Object.entries(initial.attrs ?? {}));
  const listeners = new Map();
  const styles = new Map();
  return {
    tag,
    id: initial.id ?? '',
    dataset: {...(initial.dataset ?? {})},
    disabled: Boolean(initial.disabled),
    hidden: Boolean(initial.hidden),
    textContent: initial.textContent ?? '',
    value: initial.value ?? '',
    style: {
      setProperty: (k, v) => styles.set(k, v),
      getPropertyValue: k => styles.get(k) ?? '',
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: k => attrs.get(k) ?? null,
    querySelector: () => null,
    addEventListener(type, fn) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    dispatch(type) {
      for (const fn of listeners.get(type) ?? []) fn({type});
    },
  };
}

function popupDomHarness() {
  const statusPill = makeFakeElement('span', {id: 'status-pill', dataset: {state: 'loading'}});
  const notice = makeFakeElement('div', {id: 'notice', hidden: true});
  const noticeText = makeFakeElement('span', {id: 'notice-text'});
  const retryBtn = makeFakeElement('button', {id: 'retry-btn', hidden: true});
  const slider = makeFakeElement('input', {id: 'intensity-slider', value: '50'});
  const intensityValue = makeFakeElement('output', {id: 'intensity-value', textContent: '50%'});
  const toggleBtn = makeFakeElement('button', {id: 'toggle-btn', dataset: {state: 'off'}, textContent: '开启纸层'});
  const toneButtons = ['Original', 'LightWarm', 'WarmPaper'].map(tone =>
    makeFakeElement('button', {dataset: {tone}}));
  const textureButtons = TEXTURES.map(item => makeFakeElement('button', {
    dataset: {texture: item.id},
    attrs: {'aria-pressed': 'false'},
  }));
  const byId = new Map([
    ['texture-label', makeFakeElement('span')],
    ['tab-scope', makeFakeElement('span')],
    ['auto-save', makeFakeElement('span')],
    ['tones', makeFakeElement('div')],
    ['intensity-label', makeFakeElement('label')],
    ['status-pill', statusPill],
    ['notice', notice],
    ['notice-text', noticeText],
    ['retry-btn', retryBtn],
    ['intensity-slider', slider],
    ['intensity-value', intensityValue],
    ['toggle-btn', toggleBtn],
  ]);
  const root = {
    documentElement: {},
    getElementById: id => byId.get(id) ?? null,
    querySelectorAll: selector => {
      if (selector === '[data-tone]') return toneButtons;
      return selector === '.texture-card' ? textureButtons : [];
    },
    querySelector: () => null,
  };
  return {root, statusPill, notice, noticeText, retryBtn, slider, intensityValue, toggleBtn, textureButtons, toneButtons};
}

let backgroundModulePromise;
const chromeHooks = {
  handler: null,
};

function installChromeProxy(t, impl) {
  const saved = globalThis.chrome;
  const db = globalThis.indexedDB;
  // Browser tests cover actual transactions. The in-memory harness has no durable fallback.
  globalThis.indexedDB = {
    databases: async () => [],
    open() { throw Error('IndexedDB unavailable'); },
  };
  t.after(() => {
    if (db === undefined) delete globalThis.indexedDB;
    else globalThis.indexedDB = db;
    if (saved === undefined) delete globalThis.chrome;
    else globalThis.chrome = saved;
  });
  globalThis.chrome = new Proxy({
    i18n,
    runtime: {
      onMessage: {
        addListener(fn) { chromeHooks.handler = fn; },
      },
    },
    action: {
      setBadgeText: impl.setBadgeText ?? (async () => {}),
      setTitle: impl.setTitle ?? (async () => {}),
    },
    scripting: {
      executeScript: impl.executeScript,
    },
    tabs: {
      onUpdated: {addListener(fn) { chromeHooks.updated = fn; }},
      onRemoved: {addListener(fn) { chromeHooks.removed = fn; }},
    },
    storage: {
      session: impl.session ?? {
        get: async () => ({}), set: async () => {}, remove: async () => {},
      },
      local: {
        get: impl.storageGet ?? (async () => ({})),
        set: impl.storageSet ?? (async () => {}),
        remove: impl.storageRemove ?? (async () => {}),
      },
    },
  }, {
    get(target, key) {
      if (!Object.hasOwn(target, key)) throw Error(`unexpected Chrome API ${String(key)}`);
      return target[key];
    },
  });
}

async function loadBackground() {
  if (!backgroundModulePromise) {
    backgroundModulePromise = import('./background.js');
  }
  return backgroundModulePromise;
}

test('Navigation persistence: inspect, apply, close, and same-document navigation never read addresses', async t => {
  const {listeners, nodes, operations} = documentHarness(t);
  assert.deepEqual(inspectOverlay(), {active: false});
  assert.equal(nodes.size, 0);
  assert.equal(listeners.size, 0);
  assert.equal(globalThis.__mattepulp_overlay_controller__, undefined);

  assert.deepEqual(await applyOverlay('ClassicMatte', classicPng, 15), {
    status: 'shown', textureId: 'ClassicMatte', intensity: 15,
  });
  assert.deepEqual(inspectOverlay(), {active: true, tone: 'Original', textureId: 'ClassicMatte', intensity: 15});
  assert.equal(nodes.size, 1);

  listeners.get('nav:currententrychange')?.({navigationType: 'push'});
  assert.equal(nodes.size, 1);
  assert.deepEqual(inspectOverlay(), {active: true, tone: 'Original', textureId: 'ClassicMatte', intensity: 15});

  assert.deepEqual(await applyOverlay('ClassicMatte', classicPng, 20), {
    status: 'shown', textureId: 'ClassicMatte', intensity: 20,
  });
  operations.length = 0;
  assert.deepEqual(closeOverlay(), {status: 'closed'});
  assert.deepEqual(operations, ['disconnect']);
  assert.equal(nodes.size, 0);

  await applyOverlay('ClassicMatte', classicPng, 15);
  nodes.clear();
  assert.deepEqual(inspectOverlay(), {active: false});
  assert.deepEqual(await applyOverlay('ClassicMatte', classicPng, 15), {
    status: 'shown', textureId: 'ClassicMatte', intensity: 15,
  });
  assert.equal(nodes.size, 1);
});

test('Approved intensity scaling: same-texture adjustment updates globalAlpha without re-decoding and resize keeps latest intensity', async t => {
  const {nodes, paints, operations, resizeCallbacks, getDecodeCount} = documentHarness(t);
  assert.deepEqual(await applyOverlay('ClassicMatte', classicPng, 15), {
    status: 'shown', textureId: 'ClassicMatte', intensity: 15,
  });
  assert.equal(getDecodeCount(), 1);
  assert.equal(paints[0].alpha, 15 / 30);
  const [layer] = nodes;

  assert.deepEqual(setOverlayIntensity('ClassicMatte', 24), {
    status: 'shown', textureId: 'ClassicMatte', intensity: 24,
  });
  assert.equal(getDecodeCount(), 1, 'Intensity adjustment must not re-decode the texture');
  assert.deepEqual([...nodes], [layer], 'Intensity adjustment must reuse the existing canvas');
  assert.equal(paints.at(-1).alpha, 24 / 30);
  assert.equal(paints.at(-1).pattern, paints[0].pattern);
  assert.deepEqual(operations.filter(Array.isArray).at(-1), ['clear', 0, 0, 1000, 700]);

  assert.deepEqual(await applyOverlay('ClassicMatte', classicPng, 30), {
    status: 'shown', textureId: 'ClassicMatte', intensity: 30,
  });
  assert.equal(getDecodeCount(), 1, 'Same-texture applyOverlay must reuse cached pattern');
  assert.equal(paints.at(-1).alpha, 1);

  layer.clientWidth = 1200;
  layer.clientHeight = 800;
  resizeCallbacks[0]();
  assert.equal(paints.at(-1).width, 1200);
  assert.equal(paints.at(-1).height, 800);
  assert.equal(paints.at(-1).alpha, 1, 'ResizeObserver redraw must preserve latest intensity');

  assert.deepEqual(setOverlayIntensity('Parchment', 20), {status: 'missing'});
  assert.equal(setOverlayIntensity('ClassicMatte', 0).intensity, 0);
  assert.equal(paints.at(-1).alpha, 0);
  assert.equal(setOverlayIntensity('ClassicMatte', 0.3).intensity, 0.3);
  assert.equal(paints.at(-1).alpha, 0.01);
  assert.equal(setOverlayIntensity('ClassicMatte', 5).intensity, 5);
  assert.equal(paints.at(-1).alpha, 5 / 30);
  assert.throws(() => setOverlayIntensity('ClassicMatte', -1), RangeError);
  await assert.rejects(applyOverlay('ClassicMatte', classicPng, -1), RangeError);
  assert.throws(() => setOverlayIntensity('ClassicMatte', 31), RangeError);
});

test('Paper stays anchored across scrolling, zoom, intensity and texture changes', async t => {
  const {listeners, paints, getDecodeCount} = documentHarness(t);
  const offset = () => paints.at(-1).pattern.transform;
  window.scrollX = 13;
  window.scrollY = 600;
  await applyOverlay('ClassicMatte', classicPng, 15);
  assert.deepEqual(offset(), {e: -13, f: -88});

  window.scrollX = -27;
  window.scrollY = 1011;
  listeners.get('scroll')();
  assert.deepEqual(offset(), {e: 27, f: -499});
  window.scrollY += 512;
  listeners.get('scroll')();
  assert.equal(paints.length, 2, 'A whole tile leaves the same pixels');
  assert.equal(getDecodeCount(), 1);

  globalThis.devicePixelRatio = 2;
  listeners.get('resize')();
  assert.deepEqual(offset(), {e: 54, f: -486});
  setOverlayIntensity('ClassicMatte', 22);
  assert.deepEqual(offset(), {e: 54, f: -486});
  await applyOverlay('Parchment', parchmentPng, 22);
  assert.deepEqual(offset(), {e: 54, f: -486});
  window.scrollY = 0.5;
  listeners.get('scroll')();
  assert.deepEqual(offset(), {e: 54, f: -1});
  assert.equal(paints.at(-1).alpha, 22 / 30);
  assert.equal(getDecodeCount(), 2);
  closeOverlay();
  assert.equal(listeners.size, 0);
});

for (const failedStage of ['decode', 'draw']) {
  test(`Approved error recovery: ${failedStage} failure leaves the document ready for a new attempt`, async t => {
    const {nodes, listeners, operations, setFailPaint} = documentHarness(t);
    const failed = failedStage === 'decode'
      ? t.mock.method(globalThis, 'createImageBitmap', blob => {
        assert.equal(blob.type, 'image/png');
        assert(blob.size > 0);
        return Promise.reject(new DOMException('The source image could not be decoded.', 'InvalidStateError'));
      })
      : null;
    if (failedStage === 'draw') setFailPaint(true);
    await assert.rejects(
      applyOverlay('ClassicMatte', classicPng, 15),
      failedStage === 'decode' ? {name: 'InvalidStateError'} : /draw blocked/,
    );
    assert.equal(nodes.size, 0);
    assert.equal(listeners.size, 0);
    assert.equal(globalThis.__mattepulp_overlay_controller__, undefined);
    assert(!operations.includes('paint'));
    failed?.mock.restore();
    setFailPaint(false);
    assert.deepEqual(await applyOverlay('ClassicMatte', classicPng, 15), {
      status: 'shown', textureId: 'ClassicMatte', intensity: 15,
    });
    assert.equal(nodes.size, 1);
  });
}

test('Approved Canvas action: a pending decode cannot claim the layer was shown', async t => {
  const {nodes, operations, delayDecode} = documentHarness(t);
  const finish = delayDecode();
  const pending = applyOverlay('ClassicMatte', classicPng, 15);
  assert.equal(nodes.size, 0);
  finish();
  assert.deepEqual(await pending, {status: 'shown', textureId: 'ClassicMatte', intensity: 15});
  assert.equal(nodes.size, 1);
  assert.deepEqual(operations, ['paint', 'observe', 'release tile']);
});

test('Approved race safety: navigation or closing cancels a pending decode', async t => {
  const {nodes, listeners, operations, delayDecode} = documentHarness(t);
  const finishNavigationDecode = delayDecode();
  const navigationDecode = applyOverlay('ClassicMatte', classicPng, 15);
  listeners.get('pagehide')();
  finishNavigationDecode();
  assert.deepEqual(await navigationDecode, {status: 'cancelled'});

  const finishFirstApply = delayDecode();
  const firstApply = applyOverlay('ClassicMatte', classicPng, 15);
  assert.deepEqual(closeOverlay(), {status: 'closed'});
  finishFirstApply();
  assert.deepEqual(await firstApply, {status: 'cancelled'});
  assert.equal(nodes.size, 0);
  assert.equal(listeners.size, 0);
  assert.deepEqual(operations, ['release tile', 'release tile']);
});

test('Approved texture switching: four textures replace the layer and a failure preserves the existing layer', async t => {
  const {nodes} = documentHarness(t);
  assert.deepEqual(await applyOverlay('ClassicMatte', classicPng, 18), {
    status: 'shown', textureId: 'ClassicMatte', intensity: 18,
  });
  const [classic] = nodes;
  const failure = t.mock.method(globalThis, 'createImageBitmap', () => Promise.reject(Error('decode failed')));
  await assert.rejects(applyOverlay('Parchment', parchmentPng, 18), /decode failed/);
  assert.deepEqual([...nodes], [classic]);
  assert.deepEqual(inspectOverlay(), {active: true, tone: 'Original', textureId: 'ClassicMatte', intensity: 18});
  failure.mock.restore();

  for (const [id, png] of [['WhisperWeave', weavePng], ['Parchment', parchmentPng], ['VellumMist', vellumPng]]) {
    assert.deepEqual(await applyOverlay(id, png, 22), {status: 'shown', textureId: id, intensity: 22});
    assert.equal(nodes.size, 1);
    assert.notEqual([...nodes][0], classic);
    assert.deepEqual(inspectOverlay(), {active: true, tone: 'Original', textureId: id, intensity: 22});
  }
  assert.deepEqual(closeOverlay(), {status: 'closed'});
  assert.equal(nodes.size, 0);
});

test('Approved rapid clicks: only the latest decode draws and closing removes the layer', async t => {
  const {nodes, operations} = documentHarness(t);
  const decodes = [];
  t.mock.method(globalThis, 'createImageBitmap', () => {
    const pending = Promise.withResolvers();
    decodes.push(pending);
    return pending.promise;
  });
  const requests = TEXTURES.map(item => applyOverlay(item.id, item.png, 20));
  for (const pending of decodes) pending.resolve({close() { operations.push('release tile'); }});
  assert.deepEqual(await Promise.all(requests), [
    ...TEXTURES.slice(1).map(() => ({status: 'cancelled'})),
    {status: 'shown', textureId: TEXTURES.at(-1).id, intensity: 20},
  ]);
  assert.equal(nodes.size, 1);
  assert.equal(operations.filter(item => item === 'paint').length, 1);
  assert.deepEqual(closeOverlay(), {status: 'closed'});
  assert.equal(nodes.size, 0);
});

test('Approved replacement: a queued old resize cannot remove the current paper', async t => {
  const {nodes, resizeCallbacks} = documentHarness(t);
  await applyOverlay('ClassicMatte', classicPng, 15);
  await applyOverlay('WhisperWeave', weavePng, 25);
  const [current] = nodes;
  resizeCallbacks[0]();
  assert.deepEqual([...nodes], [current]);
});

test('Approved local preferences: whitelist sanitizes invalid values field by field', () => {
  assert.deepEqual(normalizePreferences(undefined), {
    tone: 'Original', texture: DEFAULT_TEXTURE, intensity: DEFAULT_INTENSITY,
  });
  assert.deepEqual(normalizePreferences({texture: 'Parchment', intensity: 24, tone:'LightWarm'}), {
    tone: 'LightWarm', texture: 'Parchment', intensity: 24,
  });
  assert.deepEqual(normalizePreferences({texture: 'Parchment', intensity: 99}), {
    tone: 'Original', texture: 'Parchment', intensity: DEFAULT_INTENSITY,
  });
  assert.deepEqual(normalizePreferences({texture: 'Unknown', intensity: 27, tone:'toString'}), {
    tone: 'Original', texture: DEFAULT_TEXTURE, intensity: 27,
  });
  assert.deepEqual(normalizePreferences({texture: 'ClassicMatte', intensity: 20.55}), {
    tone: 'Original', texture: 'ClassicMatte', intensity: DEFAULT_INTENSITY,
  });
});

test('Approved background coordinator: preview avoids storage writes, fast-paths intensity, and rolls back page on storage failure', async t => {
  const storage = {texture: 'ClassicMatte', intensity: 15};
  let storageWriteError = null;
  let storageWrites = 0;
  const scriptCalls = [];
  const badges = [];
  let pageState = {active: true, textureId: 'ClassicMatte', intensity: 15};

  installChromeProxy(t, {
    setBadgeText: async value => badges.push(value),
    setTitle: async () => {},
    storageGet: async keys => {
      assert.deepEqual(keys, ['texture', 'intensity', 'tone', 'paperFinishes']);
      return {...storage};
    },
    storageSet: async value => {
      storageWrites += 1;
      if (storageWriteError) throw storageWriteError;
      Object.assign(storage, value);
    },
    executeScript: async request => {
      assert.deepEqual(request.target, {tabId: 42, frameIds: [0]});
      assert.equal(request.world, 'ISOLATED');
      scriptCalls.push({stage: request.func.name, args: request.args});
      if (request.func === inspectOverlay) {
        return [{result: pageState.active ? {...pageState} : {active: false}}];
      }
      if (request.func === setOverlayIntensity) {
        const [expected, intensity] = request.args;
        if (!pageState.active || pageState.textureId !== expected) return [{result: {status: 'missing'}}];
        pageState.intensity = intensity;
        return [{result: {status: 'shown', textureId: expected, intensity}}];
      }
      if (request.func === applyOverlay) {
        const [textureId, _png, intensity] = request.args;
        pageState = {active: true, textureId, intensity};
        return [{result: {status: 'shown', textureId, intensity}}];
      }
      if (request.func === closeOverlay) {
        pageState = {active: false};
        return [{result: {status: 'closed'}}];
      }
      throw Error(`unexpected func ${request.func.name}`);
    },
  });

  const {handleMessage} = await loadBackground();
  const state = await handleMessage({type: 'get-state', tabId: 42});
  assert.equal(state.supported, true);
  assert.equal(state.active, true);
  assert.equal(state.texture, 'ClassicMatte');
  assert.equal(state.intensity, 15);
  assert.deepEqual(scriptCalls.map(c => c.stage), ['inspectOverlay']);

  scriptCalls.length = 0;
  for (const level of [18, 22, 26]) {
    const preview = await handleMessage({type: 'preview-intensity', tabId: 42, texture: 'ClassicMatte', intensity: level});
    assert.equal(preview.ok, true);
    assert.equal(preview.intensity, level);
  }
  assert.equal(storageWrites, 0, 'Preview drags must not write to storage');
  assert(!scriptCalls.some(c => c.stage === 'applyOverlay'), 'Same-texture preview must use setOverlayIntensity');
  assert.equal(pageState.intensity, 26);

  storageWriteError = new Error('QUOTA_BYTES exceeded');
  const failedCommit = await handleMessage({type: 'apply', tabId: 42, texture: 'ClassicMatte', intensity: 26, persist: true});
  assert.equal(failedCommit.ok, false);
  assert.equal(failedCommit.errorCode, 'storage-save-failed');
  assert.equal(failedCommit.rolledBack, true);
  assert.equal(failedCommit.intensity, 15);
  assert.deepEqual(pageState, {active: true, textureId: 'ClassicMatte', intensity: 15});
  assert.deepEqual(failedCommit.retry, {tone: 'Original', texture: 'ClassicMatte', intensity: 26, persist: true});

  await handleMessage({type: 'close', tabId: 42});
  assert.equal(pageState.active, false);
  const failedFromOff = await handleMessage({type: 'apply', tabId: 42, texture: 'Parchment', intensity: 24, persist: true});
  assert.equal(failedFromOff.ok, false);
  assert.equal(failedFromOff.errorCode, 'storage-save-failed');
  assert.equal(failedFromOff.active, false);
  assert.equal(pageState.active, false, 'Rollback from OFF state must remove the overlay');

  storageWriteError = null;
  const retried = await handleMessage({type: 'apply', tabId: 42, ...failedFromOff.retry});
  assert.equal(retried.ok, true);
  assert.equal(retried.active, true);
  assert.deepEqual(storage, {tone: 'Original', texture: 'Parchment', intensity: 24});
  assert.deepEqual(pageState, {active: true, textureId: 'Parchment', intensity: 24});
  assert.equal(badges.at(-1).text, '');
});

test('Approved background coordinator: rapid overlapping actions cancel stale operations and restricted pages set badge', async t => {
  const storage = {texture: 'ClassicMatte', intensity: 15};
  const pendingScripts = [];
  const badges = [];
  let rejectAll = false;

  installChromeProxy(t, {
    setBadgeText: async value => badges.push(value),
    setTitle: async () => {},
    storageGet: async () => ({...storage}),
    storageSet: async value => Object.assign(storage, value),
    executeScript: request => {
      if (rejectAll) return Promise.reject(new Error('Cannot access a chrome:// URL'));
      if (request.func === inspectOverlay) return Promise.resolve([{result: {active: false}}]);
      const deferred = Promise.withResolvers();
      pendingScripts.push({request, deferred});
      return deferred.promise;
    },
  });

  const {handleMessage} = await loadBackground();
  const first = handleMessage({type: 'apply', tabId: 77, texture: 'Parchment', intensity: 20, persist: true});
  await new Promise(resolve => setTimeout(resolve, 0));
  const second = handleMessage({type: 'apply', tabId: 77, texture: 'VellumMist', intensity: 28, persist: true});
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(pendingScripts.length, 2);
  pendingScripts[0].deferred.resolve([{result: {status: 'shown', textureId: 'Parchment', intensity: 20}}]);
  pendingScripts[1].deferred.resolve([{result: {status: 'shown', textureId: 'VellumMist', intensity: 28}}]);

  assert.deepEqual(await first, {ok: false, cancelled: true});
  const secondResult = await second;
  assert.equal(secondResult.ok, true);
  assert.deepEqual(storage, {tone: 'Original', texture: 'VellumMist', intensity: 28});

  rejectAll = true;
  const restricted = await handleMessage({type: 'get-state', tabId: 88});
  assert.equal(restricted.ok, true);
  assert.equal(restricted.supported, false);
  assert.deepEqual(badges.at(-1), {tabId: 88, text: '!'});
});

test('Approved regression E5: pending actions in separate tabs do not cancel each other', async t => {
  const pending = [];
  const firstStarted = Promise.withResolvers();
  const bothStarted = Promise.withResolvers();
  installChromeProxy(t, {
    executeScript: request => {
      if (request.func === inspectOverlay) return Promise.resolve([{result: {active: false}}]);
      assert.equal(request.func, applyOverlay);
      const deferred = Promise.withResolvers();
      pending.push({request, deferred});
      if (pending.length === 1) firstStarted.resolve();
      if (pending.length === 2) bothStarted.resolve();
      return deferred.promise;
    },
  });
  const {handleMessage} = await loadBackground();
  const first = handleMessage({type: 'apply', tabId: 301, texture: 'Parchment', intensity: 20, persist: false});
  await firstStarted.promise;
  const second = handleMessage({type: 'apply', tabId: 302, texture: 'VellumMist', intensity: 28, persist: false});
  await bothStarted.promise;
  assert.deepEqual(pending.map(item => item.request.target.tabId).sort(), [301, 302]);
  for (const {request, deferred} of pending) {
    const [textureId, , intensity] = request.args;
    deferred.resolve([{result: {status: 'shown', textureId, intensity}}]);
  }
  const results = await Promise.all([first, second]);
  assert.equal(results[0].ok, true);
  assert.equal(results[0].texture, 'Parchment');
  assert.equal(results[1].ok, true);
  assert.equal(results[1].texture, 'VellumMist');
});

test('Approved popup UI: reads only tab ID, opens read-only, previews slider, and rolls back with retry on save error', async t => {
  const dom = popupDomHarness();
  const sent = [];
  let nextResponse = null;
  const tabProxy = new Proxy({id: 99, url: 'https://secret.example/private'}, {
    get(target, key) {
      if (key !== 'id') throw Error(`unexpected tab property ${String(key)}`);
      return target[key];
    },
  });
  const fakeChrome = new Proxy({
    i18n,
    tabs: {
      query: async query => {
        assert.deepEqual(query, {active: true, currentWindow: true});
        return [tabProxy];
      },
    },
    runtime: {
      sendMessage: async message => {
        sent.push(message);
        if (message.type === 'get-state') {
          return {
            ok: true, supported: true, active: false,
            texture: 'Parchment', intensity: 22,
            savedTexture: 'Parchment', savedIntensity: 22,
          };
        }
        return typeof nextResponse === 'function' ? nextResponse(message) : nextResponse;
      },
    },
  }, {
    get(target, key) {
      if (!Object.hasOwn(target, key)) throw Error(`unexpected popup Chrome API ${String(key)}`);
      return target[key];
    },
  });

  const controller = initPopup(dom.root, fakeChrome);
  await controller.ready;

  assert.deepEqual(sent, [{type: 'get-state', tabId: 99}]);
  assert.equal(dom.statusPill.textContent, '未开启');
  assert.equal(dom.toggleBtn.textContent, '开启纸层');
  assert.equal(dom.slider.value, '73');
  assert.equal(dom.intensityValue.textContent, '73%');
  assert.equal(dom.textureButtons[2].getAttribute('aria-pressed'), 'true');
  assert.equal(dom.notice.hidden, true);

  nextResponse = {ok: true, supported: true, active: true, texture: 'Parchment', intensity: 27};
  dom.slider.value = '90';
  dom.slider.dispatch('input');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(sent.at(-1), {
    type: 'preview-intensity', tabId: 99, tone: 'Original', texture: 'Parchment', intensity: 27,
  });

  nextResponse = {
    ok: false, supported: true, errorCode: 'storage-save-failed', rolledBack: true,
    active: false, texture: 'Parchment', intensity: 22,
    retry: {texture: 'Parchment', intensity: 27, persist: true, fields: ['intensity']},
  };
  dom.slider.dispatch('change');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(sent.at(-1), {
    type: 'apply', tabId: 99, fields: ['intensity'], tone: 'Original', texture: 'Parchment', intensity: 27, persist: true,
  });
  assert.equal(dom.statusPill.textContent, '未开启');
  assert.equal(dom.slider.value, '73');
  assert.equal(dom.intensityValue.textContent, '73%');
  assert.equal(dom.notice.hidden, false);
  assert.match(dom.noticeText.textContent, /未能保存偏好/);
  assert.equal(dom.retryBtn.hidden, false);

  nextResponse = {ok: true, supported: true, active: true, texture: 'Parchment', intensity: 27};
  dom.retryBtn.dispatch('click');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(dom.statusPill.textContent, '已开启');
  assert.equal(dom.toggleBtn.textContent, '关闭纸层');
  assert.equal(dom.slider.value, '90');
  assert.equal(dom.notice.hidden, true);
});

test('Approved popup UI: restricted page disables controls and shows honest notice', async t => {
  const dom = popupDomHarness();
  const fakeChrome = {
    i18n,
    tabs: {query: async () => [{id: 12}]},
    runtime: {
      sendMessage: async () => ({
        ok: true, supported: false, active: false, texture: 'ClassicMatte', intensity: 15,
      }),
    },
  };
  const controller = initPopup(dom.root, fakeChrome);
  await controller.ready;
  assert.equal(dom.statusPill.textContent, '不可用');
  assert.equal(dom.notice.hidden, false);
  assert.equal(dom.noticeText.textContent, '无法在此网页显示纸层');
  assert.equal(dom.retryBtn.hidden, true);
  assert.equal(dom.slider.disabled, true);
  assert.equal(dom.toggleBtn.disabled, true);
  assert(dom.textureButtons.every(button => button.disabled));
});

test('Approved regression E6: completion order and close cannot revive obsolete requests', async t => {
  for (const order of [[0, 1], [1, 0]]) {
    for (const closeAfter of [0, 1, 2, null]) {
      await t.test(`completion ${order.join('-')}, close after ${closeAfter}`, async t => {
        const {nodes, paints} = documentHarness(t);
        const pending = [];
        t.mock.method(globalThis, 'createImageBitmap', () => {
          const deferred = Promise.withResolvers();
          pending.push(deferred);
          return deferred.promise;
        });
        const requests = [
          applyOverlay('ClassicMatte', classicPng, 15),
          applyOverlay('Parchment', parchmentPng, 24),
        ];
        const settled = [false, false];
        requests.forEach((request, index) => request.then(() => { settled[index] = true; }));
        await Promise.resolve();
        assert.deepEqual(settled, [false, false]);
        assert.equal(nodes.size, 0);
        assert.equal(paints.length, 0);
        if (closeAfter === 0) closeOverlay();
        let shown = false;
        let paintCount = 0;
        for (const [index, request] of order.entries()) {
          pending[request].resolve({close() {}});
          const result = await requests[request];
          const expected = request === 1 && (closeAfter === null || closeAfter > index)
            ? {status: 'shown', textureId: 'Parchment', intensity: 24}
            : {status: 'cancelled'};
          assert.deepEqual(result, expected);
          if (expected.status === 'shown') { shown = true; paintCount += 1; }
          assert.equal(nodes.size, shown ? 1 : 0);
          assert.equal(paints.length, paintCount);
          if (closeAfter === index + 1) {
            closeOverlay();
            shown = false;
            assert.equal(nodes.size, 0);
            assert.equal(paints.length, paintCount);
          }
        }
        assert.deepEqual(inspectOverlay(), closeAfter === null
          ? {active: true, tone: 'Original', textureId: 'Parchment', intensity: 24}
          : {active: false});
        assert.equal(nodes.size, closeAfter === null ? 1 : 0);
      });
    }
  }
});

test('Approved regression E7: old resize callbacks cannot alter a replacement or reopened layer', async t => {
  for (const transition of ['replace', 'close-reopen']) {
    await t.test(transition, async t => {
      const {nodes, resizeCallbacks, paints} = documentHarness(t);
      await applyOverlay('ClassicMatte', classicPng, 15);
      const [old] = nodes;
      if (transition === 'close-reopen') {
        closeOverlay();
        const count = paints.length;
        old.clientWidth = 400;
        old.clientHeight = 300;
        resizeCallbacks[0]();
        assert.equal(nodes.size, 0);
        assert.equal(paints.length, count);
        assert.deepEqual(inspectOverlay(), {active: false});
      }
      await applyOverlay('Parchment', parchmentPng, 24);
      const [current] = nodes;
      current.clientWidth = 1200;
      current.clientHeight = 800;
      resizeCallbacks[1]();
      const count = paints.length;
      old.clientWidth = 400;
      old.clientHeight = 300;
      resizeCallbacks[0]();
      assert.deepEqual([...nodes], [current]);
      assert.deepEqual(inspectOverlay(), {active: true, tone: 'Original', textureId: 'Parchment', intensity: 24});
      assert.equal(current.width, 1200);
      assert.equal(current.height, 800);
      assert.equal(paints.length, count);
      assert.equal(paints.at(-1).alpha, 24 / 30);
    });
  }
});

test('Approved regression E2: first render and replacement failures preserve the last visible state and allow recovery', async t => {
  for (const initial of ['off', 'shown']) {
    for (const stage of ['decode', 'draw']) {
      await t.test(`${initial}, ${stage}`, async t => {
        const {nodes, setFailPaint} = documentHarness(t);
        if (initial === 'shown') await applyOverlay('ClassicMatte', classicPng, 18);
        const previous = [...nodes];
        const failed = stage === 'decode'
          ? t.mock.method(globalThis, 'createImageBitmap', () => Promise.reject(Error('decode blocked')))
          : null;
        if (stage === 'draw') setFailPaint(true);
        await assert.rejects(applyOverlay('Parchment', parchmentPng, 24), /blocked/);
        assert.deepEqual([...nodes], previous);
        assert.deepEqual(inspectOverlay(), initial === 'shown'
          ? {active: true, tone: 'Original', textureId: 'ClassicMatte', intensity: 18}
          : {active: false});
        failed?.mock.restore();
        setFailPaint(false);
        assert.deepEqual(await applyOverlay('Parchment', parchmentPng, 24), {
          status: 'shown', textureId: 'Parchment', intensity: 24,
        });
        assert.equal(nodes.size, 1);
        assert.deepEqual(inspectOverlay(), {active: true, tone: 'Original', textureId: 'Parchment', intensity: 24});
      });
    }
  }
});

test('Navigation persistence: same-document changes retain the active layer and pagehide removes it', async t => {
  for (const initial of ['off', 'shown']) {
    for (const navigation of [null, 'push', 'replace', 'reload', 'traverse', 'pagehide']) {
      await t.test(`${initial}, ${navigation}`, async t => {
        const {listeners, nodes, restricted} = documentHarness(t);
        await applyOverlay('ClassicMatte', classicPng, 15);
        if (initial === 'off') closeOverlay();
        const handler = navigation === 'pagehide' ? listeners.get('pagehide') : listeners.get('nav:currententrychange');
        if (navigation === 'pagehide' && initial === 'shown') assert.equal(typeof handler, 'function');
        handler?.(restricted('event', {navigationType: navigation}));
        const retained = initial === 'shown' && navigation !== 'pagehide';
        assert.equal(nodes.size, retained ? 1 : 0);
        assert.deepEqual(inspectOverlay(), retained
          ? {active: true, tone: 'Original', textureId: 'ClassicMatte', intensity: 15}
          : {active: false});
      });
    }
  }
});

test('Approved render-failure fix: apply and preview report the last visible state and recover', async t => {
  for (const type of ['apply', 'preview-intensity']) {
    for (const initial of ['off', 'shown']) {
      await t.test(`${type}, ${initial}`, async t => {
        const tabId = type === 'apply' ? (initial === 'off' ? 401 : 402) : (initial === 'off' ? 403 : 404);
        let pageState = initial === 'shown'
          ? {active: true, textureId: 'ClassicMatte', intensity: 18}
          : {active: false};
        let fail = true;
        let writes = 0;
        const badges = [];
        installChromeProxy(t, {
          setBadgeText: async value => badges.push(value),
          storageGet: async () => ({texture: 'ClassicMatte', intensity: 18}),
          storageSet: async () => { writes++; },
          executeScript: async request => {
            assert.deepEqual(request.target, {tabId, frameIds: [0]});
            if (request.func === inspectOverlay) return [{result: {...pageState}}];
            assert.equal(request.func, applyOverlay);
            if (fail) throw Error('Image decoding failed');
            pageState = {active: true, textureId: 'Parchment', intensity: 24};
            return [{result: {status: 'shown', textureId: 'Parchment', intensity: 24}}];
          },
        });
        const {handleMessage} = await loadBackground();
        const message = {type, tabId, texture: 'Parchment', intensity: 24, persist: false};
        const failed = await handleMessage(message);
        assert.equal(failed.ok, false);
        assert.equal(failed.errorCode, 'apply-failed');
        assert.equal(failed.supported, true);
        assert.equal(failed.active, initial === 'shown');
        assert.equal(failed.texture, 'ClassicMatte');
        assert.equal(failed.intensity, 18);
        assert.equal(badges.at(-1).text, initial === 'shown' ? '' : '!');
        if (type === 'apply') assert.deepEqual(failed.retry, {tone: 'Original', texture: 'Parchment', intensity: 24, persist: false});
        assert.equal(writes, 0);
        fail = false;
        const recovered = await handleMessage(message);
        assert.equal(recovered.ok, true);
        assert.equal(recovered.active, true);
        assert.equal(recovered.texture, 'Parchment');
        assert.equal(recovered.intensity, 24);
        assert.equal(writes, 0);
      });
    }
  }
});

test('Approved render-failure fix: a newer close cancels delayed failure handling', async t => {
  for (const type of ['apply', 'preview-intensity']) {
    await t.test(type, async t => {
      const tabId = type === 'apply' ? 405 : 406;
      const waiting = Promise.withResolvers();
      const release = Promise.withResolvers();
      let reads = 0;
      const badges = [];
      installChromeProxy(t, {
        setBadgeText: async value => badges.push(value),
        storageGet: async () => {
          if (++reads === 1) { waiting.resolve(); await release.promise; }
          return {texture: 'ClassicMatte', intensity: 15};
        },
        executeScript: async request => {
          if (request.func === inspectOverlay) return [{result: {active: false}}];
          if (request.func === applyOverlay) throw Error('Image decoding failed');
          if (request.func === closeOverlay) return [{result: {status: 'closed'}}];
          throw Error(`unexpected function ${request.func.name}`);
        },
      });
      const {handleMessage} = await loadBackground();
      const old = handleMessage({type, tabId, texture: 'Parchment', intensity: 24, persist: false});
      await waiting.promise;
      const closed = await handleMessage({type: 'close', tabId});
      assert.equal(closed.ok, true);
      assert.equal(closed.active, false);
      release.resolve();
      assert.deepEqual(await old, {ok: false, cancelled: true});
      assert.equal(badges.at(-1).text, '');
    });
  }
});

test('Approved render-failure fix: a newer close wins while the failure indicator is updating', async t => {
  for (const type of ['apply', 'preview-intensity']) {
    for (const state of ['off', 'shown', 'unavailable']) {
      for (const delayed of ['badge', 'title']) {
        await t.test(`${type}, ${state}, ${delayed}`, async t => {
          const tabId = 500 + ['apply', 'preview-intensity'].indexOf(type) * 6 + ['off', 'shown', 'unavailable'].indexOf(state) * 2 + ['badge', 'title'].indexOf(delayed);
          const waiting = Promise.withResolvers();
          const release = Promise.withResolvers();
          const badges = [];
          const titles = [];
          let inspections = 0;
          installChromeProxy(t, {
            storageGet: async () => ({texture: 'ClassicMatte', intensity: 15}),
            setBadgeText: async value => {
              badges.push(value);
              if (delayed === 'badge' && badges.length === 1) { waiting.resolve(); await release.promise; }
            },
            setTitle: async value => {
              titles.push(value);
              if (delayed === 'title' && titles.length === 1) { waiting.resolve(); await release.promise; }
            },
            executeScript: async request => {
              if (request.func === inspectOverlay) {
                inspections++;
                if (state === 'unavailable' && inspections === 2) throw Error('Page unavailable');
                return [{result: state === 'shown' ? {active: true, textureId: 'ClassicMatte', intensity: 15} : {active: false}}];
              }
              if (request.func === applyOverlay) throw Error('Image decoding failed');
              if (request.func === closeOverlay) return [{result: {status: 'closed'}}];
              throw Error(`unexpected function ${request.func.name}`);
            },
          });
          const {handleMessage} = await loadBackground();
          const old = handleMessage({type, tabId, texture: 'Parchment', intensity: 24, persist: false});
          await waiting.promise;
          const closed = await handleMessage({type: 'close', tabId});
          assert.equal(closed.ok, true);
          assert.equal(closed.active, false);
          release.resolve();
          assert.deepEqual(await old, {ok: false, cancelled: true});
          assert.deepEqual(badges.at(-1), {tabId, text: ''});
          assert.deepEqual(titles.at(-1), {tabId, title: '已关闭当前页纸层。'});
        });
      }
    }
  }
});

test('Navigation recovery: a manual close wins over a pending restore', async t => {
  const pendingRead = Promise.withResolvers();
  const readStarted = Promise.withResolvers();
  const session = {'active-tab-901': {texture: 'Parchment', intensity: 30}};
  let pageActive = false;
  let applied = 0;
  installChromeProxy(t, {
    session: {
      get: async key => { readStarted.resolve(); return pendingRead.promise; },
      set: async values => Object.assign(session, values),
      remove: async key => { delete session[key]; },
    },
    executeScript: async ({func}) => {
      if (func === closeOverlay) { pageActive = false; return [{result: {status: 'closed'}}]; }
      if (func === applyOverlay) { applied++; pageActive = true; return [{result: {status: 'shown'}}]; }
      throw Error(`Unexpected ${func.name}`);
    },
  });
  const {handleMessage} = await loadBackground();
  const restoring = chromeHooks.updated(901, {status: 'complete'});
  await readStarted.promise;
  const closed = await handleMessage({type: 'close', tabId: 901});
  pendingRead.resolve({'active-tab-901': {texture: 'Parchment', intensity: 30}});
  await restoring;
  assert.equal(closed.active, false);
  assert.equal(pageActive, false);
  assert.equal(applied, 0);
  assert.deepEqual(session, {});
});

test('Navigation recovery: denied access clears the tab state rather than retrying on a later page', async t => {
  const session = {'active-tab-902': {texture: 'Parchment', intensity: 30}};
  let attempts = 0;
  installChromeProxy(t, {
    session: {
      get: async key => ({[key]: session[key]}),
      set: async values => Object.assign(session, values),
      remove: async key => { delete session[key]; },
    },
    executeScript: async () => { attempts++; throw Error('Cannot access this page'); },
  });
  await loadBackground();
  await chromeHooks.updated(902, {status: 'complete'});
  await chromeHooks.updated(902, {status: 'complete'});
  assert.equal(attempts, 1);
  assert.deepEqual(session, {});
});

test('Closing stays retryable if both session removal and overwrite fail', async t => {
  let blocked = true;
  let closed = false;
  installChromeProxy(t, {
    session: {
      remove: async () => { if (blocked) throw Error('remove failed'); },
      set: async () => { throw Error('set failed'); },
    },
    executeScript: async ({func}) => {
      if (func === inspectOverlay) return [{result: {active:true, textureId:'Parchment', intensity:20}}];
      if (func === closeOverlay) closed = true;
      return [{result: {status:'closed'}}];
    },
  });
  const {handleMessage} = await loadBackground();
  const close = () => handleMessage({type:'close', tabId:903});
  const failed = await close();
  assert.equal(failed.ok, false);
  assert.equal(failed.supported, true);
  assert.equal(failed.active, true);
  assert.equal(closed, false);
  blocked = false;
  assert.equal((await close()).ok, true);
  assert.equal(closed, true);
});

test('Changing tone keeps the underlying legacy opacity throughout rollback and retry', async () => {
  for (const [intensity, percent] of [[15, 50], [20, 67], [30, 100]]) {
    const dom = popupDomHarness();
    const previous = {texture: 'RicePaper', intensity, tone: 'Original', active: false, supported: true};
    const desired = {...previous, tone: 'WarmPaper', active: true};
    const requests = [];
    await initPopup(dom.root, {
      i18n,
      tabs: {query: async () => [{id:42}]},
      runtime: {sendMessage: async message => {
        if (message.type === 'get-state') return {...previous, ok:true};
        requests.push(message);
        if (requests.length === 1) return {...previous, ok:false, errorCode:'storage-save-failed', retry:message};
        return {...desired, ok:true};
      }},
    }).ready;
    assert.equal(dom.slider.value, String(percent));
    dom.toneButtons[2].dispatch('click');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(dom.toneButtons[0].getAttribute('aria-pressed'), 'true');
    dom.retryBtn.dispatch('click');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(dom.toneButtons[2].getAttribute('aria-pressed'), 'true');
    const expected = {type:'apply', tabId:42, fields:['tone'], texture:'RicePaper', intensity, tone:'WarmPaper', persist:true};
    assert.deepEqual(requests, [expected, expected]);
  }
});

for (const statuses of [['complete'], ['loading'], ['loading', 'complete'], ['complete', 'loading']]) {
  test(`Manual close during session removal wins over ${statuses.join(' then ')}`, async t => {
    const {nodes} = documentHarness(t);
    const tabId = 904;
    const session = {'active-tab-904': {texture:'Parchment', intensity:20.2}};
    const removing = Promise.withResolvers(), release = Promise.withResolvers();
    installChromeProxy(t, {
      session: {
        get: async key => ({[key]:session[key]}),
        remove: async key => { removing.resolve(); await release.promise; delete session[key]; },
      },
      executeScript: async ({func, args}) => [{result:await func(...(args ?? []))}],
    });
    const {handleMessage} = await import(`./background.js?close=${statuses.join('-')}`);
    await chromeHooks.updated(tabId, {status:'complete'});
    assert.equal(nodes.size, 1);
    const dom = popupDomHarness();
    let response;
    const popup = initPopup(dom.root, {
      i18n, tabs:{query:async () => [{id:tabId}]},
      runtime:{sendMessage:message => response = handleMessage(message)},
    });
    await popup.ready;
    assert.equal(dom.statusPill.dataset.state, 'on');
    dom.toggleBtn.dispatch('click');
    await removing.promise;
    const navigation = statuses.map(status => chromeHooks.updated(tabId, {status}));
    release.resolve();
    const closed = await response;
    await Promise.all(navigation);
    await chromeHooks.updated(tabId, {status:'complete'});
    assert.deepEqual({ui:dom.statusPill.dataset.state, layers:nodes.size, session, ok:closed.ok},
      {ui:'off', layers:0, session:{}, ok:true});
  });
}

for (const mode of ['same worker', 'local write failed', 'worker restart']) {
  test(`Revoked tab stays off after failed remove and overwrite (${mode})`, async t => {
    const paper = {texture:'Parchment', intensity:20.2, tone:'WarmPaper'};
    const session = {'active-tab-905':paper, 'active-tab-906':paper};
    const local = {...paper, future:42};
    const drawn = [];
    let denied = true;
    installChromeProxy(t, {
      session: {
        get: async key => ({[key]:session[key]}),
        remove: async key => { if (denied) throw Error('remove failed'); delete session[key]; },
        set: async values => { if (denied) throw Error('overwrite failed'); Object.assign(session, values); },
      },
      storageGet: async key => Array.isArray(key) ? {...local} : {[key]:local[key]},
      storageSet: async values => {
        if (mode === 'local write failed') throw Error('Local storage unavailable');
        Object.assign(local, values);
      },
      storageRemove: async key => { delete local[key]; },
      executeScript: async ({func, target:{tabId}}) => {
        if (func === inspectOverlay) return [{result:{active:false}}];
        if (denied && tabId === 905) throw Error('Access revoked');
        drawn.push(tabId);
        return [{result:{status:'shown'}}];
      },
    });
    let worker = await import(`./background.js?denied=${mode}`);
    const complete = tabId => chromeHooks.updated(tabId, {status:'complete'});
    await complete(905);
    assert.deepEqual(session['active-tab-905'], paper);
    denied = false;
    if (mode === 'worker restart') worker = await import('./background.js?restarted');
    await worker.handleMessage({type:'get-state', tabId:905});
    await Promise.all([complete(905), complete(906)]);
    await complete(905);
    assert.deepEqual(drawn, [906]);
    const next = {...paper, tone:'LightWarm'};
    const enabled = await worker.handleMessage({type:'apply', tabId:905, ...next, persist:false});
    assert.equal(enabled.ok, true);
    await complete(905);
    assert.deepEqual(drawn, [906,905,905]);
    assert.deepEqual(session, {'active-tab-905':next, 'active-tab-906':paper});
    assert.deepEqual(local, {...paper, future:42});
  });
}

test('Failed preference reads allow retry without committing defaults or stale fields', async t => {
  const stored = {texture:'Parchment', intensity:20.2, tone:'WarmPaper', future:{keep:true}};
  const writes = [];
  let fail = true;
  let applied;
  installChromeProxy(t, {
    storageGet: async () => {
      if (fail) throw Error('Preferences unavailable');
      return {...stored};
    },
    storageSet: async patch => { writes.push(patch); Object.assign(stored, patch); },
    executeScript: async ({func, args}) => {
      if (func === inspectOverlay) return [{result:{active:false}}];
      if (func === closeOverlay) return [{result:{status:'closed'}}];
      const [texture, , intensity, tone] = args;
      applied = {texture, intensity, tone};
      return [{result:{status:'shown'}}];
    },
  });
  const {handleMessage} = await loadBackground();
  const dom = popupDomHarness();
  const popup = initPopup(dom.root, {
    i18n, tabs:{query:async () => [{id:907}]},
    runtime:{sendMessage:handleMessage},
  });
  await popup.ready;
  dom.toneButtons[1].dispatch('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(dom.retryBtn.hidden, false);
  assert.equal(applied, undefined);
  assert.deepEqual(writes, []);
  fail = false;
  dom.retryBtn.dispatch('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(writes, [{tone:'LightWarm'}]);
  assert.deepEqual(applied, {texture:'Parchment', intensity:20.2, tone:'LightWarm'});
  assert.deepEqual(stored, {...applied, future:{keep:true}});
  assert.equal(dom.notice.hidden, true);
  assert.equal(popup.state.intensity, 20.2);
});

test('Overlapping texture and tone edits preserve a concurrent intensity change from another tab', async t => {
  const stored = {texture:'Parchment', intensity:20.2, tone:'WarmPaper', future:42};
  const rendering = Promise.withResolvers(), release = Promise.withResolvers();
  const writes = [];
  installChromeProxy(t, {
    storageGet: async () => ({...stored}),
    storageSet: async patch => { writes.push(patch); Object.assign(stored, patch); },
    executeScript: async ({func, target, args}) => {
      if (func === inspectOverlay) return [{result:{active:false}}];
      if (target.tabId === 908 && args[3] === 'WarmPaper') {
        rendering.resolve();
        await release.promise;
      }
      return [{result:{status:'shown'}}];
    },
  });
  const {handleMessage} = await loadBackground();
  const dom = popupDomHarness();
  const requests = [];
  await initPopup(dom.root, {
    i18n, tabs:{query:async () => [{id:908}]},
    runtime:{sendMessage:message => {
      const response = handleMessage(message);
      requests.push(response);
      return response;
    }},
  }).ready;
  dom.textureButtons[0].dispatch('click');
  await rendering.promise;
  await handleMessage({type:'apply', tabId:909, ...stored, intensity:18.9, persist:true, fields:['intensity']});
  dom.toneButtons[1].dispatch('click');
  const latest = await requests.at(-1);
  release.resolve();
  assert.equal((await requests[1]).cancelled, true);
  assert.equal(latest.intensity, 18.9);
  assert.deepEqual(writes, [{intensity:18.9}, {texture:'ClassicMatte', tone:'LightWarm'}]);
  assert.deepEqual(stored, {texture:'ClassicMatte', tone:'LightWarm', intensity:18.9, future:42});
});

test('An already dispatched navigation render cannot bring paper back after close', async t => {
  const {nodes} = documentHarness(t);
  const start = Promise.withResolvers(), deliver = Promise.withResolvers();
  const tabId = 910;
  const session = {'active-tab-910':{texture:'Parchment', intensity:20.2}};
  installChromeProxy(t, {
    session: {
      get: async key => ({[key]:session[key]}),
      remove: async key => { delete session[key]; },
    },
    executeScript: async ({func, args}) => {
      if (func === applyOverlay) { start.resolve(); await deliver.promise; }
      return [{result:await func(...(args ?? []))}];
    },
  });
  const {handleMessage} = await import('./background.js?late-render');
  const restoring = chromeHooks.updated(tabId, {status:'complete'});
  await start.promise;
  assert.equal((await handleMessage({type:'close', tabId})).ok, true);
  await chromeHooks.updated(tabId, {status:'loading'});
  await chromeHooks.updated(tabId, {status:'complete'});
  deliver.resolve();
  await restoring;
  assert.equal(nodes.size, 0);
  assert.deepEqual(session, {});
});

const oldPaper = {texture:'Parchment', intensity:20.2, tone:'Original'};
const newPaper = {texture:'ClassicMatte', intensity:15, tone:'Original'};

async function navigationRace(t, mode) {
  documentHarness(t);
  const session = {'active-tab-911':oldPaper, 'active-tab-912':newPaper};
  const local = {...newPaper};
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const draws = [];
  let delay = true;
  installChromeProxy(t, {
    session: {
      get: async key => ({[key]:session[key]}),
      remove: async key => { delete session[key]; },
      set: async values => Object.assign(session, values),
    },
    storageGet: async key => Array.isArray(key) ? {...local} : {[key]:local[key]},
    storageSet: async values => Object.assign(local, values),
    storageRemove: async key => { delete local[key]; },
    executeScript: async ({func, args, target:{tabId}}) => {
      if (func === applyOverlay && tabId === 911 && delay) {
        delay = false;
        started.resolve();
        await release.promise;
      }
      if (func === applyOverlay) draws.push(tabId);
      if (tabId === 912) return [{result:{status:'shown'}}];
      return [{result:await func(...(args ?? []))}];
    },
  });
  const restart = suffix => import(`./background.js?race=${mode}-${suffix}`);
  const {handleMessage} = await restart('initial');
  const complete = (id = 911) => chromeHooks.updated(id, {status:'complete'});
  const pending = complete();
  await started.promise;
  return {
    session, local, draws, complete, restart,
    loading: () => chromeHooks.updated(911, {status:'loading'}),
    send: (type, paper) => handleMessage({tabId:911, type, ...paper}),
    finish(error) {
      if (error) release.reject(error);
      else release.resolve();
      return pending;
    },
  };
}

test('Chrome removing the old top frame before loading preserves the session for reload', async t => {
  const race = await navigationRace(t, 'removed-frame');
  await race.finish(Error('Frame with ID 0 was removed.'));
  race.loading();
  await race.complete();
  assert.deepEqual(race.session['active-tab-911'], oldPaper);
  assert.deepEqual(race.draws, [911]);
});

test('Late navigation injection cannot replace a successful close and reopen', async t => {
  const race = await navigationRace(t, 'reopen');
  assert.ok((await race.send('close')).ok);
  assert.ok((await race.send('apply', newPaper)).ok);
  await race.finish();
  assert.deepEqual(inspectOverlay(), {active:true, textureId:'ClassicMatte', intensity:15, tone:'Original'});
  assert.deepEqual(race.session['active-tab-911'], newPaper);
  assert.deepEqual(race.local, newPaper);
});

for (const mode of ['loading', 'overlapping complete', 'restart', 'no durable storage']) {
  test(`Denied navigation after loading: ${mode}`, async t => {
    const race = await navigationRace(t, mode);
    race.loading();
    if (mode === 'restart' || mode === 'no durable storage') {
      const fail = async () => { throw Error('Read only'); };
      chrome.storage.session.remove = chrome.storage.session.set = fail;
      if (mode === 'no durable storage') chrome.storage.local.set = fail;
    }
    const next = mode === 'overlapping complete' ? race.complete() : undefined;
    await race.complete(912);
    await race.finish(Error('Access revoked'));
    await next;
    await race.complete();
    assert.deepEqual(race.draws, [912]);
    assert.deepEqual(race.session['active-tab-912'], newPaper);
    if (mode === 'restart' || mode === 'no durable storage') {
      await race.restart('reload');
      await race.complete();
      // Without any durable writes the next worker can only see the old session.
      assert.deepEqual(race.draws, mode === 'restart' ? [912] : [912,911]);
    } else {
      assert.equal(race.session['active-tab-911'], undefined);
      assert.ok((await race.send('apply', newPaper)).ok);
      await race.complete();
      assert.deepEqual(race.draws, [912,911,911]);
    }
  });
}

for (const paper of [newPaper, oldPaper]) {
  test(`Old denial cannot revoke a new ${paper.texture} session`, async t => {
    const race = await navigationRace(t, paper.texture);
    race.loading();
    assert.ok((await race.send('apply', paper)).ok);
    await race.finish(Error('Access revoked'));
    await race.complete();
    assert.deepEqual(race.session['active-tab-911'], paper);
    assert.deepEqual(race.draws, [911,911]);
  });
}

for (const source of ['session', 'marker', 'fallback']) {
  test(`Transient ${source} read failure pauses one restore without invalidation`, async t => {
    const race = await navigationRace(t, source);
    await race.finish();
    closeOverlay();
    const area = source === 'fallback' ? indexedDB : source === 'session' ? chrome.storage.session : chrome.storage.local;
    const method = source === 'fallback' ? 'databases' : 'get';
    const get = area[method];
    area[method] = async key => {
      area[method] = get;
      throw Error('Read unavailable: ' + key);
    };
    await race.complete();
    assert.deepEqual(race.draws, [911]);
    assert.deepEqual(race.session['active-tab-911'], oldPaper);
    assert.deepEqual(race.local, newPaper);
    await race.complete();
    assert.deepEqual(race.draws, [911,911]);
  });
}

test('Delayed cleanup in a replacement document cannot close a newer enable', async t => {
  const race = await navigationRace(t, 'cleanup');
  assert.ok((await race.send('close')).ok);
  // The old injection reaches a fresh isolated world that missed the close.
  delete globalThis.__mattepulp_order__;
  const execute = chrome.scripting.executeScript;
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  chrome.scripting.executeScript = async request => {
    if (request.func === closeOverlay) {
      started.resolve();
      await release.promise;
    }
    return execute(request);
  };
  const pending = race.finish();
  await started.promise;
  assert.ok((await race.send('apply', newPaper)).ok);
  release.resolve();
  await pending;
  assert.deepEqual(inspectOverlay(), {active:true, textureId:'ClassicMatte', intensity:15, tone:'Original'});
  assert.deepEqual(race.session['active-tab-911'], newPaper);
});

for (const succeeds of [true, false]) {
  test(`Denial queued during a ${succeeds ? 'successful' : 'failed'} replacement write`, async t => {
    const race = await navigationRace(t, 'queued-' + succeeds);
    race.loading();
    const writing = Promise.withResolvers(), release = Promise.withResolvers();
    const set = chrome.storage.session.set;
    chrome.storage.session.set = async values => {
      writing.resolve();
      await release.promise;
      if (!succeeds) throw Error('Session write failed');
      return set(values);
    };
    const apply = race.send('apply', newPaper);
    await writing.promise;
    const denial = race.finish(Error('Access revoked'));
    release.resolve();
    const [result] = await Promise.all([apply, denial]);
    assert.equal(result.ok, succeeds);
    assert.deepEqual(race.session['active-tab-911'], succeeds ? newPaper : undefined);
    await race.complete();
    assert.deepEqual(race.draws, succeeds ? [911,911] : [911]);
  });
}

test('Restart during preview: retry and partial edits use the confirmed tab finish', async t => {
  const tabId = 920, key = 'active-tab-' + tabId;
  const custom = {preset:'custom', appearance:'dark', custom:[115,90,88,24,30,8]};
  const other = {preset:'fiber', appearance:'auto'};
  const draft = {preset:'coarse', appearance:'light'};
  const paper = {texture:'ClassicMatte', intensity:20.2, tone:'Original'};
  const session = {[key]:paper, 'active-tab-921':{...paper, finish:other}};
  const local = {...paper, future:42, paperFinishes:{RicePaper:{preset:'fine'}}};
  let layer = {...paper}, fail = false;
  installChromeProxy(t, {
    session: {
      async get(key) {
        if (fail) { fail = false; throw Error('Session unavailable'); }
        return key === null ? {...session} : {[key]:session[key]};
      },
      set: async data => Object.assign(session, data),
      remove: async key => { delete session[key]; },
    },
    storageGet: async () => ({...local}),
    storageSet: async data => Object.assign(local, data),
    executeScript: async ({func, args}) => {
      if (func === inspectOverlay) return [{result:{active:true, textureId:layer.texture, ...layer}}];
      assert.equal(func, setOverlayIntensity);
      const [texture, intensity, tone, , finish] = args;
      layer = {texture, intensity, tone, finish};
      return [{result:{status:'shown'}}];
    },
  });
  const first = await import('./background.js?preview');
  assert.ok((await first.handleMessage({type:'save-finish', tabId, texture:paper.texture, finish:custom})).ok);
  // Another tab changes the global default for the same paper.
  local.paperFinishes.ClassicMatte = other;
  const saved = structuredClone(local);
  const confirmed = {...paper, finish:custom};
  assert.deepEqual(session[key], confirmed);
  assert.ok((await first.handleMessage({type:'preview-finish', tabId, texture:paper.texture, finish:draft})).ok);
  assert.deepEqual(layer.finish, draft);

  const {handleMessage} = await import('./background.js?after-preview');
  const state = () => handleMessage({type:'get-state', tabId});
  fail = true;
  const failed = await state();
  assert.deepEqual([failed.supported, failed.active, failed.storageLoadFailed, failed.finish], [true,true,true,draft]);
  assert.deepEqual(layer, {...paper, finish:draft});
  assert.deepEqual(session[key], confirmed);
  const retry = await state();
  assert.deepEqual([retry.supported, retry.active, retry.storageLoadFailed, retry.finish], [true,true,false,custom]);
  assert.deepEqual(layer, confirmed);
  assert.deepEqual(local, saved);

  // A popup opened before recovery can still submit its stale copy.
  for (const patch of [{tone:'LightWarm'}, {intensity:16.5}]) {
    const request = {type:'apply', tabId, ...paper, ...patch, finish:draft, fields:Object.keys(patch), persist:true};
    assert.ok((await handleMessage(request)).ok);
    Object.assign(confirmed, patch);
    Object.assign(saved, patch);
    assert.deepEqual(layer, confirmed);
    assert.deepEqual(session, {[key]:confirmed, 'active-tab-921':{...paper, finish:other}});
    assert.deepEqual(local, saved);
  }
});
