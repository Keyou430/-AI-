# Digital Human Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 精简数字人界面并交付可命名、可选择、可留存的本地音色及脱敏日志。

**Architecture:** 复用 ReferenceDesktopBridge 的账号素材库，新增 assets.rename、voice.select 操作及 referenceAudioId 字段。前端沿用现有参考声音选择，命名只更新素材名称，日志沿用现有白名单与运行日志。

**Tech Stack:** React、TypeScript、Electron、Node test runner；不新增依赖。

**Spec:** docs/superpowers/specs/2026-12-30-digital-human-design.md

## Global Constraints
- 原有 feature/3.0-reference-video 分支顺序实施，用户已确认执行，不另建工作树或再次询问实施方式。
- 基线 8b7aafb 已推送 Keyou430/-AI- 且远端 SHA 一致；只提交本次范围。
- 不修改内部模块标识和历史任务快照，不新增云端音色登记。
- 防双击、请求编号、未知结果核查保持；后续操作失败不得自动重新生成。
- 所有临时文件位于 D 盘项目 .build-cache，收敛后统一验证，不启动服务、不收费调用、不打包。

## Review Focus
- 旧账号没有 referenceAudioId：继续选最后一个有效音色，不丢历史。
- 音色名称为空、超长、有控制字符：拒绝并保持原名与文件不变。
- 改名、选择保存失败：回滚内存，不能假成功。
- 当前声音被删除或失效：不再使用失效项，不改已提交任务。
- 日志写入抛错：业务仍保持原结果，且无凭据、台词、媒体、用户命名泄露。

### Task 1: 本地音色库与日志
**Files:** electron/services/referenceDesktopBridge.ts、electron/services/referenceDiagnostics.ts、src/types/referenceVideo.ts；新增 tests/referenceVoiceLibrary.test.ts。
**Interfaces:** assets.rename({assetId,name}) 返回 asset；voice.select({assetId}) 返回 referenceAudioId；state 返回当前有效 referenceAudioId。
- [x] 先编写覆盖重启、命名校验、账号隔离、自动选择、删除、保存失败、日志脱敏/故障的测试。
- [x] 实现最小存储与派发扩展，复用原子写入；保留旧任务快照。
- [x] 新增固定日志事件，不传递用户名称或请求正文。

### Task 2: 数字人界面与一次确认
**Files:** src/views/ReferenceVideoView.tsx、src/components/reference/ReferenceAssetsPanel.tsx、ReferenceVoicePanel.tsx、ReferenceVoiceImport.tsx、ReferenceFields.tsx、ReferenceVideoReferences.tsx、src/components/Sidebar.tsx、ProviderSettingsForm.tsx、ReferenceProviderFields.tsx。
**Interfaces:** 前端消费 Task 1 的名称与选择接口；只有保存成功才更新界面，素材预览地址保留。
- [x] 补充真实组件渲染和处理函数测试，沿用原防重与提交流程断言。
- [x] 接入命名、参数区选择留存与自动恢复。
- [x] 清理名称、术语和重复说明，保留格式/大小/收费/必要故障提示。
- [x] 生成确认缩为次数、收费性质与效果局限，不改变收费流程。

### Task 3: 收敛验证与交付
**Files:** README.md、REGRESSION.md、docs/本人出镜精简改造-实施与验收.md。
- [x] 检查 diff、文案与日志字段，确认未触碰真实配置、依赖、数据库和安装程序。
- [x] 设置 TEMP/TMP/TMPDIR 至 D 盘 .build-cache；统一运行 npm run typecheck、npm test，记录真实结果。
- [x] 更新验收记录并自查收费保护、音色选择与历史任务边界。
- [x] 仅提交本次文件；中文 Conventional Commit；推送正确分支并核对远端 SHA。

## 执行记录
- 已核对基线、分支、远端和干净工作区；按用户要求主控顺序执行、不重复确认。
- 若检查失败，先读取完整失败日志定位根因，不盲目重复同一修复命令。

- 范围补充：模块名同步 localProviderService、providerConnectionTest、referenceProviderRouting、referenceProviderConfig、remoteAuthService 中直接展示给用户的错误字符串；不改验证逻辑。
- 日志核查发现 project.status 返回失败任务时原日志记为成功；仅对任务执行/查询操作修正结果判定，并增加无额外模型调用的回归。
- 修改与测试已收敛，待统一执行验证；未启动任何前端或真实收费请求。

- 首次类型检查发现主进程独立维护了一份操作联合类型，缺少新增两项；已同步该类型，未放宽类型或删除校验。检查在测试启动前停止，将重新统一验证。

- 首轮三套类型检查通过；全量 860 项中 10 项为旧文案断言失配，新增功能测试均通过。已同步对应文字预期，保留原收费、预算、只读、任务核查和不重生成行为断言；补清理参考视频区术语，进行最终验证。

- 最终统一验证通过：三套类型检查退出0；全量860项，857通过、0失败、3项Windows符号链接权限跳过。最终日志 typecheck-final.log、tests-final.log；18项新增回归均通过。独立只读复核进行中，随后提交/推送并核对SHA。

- 独立只读复核完成：重点检查账号隔离、命名/选择/落盘回滚、云端收费路径、任务快照与日志脱敏，当前已检查范围无阻塞发现；主控复核通过。删除当前音色的回退已在 removeAsset 中保存；本地命名和默认选择不修改在途任务输入。未做真实供应商或生产数据验证。
- 实现、测试、文档与提交前范围检查完成；仅将本次34个相关文件纳入提交，远端提交身份与干净工作区在推送后核对。
