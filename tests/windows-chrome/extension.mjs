import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, rm, writeFile, mkdir, readdir, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

console.log('Research specification: on-demand paper on selected HTTPS pages');
const chrome = process.argv[2];
const evidence = resolve(process.argv[3]);
if (!chrome || !process.argv[3]) throw new Error('Usage: node extension.mjs CHROME EVIDENCE');
const profile = await mkdtemp(join(tmpdir(), 'mattepulp-extension-'));
await mkdir(evidence, {recursive:true});
let child, browser, browserHttp;

async function startChrome() {
  const display = process.env.MATTEPULP_HEADLESS ? '--headless=new' : '--start-maximized';
  child = spawn(chrome, [`--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-sync', '--enable-unsafe-extension-debugging', '--remote-debugging-port=0', display, 'about:blank'], {stdio:['ignore','ignore','pipe']});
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
    if (browser) await browser.call('Browser.close');
    else if (child?.pid && child.exitCode === null && child.signalCode === null) child.kill();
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
  socket.onmessage = ({data}) => {
    const message = JSON.parse(data);
    if (message.method && events.has(message.method)) { events.get(message.method)(message.params); events.delete(message.method); }
    if (!message.id || !pending.has(message.id)) return;
    const [resolve, reject] = pending.get(message.id); pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message)); else resolve(message.result);
  };
  return {
    event: name => new Promise(resolve => events.set(name, resolve)),
    call: (method, params = {}) => new Promise((resolve, reject) => { const id = ++next; pending.set(id, [resolve, reject]); socket.send(JSON.stringify({id, method, params})); }),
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
  await page.call('Page.navigate', {url}); await loaded;
  return {page, id:target.targetId};
}
const overlay = `Array.from(document.documentElement.children).some(e => e.getAttribute('aria-hidden') === 'true' && e.style.position === 'fixed' && e.style.pointerEvents === 'none')`;
async function state(page, value) {
  const result = await page.call('Runtime.evaluate', {expression:`new Promise((resolve,reject)=>{const check=()=>${overlay};if(check()===${value})return resolve(check());const observer=new MutationObserver(()=>{if(check()===${value}){observer.disconnect();clearTimeout(timer);resolve(check())}});observer.observe(document.documentElement,{childList:true});const timer=setTimeout(()=>{observer.disconnect();reject(new Error('Paper layer did not reach expected state'))},10000)})`, awaitPromise:true, returnByValue:true});
  return readValue(result);
}
const evalIn = async (page, expression) => readValue(await page.call('Runtime.evaluate', {expression, awaitPromise:true, returnByValue:true}));
const expectUi = (page, condition) => evalIn(page, `new Promise((resolve,reject)=>{
  const ready=()=>(${condition});
  if(ready())return resolve();
  const watch=new MutationObserver(()=>{if(ready()){clearTimeout(timeout);watch.disconnect();resolve()}});
  watch.observe(document.body,{subtree:true,childList:true,attributes:true});
  const timeout=setTimeout(()=>{watch.disconnect();reject(new Error(${JSON.stringify(condition)}))},5000);
})`);
const snap = async (page, name) => writeFile(join(evidence, name), Buffer.from((await page.call('Page.captureScreenshot', {format:'png'})).data, 'base64'));
const pass = 'test-vault-only bubble time diagram';
const opening = `document.querySelector('#manage').hidden === false`;
const locked = `document.querySelector('#access-title').textContent === '解锁网址规则' && document.querySelector('#manage').hidden`;
const options = async id => {
  const {page} = await pageFor(browser, `chrome-extension://${id}/popup.html`);
  await page.call('Emulation.setDeviceMetricsOverride', {width:360,height:540,deviceScaleFactor:1,mobile:false});
  return page;
};
const submitPass = (page, passphrase, confirmation = '') => evalIn(page, `{
  document.querySelector('#passphrase').value=${JSON.stringify(passphrase)};
  document.querySelector('#confirm').value=${JSON.stringify(confirmation)};
  document.querySelector('#access').requestSubmit();
}`);
const addRule = (page, url, scope, count) => evalIn(page, `{
  document.querySelector('#url').value=${JSON.stringify(url)};
  document.querySelector('#scope').value=${JSON.stringify(scope)};
  document.querySelector('#add').requestSubmit();
}`).then(() => expectUi(page, `document.querySelectorAll('#rules li').length === ${count} && !document.querySelector('#url').value`));
const localState = page => evalIn(page, 'chrome.storage.local.get()');
const paperAction = async id => {
  const {targetInfos} = await browser.call('Target.getTargets', {filter:[{type:'tab',exclude:false}]});
  const tab = targetInfos.find(info => info.embedderData?.tabActive);
  assert(tab, 'The reading tab must be active');
  await browser.call('Extensions.triggerAction', {id, targetId:tab.targetId});
};

try {
  await startChrome();
  const extension = await browser.call('Extensions.loadUnpacked', {path:resolve('extension')});
  const installed = await browser.call('Extensions.getExtensions');
  assert(installed.extensions.some(item => item.id === extension.id && item.enabled));
  const settings = {page:await options(extension.id)};
  await expectUi(settings.page, `document.querySelector('#access-title').textContent === '设置规则口令'`);
  await snap(settings.page, 'options-setup.png');
  await submitPass(settings.page, pass, pass);
  await expectUi(settings.page, opening);
  await snap(settings.page, 'options-after-empty.png');
  await addRule(settings.page, 'https://example.com/reader/private-demo/', 'directory', 1);
  const {ruleVault: firstVault} = await localState(settings.page);
  await snap(settings.page, 'options-after-rules.png');
  await addRule(settings.page, 'https://www.rfc-editor.org/rfc/', 'directory', 2);
  await addRule(settings.page, 'https://example.com/synthetic-page-91', 'page', 3);
  const diskState = await localState(settings.page);
  const {ruleVault: secondVault} = diskState;
  assert.deepEqual(Object.keys(diskState), ['ruleVault']);
  assert.deepEqual(Object.keys(secondVault).sort(), ['ciphertext', 'iv', 'salt', 'version']);
  assert.equal(firstVault.salt, secondVault.salt);
  assert.notEqual(firstVault.iv, secondVault.iv);
  const memoryKeys = await evalIn(settings.page, 'chrome.storage.session.getKeys()');
  assert.deepEqual(memoryKeys, ['ruleKey']);
  const key = await evalIn(settings.page, 'chrome.storage.session.get("ruleKey").then(s => s.ruleKey.key)');
  const directory = join(profile, 'Default', 'Local Extension Settings', extension.id);
  settings.page.close();
  await stopChrome();
  const files = await readdir(directory);
  const diskBytes = Buffer.concat(await Promise.all(files.map(file => readFile(join(directory, file)))));
  assert(diskBytes.includes('ruleVault'), 'The isolated profile must contain the vault on disk');
  for (const cleartext of [pass, key, 'example.com', 'private-demo', 'synthetic-page-91', 'rfc-editor.org']) assert(!diskBytes.includes(cleartext), 'Extension storage files must not contain readable rules or key material');

  await startChrome();
  const restarted = await browser.call('Extensions.getExtensions');
  // Chrome can discard the debugger's temporary registration while keeping the profile's extension data.
  if (!restarted.extensions.some(item => item.id === extension.id && item.enabled)) {
    assert.equal((await browser.call('Extensions.loadUnpacked', {path:resolve('extension')})).id, extension.id);
  }
  settings.page = await options(extension.id);
  await expectUi(settings.page, locked);
  assert.deepEqual(await evalIn(settings.page, 'chrome.storage.session.getKeys()'), []);
  assert.deepEqual(await localState(settings.page), diskState);
  assert.equal(await evalIn(settings.page, 'document.querySelectorAll("#rules li").length'), 0);
  await snap(settings.page, 'options-restarted-locked.png');
  await submitPass(settings.page, 'wrong test passphrase');
  await expectUi(settings.page, `document.querySelector('#status').textContent.includes('口令不正确')`);
  assert.deepEqual(await localState(settings.page), diskState);
  assert.deepEqual(await evalIn(settings.page, 'chrome.storage.session.getKeys()'), []);
  await snap(settings.page, 'options-wrong-passphrase.png');
  await submitPass(settings.page, pass);
  await expectUi(settings.page, `${opening} && document.querySelectorAll('#rules li').length === 3`);
  assert.deepEqual(await localState(settings.page), diskState);
  const reader = await pageFor(browser, 'https://www.rfc-editor.org/rfc/rfc9110.html');
  await reader.page.call('Emulation.setDeviceMetricsOverride', {width:1000,height:700,deviceScaleFactor:1,mobile:false});
  const capture = name => snap(reader.page, name);
  await capture('before.png');
  const pageDetails = readValue(await reader.page.call('Runtime.evaluate', {expression:`({title:document.title, url:location.href})`,returnByValue:true}));
  console.log('Reading page:', JSON.stringify(pageDetails));
  assert.equal(pageDetails.title.includes('RFC 9110'), true, 'The public reading page must load before testing the extension');
  const shown = state(reader.page, true);
  await paperAction(extension.id);
  assert.equal(await shown, true);
  await capture('after.png');
  const pointer = readValue(await reader.page.call('Runtime.evaluate', {expression:`(()=>{const e=document.elementFromPoint(265,264);return e && getComputedStyle(e).pointerEvents})()`,returnByValue:true}));
  assert.equal(pointer, 'auto');
  const zoom = readValue(await settings.page.call('Runtime.evaluate', {expression:`(async()=>{const [tab]=await chrome.tabs.query({active:true,currentWindow:true});await chrome.tabs.setZoom(tab.id,1.25);return chrome.tabs.getZoom(tab.id)})()`,awaitPromise:true,returnByValue:true}));
  assert.equal(zoom, 1.25);
  await reader.page.call('Emulation.setDeviceMetricsOverride', {width:1000,height:700,deviceScaleFactor:2,mobile:false});
  const highDensity = readValue(await reader.page.call('Runtime.evaluate', {expression:`({dpr:devicePixelRatio, paper:${overlay}})`,returnByValue:true}));
  assert(highDensity.dpr > 1, 'The second rendering must use a higher pixel density');
  assert.equal(highDensity.paper, true);
  await capture('after-zoom-125-density-2.png');
  await settings.page.call('Runtime.evaluate', {expression:`(async()=>{const [tab]=await chrome.tabs.query({active:true,currentWindow:true});await chrome.tabs.setZoom(tab.id,1)})()`,awaitPromise:true});
  await reader.page.call('Emulation.setDeviceMetricsOverride', {width:1000,height:700,deviceScaleFactor:1,mobile:false});
  const idleStart = Date.now();
  const idleObservations = [];
  for (let seconds = 5; seconds <= 70; seconds += 5) {
    await new Promise(resolve => setTimeout(resolve, Math.max(0, idleStart + seconds * 1000 - Date.now())));
    const present = readValue(await reader.page.call('Runtime.evaluate', {expression:overlay, returnByValue:true}));
    idleObservations.push({elapsedMs:Date.now() - idleStart, present});
  }
  await writeFile(join(evidence, 'idle.json'), JSON.stringify(idleObservations, null, 2));
  await capture('after-idle.png');
  assert(idleObservations.every(observation => observation.present), 'Paper must stay visible throughout 70 seconds of idle');
  const second = await pageFor(browser, 'https://www.rfc-editor.org/rfc/rfc9110.html');
  await browser.call('Target.activateTarget', {targetId:second.id});
  assert.equal(await state(second.page, false), false);
  const secondShown = state(second.page, true);
  await browser.call('Extensions.triggerAction', {id:extension.id, targetId:secondTab.targetId});
  assert.equal(await secondShown, true);
  const secondHidden = state(second.page, false);
  await browser.call('Extensions.triggerAction', {id:extension.id, targetId:secondTab.targetId});
  assert.equal(await secondHidden, false);
  assert.equal(await state(reader.page, true), true);
  await browser.call('Target.closeTarget', {targetId:second.id});
  second.page.close();
  await browser.call('Target.activateTarget', {targetId:reader.id});
  const hidden = state(reader.page, false);
  await paperAction(extension.id);
  assert.equal(await hidden, false);
  const shownAgain = state(reader.page, true);
  await paperAction(extension.id);
  assert.equal(await shownAgain, true);
  const removedByLock = state(reader.page, false);
  await evalIn(settings.page, 'document.querySelector("#lock").click()');
  assert.equal(await removedByLock, false);
  await expectUi(settings.page, locked);
  assert.deepEqual(await evalIn(settings.page, 'chrome.storage.session.getKeys()'), []);
  const [readerTab] = await evalIn(settings.page, 'chrome.tabs.query({active:true,currentWindow:true})');
  await paperAction(extension.id);
  const waitForTitle = `new Promise((resolve,reject)=>{const start=Date.now();const read=async()=>{const title=await chrome.action.getTitle({tabId:${readerTab.id}});if(title.includes('解锁网址规则'))return resolve(title);if(Date.now()-start>5000)return reject(new Error(title));setTimeout(read,50)};read()})`;
  const lockedTitle = await evalIn(settings.page, waitForTitle);
  assert.equal(await evalIn(reader.page, overlay), false);
  await submitPass(settings.page, pass);
  await expectUi(settings.page, opening);
  const rfcRule = 'Array.from(document.querySelectorAll("#rules li")).find(li => li.textContent.includes("rfc-editor.org"))';
  const shownAfterUnlock = state(reader.page, true);
  await paperAction(extension.id);
  await shownAfterUnlock;
  const removedByPause = state(reader.page, false);
  await evalIn(settings.page, `${rfcRule}.querySelector('button').click()`);
  await expectUi(settings.page, `${rfcRule}?.textContent.includes('已暂停')`);
  assert.equal(await removedByPause, false);
  await evalIn(settings.page, `${rfcRule}.querySelector('button').click()`);
  await expectUi(settings.page, `${rfcRule}?.querySelector('button').textContent === '暂停'`);
  const shownAfterResume = state(reader.page, true);
  await paperAction(extension.id);
  await shownAfterResume;
  const removedByDelete = state(reader.page, false);
  await evalIn(settings.page, `${rfcRule}.querySelector('button:last-child').click()`);
  await expectUi(settings.page, `!(${rfcRule}) && document.querySelectorAll('#rules li').length === 2`);
  assert.equal(await removedByDelete, false);
  await addRule(settings.page, 'https://paper.test/read/', 'directory', 3);
  async function fixture(strict) {
    const {targetId} = await browser.call('Target.createTarget', {url:'about:blank'});
    const targets = await fetch(browserHttp + '/json/list').then(r => r.json());
    const page = await connect(targets.find(info => info.id === targetId).webSocketDebuggerUrl);
    await page.call('Page.enable');
    await page.call('Emulation.setDeviceMetricsOverride', {width:1000,height:700,deviceScaleFactor:1,mobile:false});
    await page.call('Fetch.enable', {patterns:[{urlPattern:'https://paper.test/*'}]});
    const request = page.event('Fetch.requestPaused');
    const loaded = page.event('Page.loadEventFired');
    const navigating = page.call('Page.navigate', {url:`https://paper.test/read/${strict ? 'strict' : 'normal'}`});
    const {requestId} = await request;
    const responseHeaders = [{name:'Content-Type',value:'text/html; charset=utf-8'}];
    if (strict) responseHeaders.push({name:'Content-Security-Policy',value:"default-src 'self'; img-src 'self'; style-src 'self'; script-src 'self'; object-src 'none'"});
    await page.call('Fetch.fulfillRequest', {requestId,responseCode:200,responseHeaders,body:Buffer.from('<!doctype html><title>Reading fixture</title><h1>Reading page</h1><p>Paper texture sample text for reading.</p>').toString('base64')});
    await navigating;
    await loaded;
    await browser.call('Target.activateTarget', {targetId});
    const screenshot = async name => {
      const {data} = await page.call('Page.captureScreenshot', {format:'png',clip:{x:30,y:180,width:128,height:128,scale:1}});
      const bytes = Buffer.from(data,'base64');
      await writeFile(join(evidence,name),bytes);
      return createHash('sha256').update(bytes).digest('hex');
    };
    const before = await screenshot(`${strict ? 'strict' : 'normal'}-before.png`);
    await paperAction(extension.id);
    const status = readValue(await settings.page.call('Runtime.evaluate', {expression:`(async()=>{const [tab]=await chrome.tabs.query({active:true,currentWindow:true});return await new Promise((resolve,reject)=>{const end=Date.now()+10000;const check=async()=>{const title=await chrome.action.getTitle({tabId:tab.id});if(title!=='MattePulp')return resolve({title,badge:await chrome.action.getBadgeText({tabId:tab.id})});if(Date.now()>end)return reject(Error('Action did not complete'));setTimeout(check,20)};check()})})()`,awaitPromise:true,returnByValue:true}));
    const after = await screenshot(`${strict ? 'strict' : 'normal'}-after.png`);
    const hasLayer = readValue(await page.call('Runtime.evaluate', {expression:overlay,returnByValue:true}));
    if (strict) {
      assert.equal(after,before,'A blocked texture must not change the fixture pixels');
      assert.equal(hasLayer,false);
      assert.equal(status.badge,'!');
      assert.equal(status.title,'无法在此网页显示纸层。');
    } else {
      assert.notEqual(after,before,'A permitted texture must change the fixture pixels');
      assert.equal(hasLayer,true);
      assert.equal(status.badge,'');
      assert.match(status.title,/已显示当前页纸层/);
    }
    console.log('CSP fixture:', JSON.stringify({strict,before,after,...status,hasLayer}));
    page.close();
    await browser.call('Target.closeTarget',{targetId});
  }
  await fixture(false);
  await fixture(true);
  const permissions = await evalIn(settings.page, 'chrome.permissions.getAll()');
  assert.deepEqual(permissions.origins, []);
  reader.page.close();
  settings.page.close();

  await browser.call('Extensions.uninstall', {id:extension.id});
  const clean = await browser.call('Extensions.loadUnpacked', {path:resolve('extension')});
  assert.equal(clean.id, extension.id);
  const migration = await options(clean.id);
  assert.deepEqual(await localState(migration), {});
  await evalIn(migration, `chrome.storage.local.set({rules:[{origin:'https://example.com',path:'/legacy-fixture',scope:'page',enabled:false}]})`);
  await evalIn(migration, 'location.reload()');
  await expectUi(migration, '!document.querySelector("#legacy-hint").hidden');
  await submitPass(migration, pass, pass);
  await expectUi(migration, 'document.querySelector("#rules").textContent.includes("/legacy-fixture · 单页 · 已暂停")');
  assert.deepEqual(Object.keys(await localState(migration)), ['ruleVault']);
  migration.close();
  await writeFile(join(evidence,'observations.json'), JSON.stringify({
    url:'https://www.rfc-editor.org/rfc/rfc9110.html',
    action:'shown, hidden, shown, removed on lock; locked click showed the unlock hint; unlock, show, pause, resume, show, delete',
    storage:{fields:Object.keys(secondVault).sort(), diskFiles:files.length, diskContainsVault:true, diskContainsReadableRuleOrKey:false,
      nonceChanged:true, sessionKeysAfterRestart:[], wrongPassphraseLeftVaultUnchanged:true, restoredRules:3, uninstallClearedStorage:true, migratedLegacyPausedPage:true},
    lockedTitle, pointer, zoom, highDensity, persistentOrigins:permissions.origins
  },null,2));
  console.log('Encrypted rules survived a Chrome restart; only the correct passphrase restored access. Toolbar toggling and rule management still work.');
} finally {
  try { await stopChrome(); }
  finally { await rm(profile, {recursive:true, force:true, maxRetries:5, retryDelay:200}); }
}
