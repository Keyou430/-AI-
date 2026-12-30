const { build } = require('./package.json');
const { win, nsis, ...sharedBuild } = build;
const { electronFuses } = require('./electron-builder.universal.cjs');

module.exports = {
  ...sharedBuild,
  directories: { ...build.directories, output: 'release/mac' },
  files: [...build.files, '!dist-electron/services/authService.js', '!dist-electron/services/authService.js.map'],
  extraMetadata: { authMode: 'remote' },
  electronFuses: { ...electronFuses },
  mac: {
    target: ['dmg', 'dir'],
    artifactName: 'video-remix-ai-assistant-${version}-${arch}.${ext}',
    // 仅供 G0 内部验证：ad-hoc 并非 Developer ID 签名，正式发布须重新配置签名与公证。
    extendInfo: { NSMicrophoneUsageDescription: '仅在您选择录制本人音色时使用麦克风。' },
    identity: '-',
    hardenedRuntime: false,
  },
};
