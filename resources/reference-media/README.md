# 本地媒体工具（Windows x64）

运行时将 win32-x64 内文件复制到应用 resources/reference-media；媒体工具和字体均在本地执行，不运行下载器、不需要 Node/Python 系统环境。

## 版本与来源

- FFmpeg/ffprobe：Gyan 9.1 essentials。固定归档 https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip，SHA-256 为 b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd。二进制未修改，GPLv3 原文与上游 README 随包保留。
- 字体：Google Fonts DM Sans，固定 Git blob 及校验值见 win32-x64/bundle-manifest.json；SIL OFL 1.1 许可全文随包保留。仅改文件名，未修改字体。
- 包内附 FFmpeg 9.1 官方 release 源码归档。注意：它不覆盖全部静态链接依赖的完整对应源码；当前仅限内部测试，外部分发前必须补齐依赖源码与许可/专利复核，不构成完整 GPL 合规认证或源码书面要约。

## 恢复资源与打包

二进制和大型源代码归档不进入 Git。新环境需从上述固定源获取归档，先比对 SHA-256，再复制 bin/ffmpeg.exe、bin/ffprobe.exe、LICENSE 与 README 到 win32-x64 清单对应文件名；字体与许可证按清单内固定 Git blob 恢复。FFmpeg 源码归档来自 https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz。缺资源时应获取对应内部交付资源包，不能删除清单或关闭门禁来通过打包。

运行 node scripts/referenceMediaBundle.cjs 检查全部文件校验值、版本、H.264/AAC、drawtext 及实际字体加载；Windows beforePack 会再次检查，任一失败都停止。macOS 不复用 Windows 二进制。

## 验证

- node --import tsx --test tests/referenceMediaBundle3.test.ts tests/referenceMedia.test.ts
- 用本项目 Electron 运行 scripts/referenceMediaSmoke.cjs，真实合成 MP4、检查流/时长/音轨频率/AI 角标并在播放器解码播放。
- scripts/referenceUserFlowSmoke.cjs 使用模拟云服务，但本地片段/成片保存和成片播放已改为真实 FFmpeg，不再使用占位 MP4。
- scripts/referenceInstallSmoke.ps1 只接受 3.0/.build-cache 下的隔离安装身份配置，验证 D 盘安装、实际 EXE 启动、安装资源的真实 MP4 导出及卸载，不覆盖正式产品安装。