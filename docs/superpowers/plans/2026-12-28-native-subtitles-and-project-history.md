# 原生重点字幕与任务管理 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking. 用户已明确要求修复代码；本计划直接执行，不重复询问方案。

**Goal:** 强化整片原生重点字幕提示，补齐持久化的新建/历史任务，并交付 3.1.2。
**Architecture:** 字幕仅修改同一次视频请求的 prompt；项目选择使用 owner store 中 activeProjectId，空值明确表示空白编辑。界面与后端按下述合同解耦，不引入离线识别或额外收费。
**Tech Stack:** 现有 Electron、React、TypeScript、Node test；不新增依赖。
**Spec:** docs/superpowers/specs/2026-12-28-native-highlighted-subtitles-design.md

## Global Constraints
- 不逐镜生成、不拼接、不替换原生音轨；一份视频、一次费用授权。
- 旧 requestId 不重发，已有历史任务/原视频/费用记录不删除；真实配置不改写。
- 不运行真实供应商、不自动安装；所有开发产物在项目 D 盘。
- 工作区含大量既有未提交/未跟踪源码：不 reset、不全量提交，使用任务 SHA-256 基线和局部 patch 留痕。

## Review Focus
- 旧 store 缺字段与明确 null 必须区分；新建刷新和重启不能回弹。
- 从历史返回不能显示上一项目视频；运行中或未知请求的切换不能重发或扩预算。
- 嵌套引号、长台词、非法/不在台词的重点词必须安全、可预期地处理。
- 模型原生字幕只是生成要求，不能伪造 SRT 或字幕效果已验收。
- 网络/模型配置失效时，新建与历史和已有视频的本地保存仍可工作。

### Task 1: 当前项目与历史（主控）
Files: electron/services/referenceDesktopBridge.ts; src/types/referenceVideo.ts; tests/referenceProjectSelection.test.ts。
Interfaces: project.new({acknowledgeActiveTasks:true}) 返回 project:null；project.list 返回 projects、activeProjectId、hasRunningTask、hasUnconfirmedRequest；project.select({projectId}) 返回 project 和相同状态标志。projects 元素为 ReferenceVideoProjectHistoryItem = Pick<ReferenceVideoProject,'id'|'title'|'source'|'task'|'generatedVideoCount'>。state 增加相同标志。
- [x] 新增断言 activeProjectId===null 重建 bridge 后 project 仍为 null；跨 owner select 拒绝；历史视频与 requests 字节不变；运行中未确认拒绝无确认新建；本地操作 cloud 调用数为0。
- [x] 单独执行测试观察 RED，再实现 load 一次性迁移、new/list/select/create 和隐式 project 选择。
- [x] 执行同一测试 GREEN，核查导入返回项目也遵守 activeProjectId。

### Task 2: 原生重点字幕（主控）
Files: electron/services/referenceNativeSubtitles.ts（新增）；referenceSingleVideoWorkflow.ts；referenceCompleteWorkflow.ts；src/types/referenceProject.d.ts；tests/referenceNativeSubtitles.test.ts。
Interfaces: settings.subtitleKeywords?:string[] 为用户设置，最多12个、单个1～20码点；plan.nativeSubtitleKeywords?:string[] 为实际提示重点；只允许原台词中存在的重点词。提供 buildNativeSubtitlePrompt(narration:string,keywords?:string[]):{prompt:string;keywords:string[]}。
- [x] 断言口播「」、字幕双引号、原词匹配、黄色加粗、安全区、长输入校验、特殊引号转义、无需 SRT；观察 RED。
- [x] 最小实现纯函数、settings 规范化、一次 prompt 及费用警示；旧计划与旧请求不改。
- [x] 相同测试 GREEN；整片桥接验证仍只有1次 shot.submit、导出原视频字节不变。

### Task 3: 界面（Terra medium，独立文件）
Files: src/views/ReferenceVideoView.tsx; src/components/reference/ReferenceProjectTimeline.tsx; src/components/reference/ReferenceProjectHistory.tsx（可选新建）；tests/referenceNativeUi.test.ts（新增）。
Consumes: Task1/2 合同，不修改共享类型或后端。
- [x] 增加静态/纯函数回归并观察 RED，顶部新建和历史始终可见。
- [x] 新建确认后重置台词/分镜/预览，不清音色或素材；历史仅切换当前项目；记录或保存中禁用切换；异步预览/状态更新不能串项目。
- [x] 加入原生重点词可选输入、实际提示词预览与不保证效果说明；任务线不添加本地识别步骤。
- [x] 必要测试 GREEN，回报文件及验证结果。

### Task 4: 集成与交付（主控）
Files: scripts/referenceSingleVideoSmoke.cjs; package.json/lock; README; 验收说明。
- [x] 扩展隔离界面 fixture 覆盖新建、历史选择、刷新、关键词与当前唯一播放器；不使用真实 provider。
- [x] 收敛后统一 npm run typecheck、npm test、构建与隔离 UI/打包桌面冒烟。
- [x] 版本3.1.2，执行 dist:win 指定 release/3.1.2；核对ASAR、媒体、签名状态、SHA-256及受保护文件。
- [x] 一次独立最终只读审查，必要问题修复并重验；交付安装包与说明，不自动安装。

## Execution ledger
- Ruling: 按用户直接修复指令执行已批准规格，不再请求实施批准。主控负责强耦合后端/提示词，Terra 仅负责界面独立文件。
- Ruling: 现有本地保存原片行为保持，原生字幕没有派生本地字幕版本；没有外部计费或资源下载。

- 完成：原生字幕、当前项目持久化、新建/历史入口和界面代次保护；针对性33通过，全量768项中765通过/3跳过/0失败，类型与构建通过。
- 完成：独立审查无阻断；隔离界面、打包ASAR桌面、包内容69文件/媒体8文件、版本签名与SHA-256、真实配置保护校验通过。
- 未执行：真实收费生成、当前软件覆盖安装、Git混合提交或远端发布。
