const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('moonlight', {
  list: () => ipcRenderer.invoke('notes:list'),
  create: () => ipcRenderer.invoke('notes:create'),
  edit: (id, patch) => ipcRenderer.invoke('notes:edit', id, patch),
  trash: (id) => ipcRenderer.invoke('notes:trash', id),
  restore: (id) => ipcRenderer.invoke('notes:restore', id),
  delete: (id) => ipcRenderer.invoke('notes:delete', id),
  pasteImage: (id) => ipcRenderer.invoke('notes:paste-image', id),
  chooseImages: (id) => ipcRenderer.invoke('notes:choose-images', id),
  dropImages: (id, files) => ipcRenderer.invoke('notes:drop-images', id, files),
  removeImage: (id, image) => ipcRenderer.invoke('notes:remove-image', id, image),
  exportBackup: () => ipcRenderer.invoke('notes:export'),
  importBackup: () => ipcRenderer.invoke('notes:import'),
  reminder: (id, time) => ipcRenderer.invoke('notes:reminder', id, time),
  testReminder: () => ipcRenderer.invoke('notes:test-reminder'),
  onDue: (callback) => ipcRenderer.on('notes:due', (_event, due) => callback(due)),
  onOpen: (callback) => ipcRenderer.on('notes:open', (_event, id) => callback(id))
});
