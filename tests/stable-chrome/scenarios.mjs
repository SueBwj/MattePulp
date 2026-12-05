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
const [directory, evidenceDirectory, scenario, oldDirectory] = process.argv.slice(2);
assert(['reading', 'restart', 'old-source'].includes(scenario), 'Expected an approved scenario');
assert(oldDirectory, 'Expected prior source extension');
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
  const args = mac ? [path.join(here, 'scenarios.applescript')] : ['-NoProfile', '-File', path.join(here, 'windows.ps1')];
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
  console.log(`Native folder selection returned; ${installed.name} ${installed.version} is enabled. Manager data: ${JSON.stringify(installed)}`);

  const observe = async label => {
    const info = await native('observe', path.join(evidence, `${label}.png`));
    await writeFile(path.join(evidence, `${label}.txt`), info);
  };
  const readTarget = async (list) => {
    const target = await until('public reading page', async () => (await list()).find(t => t.url?.startsWith('https://www.rfc-editor.org/rfc/rfc9110.html')));
    return connect(target.webSocketDebuggerUrl);
  };
  const evaluate = async (connection, expression) => {
    const {result, exceptionDetails} = await connection.read('Runtime.evaluate', {expression, returnByValue:true, awaitPromise:true});
    if (exceptionDetails) throw new Error('Reading page evaluation failed');
    return result.value;
  };
  const overlay = `Array.from(document.documentElement.children).some(e => e.getAttribute('aria-hidden') === 'true' && e.style.position === 'fixed' && e.style.pointerEvents === 'none')`;
  const restart = async () => {
    page?.close(); page = undefined;
    await native('close'); await exited;
    await rm(path.join(profile, 'DevToolsActivePort'), {force:true});
    browser = spawn(chrome, [`--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-sync', '--lang=en-US', '--remote-debugging-port=0', '--use-mock-keychain', 'about:blank'], {stdio:'ignore'});
    exited = new Promise((resolve,reject) => {browser.once('exit',resolve); browser.once('error',reject);});
    const newPort = await until('restarted browser', async () => Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => ''))?.split('\n')[0]));
    const list = async () => (await fetch(`http://127.0.0.1:${newPort}/json/list`)).json();
    await until('restarted browser window', async () => (await list()).some(t => t.type === 'page'), 25000);
    await native('open');
    const manager = await until('manager after restart', async () => (await list()).find(t => t.url?.replace(/\/$/,'') === extensions.slice(0,-1)));
    page = await connect(manager.webSocketDebuggerUrl);
    await until('manager controls after restart', async () => (await readPage(page)).ready);
    return list;
  };
  const readAndClick = async list => {
    await native('url', 'https://www.rfc-editor.org/rfc/rfc9110.html');
    const reading = await readTarget(list);
    await until('reading page ready', async () => (await evaluate(reading, 'document.title')).includes('RFC 9110'));
    assert.equal(await evaluate(reading, overlay), false, 'Paper starts off');
    await observe(`${scenario}-toolbar-before`);
    try {
      await native('action', 'MattePulp');
      await until('paper shown by native toolbar', async () => await evaluate(reading, overlay));
    } finally {
      await observe(`${scenario}-toolbar-after`);
    }
    return reading;
  };
  if (scenario === 'reading') {
    const reading = await readAndClick(listTargets);
    await native('selectall');
    assert((await evaluate(reading, 'getSelection().toString()')).length > 100, 'Native Select All must select reading text through the paper');
    await native('pagedown');
    await until('native page scroll', async () => (await evaluate(reading, 'scrollY')) > 0);
    let link;
    for (let i=0; i<100; i++) {
      await native('tab');
      link = await evaluate(reading, `(()=>{const e=document.activeElement;return e?.tagName === 'A' && e.href ? e.href : ''})()`);
      if (link) break;
    }
    assert(link, 'Native Tab must focus a link');
    const original = await evaluate(reading, 'location.href');
    assert.notEqual(link, original, 'The focused link must navigate somewhere');
    await native('enter');
    await until('native link navigation', async () => (await evaluate(reading, 'location.href')) !== original);
    await observe('reading-after-link');
    console.log('Reading interaction passed: native select all, Page Down and focused link activation.');
    reading.close();
  } else if (scenario === 'restart') {
    const list = await restart();
    const preserved = (await readPage(page)).entries.find(i => i.name === manifest.name && i.version === manifest.version && i.enabled);
    assert(preserved, 'Candidate must remain enabled after full browser exit and restart');
    const reading = await readAndClick(list);
    console.log('Candidate remained enabled and native toolbar enabled paper after full browser restart.');
    reading.close();
  } else {
    const removeInstalled = async () => {
      await focus(page, 'removeButton'); await native('space');
      await observe('remove-confirmation');
      await native('enter');
      await until('extension removed', async () => !(await readPage(page)).entries.some(i => i.name === manifest.name));
    };
    const loadDirectory = async (dir, expectedVersion) => {
      await focus(page, 'loadUnpacked'); await native('space');
      await native('picker', path.join(evidence, `picker-${expectedVersion}.png`));
      await native('choose', path.resolve(dir), path.join(evidence, `selected-${expectedVersion}.png`));
      const item = await until('extension installed', async () => (await readPage(page)).entries.find(i => i.name === manifest.name && i.version === expectedVersion && i.enabled));
      assert(item);
    };
    await removeInstalled();
    await loadDirectory(oldDirectory, '0.1.1');
    await removeInstalled();
    await restart();
    assert(!(await readPage(page)).entries.some(i => i.name === manifest.name), 'Old extension remains removed after restart');
    await loadDirectory(unpacked, manifest.version);
    await savePage(page, 'candidate-after-old-removal.png');
    console.log('Prior source version removed; Chrome fully restarted; candidate installed via native picker.');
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
