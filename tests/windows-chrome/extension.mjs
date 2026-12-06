import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, rm, readFile, writeFile, mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

console.log('Approved plan: click-only paper without URL rules');
const chrome = process.argv[2];
const evidence = resolve(process.argv[3]);
if (!chrome || !process.argv[3]) throw new Error('Usage: node extension.mjs CHROME EVIDENCE');
const profile = await mkdtemp(join(tmpdir(), 'mattepulp-extension-'));
await mkdir(evidence, {recursive:true});
let child, browser, browserHttp, debugSession;
async function within(promise, label, ms = 15000) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms); })]);
  } finally { clearTimeout(timer); }
}

async function startChrome(restore = false) {
  const display = process.env.MATTEPULP_HEADLESS ? '--headless=new' : '--start-maximized';
  child = spawn(chrome, [`--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-sync', '--enable-unsafe-extension-debugging', '--remote-debugging-port=0', display, ...(restore ? ['--restore-last-session'] : ['about:blank'])], {stdio:['ignore','ignore','pipe']});
  let output = '';
  const ws = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Chrome did not expose a debugging endpoint')), 20000);
    const fail = error => { clearTimeout(timer); reject(error); };
    child.once('error', fail);
    child.once('exit', code => fail(new Error(`Chrome exited before startup: ${code}`)));
    child.stderr.on('data', data => {
      output += data.toString();
      const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
  });
  if (process.env.MATTEPULP_PIDFILE) await writeFile(process.env.MATTEPULP_PIDFILE, String(child.pid));
  browserHttp = ws.replace('ws://', 'http://').replace(/\/devtools\/browser\/.*/, '');
  browser = await connect(ws);
}

async function stopChrome() {
  try {
    if (browser) {
      try { await browser.call('Browser.close'); }
      catch (error) { if (error.message !== 'DevTools connection closed') throw error; }
    } else if (child?.pid && child.exitCode === null && child.signalCode === null) child.kill();
  } finally {
    browser?.close();
    browser = undefined;
    if (child?.pid && child.exitCode === null && child.signalCode === null) await once(child, 'exit');
    child = undefined;
  }
}

async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let next = 0;
  const pending = new Map();
  const events = new Map();
  const contexts = [];
  socket.onclose = () => {
    for (const [, reject] of pending.values()) reject(new Error('DevTools connection closed'));
    pending.clear();
  };
  socket.onmessage = ({data}) => {
    const message = JSON.parse(data);
    if (message.method === 'Runtime.executionContextCreated') contexts.push(message.params.context);
    if (message.method === 'Runtime.executionContextsCleared') contexts.length = 0;
    if (message.method && events.has(message.method)) { events.get(message.method)(message.params); events.delete(message.method); }
    if (!message.id || !pending.has(message.id)) return;
    const [resolve, reject] = pending.get(message.id); pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message)); else resolve(message.result);
  };
  return {
    contexts,
    event: name => new Promise(resolve => events.set(name, resolve)),
    call: (method, params = {}, sessionId) => new Promise((resolve, reject) => { const id = ++next; pending.set(id, [resolve, reject]); socket.send(JSON.stringify({id, method, params, ...(sessionId ? {sessionId} : {})})); }),
    close: () => socket.close()
  };
}
function readValue(result) {
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
}
async function pageFor(browser, url) {
  const target = await browser.call('Target.createTarget', {url:'about:blank'});
  const {targetInfos} = await browser.call('Target.getTargets');
  assert(targetInfos.some(info => info.targetId === target.targetId));
  const version = await fetch(browserHttp + '/json/list').then(r => r.json());
  const page = await connect(version.find(info => info.id === target.targetId).webSocketDebuggerUrl);
  await page.call('Page.enable');
  const loaded = page.event('Page.loadEventFired');
  await page.call('Page.navigate', {url}); await within(loaded, 'Page load');
  return {page, id:target.targetId};
}
const overlayNode = `Array.from(document.documentElement.children).find(e => e.getAttribute('aria-hidden') === 'true' && e.style.position === 'fixed' && e.style.pointerEvents === 'none')`;
const overlay = `Boolean(${overlayNode})`;
async function state(page, value) {
  const result = await page.call('Runtime.evaluate', {expression:`new Promise((resolve,reject)=>{const check=()=>${overlay};if(check()===${value})return resolve(check());const observer=new MutationObserver(()=>{if(check()===${value}){observer.disconnect();clearTimeout(timer);resolve(check())}});observer.observe(document.documentElement,{childList:true});const timer=setTimeout(()=>{observer.disconnect();reject(new Error('Paper layer did not reach expected state'))},10000)})`, awaitPromise:true, returnByValue:true});
  return readValue(result);
}
const evalIn = async (page, expression) => readValue(await page.call('Runtime.evaluate', {expression, awaitPromise:true, returnByValue:true}));
const snap = async (page, name) => writeFile(join(evidence, name), Buffer.from((await page.call('Page.captureScreenshot', {format:'png'})).data, 'base64'));
const paperAction = async id => {
  const {targetInfos} = await browser.call('Target.getTargets', {filter:[{type:'tab',exclude:false}]});
  const tab = targetInfos.find(info => info.embedderData?.tabActive);
  assert(tab, 'The reading tab must be active');
  await browser.call('Extensions.triggerAction', {id, targetId:tab.targetId});
};
async function advancePaper(page, id) {
  const changed = evalIn(page, `new Promise((resolve,reject)=>{const previous=${overlayNode};const observer=new MutationObserver(()=>{const current=${overlayNode};if(current!==previous){observer.disconnect();clearTimeout(timer);resolve(Boolean(current))}});observer.observe(document.documentElement,{childList:true});const timer=setTimeout(()=>{observer.disconnect();reject(Error('Paper did not advance'))},10000)})`);
  await paperAction(id);
  return changed;
}
async function closePaper(page, id) {
  for (let i = 0; i < 4; i++) await advancePaper(page, id);
}
async function workerFor(id) {
  const {page} = await pageFor(browser, `chrome-extension://${id}/manifest.json`);
  return page;
}
async function status(worker, pattern) {
  return within(evalIn(worker, `new Promise((resolve,reject)=>{const end=Date.now()+10000;const check=async()=>{try{const [tab]=await chrome.tabs.query({active:true,currentWindow:true});const title=await chrome.action.getTitle({tabId:tab.id});if(${pattern}.test(title))return resolve({title,badge:await chrome.action.getBadgeText({tabId:tab.id})});if(Date.now()>end)return reject(Error(title));setTimeout(check,20)}catch(error){reject(error)}};check()})`), 'Action status');
}

// The strict-image-policy regression uses identical reading content with and without the policy.
async function cspFixture(strict, extensionId, worker) {
  const name = strict ? 'strict' : 'normal';
  const {targetId} = await browser.call('Target.createTarget', {url:'about:blank'});
  const targets = await fetch(browserHttp + '/json/list').then(r => r.json());
  const page = await connect(targets.find(info => info.id === targetId).webSocketDebuggerUrl);
  try {
    await page.call('Page.enable');
    await page.call('Emulation.setDeviceMetricsOverride', {width:1000,height:700,deviceScaleFactor:1,mobile:false});
    await page.call('Fetch.enable', {patterns:[{urlPattern:'https://paper.test/*'}]});
    const request = page.event('Fetch.requestPaused'), loaded = page.event('Page.loadEventFired');
    const navigating = page.call('Page.navigate', {url:`https://paper.test/read/${name}`});
    const {requestId} = await within(request, 'CSP request');
    const responseHeaders = [{name:'Content-Type',value:'text/html; charset=utf-8'}];
    if (strict) responseHeaders.push({name:'Content-Security-Policy',value:"default-src 'self'; img-src 'self'; style-src 'self'; script-src 'self'; object-src 'none'"});
    const body = '<!doctype html><html lang="en"><meta charset="utf-8"><title>Terms and definitions</title><main><h1>HTTP Semantics</h1><p>HTTP is a family of stateless, application-level, request/response protocols that share a generic interface, extensible semantics, and self-descriptive messages.</p></main></html>';
    await page.call('Fetch.fulfillRequest', {requestId,responseCode:200,responseHeaders,body:Buffer.from(body).toString('base64')});
    await navigating; await within(loaded, 'CSP fixture load');
    await browser.call('Target.activateTarget', {targetId});
    await evalIn(page, `window.imageViolations = []; document.addEventListener('securitypolicyviolation', event => {
      if (event.effectiveDirective === 'img-src') imageViolations.push({blocked:event.blockedURI, disposition:event.disposition});
    })`);
    const screenshot = async state => {
      const {data} = await page.call('Page.captureScreenshot', {format:'png',clip:{x:30,y:180,width:128,height:128,scale:1}});
      const bytes = Buffer.from(data,'base64');
      await writeFile(join(evidence, `${name}-${state}.png`), bytes);
      return createHash('sha256').update(bytes).digest('hex');
    };
    const before = await screenshot('before');
    await paperAction(extensionId);
    const result = await status(worker, '/已显示|无法/');
    const after = await screenshot('after');
    const hasLayer = await evalIn(page, overlay);
    const imageViolations = await evalIn(page, 'imageViolations');
    console.log('Paper on reading page:', JSON.stringify({name,before,after,...result,hasLayer,imageViolations}));
    assert.equal(hasLayer, true, `${name}: clicking should display a paper layer`);
    assert.notEqual(after, before, `${name}: the paper layer must change rendered pixels`);
    assert.equal(result.badge, '');
    assert.deepEqual(imageViolations, [], 'Drawing the bundled tile must not load a blocked image');
    if (strict) {
      const icon = (await readFile(resolve('extension/icon-128.png'))).toString('base64');
      const blocked = await within(evalIn(page, `Promise.all([
        new Promise(resolve => document.addEventListener('securitypolicyviolation', event => {
          if (event.effectiveDirective === 'img-src') resolve({blocked:event.blockedURI, disposition:event.disposition});
        })),
        new Promise(resolve => { const image = new Image(); image.onerror = () => resolve('error');
          image.onload = () => resolve('load'); image.src = 'data:image/png;base64,${icon}'; })
      ])`), 'Page image policy enforcement');
      assert.deepEqual(blocked, [{blocked:'data', disposition:'enforce'}, 'error']);
      console.log('Page image policy still enforced:', JSON.stringify(blocked));
    }
    await closePaper(page, extensionId);
    await status(worker, '/已关闭/');
    const closed = await screenshot('closed');
    assert.equal(closed, before, `${name}: closing must restore the reading pixels`);
    console.log('Paper closed:', JSON.stringify({name,closed}));
    return after;
  } finally {
    page.close(); await browser.call('Target.closeTarget', {targetId});
  }
}

try {
  await startChrome();
  const extension = await browser.call('Extensions.loadUnpacked', {path:resolve('extension')});
  let worker = await workerFor(extension.id);
  const permissions = await evalIn(worker, 'chrome.permissions.getAll()');
  assert.deepEqual(permissions.permissions.sort(), ['activeTab', 'scripting']);
  assert.deepEqual(permissions.origins, []);
  const normal = await cspFixture(false, extension.id, worker);
  assert.equal(await cspFixture(true, extension.id, worker), normal, 'The image policy must not change the rendered paper');
  const reader = await pageFor(browser, 'https://www.rfc-editor.org/rfc/rfc9110.html');
  await reader.page.call('Emulation.setDeviceMetricsOverride', {width:1000,height:700,deviceScaleFactor:1,mobile:false});
  assert.match(await evalIn(reader.page, 'document.title'), /RFC 9110/, 'The reading page must load before testing the extension');
  assert.equal(await evalIn(reader.page, overlay), false);
  await snap(reader.page, 'before.png');
  await browser.call('Target.activateTarget', {targetId:reader.id});
  const shown = state(reader.page, true);
  await paperAction(extension.id);
  assert.equal(await shown, true);
  await snap(reader.page, 'after.png');
  await evalIn(reader.page, `(()=>{const box=document.createElement('div');box.id='mattepulp-input-fixture';box.style.cssText='position:fixed;left:40px;top:40px;z-index:1000;background:white;color:black;padding:10px';box.innerHTML='<span id="mattepulp-select">Paper texture reading sample</span> <a id="mattepulp-link" href="#mattepulp-link-target">Reading link</a>';document.body.append(box)})()`);
  const textRect = await evalIn(reader.page, `(()=>{const r=document.querySelector('#mattepulp-select').getBoundingClientRect();return {left:r.left,right:r.right,y:r.top+r.height/2}})()`);
  await reader.page.call('Input.dispatchMouseEvent', {type:'mousePressed',x:textRect.left+2,y:textRect.y,button:'left',clickCount:1});
  await reader.page.call('Input.dispatchMouseEvent', {type:'mouseMoved',x:textRect.right-2,y:textRect.y,button:'left',buttons:1});
  await reader.page.call('Input.dispatchMouseEvent', {type:'mouseReleased',x:textRect.right-2,y:textRect.y,button:'left',clickCount:1});
  assert.match(await evalIn(reader.page, 'getSelection().toString()'), /texture reading/);
  const scrolled = evalIn(reader.page, `new Promise(resolve=>addEventListener('scroll',()=>resolve(scrollY),{once:true}))`);
  await reader.page.call('Input.dispatchMouseEvent', {type:'mouseWheel',x:500,y:500,deltaX:0,deltaY:400});
  assert(await within(scrolled, 'Mouse wheel scroll') > 0, 'Mouse wheel must scroll the reading page');
  await evalIn(reader.page, 'window.scrollTo(0,0)');
  const zoom = await evalIn(worker, `(async()=>{const [tab]=await chrome.tabs.query({active:true,currentWindow:true});await chrome.tabs.setZoom(tab.id,1.25);return chrome.tabs.getZoom(tab.id)})()`);
  assert.equal(zoom, 1.25);
  await reader.page.call('Emulation.setDeviceMetricsOverride', {width:1150,height:750,deviceScaleFactor:2,mobile:false});
  const highDensity = await within(evalIn(reader.page, `new Promise(resolve => {
    const canvas = ${overlayNode};
    const check = () => {
      if (canvas.width !== canvas.clientWidth || canvas.height !== canvas.clientHeight) return;
      observer.disconnect();
      const corner = canvas.getContext('2d').getImageData(canvas.width - 32, canvas.height - 32, 32, 32).data;
      resolve({dpr:devicePixelRatio, width:canvas.width, height:canvas.height, painted:corner.some((value, index) => index % 4 === 3 && value > 0)});
    };
    const observer = new MutationObserver(check);
    observer.observe(canvas, {attributes:true,attributeFilter:['width','height']});
    check();
  })`), 'Resized canvas at 125% zoom and 2× density');
  assert(highDensity.dpr > 1, 'The second rendering must use a higher pixel density');
  assert.equal(highDensity.painted, true, 'The resized paper must reach the viewport corner');
  console.log('Resized paper backing at 125% zoom, 2× density:', JSON.stringify(highDensity));
  await snap(reader.page, 'after-zoom-125-density-2.png');
  await evalIn(worker, `(async()=>{const [tab]=await chrome.tabs.query({active:true,currentWindow:true});await chrome.tabs.setZoom(tab.id,1)})()`);
  await reader.page.call('Emulation.setDeviceMetricsOverride', {width:1000,height:700,deviceScaleFactor:1,mobile:false});
  const idleStart = Date.now(), idle = [];
  for (let seconds = 5; seconds <= 70; seconds += 5) {
    await new Promise(resolve => setTimeout(resolve, Math.max(0, idleStart + seconds * 1000 - Date.now())));
    idle.push({elapsedMs:Date.now()-idleStart, present:await evalIn(reader.page, overlay)});
  }
  await writeFile(join(evidence, 'idle.json'), JSON.stringify(idle, null, 2));
  assert(idle.every(item => item.present), 'Paper must stay visible throughout 70 seconds of idle');
  await evalIn(reader.page, `document.querySelector('#mattepulp-input-fixture').style.display='none'; getSelection().removeAllRanges()`);
  await snap(reader.page, 'cycle-classic.png');
  const pixels = [createHash('sha256').update(await readFile(join(evidence, 'cycle-classic.png'))).digest('hex')];
  for (const name of ['weave', 'parchment', 'vellum']) {
    assert.equal(await advancePaper(reader.page, extension.id), true);
    await snap(reader.page, `${name}.png`);
    pixels.push(createHash('sha256').update(await readFile(join(evidence, `${name}.png`))).digest('hex'));
  }
  assert.equal(new Set(pixels).size, 4, 'The four approved textures must render distinct pixels');
  assert.equal(await advancePaper(reader.page, extension.id), false);
  const classicAgain = state(reader.page, true); await paperAction(extension.id); await classicAgain;
  await evalIn(reader.page, `document.querySelector('#mattepulp-input-fixture').style.display=''`);
  const second = await pageFor(browser, 'https://www.rfc-editor.org/rfc/rfc9110.html');
  await browser.call('Target.activateTarget', {targetId:second.id});
  assert.equal(await evalIn(second.page, overlay), false);
  const secondShown = state(second.page, true); await paperAction(extension.id); await secondShown;
  await closePaper(second.page, extension.id);
  assert.equal(await evalIn(reader.page, overlay), true);
  await browser.call('Target.closeTarget', {targetId:second.id}); second.page.close();
  await browser.call('Target.activateTarget', {targetId:reader.id});
  await evalIn(reader.page, `navigation.updateCurrentEntry({state:{reading:true}})`);
  assert.equal(await evalIn(reader.page, overlay), true, 'Updating only history state must keep the paper');
  const link = await evalIn(reader.page, `(()=>{const e=document.querySelector('#mattepulp-link'),r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,hit:document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===e}})()`);
  assert.equal(link.hit, true, 'The paper layer must not cover the link');
  await evalIn(reader.page, `navigation.addEventListener('navigate', event => event.preventDefault(), {once:true})`);
  await reader.page.call('Input.dispatchMouseEvent', {type:'mousePressed',x:link.x,y:link.y,button:'left',clickCount:1});
  await reader.page.call('Input.dispatchMouseEvent', {type:'mouseReleased',x:link.x,y:link.y,button:'left',clickCount:1});
  assert.equal(await evalIn(reader.page, overlay), true, 'A cancelled navigation must leave the paper visible');
  await evalIn(reader.page, `Array.from(document.documentElement.children).find(e=>e.getAttribute('aria-hidden')==='true'&&e.style.position==='fixed'&&e.style.pointerEvents==='none').remove()`);
  const reopened = state(reader.page, true); await paperAction(extension.id); await reopened;
  await reader.page.call('Input.dispatchMouseEvent', {type:'mousePressed',x:link.x,y:link.y,button:'left',clickCount:1});
  await reader.page.call('Input.dispatchMouseEvent', {type:'mouseReleased',x:link.x,y:link.y,button:'left',clickCount:1});
  assert.equal(await state(reader.page, false), false);
  const historyShown = state(reader.page, true); await paperAction(extension.id); await historyShown;
  await evalIn(reader.page, `history.pushState({}, '', '#mattepulp-test')`);
  assert.equal(await state(reader.page, false), false);
  const hashShown = state(reader.page, true); await paperAction(extension.id); await hashShown;
  await evalIn(reader.page, `location.hash = 'mattepulp-anchor'`);
  assert.equal(await state(reader.page, false), false);
  const again = state(reader.page, true); await paperAction(extension.id); await again;
  const loaded = reader.page.event('Page.loadEventFired');
  await reader.page.call('Page.reload'); await within(loaded, 'Reload');
  assert.equal(await evalIn(reader.page, overlay), false);
  await evalIn(reader.page, `window.addEventListener('pageshow', event => {window.__mattepulpRestored = event.persisted})`);
  await evalIn(reader.page, `window.__mattepulpRestored = undefined`);
  const beforeLeave = state(reader.page, true); await paperAction(extension.id); await beforeLeave;
  const history = await reader.page.call('Page.getNavigationHistory');
  const previousEntry = history.entries[history.currentIndex].id;
  const newLoad = reader.page.event('Page.loadEventFired');
  await reader.page.call('Page.navigate', {url:'https://www.rfc-editor.org/rfc/rfc9111.html'}); await within(newLoad, 'Cross-document navigation');
  assert.equal(await evalIn(reader.page, overlay), false);
  const back = reader.page.event('Page.frameNavigated');
  await reader.page.call('Page.navigateToHistoryEntry', {entryId:previousEntry}); await within(back, 'Back navigation');
  const cacheRestored = await within(evalIn(reader.page, `new Promise(resolve=>{if(window.__mattepulpRestored!==undefined)resolve(window.__mattepulpRestored);else addEventListener('pageshow', event=>resolve(event.persisted),{once:true})})`), 'BFCache pageshow');
  assert.equal(cacheRestored, true, 'Back navigation must restore the prior document from BFCache');
  assert.equal(await evalIn(reader.page, overlay), false);
  await reader.page.call('Runtime.enable');
  const wakeShown = state(reader.page, true); await paperAction(extension.id); await wakeShown;
  await closePaper(reader.page, extension.id);
  const isolated = reader.page.contexts.find(context => context.origin === `chrome-extension://${extension.id}`);
  assert(isolated, 'The action must create an extension isolated context in the current document');
  readValue(await reader.page.call('Runtime.evaluate', {contextId:isolated.id, expression:`globalThis.__decodeOriginal = globalThis.createImageBitmap;
    globalThis.__decodeStarted = new Promise(started => {
      globalThis.createImageBitmap = async (...args) => {
        await new Promise(release => { globalThis.__releaseDecode = release; started(); });
        return globalThis.__decodeOriginal(...args);
      };
    });`}));
  const allTargets = await browser.call('Target.getTargets');
  const service = allTargets.targetInfos.find(item => item.type === 'service_worker' && item.url.startsWith(`chrome-extension://${extension.id}/`));
  assert(service, 'The extension worker must be available to record the in-flight action');
  const {sessionId} = await browser.call('Target.attachToTarget', {targetId:service.targetId, flatten:true});
  debugSession = sessionId;
  await browser.call('Runtime.enable', {}, sessionId);
  readValue(await browser.call('Runtime.evaluate', {expression:`(() => {
    const original = chrome.scripting.executeScript;
    const {promise, resolve} = Promise.withResolvers();
    globalThis.__mattepulpTrace = [];
    globalThis.__mattepulpFirstResult = promise;
    chrome.scripting.executeScript = async function(request) {
      const {target, func, world} = request;
      globalThis.__mattepulpTrace.push({target, stage:func.name, world});
      const result = await original.call(this, request);
      resolve(result[0]?.result);
      return result;
    };
  })()`}, sessionId));
  await paperAction(extension.id);
  await within(reader.page.call('Runtime.evaluate', {contextId:isolated.id,expression:'globalThis.__decodeStarted',awaitPromise:true,returnByValue:true}), 'Original document bitmap decode started');
  await evalIn(reader.page, 'window.__mattepulpRestored = undefined');
  const raceHistory = await reader.page.call('Page.getNavigationHistory');
  const raceEntry = raceHistory.entries[raceHistory.currentIndex].id;
  const replaced = reader.page.event('Page.loadEventFired');
  await reader.page.call('Page.navigate', {url:'https://www.rfc-editor.org/rfc/rfc9111.html'}); await within(replaced, 'Document replacement');
  const trace = readValue(await browser.call('Runtime.evaluate', {expression:'globalThis.__mattepulpTrace',returnByValue:true}, sessionId));
  assert.equal(trace.length, 1, 'The old action must not inject again after replacement');
  assert.equal(trace[0].stage, 'toggleOverlay');
  assert.equal(trace[0].world, 'ISOLATED');
  assert.deepEqual(trace[0].target.frameIds, [0]);
  assert.equal(await evalIn(reader.page, overlay), false, 'The old click must not draw on a replacement document');
  const raceBack = reader.page.event('Page.frameNavigated');
  await reader.page.call('Page.navigateToHistoryEntry', {entryId:raceEntry}); await within(raceBack, 'Return to interrupted document');
  const restoredRace = await within(evalIn(reader.page, `new Promise(resolve=>{if(window.__mattepulpRestored!==undefined)resolve(window.__mattepulpRestored);else addEventListener('pageshow', event=>resolve(event.persisted),{once:true})})`), 'Interrupted document pageshow');
  assert.equal(restoredRace, true, 'The interrupted document must return from BFCache');
  assert.equal(await evalIn(reader.page, overlay), false, 'The interrupted paper must not return from BFCache');
  const originalWorld = reader.page.contexts.find(context => context.origin === `chrome-extension://${extension.id}`);
  assert(originalWorld, 'The restored document must retain its isolated context');
  assert.equal(readValue(await reader.page.call('Runtime.evaluate', {contextId:originalWorld.id, expression:'globalThis.__mattepulp_overlay_controller__ === undefined',returnByValue:true})), true, 'The interrupted controller must be removed');
  await reader.page.call('Runtime.evaluate', {contextId:originalWorld.id, expression:'globalThis.createImageBitmap = globalThis.__decodeOriginal; globalThis.__releaseDecode()'});
  const oldAction = readValue(await within(browser.call('Runtime.evaluate', {
    expression:'globalThis.__mattepulpFirstResult', awaitPromise:true, returnByValue:true
  }, sessionId), 'Cancelled decode result'));
  assert.equal(oldAction, 'cancelled');
  assert.equal(await evalIn(reader.page, overlay), false);
  assert.equal(readValue(await browser.call('Runtime.evaluate', {expression:'globalThis.__mattepulpTrace.length',returnByValue:true}, sessionId)), 1, 'Returning must not reinject the old action');
  console.log('Interrupted action:', JSON.stringify({calls:trace.length, world:trace[0].world, replacementLayer:false, backFromCache:restoredRace, restoredController:false,oldAction}));
  await browser.call('Target.detachFromTarget', {sessionId}); debugSession = undefined;
  const freshClick = state(reader.page, true); await paperAction(extension.id); await freshClick;
  await closePaper(reader.page, extension.id);
  const restricted = await pageFor(browser, 'chrome://extensions/');
  await browser.call('Target.activateTarget', {targetId:restricted.id});
  await paperAction(extension.id);
  assert.equal((await status(worker, '/无法/')).badge, '!');
  restricted.page.close(); await browser.call('Target.closeTarget', {targetId:restricted.id});
  await browser.call('Target.activateTarget', {targetId:reader.id});
  const beforeRestart = state(reader.page, true); await paperAction(extension.id); await beforeRestart;
  reader.page.close(); worker.close();
  await stopChrome();
  await startChrome(true);
  const installed = await browser.call('Extensions.getExtensions');
  if (!installed.extensions.some(item => item.id === extension.id && item.enabled)) await browser.call('Extensions.loadUnpacked', {path:resolve('extension')});
  const targetsAfterRestart = await fetch(browserHttp + '/json/list').then(r => r.json());
  const restoredTarget = targetsAfterRestart.find(item => item.type === 'page' && item.url.includes('/rfc/rfc9110.html'));
  assert(restoredTarget, 'The previously open reading tab must be restored by Chrome');
  const restored = await connect(restoredTarget.webSocketDebuggerUrl);
  await restored.call('Page.enable');
  const restoredLoad = restored.event('Page.loadEventFired');
  if (!await evalIn(restored, `document.readyState === 'complete' && location.pathname === '/rfc/rfc9110.html'`)) await within(restoredLoad, 'Restored reading page load');
  assert.equal(await evalIn(restored, overlay), false);
  restored.close();
  console.log('Click toggling, tab isolation, navigation, idle, zoom, CSP and restart passed.');
} finally {
  try {
    if (debugSession) { try { await within(browser.call('Debugger.resume', {}, debugSession), 'Release debugger'); } catch {} }
    await stopChrome();
  }
  finally { await rm(profile, {recursive:true, force:true, maxRetries:5, retryDelay:200}); }
}
