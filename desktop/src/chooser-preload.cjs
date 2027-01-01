const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('chooser', {
  onPorts: (show) => {
    ipcRenderer.on('ports', (_, ports) => show(ports))
    ipcRenderer.send('ready')
  },
  pick: (id) => ipcRenderer.send('pick', id),
})
