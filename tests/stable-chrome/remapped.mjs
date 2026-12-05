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
const [directory, evidenceDirectory, scenario, candidateDirectory] = process.argv.slice(2);
assert(['reading', 'old-source'].includes(scenario));
assert(candidateDirectory);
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
  const args = mac ? [path.join(here, 'remapped.applescript')] : ['-NoProfile', '-File', path.join(here, 'windows.ps1')];
  return exec(program, [...args, action, String(browser.pid), argument, detail], { timeout: 60000 })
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
          enabled: item.shadowRoot?.getElementById('enableToggle')?.checked, pinned: item.data.pinnedToToolbar ?? null,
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
  ...(mac ? ['--use-mock-keychain', '--force-renderer-accessibility'] : ['--force-renderer-accessibility']), 'about:blank',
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
  console.log(`Native folder selection returned; ${installed.name} ${installed.version} is enabled. Manager data: ${JSON.stringify(installed)}`);

  const observe = async name => {
    const info = await native('observe', path.join(evidence, `${name}.png`));
    await writeFile(path.join(evidence, `${name}.txt`), info);
    return info;
  };
  if (scenario === 'reading') {
    await native('url', 'https://www.rfc-editor.org/rfc/rfc9110.html');
    const readingTarget = await until('public reading page', async () => (await listTargets()).find(t=>t.url?.startsWith('https://www.rfc-editor.org/rfc/rfc9110.html')));
    const reader = await connect(readingTarget.webSocketDebuggerUrl);
    const evaluate = async expression => {
      const {result, exceptionDetails} = await reader.read('Runtime.evaluate', {expression, returnByValue:true, awaitPromise:true});
      if (exceptionDetails) throw new Error('Page read failed');
      return result.value;
    };
    const geometry = await until('rendered visible body text', async () => await evaluate(`(()=>{for(const p of document.querySelectorAll('p')){const n=[...p.childNodes].find(n=>n.nodeType===3&&n.textContent.trim().length>30);if(!n)continue;const r=document.createRange();r.selectNodeContents(n);const rects=[...r.getClientRects()].filter(b=>b.width>40&&b.height>5&&b.top>=0&&b.bottom<innerHeight&&b.left>=0&&b.right<innerWidth);if(!rects.length)continue;const b=rects[0];const a=document.elementFromPoint(b.left+3,b.top+b.height/2);const z=document.elementFromPoint(b.right-3,b.top+b.height/2);if(!a||!z||a.closest('p')!==p||z.closest('p')!==p)continue;return {text:n.textContent.trim(),x:b.x,y:b.y,width:b.width,height:b.height,vw:innerWidth,vh:innerHeight}}return null})()`));
    const title = await evaluate('document.title');
    const sample = geometry.text.slice(0, 20);
    assert(!title.includes('|') && !sample.includes('|') && sample.length >= 10, 'Native mapping text must be unambiguous');
    const spec = [title,sample,geometry.x,geometry.y,geometry.width,geometry.height,geometry.vw,geometry.vh].join('|');
    await observe('reading-before-map');
    const beforeWindow = await native('window-bounds');
    const bounds = (await native('web-map', spec, path.join(evidence, 'native-map.txt'))).split(',').map(Number);
    assert.equal(bounds.length, 4);
    const [wx,wy,ww,wh] = bounds;
    assert(Math.abs(ww-geometry.vw)<5 && Math.abs(wh-geometry.vh)<5, 'Native web-area and DOM viewport dimensions must agree');
    assert(geometry.x>=0 && geometry.y>=0 && geometry.x+geometry.width<=ww && geometry.y+geometry.height<=wh, 'Body text must be inside the native web area');
    console.log('Verified visible body text and native web bounds:', JSON.stringify({geometry,bounds}));
    const overlay = `Array.from(document.documentElement.children).some(e => e.getAttribute('aria-hidden') === 'true' && e.style.position === 'fixed' && e.style.pointerEvents === 'none')`;
    assert.equal(await evaluate(overlay), false, 'Paper must start off');
    await observe('reading-before-action');
    try {
      await native('action', 'MattePulp');
      await until('paper displayed by native toolbar', async () => await evaluate(overlay));
    } finally {
      await observe('reading-after-action');
    }
    await observe('reading-before-drag');
    assert.equal(await native('window-bounds'), beforeWindow, 'Test window must remain in place');
    assert.equal(await native('web-map', spec, path.join(evidence, 'native-map-before-drag.txt')), bounds.join(','), 'Native body mapping must still match before dragging');
    const x1=wx+geometry.x+2, y=wy+geometry.y+geometry.height/2, x2=wx+geometry.x+geometry.width-2;
    assert(x2>x1+10, 'Body text must have enough width for drag');
    await exec(path.join(here,'native-pointer'), [String(browser.pid),'drag',String(x1),String(y),String(x2),String(y)]);
    const selected=await evaluate('getSelection().toString()');
    assert(selected.trim().length>2 && geometry.text.includes(selected.trim()), 'Native drag must select the known body text');
    await observe('reading-selected');
    const oldScroll=await evaluate('scrollY');
    await native('pagedown');
    await until('native scroll', async () => (await evaluate('scrollY'))>oldScroll);
    const link = await until('visible reading link', async () => await evaluate(`(()=>{const e=[...document.querySelectorAll('a[href]')].find(e=>{const r=e.getBoundingClientRect();return r.width>10&&r.height>5&&r.left>=0&&r.right<innerWidth&&r.top>=0&&r.bottom<innerHeight&&e.href!==location.href});if(!e)return null;const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,href:e.href,hit:document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===e}})()`));
    assert(link.hit && link.x<ww && link.y<wh, 'Visible link must be hit-testable inside native area');
    const original=await evaluate('location.href');
    assert.equal(await native('window-bounds'), beforeWindow, 'Test window must remain in place before link input');
    await exec(path.join(here,'native-pointer'), [String(browser.pid),'click',String(wx+link.x),String(wy+link.y),String(wx+link.x),String(wy+link.y)]);
    await until('link navigation', async () => (await evaluate('location.href'))!==original);
    await observe('reading-after-link');
    console.log('Native pointer selected known text, Page Down scrolled, and native pointer activated a link.');
    reader.close();
  } else {
    assert.equal(installed.version, '0.1.1');
    await observe('old-card-before');
    try {
      console.log(await native('old-remove', manifest.name, path.join(evidence, 'old-confirmation.png')));
      await until('old extension absent', async () => !(await readPage(page)).entries.some(i=>i.name===manifest.name && i.version==='0.1.1'));
    } finally {
      await observe('old-card-after');
    }
    page.close(); page=undefined; await native('close'); await exited;
    await rm(path.join(profile, 'DevToolsActivePort'), {force:true});
    browser=spawn(chrome,[`--user-data-dir=${profile}`,'--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-sync','--lang=en-US','--remote-debugging-port=0','--use-mock-keychain','--force-renderer-accessibility','about:blank'],{stdio:'ignore'});
    exited=new Promise((resolve,reject)=>{browser.once('exit',resolve);browser.once('error',reject)});
    const port=await until('restarted browser',async()=>Number((await readFile(path.join(profile,'DevToolsActivePort'),'utf8').catch(()=>''))?.split('\n')[0]));
    const list=async()=>(await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    await until('restarted browser window',async()=>(await list()).some(t=>t.type==='page'),25000);
    await native('open');
    const manager=await until('manager after restart',async()=>(await list()).find(t=>t.url?.replace(/\/$/,'')===extensions.slice(0,-1)));
    page=await connect(manager.webSocketDebuggerUrl);
    await until('manager ready',async()=>(await readPage(page)).ready);
    assert(!(await readPage(page)).entries.some(i=>i.name===manifest.name),'Old extension remains absent after full restart');
    await focus(page,'loadUnpacked'); await native('space');
    await native('picker',path.join(evidence,'candidate-picker.png'));
    await native('choose',path.resolve(candidateDirectory),path.join(evidence,'candidate-selected.png'));
    const candidate=await until('candidate installed',async()=>(await readPage(page)).entries.find(i=>i.name===manifest.name&&i.version==='0.1.3'&&i.enabled));
    assert(candidate);
    await savePage(page,'candidate-after-old.png');
    console.log('Old source 0.1.1 removed via native confirmation, Chrome restarted, and candidate 0.1.3 installed via native picker.');
  }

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
