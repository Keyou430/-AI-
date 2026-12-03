const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');

const repository = 'Keyou430/-AI-';
const branch = 'compat/macos';
const environment = 'macos-signing';

function verifySource(env, version, checkout) {
  assert.equal(env.GITHUB_REPOSITORY, repository, '只允许原始仓库');
  assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch', '只允许人工触发');
  assert.equal(env.GITHUB_REF, 'refs/heads/' + branch, '只允许已审查的 Mac 分支');
  assert.equal(env.MAC_SIGNING_ENABLED, 'true', '管理员尚未启用签名准备开关');
  assert.match(env.CANDIDATE_SHA || '', /^[a-f0-9]{40}$/, '必须输入完整小写提交 SHA');
  assert.equal(env.CANDIDATE_SHA, env.GITHUB_SHA, '输入提交必须与工作流所选分支提交一致');
  assert.equal(checkout, env.CANDIDATE_SHA, '检出的源码与批准提交不一致');
  assert.match(env.CANDIDATE_VERSION || '', /^\d+\.\d+\.\d+$/, '必须使用明确批准的稳定版本号');
  assert.equal(env.CANDIDATE_VERSION, version, '源码版本与批准版本不一致');
  const [major, minor, patch] = version.split('.').map(Number);
  assert.ok(major > 2 || (major === 2 && (minor > 1 || (minor === 1 && patch > 2))),
    '2.1.2 及更早版本只能作为内部基线，禁止重发旧版本');
}

function verifyProtection(config, policies) {
  assert.equal(config.name, environment, '签名 Environment 不匹配');
  const reviewers = config.protection_rules?.find(rule => rule.type === 'required_reviewers');
  assert.ok(reviewers?.reviewers?.length > 0, '必须预先配置人工审批人');
  assert.equal(reviewers.prevent_self_review, true, '必须禁止触发者自审');
  assert.deepEqual(config.deployment_branch_policy, { protected_branches: false, custom_branch_policies: true },
    '必须限制 Environment 的部署分支');
  assert.equal(policies.total_count, 1, 'Environment 只允许一条精确分支规则');
  assert.deepEqual(policies.branch_policies?.map(policy => ({ name: policy.name, type: policy.type })),
    [{ name: branch, type: 'branch' }], '禁止通配分支和同名标签');
}

async function verifyRemote(env, request = fetch) {
  assert.ok(env.GH_TOKEN, '缺少只读 GitHub 作业令牌');
  async function get(endpoint) {
    // 只访问固定 GitHub API，不读取或记录响应正文中的凭据。
    const response = await request('https://api.github.com/repos/' + repository + endpoint, {
      headers: { Authorization: 'Bearer ' + env.GH_TOKEN, Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28' },
      redirect: 'error', signal: AbortSignal.timeout(15000),
    });
    assert.ok(response.ok, '无法核实远端门禁（权限不足、规则不存在或 API 故障）；停止签名');
    return response.json();
  }
  const ref = await get('/git/ref/heads/' + branch);
  assert.equal(ref.object?.sha, env.CANDIDATE_SHA, '等待审批期间分支已变化，请重新审查并触发');
  const config = await get('/environments/' + environment);
  const policies = await get('/environments/' + environment + '/deployment-branch-policies?per_page=100');
  verifyProtection(config, policies);
}

async function main() {
  const { version } = require('../package.json');
  const checkout = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  verifySource(process.env, version, checkout);
  await verifyRemote(process.env);
  console.log('候选提交、版本及 Environment 审批/分支规则核验通过；尚未使用 Apple 凭据。');
}

module.exports = { verifySource, verifyProtection, verifyRemote };
if (require.main === module) main().catch(() => {
  console.error('签名门禁未通过：检查启用开关、完整 SHA、新版本、远端分支与 Environment 审批规则。');
  process.exitCode = 1;
});
