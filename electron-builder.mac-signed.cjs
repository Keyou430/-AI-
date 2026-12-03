const internal = require('./electron-builder.mac.cjs');

// 正式候选禁止依赖自动发现或回退到 ad-hoc；身份由临时钥匙串预检给出。
if (!/^[A-F0-9]{40}$/.test(process.env.CSC_NAME || '')) {
  throw new Error('正式候选必须提供已核验的 Developer ID 证书指纹');
}
module.exports = {
  ...internal,
  directories: { ...internal.directories, output: 'release/mac-signed' },
  forceCodeSigning: true,
  publish: null,
  mac: {
    ...internal.mac,
    identity: process.env.CSC_NAME,
    type: 'distribution',
    hardenedRuntime: true,
    strictVerify: true,
    preAutoEntitlements: false,
    entitlements: 'build/entitlements.mac.plist',
    entitlementsInherit: 'build/entitlements.mac.plist',
    notarize: true,
  },
  dmg: { sign: true },
};
