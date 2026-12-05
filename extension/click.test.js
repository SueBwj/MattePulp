import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareOverlay, showOverlay, discardOverlay} from './overlay.js';
import {textureData} from './texture.js';

test('Approved click-only plan: navigation clears paper without reading an address', () => {
  const listeners = new Map();
  const forbidden = () => { throw Error('unexpected address access'); };
  const oldWindow = globalThis.window, oldDocument = globalThis.document, oldLocation = globalThis.location;
  const navigation = new Proxy({addEventListener: (name, fn) => listeners.set('nav:' + name, fn), removeEventListener: name => listeners.delete('nav:' + name)}, {get(target, key) { if (!(key in target)) return forbidden(); return target[key]; }});
  globalThis.window = new Proxy({navigation, addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name)}, {get(target, key) { if (!(key in target)) return forbidden(); return target[key]; }});
  Object.defineProperty(globalThis, 'location', {configurable: true, get: forbidden});
  let attached = false;
  globalThis.document = new Proxy({createElement: () => ({setAttribute() {}, style: {}, get isConnected() { return attached; }, remove() { attached = false; }}), documentElement: {append() { attached = true; }}}, {
    get(target, key) { if (!(key in target)) return forbidden(); return target[key]; }
  });
  try {
    assert.equal(prepareOverlay(1), 'prepared');
    assert.equal(showOverlay(1, true, textureData), true);
    assert.equal(attached, true);
    assert.equal(listeners.has('nav:navigate'), false);
    const event = type => new Proxy({navigationType:type}, {get(target, key) { if (key !== 'navigationType') return forbidden(); return target[key]; }});
    listeners.get('nav:currententrychange')(event(null));
    assert.equal(attached, true);
    listeners.get('nav:currententrychange')(event('push'));
    assert.equal(attached, false);
    assert.equal(showOverlay(1, true, textureData), false);
    assert.equal(prepareOverlay(1), 'prepared');
    assert.equal(prepareOverlay(2), 'closed');
    assert.equal(prepareOverlay(3), 'prepared');
    assert.equal(showOverlay(1, true, textureData), false);
    assert.equal(showOverlay(3, false, ''), false);
    assert.equal(prepareOverlay(1), 'prepared');
    assert.equal(showOverlay(1, true, textureData), true);
    attached = false;
    assert.equal(prepareOverlay(4), 'prepared');
    discardOverlay(1);
    assert.equal(showOverlay(4, true, textureData), true);
    assert.equal(prepareOverlay(4), 'closed');
    assert.equal(attached, false);
  } finally {
    delete globalThis.__mattepulp_overlay_controller__;
    globalThis.window = oldWindow; globalThis.document = oldDocument;
    Object.defineProperty(globalThis, 'location', {configurable: true, writable: true, value: oldLocation});
  }
});

