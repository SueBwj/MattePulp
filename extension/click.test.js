import test from 'node:test';
import assert from 'node:assert/strict';
import {toggleOverlay} from './overlay.js';
import {texturePng} from './texture.js';
import {texturePng as weave} from './texture-WhisperWeave.js';
import {texturePng as parchment} from './texture-Parchment.js';
import {texturePng as vellum} from './texture-VellumMist.js';
const textures = [texturePng, weave, parchment, vellum];

function documentHarness(t) {
  const listeners = new Map();
  const nodes = new Set();
  const operations = [];
  const resizeCallbacks = [];
  const decode = () => ({close() { operations.push('release tile'); }});
  const restricted = (kind, value) => new Proxy(value, {get(target, key) {
    if (!Object.hasOwn(target, key)) throw Error(`unexpected ${kind} property ${String(key)}`);
    return target[key];
  }});
  const events = prefix => ({
    addEventListener: (name, fn) => listeners.set(prefix + name, fn),
    removeEventListener: name => listeners.delete(prefix + name)
  });
  const documentElement = {append(node) { nodes.add(node); }};
  const globals = {
    window: restricted('window', {navigation:restricted('navigation', events('nav:')), ...events('')}),
    document: restricted('document', {
      documentElement,
      createElement(tag) {
        assert.equal(tag, 'canvas');
        return {
          clientWidth:1000, clientHeight:700, style:{}, setAttribute() {},
          get isConnected() { return nodes.has(this); }, remove() { nodes.delete(this); },
          getContext() { return {createPattern() { return {}; }, fillRect() { operations.push('paint'); }}; }
        };
      }
    }),
    createImageBitmap: async () => decode(),
    ResizeObserver: class {
      constructor(callback) { resizeCallbacks.push(callback); }
      observe() { operations.push('observe'); }
      disconnect() { operations.push('disconnect'); }
    },
    location: undefined
  };
  const saved = Object.fromEntries(Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, {configurable:true, writable:true, value});
  }
  Object.defineProperty(globalThis, 'location', {get() { throw Error('unexpected location read'); }});
  t.after(() => {
    globalThis.__mattepulp_overlay_controller__?.();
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
  return {listeners, nodes, operations, documentElement, delayDecode, restricted, resizeCallbacks};
}

test('Approved click-only action: toggling and committed navigation never read addresses', async t => {
  const {listeners, nodes, operations, restricted} = documentHarness(t);
  const toggle = () => toggleOverlay([texturePng]);
  assert.equal(await toggle(), 'shown');
  assert.equal(nodes.size, 1);
  listeners.get('nav:currententrychange')(restricted('event', {navigationType:null}));
  assert.equal(nodes.size, 1);
  listeners.get('nav:currententrychange')(restricted('event', {navigationType:'push'}));
  assert.equal(nodes.size, 0);
  assert.equal(await toggle(), 'shown');
  operations.length = 0;
  assert.equal(await toggle(), 'closed');
  assert.deepEqual(operations, ['disconnect']);
  assert.equal(nodes.size, 0);
  assert.equal(await toggle(), 'shown');
  nodes.clear();
  assert.equal(await toggle(), 'shown');
  assert.equal(nodes.size, 1);
});

test('Approved click-only action: toolbar uses only tab ID and one top-frame injection', {timeout:1000}, async t => {
  const saved = globalThis.chrome;
  t.after(() => { if (saved === undefined) delete globalThis.chrome; else globalThis.chrome = saved; });
  const calls = [];
  let click;
  const {promise:completed, resolve:finish} = Promise.withResolvers();
  globalThis.chrome = new Proxy({
    action: {
      onClicked:{addListener(fn) { click = fn; }},
      setBadgeText:async value => calls.push(['badge', value]),
      setTitle:async value => { calls.push(['title', value]); finish(); }
    },
    scripting:{executeScript:async request => { calls.push(['script', request]); return [{result:'shown'}]; }}
  }, {get(target, key) {
    if (!Object.hasOwn(target, key)) throw Error(`unexpected Chrome API ${String(key)}`);
    return target[key];
  }});
  await import('./background.js');
  assert.deepEqual(calls, []);
  click(new Proxy({id:42}, {get(target, key) {
    if (key !== 'id') throw Error(`unexpected tab property ${String(key)}`);
    return target[key];
  }}));
  await completed;
  assert.deepEqual(calls.filter(([kind]) => kind === 'script'), [['script', {
    target:{tabId:42, frameIds:[0]}, world:'ISOLATED', func:toggleOverlay, args:[textures]
  }]]);
  assert.deepEqual(calls.find(([kind]) => kind === 'badge'), ['badge', {tabId:42, text:''}]);
});

for (const failedStage of ['decode', 'draw']) test(`Approved click-only action: ${failedStage} failure leaves the document ready for a new click`, async t => {
  const {nodes, listeners, documentElement, operations} = documentHarness(t);
  const toggle = () => toggleOverlay([texturePng]);
  const failed = failedStage === 'decode'
    ? t.mock.method(globalThis, 'createImageBitmap', blob => {
      assert.equal(blob.type, 'image/png');
      assert(blob.size > 0);
      return Promise.reject(new DOMException('The source image could not be decoded.', 'InvalidStateError'));
    })
    : t.mock.method(documentElement, 'append', node => {
      nodes.add(node);
      throw Error('draw blocked');
    });
  await assert.rejects(toggle(), failedStage === 'decode' ? {name:'InvalidStateError'} : /draw blocked/);
  assert.equal(nodes.size, 0);
  assert.equal(listeners.size, 0);
  assert.equal(globalThis.__mattepulp_overlay_controller__, undefined);
  assert(!operations.includes('paint'));
  failed.mock.restore();
  assert.equal(await toggle(), 'shown');
  assert.equal(nodes.size, 1);
});

test('Approved Canvas action: a pending decode cannot claim the layer was shown', async t => {
  const {nodes, operations, delayDecode} = documentHarness(t);
  const finish = delayDecode();
  const pending = toggleOverlay([texturePng]);
  assert.equal(nodes.size, 0);
  finish();
  assert.equal(await pending, 'shown');
  assert.equal(nodes.size, 1);
  assert.deepEqual(operations, ['paint', 'observe', 'release tile']);
});

test('Approved click-only action: navigation or a second click cancels a pending decode', async t => {
  const {nodes, listeners, operations, delayDecode} = documentHarness(t);
  const finishNavigationDecode = delayDecode();
  const navigationDecode = toggleOverlay([texturePng]);
  listeners.get('pagehide')();
  finishNavigationDecode();
  assert.equal(await navigationDecode, 'cancelled');
  const finishFirstClick = delayDecode();
  const firstClick = toggleOverlay([texturePng]);
  assert.equal(await toggleOverlay([texturePng]), 'closed');
  finishFirstClick();
  assert.equal(await firstClick, 'cancelled');
  assert.equal(nodes.size, 0);
  assert.equal(listeners.size, 0);
  assert.deepEqual(operations, ['release tile', 'release tile']);
});

test('Approved texture cycle: four textures replace the layer and a failure preserves it', async t => {
  const {nodes} = documentHarness(t);
  assert.equal(await toggleOverlay(textures), 'shown');
  const [classic] = nodes;
  const failure = t.mock.method(globalThis, 'createImageBitmap', () => Promise.reject(Error('decode failed')));
  await assert.rejects(toggleOverlay(textures), /decode failed/);
  assert.deepEqual([...nodes], [classic]);
  failure.mock.restore();
  for (let i = 1; i < 4; i++) {
    assert.equal(await toggleOverlay(textures), 'shown');
    assert.equal(nodes.size, 1);
    assert.notEqual([...nodes][0], classic);
  }
  assert.equal(await toggleOverlay(textures), 'closed');
  assert.equal(nodes.size, 0);
});

test('Approved rapid clicks: only the last decode draws and the fifth click closes', async t => {
  const {nodes, operations} = documentHarness(t);
  const decodes = [];
  t.mock.method(globalThis, 'createImageBitmap', () => {
    const pending = Promise.withResolvers();
    decodes.push(pending);
    return pending.promise;
  });
  const clicks = textures.map(() => toggleOverlay(textures));
  for (const pending of decodes) pending.resolve({close() { operations.push('release tile'); }});
  assert.deepEqual(await Promise.all(clicks), ['cancelled', 'cancelled', 'cancelled', 'shown']);
  assert.equal(nodes.size, 1);
  assert.equal(operations.filter(item => item === 'paint').length, 1);
  assert.equal(await toggleOverlay(textures), 'closed');
  assert.equal(nodes.size, 0);
});


test('Approved replacement: a queued old resize cannot remove the current paper', async t => {
  const {nodes, resizeCallbacks} = documentHarness(t);
  assert.equal(await toggleOverlay(textures), 'shown');
  assert.equal(await toggleOverlay(textures), 'shown');
  const [current] = nodes;
  resizeCallbacks[0]();
  assert.deepEqual([...nodes], [current]);
});
