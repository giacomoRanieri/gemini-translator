const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

contextBridge.exposeInMainWorld('translatorAPI', {
  start: () => ipcRenderer.invoke('translator:start'),
  stop: () => ipcRenderer.invoke('translator:stop'),
  sendAudioChunk: (pcmBytes) => ipcRenderer.send('translator:audio-chunk', pcmBytes),
  closeWindow: () => ipcRenderer.send('window:close'),
  onStatus: (callback) => subscribe('translator:status', callback),
  onSubtitle: (callback) => subscribe('translator:subtitle', callback),
  onError: (callback) => subscribe('translator:error', callback),
});
