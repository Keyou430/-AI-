import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('macAuthSetup', {
  submit: async (url: unknown) => {
    const result = await ipcRenderer.invoke('mac-setup:bind', url);
    if (result.ok) setTimeout(() => ipcRenderer.send('mac-setup:bind'), 0);
    return result;
  },
  cancel: () => ipcRenderer.invoke('mac-setup:cancel'),
});
