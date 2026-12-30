# 一键完整口播 Implementation Plan

> 使用 executing-plans 按任务实施，用户已批准方案并新增任务状态线与唯一成片预览。

**Goal:** 一次项目授权后自动完成统一画幅、人物母版、句级同步字幕和完整成片。
**Architecture:** 独立持久化整片任务，沿用现有模型幂等日志与本地媒体工具；主进程按账号串行调度每个步骤，页面切换不影响任务。
**Tech Stack:** Electron、TypeScript、React、FFmpeg；不新增依赖。
**Spec:** docs/一键完整口播-设计.md

## Global Constraints
- 不读取真实密钥、不触发真实收费、不覆盖安装程序。
- 不切换供应商、不清除未知请求；恢复只核查原日志或继续安全步骤。
- 保留既有未提交改动，不自动Git提交。

## Review Focus
- 模型配置、音色或素材在项目确认后改变：绑定快照，拒绝漂移。
- 进程在收费响应前后中断：原请求只读核查，禁止再次POST。
- 音频过长、视频过短、中文字体缺失：明确失败而非静音或空字幕凑成片。
- 页面离开、账号切换与重复点击：主进程调度和账号隔离。
- 所有输出只预览当前任务成片，禁止残留旧成片。

## Tasks
- [x] 1. 新增整片任务契约、短句计划和失败用例。文件：src/types/referenceProject.d.ts、electron/services/referenceCompleteWorkflow.ts、tests/referenceCompleteWorkflow.test.ts。测试覆盖原文无损、设置校验、幂等恢复与费用边界；先RED后GREEN。
- [x] 2. 扩展本地媒体统一画幅/音频时长/字幕烧录。文件：referenceMedia.ts、referenceProjectMedia.ts、tests/referenceCompleteMedia.test.ts。覆盖中文路径、字幕转义、帧误差和缺失能力。
- [x] 3. 接入配置快照、画幅/时长参数、只读请求状态、母版登记。文件：referenceModelRuntime.ts、referenceProviderAdapter.ts、referenceFrame.ts；补接口契约回归。
- [x] 4. 桌面桥与主进程按账号串行自动推进。文件：referenceDesktopBridge.ts、main.ts、referenceProjectScheduler.ts。覆盖断点恢复、阻止重复/变更、只复用已完成资产。
- [x] 5. 前端默认整片模式、高级逐镜模式、任务状态线与唯一成片预览。文件：ReferenceVideoView.tsx、ReferenceProjectTimeline.tsx；增加静态与交互测试。
- [x] 6. 收敛后统一运行定向测试、全量测试、typecheck、build，更新README与验收记录。真实付费效果验收单独标记，不冒充通过。不自动提交、不自动安装。


## 最终结果
已完成 3.0.6 源码、Windows x64 安装包和交付说明。669 项测试：666 通过、0 失败、3 项既有跳过；限定核心模块行覆盖率 82.68%。真实 FFmpeg、隔离 React 交互、最终 ASAR 资源一致性与隔离桌面回归均通过。另核验 3.0.5 旧包摘要未改变。
真实收费模型效果和正式覆盖安装未执行；安装器与程序未签名。不自动提交、推送或安装。
