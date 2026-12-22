const { build } = require('./package.json');
const path = require('node:path');
const mediaBundle = path.join(__dirname, 'resources/reference-media/win32-x64');
module.exports = {
  ...build,
  win: { ...build.win, extraResources: [{ from: mediaBundle, to: 'reference-media' }] },
  beforePack: path.join(__dirname, 'scripts/referenceMediaBeforePack.cjs'),
  files: [...build.files, '!dist-electron/services/authService.js', '!dist-electron/services/authService.js.map'],
  extraMetadata: { authMode: 'remote' },
  nsis: { ...build.nsis, include: 'installer/authServerBinding.nsh', artifactName: 'video-remix-universal-setup-${version}.exe' },
  electronFuses: {
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
  },
};
