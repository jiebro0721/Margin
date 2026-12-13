const path = require('node:path')
const { app, BrowserWindow, dialog, Menu, protocol, session } = require('electron')
const { createDocumentIO, FORMATS, messageFor } = require('./files.cjs')
const { ENTRY, resource, serve } = require('./resources.cjs')

app.setName('Margin')
app.commandLine.appendSwitch('lang', 'zh-CN')
app.enableSandbox()
protocol.registerSchemesAsPrivileged([{
  scheme: 'margin', privileges: { standard: true, secure: true, supportFetchAPI: true },
}])

function restrictSession(ses) {
  ses.protocol.handle('margin', serve)
  ses.webRequest.onBeforeRequest(({ url }, done) => {
    done({ cancel: !resource(url) && !url.startsWith('data:') && !url.startsWith('blob:') })
  })
  ses.setSpellCheckerEnabled(false)
  ses.setPermissionRequestHandler((_contents, _permission, grant) => grant(false))
  ses.setPermissionCheckHandler(() => false)
  ses.setDevicePermissionHandler(() => false)
  ses.setDisplayMediaRequestHandler((_request, respond) => respond(null))
  ses.on('will-download', event => event.preventDefault())
}

function bindWindow(win) {
  const contents = win.webContents
  const io = createDocumentIO({
    async chooseOpen() {
      const result = await dialog.showOpenDialog(win, {
        title: '打开工程或导入文档', buttonLabel: '打开',
        properties: ['openFile', 'dontAddToRecent'],
        filters: [{ name: '支持的文档', extensions: Object.keys(FORMATS) }],
      })
      return result.canceled ? null : result.filePaths[0]
    },
    async chooseSave(name, ext) {
      const result = await dialog.showSaveDialog(win, {
        title: ext === 'margin' ? '保存 Margin 工程' : `导出${FORMATS[ext]}`,
        buttonLabel: ext === 'margin' ? '保存' : '导出', defaultPath: name,
        properties: ['showOverwriteConfirmation', 'dontAddToRecent'],
        filters: [{ name: FORMATS[ext], extensions: [ext] }],
      })
      return result.canceled ? null : result.filePath
    },
    printToPDF: options => contents.printToPDF(options),
  })

  // Scope IPC to this window and only its trusted top frame, never subframes.
  const trusted = event => event.senderFrame === contents.mainFrame && event.senderFrame?.url === ENTRY
  for (const method of ['open', 'save', 'exportPdf']) {
    contents.ipc.handle(`margin:${method}`, async (event, request) => {
      if (!trusted(event)) return { error: '无权访问文件。' }
      try {
        return { value: await io[method](request) }
      } catch (error) {
        return { error: messageFor(error) }
      }
    })
  }
  let dirty = false
  contents.ipc.on('margin:dirty', (event, value) => {
    if (trusted(event) && typeof value === 'boolean') dirty = value
  })
  win.on('close', event => {
    if (!dirty) return
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning', title: 'Margin', message: '修改尚未保存到工程文件。',
      detail: '已写入的本机草稿可以恢复，但最近输入可能尚未备份。',
      buttons: ['返回编辑', '仍然关闭'], defaultId: 0, cancelId: 0, noLink: true,
    })
    if (choice !== 1) event.preventDefault()
  })
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-frame-navigate', event => event.preventDefault())
  contents.on('will-navigate', event => event.preventDefault())
  contents.on('will-attach-webview', event => event.preventDefault())
  contents.on('before-input-event', (event, input) => {
    if ((input.key === 'F5' && !input.shift) || ((input.control || input.meta) && input.key.toLowerCase() === 'r')) {
      event.preventDefault()
    }
  })
}

function createWindow() {
  // Electron handles per-monitor DPI natively; keep the OS frame and its controls.
  const win = new BrowserWindow({
    title: 'Margin', width: 1500, height: 980, minWidth: 920, minHeight: 640,
    backgroundColor: '#eef1f3', autoHideMenuBar: true, show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
      allowRunningInsecureContent: false, webviewTag: false, spellcheck: false,
    },
  })
  bindWindow(win)
  win.once('ready-to-show', () => win.show())
  win.loadURL(ENTRY).catch(() => {
    if (win.isDestroyed()) return
    dialog.showErrorBox('Margin', '无法加载编辑器。请检查安装文件或重新构建应用。')
    win.destroy()
  })
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(process.platform === 'darwin'
    ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }])
    : null)
  restrictSession(session.defaultSession)
  createWindow()
  app.on('activate', () => {
    if (!BrowserWindow.getAllWindows().length) createWindow()
  })
})
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
