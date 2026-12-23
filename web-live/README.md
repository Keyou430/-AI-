# 本机网页展示与联调

此入口只在本机 loopback 地址运行，不是远端视频服务，不应部署到鉴权服务器。正式桌面流程仍在原系统设置中配置模型，并由客户端主进程直连所选供应商。

## 环境与启动

在 3.0 源码根目录使用 Node.js 22.12+。已安装依赖后，执行 npm run build:web-live 可完成类型检查与静态构建；需主动运行展示时执行 npm run live:web，默认访问 http://127.0.0.1:5185。不会自动启动桌面前端开发服务。

| 配置项 | 用途 |
| --- | --- |
| REFERENCE_WEB_AUTH_ORIGIN | 现有账号鉴权服务的 HTTPS 根地址。只允许登录、退出和账号状态请求，不接收模型配置或素材。 |
| REFERENCE_WEB_DATA_DIR | 本机模型状态与素材的保存目录；建议显式设置为 D 盘项目数据目录。未设置时使用 web-live/data/，该目录已忽略提交。 |
| REFERENCE_WEB_HISTORY_DB | 可选的本机历史数据库路径；不设置则返回空列表，不向鉴权服务器读取历史脚本。 |

## 当前能力边界

- 网页展示不自动读取桌面加密凭据，也没有新增独立的网页模型设置页面。没有显式 referenceRouting 时，不会自动生成或切换供应商。
- 联调请求按账号串行进入同一个本地模型运行器；模型请求、素材和结果不通过鉴权服务。模型推理仍在所选供应商侧，不是完全离线。
- 鉴权地址误填为模型地址会被拒绝；需要模型权限、用途同意和费用确认。不支持的输入方式明确失败，不使用公共图床。
- 当前素材输出仅来自本地运行器；无需配置 REFERENCE_WEB_MEDIA_ORIGIN 或自有素材托管服务。
- 此次验证使用模拟供应商，未上传真人素材、未调用收费接口，也未验证真实模型口型质量。

## 验证

执行 npm run build:web-live。相关测试为 tests/referenceWebBuild.test.ts、tests/referenceWebGateway.test.ts、tests/referenceLocalWebBoundary.test.ts。完整结果见 ../docs/3.0客户端模型运行验收.md。