test('Approved click-only plan: toolbar entry uses only the tab id and targets one document', {timeout: 1000}, async () => {
  let click;
  const calls = [];
  let finish;
  const completed = new Promise(resolve => { finish = resolve; });
  const original = globalThis.chrome;
  globalThis.chrome = new Proxy({
    action: {onClicked: {addListener(fn) { click = fn; }}, setBadgeText: async value => calls.push(['badge', value]), setTitle: async value => { calls.push(['title', value]); finish(); }},
    scripting: {executeScript: async request => {
      calls.push(['script', request]);
      if (calls.filter(([kind]) => kind === 'script').length === 1) return [{documentId: 'document-1', result: 'prepared'}];
      if (calls.filter(([kind]) => kind === 'script').length === 2) return [{result: true}];
      return [{result: true}];
    }}
  }, {get(target, key) { if (!(key in target)) throw Error(`unexpected Chrome API ${String(key)}`); return target[key]; }});
  try {
    await import('./background.js');
    assert.deepEqual(calls, [], 'Installation alone must not inject or update a page');
    const tab = new Proxy({id: 42}, {get(target, key) { if (key !== 'id') throw Error(`unexpected tab property ${String(key)}`); return target[key]; }});
    click(tab);
    await completed;
    const scripts = calls.filter(([kind]) => kind === 'script').map(([, value]) => value);
    assert.equal(scripts.length, 3);
    assert.deepEqual(scripts[0].target, {tabId: 42, frameIds: [0]});
    assert.deepEqual(scripts[1].target, {tabId: 42, documentIds: ['document-1']});
    assert.deepEqual(scripts[2].target, {tabId: 42, documentIds: ['document-1']});
    assert.equal(calls.find(([kind]) => kind === 'badge')[1].text, '');
    const savedImage = globalThis.Image;
    const savedLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
    try {
      Object.defineProperty(globalThis, 'location', {configurable: true, get() { throw Error('unexpected address access'); }});
      let supplied;
      globalThis.Image = class { set src(value) { supplied = value; this.onload(); } };
      assert.equal(await scripts[1].func(...scripts[1].args), true);
      assert.equal(supplied, textureData);
      globalThis.Image = class { set src(value) { supplied = value; this.onerror(); } };
      assert.equal(await scripts[1].func(...scripts[1].args), false);
      assert.equal(supplied, textureData);
    } finally {
      globalThis.Image = savedImage;
      if (savedLocation) Object.defineProperty(globalThis, 'location', savedLocation);
      else delete globalThis.location;
    }
  } finally { globalThis.chrome = original; }
});

for (const failedStage of ['probe', 'draw']) test(`Approved click-only plan: failed ${failedStage} clears its document preparation before retry`, {timeout: 1000}, async () => {
  const saved = {chrome:globalThis.chrome, window:globalThis.window, document:globalThis.document};
  const calls = [], titles = [];
  let finish, attached = false;
  let completed = new Promise(resolve => { finish = resolve; });
  let fail = true;
  globalThis.window = {navigation:{addEventListener() {}, removeEventListener() {}}, addEventListener() {}, removeEventListener() {}};
  globalThis.document = {createElement: () => ({setAttribute() {}, style:{}, get isConnected() { return attached; }, remove() { attached = false; }}), documentElement:{append() { attached = true; }}};
  globalThis.chrome = {
    action: {onClicked: {addListener(fn) { globalThis.__testClick = fn; }}, setBadgeText: async () => {}, setTitle: async value => { titles.push(value.title); finish(); }},
    scripting: {executeScript: async request => {
      calls.push(request);
      if (fail && (failedStage === 'probe' ? request.world === 'MAIN' : request.func.name === 'showOverlay')) { fail = false; throw Error('blocked'); }
      if (request.world === 'MAIN') return [{result:true}];
      return [{documentId:'document-1', result:request.func(...(request.args || []))}];
    }}
  };
  try {
    await import(`./background.js?failure-test-${failedStage}`);
    globalThis.__testClick({id:42}); await completed;
    assert.equal(titles[0], '无法在此网页显示纸层。');
    const cleanup = calls.find(request => request.func.name === 'discardOverlay');
    assert.deepEqual(cleanup.target, {tabId:42, documentIds:['document-1']});
    assert.deepEqual(cleanup.args, calls[0].args);
    assert.equal(globalThis.__mattepulp_overlay_controller__, undefined);
    completed = new Promise(resolve => { finish = resolve; });
    globalThis.__testClick({id:42}); await completed;
    assert.match(titles[1], /已显示/);
    assert.equal(attached, true);
    const probeCount = calls.filter(request => request.world === 'MAIN').length;
    completed = new Promise(resolve => { finish = resolve; });
    globalThis.__testClick({id:42}); await completed;
    assert.match(titles[2], /已关闭/);
    assert.equal(attached, false);
    assert.equal(calls.filter(request => request.world === 'MAIN').length, probeCount);
  } finally {
    delete globalThis.__testClick; delete globalThis.__mattepulp_overlay_controller__;
    globalThis.chrome = saved.chrome; globalThis.window = saved.window; globalThis.document = saved.document;
  }
});
