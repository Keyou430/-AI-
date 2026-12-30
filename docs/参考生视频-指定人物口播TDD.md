# 参考生视频：指定人物口播｜技术设计文档（TDD）

V1.5 · 基线：PRD V1.5 / 客户端 3.0.1 · 真实本地媒体与独立身份安装验证已补齐；不等同于真人模型效果、正式覆盖升级或对外发行验收。

## 0. 最新架构约束

服务器仅安装/账号鉴权；视频业务由客户端主进程执行并在本机保存，模型凭据与媒体不经过自有服务器。继续用云模型时仅客户端直连所选供应商。当前已接入本地运行器，鉴权端业务入口已从源码移除；旧安装包须更新客户端，而不是部署视频后端。详见 [客户端运行与鉴权边界](3.0客户端运行与鉴权边界.md)，其约束优先于旧云端方案。

## 1. 设计结论

复用原系统设置、登录身份、历史归属、IPC 和媒体导出链；新增功能仅在 3.0 目录中实现，不修改 2.1。声音、确认图、视频三个能力分别路由：百炼为默认预设，但不锁服务商或模型 ID。

镜头绑定台词、已确认音频和已确认画面。生成成功的原片可直接预览；保存片段/成片时使用确认音轨并叠加 AI 标识。替换音轨不能修复模型的口型，因此 HappyWan 风险须单独确认，严格口型仍须真实样片验收。

## 2. 文件与职责

| 层 | 文件 | 职责 |
| --- | --- | --- |
| 页面 | src/views/ReferenceVideoView.tsx | 三页签、真实上传、麦克风、历史/粘贴来源、费用/风险确认、逐镜及成片预览保存。 |
| 控件 | src/components/reference/ReferenceAssetsPanel.tsx、ReferenceVoicePanel.tsx、ReferenceFields.tsx、ReferenceShotCard.tsx | 独立上传两图区、素材缩略图、脚本来源表单、显式保存台词、独立确认音频与画面。 |
| 桌面桥接 | electron/services/referenceDesktopBridge.ts | 按可信 owner 存储、业务校验、脚本快照、输入失效、收费幂等、任务轮询、媒体下载与本地合成。 |
| 接线与历史 | electron/main.ts、electron/preload.ts、electron/services/referenceHistoryView.ts | 复用登录会话和窄 IPC；仅读取账号归属明确的视频脚本，不信任前端 owner。 |
| 模型配置 | electron/services/referenceProviderTypes.ts、referenceProviderConfig.ts、referenceProviderRouting.ts；src/components/ReferenceProviderFields.tsx | 三种能力独立配置、凭据复用、协议校验、模型/配置版本绑定及重启恢复。详见 3.0本人出镜模型配置.md。 |
| 鉴权服务器 | 现有账号与安装授权服务 | 仅身份和安装授权，不部署视频业务或媒体托管。 |
| 模型执行 | electron/services/referenceLocalRuntime.ts、referenceModelRuntime.ts、referenceProviderAdapter.ts、referenceFrame.ts | 客户端主进程复用本地加密配置直连所选供应商；同意、幂等和任务记录均保存在本机。 |
| 媒体 | electron/services/referenceMedia.ts | ffprobe 验证、ffmpeg 音轨替换、规格统一、AI 角标与顺序拼接；缺工具时失败关闭，不伪造 MP4。 |

## 3. 数据与素材约束

