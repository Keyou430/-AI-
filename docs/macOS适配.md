# macOS 内部技术验证（G0）

本分支基于 v2.1.2 / 99abc9004b3c3d95a98ad30cec7df21e3439ab9f。

## 范围与限制

- 复用 Electron + React，使用 GitHub Actions 的 macOS 15 arm64 / Intel 原生运行器构建；不要求维护者有本地 Mac。
- 本阶段只验证构建、包内架构、安全 fuses、编译载荷一致性和隔离业务回放。
- Mac 首次授权绑定、菜单/快捷键、最终 .app 完整启动及目标设备验收属于后续阶段，不能据此宣称已兼容。
- 内部包仅使用 ad-hoc 签名，不是 Developer ID；内部 hardenedRuntime 暂不启用，正式配置另行审查。未进行 Apple 公证，不公开发布为 Latest。
- 保持 Windows 安装绑定和现有发布版不变，不在此阶段升级软件版本。

## 环境与运行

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

desktopSmoke.cjs 由开发版 Electron 加载本次正式 ASAR，验证业务载荷；它不等同于启动最终 .app，也不证明 Gatekeeper、首次设置和系统钥匙串交互已通过。最终应用启动和签名公证必须在后续阶段补齐，禁止为测试改动已签名包、关闭 fuses 或绕过授权。

详细方案及执行状态保存在本地 D:\骏冠\mac；源码内此文随相关提交记录，不复制整个开发目录。

Mac 托管运行器的显示器工作区可能小于 1366×768。布局回放在测试进程中使用 Electron 官方 Chromium 视口模拟，仍精确校验 innerWidth/innerHeight 和真实组件几何值，并在 layout.json 标注 viewportMode；不代表目标 Mac 原生窗口及系统对话框已验证。
