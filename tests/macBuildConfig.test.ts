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

test('PR 构建仅允许无凭据 ad-hoc 签名，常规 CI 不持有发布权限', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const yaml = require('js-yaml');
  const text = fs.readFileSync(path.resolve('.github/workflows/macos.yml'), 'utf8');
  const workflow = yaml.load(text);
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.ok(Object.hasOwn(workflow.on, 'pull_request'));
  assert.equal(Object.hasOwn(workflow.on, 'pull_request_target'), false);
  assert.equal(workflow.jobs.macos.env.CSC_IDENTITY_AUTO_DISCOVERY, 'false');
  assert.equal(workflow.jobs.macos.env.CSC_FOR_PULL_REQUEST, 'true');
  assert.equal(macConfig.mac.identity, '-');
  assert.equal(text.includes('secrets.'), false);
});

test('Windows 与 Mac CI 使用一致的固定 Node 修复版本，禁止浮动缓存命中24.19', () => {
  const fs = require('node:fs');
  const yaml = require('js-yaml');
  const versions = ['.github/workflows/macos.yml', '.github/workflows/ci.yml'].map(file => {
    const workflow = yaml.load(fs.readFileSync(file, 'utf8'));
    return Object.values(workflow.jobs).flatMap((job: any) => job.steps)
      .find((step: any) => step.uses?.startsWith('actions/setup-node@')).with['node-version'];
  });
  assert.deepEqual(versions, ['24.23.0', '24.23.0']);
});