- 账号数据位于注入的业务数据根目录下，以 owner 的 SHA-256 摘要分目录。reference-video.json 保存同意、素材和项目；媒体使用相对路径，返回前端时剔除内部路径和指纹。历史库继续由既有归属过滤读取，不导入公共浏览器缓存。
- 图片 role 为 portrait 或 background；background 表示所有其他参考，包括背景/物品/产品。保留 sceneGroup 与 isPrimary。未分组其他图进入所有镜头，分组图仅进入同名场景；人像在参考序列中优先。
- 两区共最多 10 张 PNG/JPEG/WebP，单图 10 MiB，原图合计 20 MiB；先校验整批再写入，拒绝音频冒充图片或静默截断。鉴权服务器不接收媒体上传，不扩大代理上传上限；客户端与供应商接口分别执行输入大小限制。
- 录音主动申请权限，最长 60 秒，编码 16 kHz/16-bit/单声道 PCM WAV。停止、超时和卸载页面关闭音轨、处理节点和 AudioContext。录样本地回听，明确登记音色时才发付费请求。ReferenceVoicePanel 默认跟读、保留自由录制，不做强制转写或文本比对；onPlay 回听标记绑定录样 assetId，替换录样后不能继承。登记后以独立的 1～200 字文案调用现有 voice.preview，需费用确认；试听结果绑定提交文本，编辑文案后隐藏旧结果，不写回视频台词。

## 4. 桌面 IPC 合同

所有操作经 referenceVideo({ op, ...payload }) 返回 { success, data?, error? }。身份来自主进程当前会话，业务请求不得指定可越权的文件路径。

| op | 核心输入/输出 | 校验与状态变化 |
| --- | --- | --- |
| state / consent | 同意 scope、granted → 配置、素材、同意、项目状态 | 本地运行器明确 false 优先；页面侧撤回标记持久化，供应商删除失败也不恢复，只有重新明确同意解除。两份本地同意状态同步，显示与执行一致。 |
| assets.import / assets.remove / asset.preview | files、role、sceneGroup 或 assetId → 素材与当前项目 | 在途镜头不准改图；改图撤销旧画面及视频，保留音频。可移除本账号参考图片、声音源 voiceSource 和独立参考视频 referenceVideo，不能用此接口删除录样或生成媒体。改视频仅撤销旧视频结果，不清除音频/画面确认。 |
| assets.media.import | kind=voiceSource/referenceVideo → 素材及项目，或 canceled | 原生选择器授权路径，不接受渲染进程传入本机路径；本机读取、校验和转换，无云请求；批次非法回滚临时文件。 |
| assets.voice.extract | 本账号声音源 assetId、startMs、endMs → WAV 录样 | 5～60 秒且范围不越界，真实 FFmpeg 提取为 16 kHz/16-bit/单声道 PCM；仅 recording 角色可登记，voiceSource 不得绕过；不自动登记或收费。 |
| assets.record / voice.enroll / voice.preview | WAV 或本账号 assetId、requestId、costConfirmed → 录样/音色/试听 | 登记与试听需费用确认；客户端主进程再校验同意。 |
| history.list / project.create | source=history + scriptId/snapshotId，或 source=text + content/title | 历史归属和快照精确匹配；无效快照报错。粘贴最多 10000 字，按行/段及最多 300 个 Unicode 字符拆镜，不改写、不访问历史。 |
| shot.update | projectId、shotId、patch → shot | 白名单仅 dialogue/scene/title，拒绝 videoPath/status 注入；改台词清空旧音频、画面、确认及视频。 |
| shot.audio / shot.frame / shot.confirm | 镜头 ID、requestId、费用确认，或独立 audioConfirmed/frameConfirmed | 界面未保存台词不可提交。真实资源准备好后才可确认，不允许用布尔值伪造已有媒体。 |
| shot.submit / shot.poll / shot.adopt | 镜头 ID、requestId、costConfirmed、必要的 riskConfirmed → shot | 双确认、双同意及模型条件均满足才提交；HappyWan 只接受显式 true 风险确认；在途不重复提交，刷新按已有任务查询。成功返回 videoPreviewUrl，采用后才计入成片。 |
| shot.download | 项目/镜头 ID → download 或 canceled | 保存对话框取消不生成文件、不显示成功；成功使用本地媒体链保存确认口播与 AI 标识。 |
| project.preview / project.export | 项目 ID、导出 format=mp4 → previewUrl 或 download/canceled | 全部镜头采用后才合成；预览按音频/视频资产指纹缓存，超过 200 MiB 提示本地保存。导出不调用生成模型。 |

## 5. 状态、费用与失效

