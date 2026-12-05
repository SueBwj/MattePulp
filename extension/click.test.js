import test from 'node:test';
import assert from 'node:assert/strict';
import {toggleOverlay} from './overlay.js';
import {textureData} from './texture.js';

test('Approved single isolated action: toggling, committed navigation and cancellation never read addresses', async () => {
  const saved = {window:globalThis.window, document:globalThis.document, raf:globalThis.requestAnimationFrame, cancel:globalThis.cancelAnimationFrame, location:Object.getOwnPropertyDescriptor(globalThis,'location')};
  const listeners = new Map();
  const forbidden = () => { throw Error('unexpected address access'); };
  const navigation = new Proxy({addEventListener:(name,fn)=>listeners.set('nav:'+name,fn),removeEventListener:name=>listeners.delete('nav:'+name)}, {get(target,key) { if (!(key in target)) return forbidden(); return target[key]; }});
  globalThis.window = new Proxy({navigation,addEventListener:(name,fn)=>listeners.set(name,fn),removeEventListener:name=>listeners.delete(name)}, {get(target,key) { if (!(key in target)) return forbidden(); return target[key]; }});
  Object.defineProperty(globalThis,'location',{configurable:true,get:forbidden});
  let nodes = new Set(), defer = false, frameId = 0, probes = 0;
  const frames = new Map();
  globalThis.requestAnimationFrame = fn => { const id = ++frameId; frames.set(id, fn); if (!defer) queueMicrotask(() => { if (frames.delete(id)) fn(); }); return id; };
  globalThis.cancelAnimationFrame = id => frames.delete(id);
  const make = tag => ({tag,style:{},setAttribute() {},get isConnected() { return nodes.has(this); },remove() { nodes.delete(this); },attachShadow() { probes++; return {append() {}}; },get offsetWidth() { return 512; },get offsetHeight() { return 512; }});
  globalThis.document = new Proxy({createElement:make,documentElement:{append(node) { nodes.add(node); }}}, {get(target,key) { if (!(key in target)) return forbidden(); return target[key]; }});
  const event = type => new Proxy({navigationType:type},{get(target,key) { if (key !== 'navigationType') return forbidden(); return target[key]; }});
  try {
    assert.equal(await toggleOverlay(textureData),'shown');
    assert.equal(nodes.size,1);
    listeners.get('nav:currententrychange')(event(null)); assert.equal(nodes.size,1);
    listeners.get('nav:currententrychange')(event('push')); assert.equal(nodes.size,0);
    assert.equal(await toggleOverlay(textureData),'shown');
    const beforeClose = probes;
    assert.equal(await toggleOverlay(textureData),'closed'); assert.equal(probes,beforeClose); assert.equal(nodes.size,0);
    assert.equal(await toggleOverlay(textureData),'shown');
    nodes.clear(); assert.equal(await toggleOverlay(textureData),'shown'); assert.equal(nodes.size,1);
    assert.equal(await toggleOverlay(textureData),'closed');
    defer = true;
    const opening = toggleOverlay(textureData);
    listeners.get('pagehide')();
    assert.equal(await opening,'cancelled'); assert.equal(nodes.size,0);
    const firstClick = toggleOverlay(textureData);
    const beforeSecondClick = probes;
    assert.equal(await toggleOverlay(textureData),'closed');
    assert.equal(await firstClick,'cancelled');
    assert.equal(nodes.size,0); assert.equal(probes,beforeSecondClick); assert.equal(frames.size,0);
  } finally {
    delete globalThis.__mattepulp_overlay_controller__;
    globalThis.window=saved.window; globalThis.document=saved.document; globalThis.requestAnimationFrame=saved.raf; globalThis.cancelAnimationFrame=saved.cancel;
    if (saved.location) Object.defineProperty(globalThis,'location',saved.location); else delete globalThis.location;
  }
});

test('Approved single isolated action: toolbar uses only tab id and one top-frame injection', {timeout:1000}, async () => {
  const saved=globalThis.chrome, calls=[];
  let click, finish;
  const completed=new Promise(resolve=>{finish=resolve;});
  globalThis.chrome=new Proxy({action:{onClicked:{addListener(fn){click=fn;}},setBadgeText:async value=>calls.push(['badge',value]),setTitle:async value=>{calls.push(['title',value]);finish();}},scripting:{executeScript:async request=>{calls.push(['script',request]);return [{result:'shown'}];}}},{get(target,key){if(!(key in target))throw Error(`unexpected Chrome API ${String(key)}`);return target[key];}});
  try {
    await import('./background.js'); assert.deepEqual(calls,[]);
    click(new Proxy({id:42},{get(target,key){if(key!=='id')throw Error(`unexpected tab property ${String(key)}`);return target[key];}}));
    await completed;
    const scripts=calls.filter(([kind])=>kind==='script').map(([,value])=>value);
    assert.equal(scripts.length,1); assert.deepEqual(scripts[0].target,{tabId:42,frameIds:[0]});
    assert.equal(scripts[0].world,'ISOLATED'); assert.equal(scripts[0].func,toggleOverlay); assert.deepEqual(scripts[0].args,[textureData]);
    assert.equal(calls.find(([kind])=>kind==='badge')[1].text,'');
  } finally { globalThis.chrome=saved; }
});

