import {spawn} from 'node:child_process';
import {mkdtemp, rm, writeFile, mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import assert from 'node:assert/strict';

console.log('Research specification: on-demand paper on selected HTTPS pages');
const chrome = process.argv[2];
const evidence = resolve(process.argv[3]);
if (!chrome || !process.argv[3]) throw new Error('Usage: node extension.mjs CHROME EVIDENCE');
const profile = await mkdtemp(join(tmpdir(), 'mattepulp-extension-'));
await mkdir(evidence, {recursive:true});
const child = spawn(chrome, [`--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-sync', '--enable-unsafe-extension-debugging', '--remote-debugging-port=0', '--start-maximized', 'about:blank'], {stdio:['ignore','ignore','pipe']});
if (process.env.MATTEPULP_PIDFILE) await writeFile(process.env.MATTEPULP_PIDFILE, String(child.pid));
let output = '';
let browser;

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
let browserHttp;
try {
  const ws = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Chrome did not expose a debugging endpoint')), 20000);
    child.once('error', reject); child.once('exit', code => reject(new Error(`Chrome exited before startup: ${code}`)));
    child.stderr.on('data', data => { output += data.toString(); const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/); if (match) { clearTimeout(timer); resolve(match[1]); } });
  });
  browserHttp = ws.replace('ws://', 'http://').replace(/\/devtools\/browser\/.*/, '');
  browser = await connect(ws);
  const extension = await browser.call('Extensions.loadUnpacked', {path:resolve('extension')});
  const installed = await browser.call('Extensions.getExtensions');
  assert(installed.extensions.some(item => item.id === extension.id && item.enabled));
  const settings = await pageFor(browser, `chrome-extension://${extension.id}/popup.html`);
  const result = await settings.page.call('Runtime.evaluate', {expression:`(async()=>{document.querySelector('#url').value='https://en.wikipedia.org/wiki/';document.querySelector('#scope').value='directory';document.querySelector('#add').requestSubmit();return await new Promise(resolve=>{const check=async()=>{const v=await chrome.storage.local.get('rules');if(v.rules?.length===1){chrome.storage.onChanged.removeListener(check);resolve(v.rules)}};chrome.storage.onChanged.addListener(check);check()})})()`, awaitPromise:true, returnByValue:true});
  assert.deepEqual(readValue(result), [{origin:'https://en.wikipedia.org', path:'/wiki/', scope:'directory', enabled:true}]);
  const reader = await pageFor(browser, 'https://en.wikipedia.org/wiki/Paper');
  await reader.page.call('Emulation.setDeviceMetricsOverride', {width:1000,height:700,deviceScaleFactor:1,mobile:false});
  const capture = async name => { const image = await reader.page.call('Page.captureScreenshot', {format:'png'}); await writeFile(join(evidence, name), Buffer.from(image.data,'base64')); };
  await capture('before.png');
  const pageDetails = readValue(await reader.page.call('Runtime.evaluate', {expression:`({title:document.title, url:location.href, text:document.body?.innerText.slice(0,500)})`,returnByValue:true}));
  console.log('Reading page:', JSON.stringify(pageDetails));
  assert.equal(pageDetails.title.includes('Paper'), true, 'The public reading page must load before testing the extension');
  const tabs = await browser.call('Target.getTargets', {filter:[{type:'tab',exclude:false}]});
  const tab = tabs.targetInfos.find(info => info.url === 'https://en.wikipedia.org/wiki/Paper' && info.embedderData?.tabActive);
  assert(tab, 'The reading tab must be active');
  const shown = state(reader.page, true);
  await browser.call('Extensions.triggerAction', {id:extension.id, targetId:tab.targetId});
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
  const hidden = state(reader.page, false);
  await browser.call('Extensions.triggerAction', {id:extension.id, targetId:tab.targetId});
  assert.equal(await hidden, false);
  const shownAgain = state(reader.page, true);
  await browser.call('Extensions.triggerAction', {id:extension.id, targetId:tab.targetId}); await shownAgain;
  const removed = state(reader.page, false);
  await settings.page.call('Runtime.evaluate', {expression:`document.querySelector('#rules li .controls button:last-child').click()`});
  assert.equal(await removed, false);
  const permissions = readValue(await settings.page.call('Runtime.evaluate', {expression:'chrome.permissions.getAll()',awaitPromise:true,returnByValue:true}));
  assert.deepEqual(permissions.origins, []);
  await writeFile(join(evidence,'observations.json'), JSON.stringify({url:'https://en.wikipedia.org/wiki/Paper',rule:'https://en.wikipedia.org/wiki/', action:'shown, hidden, shown, removed on rule deletion', pointer, zoom, highDensity, persistentOrigins:permissions.origins},null,2));
  console.log('Formal extension: rule saved; actual toolbar action toggled the paper layer; pointer passed through; rule deletion removed the layer; no persistent origins.');
  reader.page.close(); settings.page.close();
} finally {
  try {
    if (browser) await browser.call('Browser.close');
  } finally {
    if (browser) browser.close();
    if (child.exitCode === null) { child.kill(); await new Promise(resolve => child.once('exit', resolve)); }
    await rm(profile, {recursive:true, force:true, maxRetries:5, retryDelay:200});
  }
}
