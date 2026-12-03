# macOS 内部适配与验证（G0 / 阶段 2）

本分支基于 v2.1.2 / 99abc9004b3c3d95a98ad30cec7df21e3439ab9f。

## 范围与限制

- 复用 Electron + React，使用 GitHub Actions 的 macOS 15 arm64 / Intel 原生运行器构建；不要求维护者有本地 Mac。
- 自动验证覆盖构建、架构、安全 fuses、载荷一致性、首次连接设置专项回放及最终原生应用首屏。每项是否通过，以对应提交的 CI 报告为准。
- Mac 标准应用、编辑和窗口菜单已接入。系统快捷键、中文输入法、正常下载后的 Gatekeeper、钥匙串交互及目标设备完整业务流程仍须人工验收，不能据此宣称已全面兼容。
- 内部包仅使用 ad-hoc 签名，不是 Developer ID；内部 hardenedRuntime 暂不启用，正式配置另行审查。未进行 Apple 公证，不公开发布为 Latest。
- 保持 Windows 安装绑定和现有发布版不变，不在此阶段升级软件版本。

## 环境与运行

CI 固定 Node 24.23.0：24.19.0 的原生 ObjectWrap 清理钩子回归可能在 better-sqlite3 回收时触发 Node 断言；已对照 Node 官方问题65446及24.23.0源码中的 cleanup-hook registry 修复。两套 CI 保持同版本，不通过跳过测试或删除原生模块规避。

仅在对应架构的 Mac 或 macOS CI 中运行：

~~~sh
npm ci
npm run typecheck
node --import tsx --test --test-concurrency=1 --test-timeout=60000 'tests/*.test.ts'
npm run dist:mac -- --arm64
npm run build:auth
npm run smoke:mac -- arm64
~~~

Intel 作业改为 --x64 / x64。每个架构使用独立干净工作区，不能在同一个输出目录混入两个 .app。

- 配置：electron-builder.mac.cjs。
- 输出：release/mac；文件名包含版本及架构。
- 验证报告：release/mac-validation；含环境信息、载荷检查、业务回放及内部用途说明。
- 核验入口：scripts/macPackageSmoke.cjs；根据 Info.plist 定位可执行文件，不依赖固定的中文产品目录。
- 测试先在 Node 安装的依赖下运行，再处理 Electron 原生依赖，避免 ABI 混用。数据库引擎按真实运行日志记录。

## 云端启动与权限

macos.yml 由 PR 触发；工作流登记到默认分支后也支持手动触发。本阶段使用不含证书、业务密钥和生产环境变量的只读权限作业。现有 Windows PR 工作流继续执行。不得通过 pull_request_target 读取 Secrets 后执行外部代码。

CI 附件保留 7 天；下载前先看运行是否成功和报告中的未验证项。无生产证书和目标 Mac 人工验收时，只能称为内部技术验证候选。

## 测试边界

desktopSmoke.cjs 由开发版 Electron 加载本次正式 ASAR，验证业务载荷；它不等同于启动最终 .app，也不证明 Gatekeeper、首次设置和系统钥匙串交互已通过。最终原生启动由 macNativeStartupSmoke.cjs 独立核对，不与载荷回放混为一谈；正式签名公证仍是后续关卡。禁止为测试改动已签名包、关闭 fuses 或绕过授权。

详细方案及执行状态保存在本地 D:\骏冠\mac；源码内此文随相关提交记录，不复制整个开发目录。

Mac 托管运行器的显示器工作区可能小于 1366×768。布局回放在测试进程中使用 Electron 官方 Chromium 视口模拟，仍精确校验 innerWidth/innerHeight 和真实组件几何值，并在 layout.json 标注 viewportMode；不代表目标 Mac 原生窗口及系统对话框已验证。

## 首次连接及自动验收分层

