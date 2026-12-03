import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const packageJson = require('../package.json');
const windowsConfig = require('../electron-builder.universal.cjs');
const originalBuild = structuredClone(packageJson.build);
const originalWindowsConfig = structuredClone(windowsConfig);
const macConfig = require('../electron-builder.mac.cjs');
const { expandMacro } = require('app-builder-lib/out/util/macroExpander');

test('Mac 构建复用应用配置且不修改 Windows 配置', () => {
  assert.deepEqual(packageJson.build, originalBuild);
  assert.deepEqual(windowsConfig, originalWindowsConfig);
  for (const key of ['appId', 'productName', 'asar', 'asarUnpack', 'npmRebuild', 'electronDist']) {
    assert.deepEqual(macConfig[key], originalBuild[key]);
  }
  assert.equal(macConfig.directories.output, 'release/mac');
  assert.equal('win' in macConfig, false);
  assert.equal('nsis' in macConfig, false);
  assert.deepEqual(macConfig.electronFuses, originalWindowsConfig.electronFuses);
  assert.deepEqual(macConfig.electronFuses, {
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
  });
});

test('Mac 包排除本机管理员授权实现并启用远程授权', () => {
  assert.deepEqual(macConfig.files, [...originalBuild.files,
    '!dist-electron/services/authService.js',
    '!dist-electron/services/authService.js.map']);
  assert.equal(macConfig.extraMetadata.authMode, 'remote');
});

test('内部签名与两个架构的 DMG 文件名', () => {
  assert.equal(macConfig.mac.identity, '-');
  assert.equal(macConfig.mac.hardenedRuntime, false);
  assert.deepEqual(macConfig.mac.target, ['dmg', 'dir']);
  const names = ['arm64', 'x64'].map(arch => expandMacro(macConfig.mac.artifactName, arch,
    { version: packageJson.version }, { ext: 'dmg' }));
  assert.deepEqual(names, [
    `video-remix-ai-assistant-${packageJson.version}-arm64.dmg`,
    `video-remix-ai-assistant-${packageJson.version}-x64.dmg`,
  ]);
});
