import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

test('网页展示入口连同本地模型运行器可通过类型检查', { timeout: 65000 }, () => {
  const result = spawnSync(process.execPath, [
    path.resolve('node_modules/typescript/bin/tsc'), '--noEmit', '-p', path.resolve('web-live/tsconfig.json'),
  ], { encoding: 'utf8', timeout: 60000, windowsHide: true });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