- 仅 Mac 正式包在数据库、授权服务和业务窗口初始化前进入首次设置；Windows 仍使用 NSIS 绑定，开发版不增加设置门槛。
- 专用沙箱窗口只提供 submit/cancel，不暴露业务 API。主进程校验来源窗口与顶层 frame，拒绝并发提交；固定错误分类不回显上游正文。
- 输入仅允许 HTTPS 根地址；依次验证 /health 和无令牌 /v1/me。每次最多 8 秒、响应最多 16 KiB，拒绝重定向，保留正常 TLS 校验。
- 保存通过同目录独占临时文件、fsync 和不覆盖目标的原子硬链接提交；写入或取消失败不留下半成品最终文件。进程被强杀可能留下专用临时文件，但不作为有效绑定读取。提交已完成时迟到的取消不撤销完整绑定。
- 已有合法绑定直接进入登录，不新增每次启动前的强制联网。损坏或读取失败明确退出，不静默删除、不退回本机管理员模式。
- macAuthSetupSmoke.cjs：开发版 Electron 加载实际 ASAR 中的设置服务，校验取消、错误地址、可见区域、保存、并发边界与离线读取。测试进程中才映射隔离授权服务，正式包不增加测试开关。
- macNativeStartupSmoke.cjs：直接启动最终可执行文件，使用 Chromium 原生 --user-data-dir 隔离配置；只在一次性 GitHub Actions 环境运行。分别观察无绑定设置首屏、预置有效绑定后的登录首屏、实际数据库引擎，并在测试后重新校验资源签名。
- 原生首屏使用测试域名绑定但不登录，不能替代真实 HTTPS 服务的首次绑定成功、人工取消、Command 快捷键或 Gatekeeper 验收；报告明确列出未覆盖项。

## 本机连接重置（人工流程，非卸载清理）

拖入废纸篓只移除 .app，不保证删除本机连接或加密设置。覆盖升级和普通退出登录不清理这些文件。

1. 先确认确实要更换服务器或修复损坏绑定；重新配置后需要重新登录、重新填写本设备 API 密钥，Windows 加密配置不能当作跨设备密钥备份。
2. 使用 Command+Q 完全退出应用，确认 Dock 不再显示运行指示。仅关闭窗口不等于退出；不要在生成任务进行中删除配置。
3. 定位当前应用实际 userData 目录。若启动失败，错误框中的“运行日志”目录的上一级就是本次数据目录；不要猜测其他用户目录，更不要操作 .app 内部。
4. 再次核对路径后，仅移除该目录中的 auth-server-binding.json、providers.encrypted、providers.encrypted.tmp、provider-reset-versions.json、provider-reset-versions.json.tmp（存在才处理）。异常中断遗留的 .auth-server-binding.json.<UUID>.tmp 可按完整文件名逐项核对移除；不要通配删除其他临时文件。
5. 严禁删除整个 userData、数据库、历史、素材、知识库、存储位置配置或其他业务文件。重开后应出现首次连接设置；用管理员提供的地址验证后重新登录。
6. 删除权限或文件异常时停止操作，交由维护者查看脱敏日志，不用 sudo 批量清空目录。本流程尚需 Mac 人工验证；图形化重置入口按方案需另行确认，不在本阶段擅自增加。

## Mac 持久化专项

macPackageSmoke.cjs 通过实际 ASAR 业务回放后调用 macPersistenceSmoke.cjs。后者启动一次隔离授权服务，异步顺序运行 seed、edit、verify、linkdigest、review、fresh 六个真实 Electron 进程；前五个共用同一数据目录，共4次跨进程重启，fresh 单独验证新设备空状态。

- 实际调用系统 safeStorage，不使用假加密器；记录每阶段真实数据库引擎。数据目录包含中文路径；知识库使用中文文件名和正文，覆盖 API 配置、关键词、侧栏与知识库持久化及明文泄露检查。
- 每阶段最多60秒，失败输出独立日志；成功、失败或中断都只清理自己的隔离目录和进程组。Node 编排保持事件循环运行，避免本地授权服务在同步等待子进程时死锁。
- 仅 Mac 专项 CI 测试进程关闭不可用硬件加速；产品设置不变，未使用视口模拟。报告 mac-persistence-smoke.json 按执行结果记录，不把预期写成实测。
- 不覆盖真实钥匙串拒绝访问交互、原生文件选择器、真实供应商计费请求、跨设备密钥迁移或最终原生应用完整业务验收；这些仍按清单独立处理。

## 后续签名与人工验收准备

用户已确认没有本地 Mac 和 Apple 开发者资格/证书。已准备独立的手动签名候选工作流及最小权限配置，默认关闭，不读取常规 PR 凭据、不发布 Release；真实 Developer ID、公证和系统验收仍未执行。详见 [签名公证配置](macOS签名公证配置.md) 与 [人工验收模板](macOS人工验收模板.md)。当前版本保持 2.1.2，仅作为内部基线。
