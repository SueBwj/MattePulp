import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const mac = process.platform === 'darwin';
const extensions = 'chrome://extensions/';
const [directory, evidenceDirectory, oldDirectory] = process.argv.slice(2);
assert(oldDirectory, 'Prior source extension is required.');
assert(directory && evidenceDirectory, 'Usage: node desktop.mjs UNPACKED_DIRECTORY EVIDENCE_DIRECTORY');
assert(mac || process.platform === 'win32', 'Use an interactive macOS or Windows desktop.');
const unpacked = path.resolve(directory);
const evidence = path.resolve(evidenceDirectory);
const manifest = JSON.parse(await readFile(path.join(unpacked, 'manifest.json'), 'utf8'));
assert.equal(typeof manifest.name, 'string');
await mkdir(evidence, { recursive: true });

const macBundle = '/Applications/Google Chrome.app';
const chrome = mac ? `${macBundle}/Contents/MacOS/Google Chrome`
  : path.join(process.env.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe');
const version = mac
  ? (await exec('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', `${macBundle}/Contents/Info.plist`])).stdout.trim()
  : (await exec('powershell.exe', ['-NoProfile', '-File', path.join(here, 'windows.ps1'), 'version', chrome])).stdout.trim();
if (mac) {
  const { stdout } = await exec('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', `${macBundle}/Contents/Info.plist`]);
  assert.equal(stdout.trim(), 'com.google.Chrome', 'Use normal Google Chrome, not Chrome for Testing.');
}
assert.match(version, /^\d+\.\d+\.\d+\.\d+$/, 'Expected a branded Chrome version.');
console.log(`Google Chrome Stable ${version}; ${process.platform}`);

async function until(label, read, ms = 10000) {
  const expires = Date.now() + ms;
  do {
    if (browser.exitCode !== null || browser.signalCode !== null) throw new Error(`Chrome exited while waiting for ${label}.`);
    const seen = await read();
    if (seen) return seen;
    await delay(100);
  } while (Date.now() < expires);
  throw new Error(`Did not observe ${label}.`);
}

function native(action, argument = '', detail = '') {
  const program = mac ? 'osascript' : 'powershell.exe';
  const args = mac ? [path.join(here, 'macos.applescript')] : ['-NoProfile', '-File', path.join(here, 'windows.ps1')];
  return exec(program, [...args, action, String(browser.pid), argument, detail], { timeout: 16000 })
    .then(({ stdout }) => stdout.trim());
}

