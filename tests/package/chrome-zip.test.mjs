import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('PR #20: the committed Chrome ZIP preserves the package contract',
  { skip: !['win32', 'darwin'].includes(process.platform) && 'System PNG decoder requires macOS or Windows' }, () => {
  execFileSync(process.platform === 'win32' ? 'python' : 'python3',
    [fileURLToPath(new URL('./test_chrome_zip.py', import.meta.url))], { stdio: 'inherit' });
});
