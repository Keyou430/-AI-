const path = require('node:path');
const { Arch } = require('builder-util');
const { verifyReferenceMediaBundle } = require('./referenceMediaBundle.cjs');

module.exports = async context => {
  if (context.electronPlatformName !== 'win32') return;
  if (Arch[context.arch] !== 'x64') throw new Error('当前媒体工具仅核验 Windows x64，禁止混入其他架构');
  console.log(JSON.stringify(verifyReferenceMediaBundle(path.join(__dirname, '../resources/reference-media/win32-x64'))));
};