for (const failedStage of ['probe', 'draw']) test(`Approved click-only plan: failed ${failedStage} clears its document preparation before retry`, async () => {
  const saved = {window:globalThis.window, document:globalThis.document, raf:globalThis.requestAnimationFrame, cancel:globalThis.cancelAnimationFrame};
  const nodes = new Set();
  let failing = true, probes = 0;
  globalThis.window = {navigation:{addEventListener() {},removeEventListener() {}},addEventListener() {},removeEventListener() {}};
  globalThis.requestAnimationFrame = fn => { queueMicrotask(fn); return 1; };
  globalThis.cancelAnimationFrame = () => {};
  globalThis.document = {
    createElement: tag => ({style:{},setAttribute() { this.layer = true; },get isConnected() { return nodes.has(this); },remove() { nodes.delete(this); },attachShadow() { probes++; return {append() {}}; },get offsetWidth() { return failing && failedStage === 'probe' ? 32 : 512; },get offsetHeight() { return failing && failedStage === 'probe' ? 32 : 512; }}),
    documentElement: {append(node) { if (failing && failedStage === 'draw' && node.layer) throw Error('draw blocked'); nodes.add(node); }}
  };
  try {
    if (failedStage === 'probe') assert.equal(await toggleOverlay(textureData), 'failed');
    else await assert.rejects(toggleOverlay(textureData), /draw blocked/);
    assert.equal(nodes.size, 0);
    assert.equal(globalThis.__mattepulp_overlay_controller__, undefined);
    failing = false;
    assert.equal(await toggleOverlay(textureData), 'shown');
    assert.equal(nodes.size, 1);
    const probesBeforeClose = probes;
    assert.equal(await toggleOverlay(textureData), 'closed');
    assert.equal(nodes.size, 0);
    assert.equal(probes, probesBeforeClose);
  } finally {
    delete globalThis.__mattepulp_overlay_controller__;
    globalThis.window=saved.window; globalThis.document=saved.document; globalThis.requestAnimationFrame=saved.raf; globalThis.cancelAnimationFrame=saved.cancel;
  }
});

for (const outcome of ['delayed texture', 'deadline']) test(`Approved real CSP reporting: ${outcome} keeps the same document action pending until resolved`, async () => {
  const saved = {window:globalThis.window, document:globalThis.document, raf:globalThis.requestAnimationFrame, cancel:globalThis.cancelAnimationFrame, timeout:globalThis.setTimeout, clear:globalThis.clearTimeout};
  const nodes = new Set(), frames = new Map();
  let id = 0, timer, ready = false, completed = false;
  globalThis.window = {navigation:{addEventListener() {},removeEventListener() {}},addEventListener() {},removeEventListener() {}};
  globalThis.requestAnimationFrame = fn => { frames.set(++id,fn); return id; };
  globalThis.cancelAnimationFrame = frame => frames.delete(frame);
  globalThis.setTimeout = fn => { timer=fn; return 1; };
  globalThis.clearTimeout = () => { timer=undefined; };
  globalThis.document = {createElement:() => ({style:{},setAttribute() {},get isConnected() { return nodes.has(this); },remove() { nodes.delete(this); },attachShadow() { return {append() {}}; },get offsetWidth() { return ready ? 512 : 0; },get offsetHeight() { return ready ? 512 : 0; }}),documentElement:{append(node) { nodes.add(node); }}};
  const frame = () => { const [frameId, fn] = frames.entries().next().value; frames.delete(frameId); fn(); };
  try {
    const pending = toggleOverlay(textureData).then(result => { completed=true; return result; });
    frame(); frame();
    await Promise.resolve();
    assert.equal(completed,false, 'An unloaded image must not be reported as blocked');
    assert.equal(nodes.size,1);
    if (outcome === 'delayed texture') {
      ready=true; frame();
      assert.equal(await pending,'shown');
      assert.equal(nodes.size,1);
      assert.equal(await toggleOverlay(textureData),'closed');
    } else {
      timer();
      assert.equal(await pending,'failed');
    }
    assert.equal(nodes.size,0);
    assert.equal(frames.size,0);
    assert.equal(timer,undefined);
  } finally {
    delete globalThis.__mattepulp_overlay_controller__;
    globalThis.window=saved.window; globalThis.document=saved.document; globalThis.requestAnimationFrame=saved.raf; globalThis.cancelAnimationFrame=saved.cancel; globalThis.setTimeout=saved.timeout; globalThis.clearTimeout=saved.clear;
  }
});
