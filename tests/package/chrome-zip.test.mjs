import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('Chrome ZIPs from HEAD and the working tree preserve the package contract', () => {
  const python = process.env.MATTEPULP_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  execFileSync(python, [fileURLToPath(new URL('./test_chrome_zip.py', import.meta.url))], {stdio: 'inherit'});
});
