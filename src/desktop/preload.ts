import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { createClient } from './ipc/client'

const appleSilicon = process.platform === 'darwin' && process.arch === 'arm64'
contextBridge.exposeInMainWorld(
  'cutflow',
  createClient(ipcRenderer, (file) => webUtils.getPathForFile(file), appleSilicon),
)