- 镜头状态使用 draft/auditioning/queued/processing/ready/failed/adopted；音频与画面准备、确认使用独立字段，不把完成试音当作画面已确认。
- 保存台词为显式动作，避免失焦保存与点击生成竞争。页面同步 busyRef 门闩阻止快速双击；客户端主进程继续检查 requestId 与在途任务。结果未知的收费请求不自动重发。
- 修改参考图清空画面与旧视频；修改台词清空音频、画面及旧视频，生成中不准修改输入。上述变化同时使已有成片预览失效。
- 取消费用/风险确认不调用收费 API；取消保存仅返回 canceled。错误必须显示实际错误，不能在下载/合成失败时报告成功。

## 6. 模型与媒体部署

默认百炼、默认视频 HappyWan；可在原设置中分别改音色、分镜图、视频的模型/地址/凭据来源，已有文字与图片配置保持独立。兼容协议可换自定义 HTTPS 服务，非兼容供应商经 reference-v1 网关或新增适配器接入。Wan-S2V 为已适配选项，不代表已通过当前账号真实样片。

本地媒体工具从显式参数、REFERENCE_MEDIA_FFMPEG_PATH / REFERENCE_MEDIA_FFPROBE_PATH、包内 reference-media/ffmpeg/tools、开发 resources 或 PATH 发现。工具不自动下载。3.0.1 Windows 配置已通过 extraResources 随包提供固定来源、校验值及许可证的媒体工具和字体；beforePack 在任一文件/能力校验失败时阻止打包。角标字体复制到临时工作目录，拼接列表使用受控相对文件名，规避中文、空格、引号及盘符转义。对外分发的完整静态依赖源码和许可/专利复核尚未完成，仅限内部测试。详见 3.0媒体工具.md。

## 7. 验证方式

1. npm run typecheck：React、Electron、服务端三套类型检查。
2. npm test：全量回归；referenceUserFlow3 覆盖双图、历史/粘贴、确认、风险、预览/下载、删除及授权同步/撤回；referenceTransport3 覆盖超过旧 8 MiB 入口大小的本地处理；referenceLocalRuntime / referenceLocalWebBoundary 覆盖直连供应商与鉴权隔离。
3. scripts/referenceUserFlowSmoke.cjs：隐藏 Electron、隔离数据、真实 React 文件输入与业务桥接，模拟云供应商，无真人素材、无商业调用；3.0.1 已使用真实 FFmpeg 导出并实际播放成片，不再使用占位 MP4。
4. scripts/referenceMediaSmoke.cjs 真实验证 H.264/AAC、1080p、时长、440→880 Hz 音轨替换、可见角标与 MP4 播放；referenceInstallSmoke.ps1 验证独立安装身份的实际 EXE、安装资源导出及卸载。真实本人音色/人物/逐字/口型仍须另行验收。

## 8. 不得误报的交付边界

类型检查、模拟测试及界面截图只能证明代码与流程，不证明声纹相似度、人物一致性或口型。缺 ffmpeg/ffprobe 时本地合成不可交付为已验证；3.0.1 已完成真实媒体、独立安装身份及包内冒烟，但未付费真人联调、未覆盖正式产品安装、未签名，且对外发行许可材料未完整复核，必须分别标记。自动校音、按停顿拆分、每镜历史版本回退和空镜编辑属于后续设计，不属于本轮已实现能力。


## 9. 声音导入与独立参考视频（本轮源码）

素材角色新增 voiceSource（原始声音源，可含 MP4）与 referenceVideo（独立参考视频），与 portrait/background/recording 严格分离。原生文件选择、受限 FFprobe/FFmpeg、批量回滚、参考视频能力门禁、供应商私有 OSS 临时上传及验证证据见 [双流程使用与验收](3.0声音导入与视频参考验收.md)。HappyWan 视频参考不使用 Base64 内联；客户端先在已选模型的同源 uploads 接口申请策略，再直传受限阿里 OSS，生成请求携带 oss:// 及资源解析头。模型 Bearer Key 不发送给 OSS，路径、台词、媒体和签名不入日志。

本轮未重新打包，不能将源码构建和模拟供应商验收等同于现有 3.0.2 安装包已更新或真人模型效果已验收。