async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let sequence = 0;
  return {
    close: () => socket.close(),
    async read(method, params) {
      const id = ++sequence;
      return new Promise((resolve, reject) => {
        function receive(event) {
          const message = JSON.parse(event.data);
          if (message.id !== id) return;
          clearTimeout(timer);
          socket.removeEventListener('message', receive);
          if (message.error) reject(new Error(message.error.message));
          else resolve(message.result);
        }
        const timer = setTimeout(() => {
          socket.removeEventListener('message', receive);
          reject(new Error(`Chrome did not answer ${method}.`));
        }, 4000);
        socket.addEventListener('message', receive);
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
  };
}

// Read only: all navigation, focus, activation and folder selection go through OS input.
async function readPage(page) {
  const { result, exceptionDetails } = await page.read('Runtime.evaluate', {
    expression: `(() => {
      const manager = document.querySelector('extensions-manager')?.shadowRoot;
      const toolbar = manager?.querySelector('extensions-toolbar')?.shadowRoot;
      const developer = toolbar?.getElementById('devMode');
      const load = toolbar?.getElementById('loadUnpacked');
      const list = manager?.querySelector('extensions-item-list')?.shadowRoot;
      const loadError = manager?.getElementById('load-error')?.shadowRoot?.getElementById('dialog');
      const focus = [];
      let active = document.activeElement;
      while (active) {
        if (active.id) focus.push(active.id);
        active = active.shadowRoot?.activeElement;
      }
      return {
        ready: !!developer,
        developer: developer?.checked,
        loadVisible: !!load?.getClientRects().length,
        focus,
        loadError: loadError?.open ? loadError.innerText : '',
        entries: [...(list?.querySelectorAll('extensions-item') ?? [])].map(item => ({
          name: item.data.name, version: item.data.version,
          enabled: item.shadowRoot?.getElementById('enableToggle')?.checked,
        })),
      };
    })()`, returnByValue: true,
  });
  if (exceptionDetails) throw new Error('Failed to read extension manager state.');
  return result.value;
}

async function focus(page, id) {
  for (let step = 0; step < 28; step++) {
    if ((await readPage(page)).focus.includes(id)) return;
    await native('tab');
  }
  throw new Error(`Native Tab traversal did not reach ${id}.`);
}

async function savePage(page, name) {
  const { data } = await page.read('Page.captureScreenshot', { format: 'png' });
  await writeFile(path.join(evidence, name), Buffer.from(data, 'base64'));
}

const root = await mkdtemp(path.join(tmpdir(), 'mattepulp-stable-chrome-'));
const profile = path.join(root, 'profile');
let browser = spawn(chrome, [
  `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
  '--disable-sync', '--lang=en-US', '--remote-debugging-port=0',
  ...(mac ? ['--use-mock-keychain'] : ['--force-renderer-accessibility']), 'about:blank',
], { stdio: 'ignore' });
let exited = new Promise((resolve, reject) => {
  browser.once('exit', resolve);
  browser.once('error', reject);
});
let page;
try {
  const port = await until('the isolated browser startup', async () => {
    const file = await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(error => {
      // Windows can expose the port file while Chrome still holds its write handle.
      if (error.code !== 'ENOENT' && !(process.platform === 'win32' && error.code === 'EBUSY')) throw error;
    });
    return Number(file?.split('\n')[0]);
  });
  const endpoint = `http://127.0.0.1:${port}`;
  const listTargets = async () => {
    try {
      const response = await fetch(`${endpoint}/json/list`, { signal: AbortSignal.timeout(2500) });
      return await response.json();
    } catch (error) {
      // The endpoint can bind before the browser is ready to enumerate tabs.
      if (error.name === 'TimeoutError' || error.cause?.code === 'ECONNREFUSED') return [];
      throw error;
    }
  };
  await until('an initial browser tab before sending keys', async () => (await listTargets()).some(tab => tab.type === 'page'), 25000);
  await native('open');
  let targets;
  const target = await until('Extensions opened by native address-bar input', async () => {
    targets = await listTargets();
    return targets.find(tab => tab.url?.replace(/\/$/, '') === extensions.slice(0, -1));
  }).catch(async error => {
    console.log('Isolated browser targets:', targets?.map(({ type, url }) => {
      const parsed = URL.canParse(url) ? new URL(url) : null;
      return [type, parsed ? `${parsed.protocol}//${parsed.host}` : 'no URL'];
    }) ?? []);
    throw error;
  });
  page = await connect(target.webSocketDebuggerUrl);
  const before = await until('Extensions controls', async () => {
    const state = await readPage(page);
    return state.ready && state;
  });
  assert.equal(before.developer, false, 'A clean profile must start with Developer mode off.');
  assert(!before.entries.some(item => item.name === manifest.name), 'The extension must not be installed at startup.');
  console.log('Native address-bar input opened Extensions; Developer mode was off; extension absent.');
  await focus(page, 'devMode');
  await native('space');
  await until('Developer mode on and Load unpacked visible', async () => {
    const state = await readPage(page);
    return state.developer && state.loadVisible;
  });
  await savePage(page, 'developer-mode.png');
  await focus(page, 'loadUnpacked');
  await native('space');
  console.log(await native('picker', path.join(evidence, 'folder-picker.png')));
  await native('choose', unpacked, path.join(evidence, 'folder-selected.png'));
  const installed = await until('the chosen extension in the manager', async () => {
    const state = await readPage(page);
    if (state.loadError) throw new Error(`Chrome's extension load error: ${state.loadError}`);
    return state.entries.find(item => item.name === manifest.name);
  }).catch(async error => {
    await savePage(page, 'install-not-observed.png');
    throw error;
  });
  assert.equal(installed.version, manifest.version);
  assert.equal(installed.enabled, true);
  await savePage(page, 'extension-enabled.png');
  console.log(`Native folder selection returned; ${installed.name} ${installed.version} is enabled.`);

  await native('url', 'https://www.rfc-editor.org/rfc/rfc9110.html');
  const readingTarget = await until('public reading page', async () => (await listTargets()).find(tab => tab.url?.startsWith('https://www.rfc-editor.org/rfc/rfc9110.html'))).catch(async error => {
    console.log('Navigation diagnostic:', (await listTargets()).map(({type, url}) => ({type, url})));
    await savePage(page, 'navigation-not-observed.png');
    throw error;
  });
  const reader = await connect(readingTarget.webSocketDebuggerUrl);
  const evaluate = async expression => {
    const {result, exceptionDetails} = await reader.read('Runtime.evaluate', {expression, returnByValue:true, awaitPromise:true});
    if (exceptionDetails) throw new Error('Reading page evaluation failed');
    return result.value;
  };
  const overlay = `Array.from(document.documentElement.children).some(e => e.getAttribute('aria-hidden') === 'true' && e.style.position === 'fixed' && e.style.pointerEvents === 'none')`;
  await until('reading page loaded', async () => (await evaluate('document.title')).includes('RFC 9110'));
  assert.equal(await evaluate(overlay), false, 'Paper must start off');
  await savePage(reader, 'reading-before.png');
  await native('action', 'MattePulp');
  await until('paper shown after native toolbar click', async () => await evaluate(overlay));
  await savePage(reader, 'reading-paper.png');
  await native('action', '已显示当前页纸层');
  await until('paper hidden after second native toolbar click', async () => !(await evaluate(overlay)));
  console.log('Native toolbar clicks switched paper on and off on the reading page.');
  await native('action', '已关闭当前页纸层');
  await until('paper on for interaction', async () => await evaluate(overlay));
  const text = await evaluate(`(()=>{const e=document.querySelector('h1'),r=e.getBoundingClientRect();return {x:r.x+2,y:r.y+r.height/2,end:r.right-2}})()`);
  await reader.read('Input.dispatchMouseEvent', {type:'mousePressed', x:text.x, y:text.y, button:'left', clickCount:1});
  await reader.read('Input.dispatchMouseEvent', {type:'mouseMoved', x:text.end, y:text.y, button:'left', buttons:1});
  await reader.read('Input.dispatchMouseEvent', {type:'mouseReleased', x:text.end, y:text.y, button:'left', clickCount:1});
  assert((await evaluate('getSelection().toString()')).length > 0, 'Text selection must work through paper');
  const scrollBefore = await evaluate('scrollY');
  await reader.read('Input.dispatchMouseEvent', {type:'mouseWheel',x:500,y:500,deltaX:0,deltaY:400});
  await until('reading page scrolled', async () => (await evaluate('scrollY')) > scrollBefore);
  const link = await evaluate(`(()=>{const e=[...document.querySelectorAll('a[href]')].find(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&r.top>=0&&r.bottom<innerHeight});if(!e)return null;const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,href:e.href,hit:document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===e}})()`);
  assert(link?.hit, 'A visible reading link must remain clickable');
  await reader.read('Input.dispatchMouseEvent', {type:'mousePressed',x:link.x,y:link.y,button:'left',clickCount:1});
  await reader.read('Input.dispatchMouseEvent', {type:'mouseReleased',x:link.x,y:link.y,button:'left',clickCount:1});
  await until('link navigation', async () => (await evaluate('location.href')) === link.href);
  console.log('Text selection, scrolling and a native-pointer link click passed.');
  await native('url', 'https://www.rfc-editor.org/rfc/rfc9110.html');
  await until('reading page after navigation', async () => (await listTargets()).find(t => t.url?.startsWith('https://www.rfc-editor.org/rfc/rfc9110.html')));
  await until('paper remains off after navigation', async () => !(await evaluate(overlay)));
  reader.close();
  page.close(); page = undefined;
  await native('close');
  await exited;
  await rm(path.join(profile, 'DevToolsActivePort'), {force:true});
  browser = spawn(chrome, [`--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-sync', '--lang=en-US', '--remote-debugging-port=0', '--use-mock-keychain', 'about:blank'], {stdio:'ignore'});
  exited = new Promise((resolve,reject) => {browser.once('exit',resolve); browser.once('error',reject);});
  const newPort = await until('restarted browser', async () => Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => ''))?.split('\n')[0]));
  const restartedTargets = async () => (await fetch(`http://127.0.0.1:${newPort}/json/list`)).json();
  await until('restarted browser window', async () => (await restartedTargets()).some(t=>t.type==='page'), 25000);
  await native('open');
  const managerTarget = await until('extension manager after restart', async () => (await restartedTargets()).find(t=>t.url?.replace(/\/$/,'')===extensions.slice(0,-1)));
  page = await connect(managerTarget.webSocketDebuggerUrl);
  const state = await until('extension preserved after restart', async () => (await readPage(page)).entries.find(i=>i.name===manifest.name && i.version===manifest.version && i.enabled));
  assert(state, 'Candidate remains enabled after restart');
  console.log('Candidate remains enabled after full Chrome restart.');
  await native('url', 'https://www.rfc-editor.org/rfc/rfc9110.html');
  const reopenedTarget = await until('reading page after restart', async () => (await restartedTargets()).find(t=>t.url?.startsWith('https://www.rfc-editor.org/rfc/rfc9110.html')));
  const reopened = await connect(reopenedTarget.webSocketDebuggerUrl);
  const reopenedState = async () => (await reopened.read('Runtime.evaluate', {expression:overlay,returnByValue:true})).result.value;
  assert.equal(await reopenedState(), false, 'Paper remains off after restart');
  await native('action', 'MattePulp');
  await until('paper available after restart', reopenedState);
  await savePage(reopened, 'paper-after-restart.png');
  reopened.close();
  await native('open');
  await until('manager after reading', async () => (await readPage(page)).ready);
  console.log('Native toolbar still enables paper after restart.');
  const removeInstalled = async () => {
    await focus(page, 'removeButton');
    await native('space');
    await native('confirm');
    await until('extension removed', async () => !(await readPage(page)).entries.some(i=>i.name===manifest.name));
  };
  const loadDirectory = async (dir, expectedVersion) => {
    await focus(page, 'loadUnpacked');
    await native('space');
    await native('picker', path.join(evidence, `picker-${expectedVersion}.png`));
    await native('choose', path.resolve(dir), path.join(evidence, `selected-${expectedVersion}.png`));
    const item = await until('extension installed', async () => (await readPage(page)).entries.find(i=>i.name===manifest.name && i.version===expectedVersion && i.enabled));
    assert(item);
  };
  await removeInstalled();
  await loadDirectory(oldDirectory, '0.1.1');
  await removeInstalled();
  page.close(); page = undefined;
  await native('close'); await exited;
  await rm(path.join(profile, 'DevToolsActivePort'), {force:true});
  browser = spawn(chrome, [`--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-sync', '--lang=en-US', '--remote-debugging-port=0', '--use-mock-keychain', 'about:blank'], {stdio:'ignore'});
  exited = new Promise((resolve,reject) => {browser.once('exit',resolve); browser.once('error',reject);});
  const cleanPort = await until('browser after old extension removal', async () => Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => ''))?.split('\n')[0]));
  const cleanTargets = async () => (await fetch(`http://127.0.0.1:${cleanPort}/json/list`)).json();
  await until('clean browser window', async () => (await cleanTargets()).some(t=>t.type==='page'), 25000);
  await native('open');
  const cleanManager = await until('manager after old extension removal', async () => (await cleanTargets()).find(t=>t.url?.replace(/\/$/,'')===extensions.slice(0,-1)));
  page = await connect(cleanManager.webSocketDebuggerUrl);
  assert(!(await readPage(page)).entries.some(i=>i.name===manifest.name), 'Old source extension must stay removed');
  await loadDirectory(unpacked, manifest.version);
  await savePage(page, 'candidate-after-old-removal.png');
  console.log('Old source extension was removed, Chrome restarted, and candidate installed again.');

} catch (error) {
  console.error(error.message);
  throw error;
} finally {
  page?.close();
  try {
    if (browser.pid && browser.exitCode === null && browser.signalCode === null) {
      try {
        await native('close');
      } catch (error) {
        browser.kill('SIGKILL');
        throw error;
      }
    }
  } finally {
    await exited;
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
    console.log('Isolated Chrome exited and its temporary profile was removed.');
  }
}
