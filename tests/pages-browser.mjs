import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// Serve exactly the project subpath, so root-relative assets cannot pass by accident.
export async function withSite(run) {
  const requests = [];
  const blocked = new Set();
  const types = {html: 'text/html', css: 'text/css', js: 'text/javascript', png: 'image/png'};
  const server = createServer((req, res) => {
    const name = /^\/MattePulp\/([\w.-]*)$/.exec(req.url)?.[1] ?? '';
    const file = req.url === '/MattePulp/' ? 'index.html' : name;
    requests.push(req.url);
    const type = types[file.split('.').at(-1)];
    try {
      if (!type || blocked.has(file)) throw Error('Not served');
      const data = readFileSync(new URL(`../target/pages/MattePulp/${file}`, import.meta.url));
      res.writeHead(200, {'Content-Type': type, 'Cache-Control': 'no-store'}).end(data);
    } catch {
      res.writeHead(404).end();
    }
  });
  const profile = mkdtempSync(join(tmpdir(), 'pages-chrome-'));
  const chrome = spawn(process.env.CHROME || 'google-chrome', [
    `--user-data-dir=${profile}`, '--headless=new', '--use-mock-keychain', '--no-first-run',
    '--disable-background-networking', '--disable-sync', '--remote-debugging-pipe', 'about:blank',
  ], {stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe']});
  const exited = once(chrome, 'close');
  try {
    await once(chrome, 'spawn');
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}/MattePulp/`;
    const pending = new Map();
    let buffer = '', id = 0, sessionId;
    chrome.stdio[4].setEncoding('utf8').on('data', data => {
      const messages = (buffer + data).split('\0');
      buffer = messages.pop();
      for (const raw of messages) {
        const message = JSON.parse(raw);
        pending.get(message.id ?? message.method)?.(message);
      }
    });
    function response(key, label = key) {
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(Error(`Chrome timeout: ${label}`)), 15000);
        pending.set(key, message => {
          clearTimeout(timeout);
          pending.delete(key);
          if (message.error) reject(Error(message.error.message));
          else resolve(message.result);
        });
      });
    }
    function call(method, params = {}) {
      const result = response(++id, params.expression || method);
      chrome.stdio[3].write(JSON.stringify({id, method, params, sessionId}) + '\0');
      return result;
    }
    const {targetId} = await call('Target.createTarget', {url: 'about:blank'});
    ({sessionId} = await call('Target.attachToTarget', {targetId, flatten: true}));
    await call('Page.enable');
    async function open(path = '') {
      await Promise.all([response('Page.loadEventFired'), call('Page.navigate', {url: url + path})]);
    }
    async function evaluate(expression) {
      const result = await call('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true});
      if (result.exceptionDetails) throw Error(result.exceptionDetails.exception.description);
      return result.result.value;
    }
    await run({call, evaluate, open, requests, blocked});
  } finally {
    server.close();
    if (chrome.pid) {
      chrome.kill();
      await exited;
    }
    rmSync(profile, {recursive: true, force: true});
  }
}
