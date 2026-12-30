import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const { verifySource, verifyProtection, verifyRemote } = require('../scripts/macSigningGate.cjs');
const { signingPaths, verifyIdentity, verifySignature, acceptedSubmission } = require('../scripts/macSigning.cjs');
const sha = 'a'.repeat(40);
const source = { GITHUB_REPOSITORY: 'Keyou430/-AI-', GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_REF: 'refs/heads/compat/macos', GITHUB_SHA: sha, CANDIDATE_SHA: sha,
  CANDIDATE_VERSION: '2.1.3', MAC_SIGNING_ENABLED: 'true' };
const protection = { name: 'macos-signing', protection_rules: [{ type: 'required_reviewers',
  prevent_self_review: true, reviewers: [{ type: 'User', reviewer: { id: 1 } }] }],
  deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } };
const policies = { total_count: 1, branch_policies: [{ name: 'compat/macos', type: 'branch' }] };

test('签名仅接受原始仓库、人工触发、明确新版本与固定完整提交', () => {
  assert.doesNotThrow(() => verifySource(source, '2.1.3', sha));
  for (const [key, value] of Object.entries({ GITHUB_REPOSITORY: 'fork/repo', GITHUB_EVENT_NAME: 'pull_request',
    GITHUB_REF: 'refs/heads/main', GITHUB_SHA: 'b'.repeat(40), CANDIDATE_SHA: 'main; echo injected',
    CANDIDATE_VERSION: '2.1.2', MAC_SIGNING_ENABLED: '' })) {
    assert.throws(() => verifySource({ ...source, [key]: value }, '2.1.3', sha), key);
  }
  assert.throws(() => verifySource({ ...source, CANDIDATE_VERSION: '2.1.2' }, '2.1.2', sha));
  assert.throws(() => verifySource({ ...source, CANDIDATE_VERSION: '2.1.3-beta.1' }, '2.1.3-beta.1', sha));
  assert.throws(() => verifySource(source, '2.1.3', 'b'.repeat(40)));
});

test('Environment 自动创建或审批缺失时拒绝，不把名称当成保护', () => {
  verifyProtection(protection, policies);
  assert.throws(() => verifyProtection({ ...protection, protection_rules: [] }, policies));
  assert.throws(() => verifyProtection({ ...protection, protection_rules: [{ type: 'required_reviewers',
    prevent_self_review: false, reviewers: [{}] }] }, policies));
  assert.throws(() => verifyProtection({ ...protection, deployment_branch_policy: null }, policies));
  for (const policy of [{ name: '*', type: 'branch' }, { name: 'compat/macos', type: 'tag' }]) {
    assert.throws(() => verifyProtection(protection, { total_count: 1, branch_policies: [policy] }));
  }
  assert.throws(() => verifyProtection(protection, { ...policies, total_count: 101 }));
});

test('远端门禁拒绝审批期间提交变化、API 故障和缺少令牌', async () => {
  const calls: string[] = [];
  const request = async (url: string, options: any) => {
    calls.push(url);
    assert.equal(options.redirect, 'error');
    return { ok: true, json: async () => url.includes('/git/ref/') ? { object: { sha } }
      : url.includes('deployment-branch-policies') ? policies : protection };
  };
  await verifyRemote({ ...source, GH_TOKEN: 'test-token-not-real' }, request);
  assert.equal(calls.length, 3);
  assert.ok(calls.every(url => url.startsWith('https://api.github.com/repos/Keyou430/-AI-/')));
  await assert.rejects(() => verifyRemote(source, request));
  await assert.rejects(() => verifyRemote({ ...source, GH_TOKEN: 'test' }, async () => ({ ok: false })));
  await assert.rejects(() => verifyRemote({ ...source, GH_TOKEN: 'test' }, async () => ({ ok: true,
    json: async () => ({ object: { sha: 'b'.repeat(40) } }) })));
});

test('临时钥匙串限制在本轮运行的 RUNNER_TEMP 内', () => {
  const env = { RUNNER_TEMP: path.resolve('release/test-temp'), GITHUB_RUN_ID: '123',
    GITHUB_RUN_ATTEMPT: '1', CANDIDATE_ARCH: 'arm64' };
  const locations = signingPaths(env);
  assert.equal(path.dirname(locations.directory), env.RUNNER_TEMP);
  assert.equal(path.dirname(locations.keychain), locations.directory);
  for (const bad of [{ GITHUB_RUN_ID: '../elsewhere' }, { CANDIDATE_ARCH: '../../' },
    { GITHUB_RUN_ATTEMPT: '' }, { RUNNER_TEMP: 'relative/path' }]) {
    assert.throws(() => signingPaths({ ...env, ...bad }));
  }
});

test('证书必须是唯一有效 Developer ID Application 且属于正确团队', () => {
  const identity = 'A'.repeat(40);
  const text = '1) ' + identity + ' "Developer ID Application: Test (ABCDE12345)"\n1 valid identities found';
  assert.equal(verifyIdentity(text, 'ABCDE12345'), identity);
  assert.throws(() => verifyIdentity(text, 'OTHER12345'));
  assert.throws(() => verifyIdentity(text + '\n' + text, 'ABCDE12345'));
  assert.throws(() => verifyIdentity(text.replace('Developer ID Application', 'Apple Development'), 'ABCDE12345'));
  assert.throws(() => verifyIdentity('0 valid identities found', 'ABCDE12345'));
});

