import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const config = require('../electron-builder.universal.cjs');

test('Windows 安装包保留程序资源版本编辑，未配证书时仅跳过签名', () => {
  assert.notEqual(config.win.signAndEditExecutable, false, '不能连同资源编辑一起禁用，否则程序文件属性仍显示 Electron 版本');
  assert.equal(config.win.signExecutable, false);
});