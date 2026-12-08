import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';

// The published 0.1.4 ZIP lacks the paper controls (MATT-87).
test('the committed candidate has a newer version than the published control-free ZIP', () => {
  const manifest = JSON.parse(execFileSync('git', ['show', 'HEAD:extension/manifest.json'], {encoding: 'utf8'}));
  const candidate = manifest.version.split('.').map(Number);
  const published = [0, 1, 4];
  assert(candidate.length <= 4 && candidate.every(Number.isInteger));
  const difference = candidate.findIndex((part, index) => part !== (published[index] ?? 0));
  assert(difference !== -1 && candidate[difference] > (published[difference] ?? 0),
    `candidate ${manifest.version} must be newer than published 0.1.4`);
});