test('最终应用必须有真实 Developer ID、Team、时间戳和 Hardened Runtime', () => {
  const signature = 'Authority=Developer ID Application: Test (ABCDE12345)\nTeamIdentifier=ABCDE12345\nTimestamp=Dec 3, 2026\nCodeDirectory v=20500 flags=0x10000(runtime)\n';
  verifySignature(signature, 'ABCDE12345');
  for (const bad of [signature.replace('Developer ID Application', 'ad-hoc'),
    signature.replace('TeamIdentifier=ABCDE12345', 'TeamIdentifier=OTHER12345'),
    signature.replace('Timestamp=', 'NoTimestamp='), signature.replace('(runtime)', '(none)')]) {
    assert.throws(() => verifySignature(bad, 'ABCDE12345'));
  }
});

test('公证 In Progress、Invalid、缺编号均不得冒充 Accepted', () => {
  const id = '12345678-1234-1234-1234-123456789abc';
  assert.deepEqual(acceptedSubmission({ id, status: 'Accepted' }), { id, status: 'Accepted' });
  for (const status of ['Invalid', 'In Progress', undefined]) assert.throws(() => acceptedSubmission({ id, status }));
  assert.throws(() => acceptedSubmission({ status: 'Accepted' }));
});

test('正式配置保持现有安全 fuse，强制签名、公证及最小 JIT 权限', async () => {
  const before = process.env.CSC_NAME;
  const file = require.resolve('../electron-builder.mac-signed.cjs');
  try {
    delete process.env.CSC_NAME;
    assert.throws(() => require(file));
    process.env.CSC_NAME = '-';
    assert.throws(() => require(file));
    process.env.CSC_NAME = 'A'.repeat(40);
    const config = require(file);
    const internal = require('../electron-builder.mac.cjs');
    const { validateConfiguration } = require('app-builder-lib/out/util/config/config');
    await validateConfiguration(config, { isEnabled: false });
    assert.equal(config.forceCodeSigning, true);
    assert.equal(config.publish, null);
    assert.equal(config.mac.identity, process.env.CSC_NAME);
    assert.equal(config.mac.type, 'distribution');
    assert.equal(config.mac.notarize, true);
    assert.equal(config.mac.hardenedRuntime, true);
    assert.equal(config.mac.strictVerify, true);
    assert.equal(config.mac.preAutoEntitlements, false);
    assert.equal(config.dmg.sign, true);
    assert.deepEqual(config.electronFuses, internal.electronFuses);
    assert.deepEqual(config.files, internal.files);
    assert.deepEqual(config.extraMetadata, { authMode: 'remote' });
    assert.equal(internal.mac.identity, '-');
    const plist = readFileSync(config.mac.entitlements, 'utf8');
    assert.equal(config.mac.entitlementsInherit, config.mac.entitlements);
    assert.deepEqual([...plist.matchAll(/<key>([^<]+)<\/key>/g)].map(match => match[1]),
      ['com.apple.security.cs.allow-jit', 'com.apple.security.device.audio-input']);
  } finally {
    delete require.cache[file];
    if (before === undefined) delete process.env.CSC_NAME;
    else process.env.CSC_NAME = before;
  }
});

test('签名工作流只手动执行、最小权限、固定 Actions，并在失败后清理', () => {
  const text = readFileSync('.github/workflows/release-macos.yml', 'utf8');
  const workflow = require('js-yaml').load(text);
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch']);
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.equal(workflow.concurrency['cancel-in-progress'], false);
  const preflight = workflow.jobs.preflight;
  assert.equal(preflight.environment, undefined);
  assert.equal(JSON.stringify(preflight).includes('secrets.'), false);
  const job = workflow.jobs['signed-candidate'];
  assert.equal(job.needs, 'preflight');
  assert.equal(job.environment, 'macos-signing');
  assert.deepEqual(job.strategy.matrix.include.map((entry: any) => entry.arch), ['arm64', 'x64']);
  assert.equal(job.steps.filter((step: any) => JSON.stringify(step).includes('secrets.')).length, 1);
  assert.equal(job.steps.find((step: any) => step.run?.endsWith(' --cleanup')).if, 'always()');
  assert.ok(job.steps.some((step: any) => step.run?.includes('macPackageSmoke.cjs') && step.run.endsWith('--signed')));
  const upload = job.steps.find((step: any) => step.uses?.startsWith('actions/upload-artifact@'));
  assert.equal(upload.if, undefined, '失败作业不得上传可能未完成公证的候选');
  assert.equal(upload.with.path.includes('RUNNER_TEMP'), false);
  assert.equal(text.includes('contents: write'), false);
  assert.equal(text.includes('gh release'), false);
  assert.equal(text.includes(' '), false);
  for (const step of [...preflight.steps, ...job.steps].filter(step => step.uses)) {
    assert.match(step.uses, /^actions\/[a-z-]+@[a-f0-9]{40}$/);
    if (step.uses.startsWith('actions/checkout@')) {
      assert.equal(step.with['persist-credentials'], false);
      assert.equal(step.with.ref, ' '.replace(' ', '$') + '{{ github.sha }}');
    }
  }
});
