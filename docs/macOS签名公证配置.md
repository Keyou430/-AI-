# macOS 签名、公证候选流程（待凭据实测）

日期：2026-12-03（北京时间）。当前分支 compat/macos；当前应用版本仍是 2.1.2。

## 1. 当前结论和适用边界

- 用户已确认没有本地 Mac，也没有 Apple 开发者资格/签名证书。本轮只准备代码、门禁、凭据说明与人工验收模板，不购置资源、不配置真实 Secrets、不触发签名、不合并分支、不发布 Release。
- 内部工作流 macos.yml 仍是无凭据 ad-hoc 构建；新工作流 release-macos.yml 完全独立，仅人工触发，生成候选而非正式发布。Windows 流程不变。
- 本流程尚未真实执行 Developer ID 签名、Apple 公证、系统装订或人工验收。静态测试、Schema 校验与常规 CI 不能替代这些结果。
- 2.1.2 是内部基线，不重写旧标签/Release。必须先由发布批准人确认新版本并提交 package.json 和锁文件相应版本；2.1.3 仅为建议，不自动采用。

## 2. 管理员前置配置（现在不要导入凭据）

1. 获得有效 Apple Developer Program 资格、带私钥的 Developer ID Application P12、匹配的 Team ID 和有公证权限的 Apple ID/App 专用密码；不使用 Apple Development 或 Developer ID Installer 替代。材料取得过程由合法持有人完成。
2. 在仓库 Settings → Environments 手动创建 macos-signing：设置至少一位可信审批人，启用 Prevent self-review；可用时禁止管理员绕过保护。审批人应独立于触发者，不能只有触发者自己。
3. Deployment branches and tags 选择 Selected branches and tags，只保留一条类型为 Branch、名称精确为 compat/macos 的规则。不得用通配符、全部分支或同名 Tag。代码会核验规则，无法读取/API 故障也停止；不会自动创建 Environment。
4. 审查分支保护、仓库写入权限与 Actions 策略；管理员有修改保护规则的能力，工作流检查并不能取代组织治理。审批人必须审查目标 SHA 中工作流、构建脚本及依赖变更。
5. 把以下五项仅保存为 macos-signing 的 Environment Secrets，不保存到 Repository/Organization Secrets，不写入代码、issue、PR、聊天、截图或本地文档：

| Secret | 内容 |
| --- | --- |
| MAC_CERT_P12_BASE64 | 合法导出的含私钥 P12 的 Base64，不是证书路径/下载链接 |
| MAC_CERT_PASSWORD | P12 导出密码；流程要求非空 |
| APPLE_ID | 有该团队公证权限的 Apple ID |
| APPLE_APP_SPECIFIC_PASSWORD | 该 Apple ID 的 App 专用密码，不是账号登录密码 |
| APPLE_TEAM_ID | 与签名证书一致的 10 位团队 ID |

6. 五项凭据、审批和版本均就绪后，最后设置 Repository Variable MAC_SIGNING_ENABLED=true；未设置或值不精确等于 true，预检拒绝执行。这个开关不是安全凭据，也不能代替审批。
7. workflow_dispatch 的工作流文件需先存在于 GitHub 默认分支才可使用。当前默认分支较旧，本轮不为登记工作流擅自合并 main；由维护者另行审查登记方式，保持构建来源为 compat/macos。不要临时改成过期 main、移除门禁或改用 PR 触发。

## 3. 运行机制与安全边界

