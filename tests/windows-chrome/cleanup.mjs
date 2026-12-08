import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, readFile, rm, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {connect} from 'node:net';

const chrome = process.argv[2];
assert(chrome, 'Usage: node cleanup.mjs CHROME');
const dir = await mkdtemp(join(tmpdir(), 'mattepulp-cleanup-check-'));
const pidFile = join(dir, 'browser.pid');
const profileFile = join(dir, 'profile.txt');
const portFile = join(dir, 'fixture.port');
let browserPid, profile;
try {
  const child = spawn(process.execPath, [fileURLToPath(new URL('./extension.mjs', import.meta.url)), chrome, resolve(dir, 'evidence')], {
    env: {...process.env, MATTEPULP_PIDFILE: pidFile, MATTEPULP_PROFILE_FILE: profileFile, MATTEPULP_FIXTURE_PORT_FILE: portFile, MATTEPULP_TEST_FAIL_AFTER_START: '1'},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', bytes => { output += bytes; });
  child.stderr.on('data', bytes => { output += bytes; });
  const timer = setTimeout(() => child.kill(), 45000);
  let code, signal;
  try { [code, signal] = await once(child, 'exit'); } finally { clearTimeout(timer); }
  browserPid = Number(await readFile(pidFile, 'utf8'));
  profile = await readFile(profileFile, 'utf8');
  assert(Number.isInteger(browserPid) && browserPid > 0, 'The test must observe a real browser process');
  assert.equal(signal, null, 'The test driver must exit without being killed');
  assert.notEqual(code, 0, 'The deliberate early failure must fail the journey');
  assert.match(output, /Requested early failure after browser startup/);
  assert.throws(() => process.kill(browserPid, 0), {code: 'ESRCH'}, 'The browser process must exit');
  await rm(pidFile);
  browserPid = undefined;
  await assert.rejects(stat(profile), {code: 'ENOENT'}, 'The temporary profile must be removed');
  const port = Number(await readFile(portFile, 'utf8'));
  assert(port > 0 && port < 65536);
  await new Promise((resolveCheck, reject) => {
    const socket = connect({host: '127.0.0.1', port});
    socket.setTimeout(2000, () => { socket.destroy(); reject(Error('Fixture listener check timed out')); });
    socket.on('connect', () => { socket.destroy(); reject(Error('Fixture listener remains open')); });
    socket.on('error', error => error.code === 'ECONNREFUSED' ? resolveCheck() : reject(error));
  });
  console.log('Early failure closed the browser process, removed its temporary profile and closed the fixture listener.');
} finally {
  if (!browserPid) {
    try { browserPid = Number(await readFile(pidFile, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  if (!profile) {
    try { profile = await readFile(profileFile, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  if (browserPid) {
    try { process.kill(browserPid); } catch (error) { if (error.code !== 'ESRCH') throw error; }
  }
  if (profile) await rm(profile, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
  await rm(dir, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
}