1. 手动选择 compat/macos，输入已审查的完整 40 位小写 SHA 与源码中一致的新稳定版本。预检固定原始仓库、事件类型、分支、工作流 SHA、checkout SHA 和远端分支头；拒绝复用 2.1.2 及更早版本。
2. 无凭据 preflight 通过后，双架构作业才请求 Environment 审批；审批后再次检查远端提交和规则。等待期间分支有变化，必须重新审查并触发，不自动跟随新代码。
3. npm ci、源码测试、编译及环境记录均在导入凭据前执行。仅签名步骤接收五项 Secrets；工作流只有 contents:read，没有 Release 写入权限。
4. 每个架构只在自身 RUNNER_TEMP 内创建本轮专属 0700 目录、0600 P12、随机密码临时钥匙串。证书导入后立即删除 P12；拒绝零个/多个有效 Developer ID Application、错误 Team ID 和缺失凭据。构建子进程不继承原始 P12/密码/GitHub 令牌，只使用临时钥匙串。
5. electron-builder.mac-signed.cjs 强制真实证书指纹、distribution、forceCodeSigning、Hardened Runtime、严格签名校验、内置应用公证以及 DMG 签名。与内部配置共用远程授权载荷和五项 fuse；不加载本机管理员授权实现。
6. Electron 44 使用最小 allow-jit entitlement；不直接继承 builder 默认更宽权限，不开启 allow-unsigned-executable-memory、disable-library-validation 或摄像头/麦克风。是否足够必须通过最终签名应用实测，失败时分析具体模块，不能一键广泛放权。
7. 应用公证由锁定的 builder / @electron/notarize 使用临时钥匙串 profile 完成；再对应用验证 Developer ID、团队、时间戳、runtime、codesign、stapler、spctl。DMG 独立提交 notarytool，必须返回 Accepted，再装订、验证签名、系统评估与 hdiutil verify；最后计算 SHA-256。
8. 主脚本 finally 清理，工作流 always 步骤再清理一次；不修改默认钥匙串，不上传钥匙串/P12/运行器临时目录。进程或运行器被强制销毁时不能保证脚本有执行机会，因此只能用一次性托管运行器，禁止改成共享自托管 Mac 而不另做隔离审查。
9. 清理凭据后再运行最终原生应用、实际 ASAR、系统加密及跨进程回放。只有全部自动步骤成功才保存候选 DMG 和允许列表报告，保留 7 天。失败不上传半成品包，也不以 ad-hoc/未公证包替代。
10. 签名子进程失败信息隐藏原始命令参数/输出，避免密码出现在异常日志。首次实跑若失败，由维护者在不公开凭据的条件下定位；禁止开启 shell xtrace 或打印环境变量。Apple Invalid/In Progress/超时均不算通过。

## 4. 文件入口与本地验证

- .github/workflows/release-macos.yml：双阶段人工候选流程，无发布动作。
- scripts/macSigningGate.cjs：提交、版本、远端 Environment 核验。
- scripts/macSigning.cjs：临时钥匙串、证书校验、签名公证及证据生成。
- electron-builder.mac-signed.cjs / build/entitlements.mac.plist：正式候选配置。
- scripts/macPackageSmoke.cjs <arch> --signed：独立目录中的签名候选复检，不能用内部包报告冒充。
- tests/macSigning.test.ts：失败关闭、安全规则、身份/时间戳/runtime/Accepted、配置与工作流测试。

无证书环境只执行：

~~~powershell
npm run typecheck
node --import tsx --test tests/macSigning.test.ts tests/macBuildConfig.test.ts tests/macPackageSmoke.test.ts
~~~

签名配置 Schema 使用已锁定 electron-builder 26.15.3 验证；模拟指纹仅用于离线配置测试，不应写成已签名。真实执行须按本文件完成所有前置条件。

## 5. 候选证据和后续关卡

成功候选目录 release/mac-signed-validation 保存环境、完整提交、版本、架构、最终 DMG SHA-256、DMG 公证编号/Accepted、系统校验及回放报告；没有私钥或密码。上传成功也只代表自动候选，不代表可公开发布。

下一关由实际 Mac 验收者复制并逐项填写 [人工验收模板](macOS人工验收模板.md)，每个目标架构和最低系统分别留证。G1 原生 HTTPS/系统交互、G2 真实签名公证、G3 人工验收通过后，还要取得 G4 发布批准；本流程不自动建标签或更新 Releases。

## 6. 官方依据（配置应以锁文件实现为准）

- Electron 签名与公证：https://www.electronjs.org/docs/latest/tutorial/code-signing
- Electron notarize 前提、钥匙串 profile 与 entitlements：https://github.com/electron/notarize
- electron-builder Mac 配置：https://www.electron.build/mac.html
- GitHub Environment 保护：https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments
- Environment REST：https://docs.github.com/en/rest/deployments/environments
- Apple 公证：https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution

代码同时核对本地锁定的 app-builder-lib/MacTargetHelper、macCodeSign、dmg-builder 和 @electron/osx-sign 实现，不假设新版本文档中的 API 全部可用。
