const path = require('node:path')
const { createHash } = require('node:crypto')
const { app, BrowserWindow, dialog, Menu, protocol, session } = require('electron')
const { createDocumentIO, FORMATS, SAVE_FORMATS, messageFor, DocumentError } = require('./files.cjs')
const { createTexPicker } = require('./tex-files.cjs')
const { createTexEngine } = require('./tex-engine.cjs')
const { transfers } = require('./transfer.cjs')
const { ocr } = require('./ocr.cjs')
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
        title: '打开文件或 ZIP 工程包 · 选择整个目录请用 Ctrl+Shift+O', buttonLabel: '打开',
        properties: ['openFile', 'dontAddToRecent'],
        filters: [{ name: '文档与工程', extensions: Object.keys(FORMATS) },{name:'LaTeX 工程',extensions:['zip','tex','ltx']},{name:'所有文件',extensions:['*']}],
      })
      return result.canceled ? null : result.filePaths[0]
    },
    async chooseSave(name, ext) {
      const result = await dialog.showSaveDialog(win, {
        title: ext === 'margin' ? '保存 Margin 工程' : `导出${SAVE_FORMATS[ext]}`,
        buttonLabel: ext === 'margin' ? '保存' : '导出', defaultPath: name,
        properties: ['showOverwriteConfirmation', 'dontAddToRecent'],
        filters: [{ name: SAVE_FORMATS[ext], extensions: [ext] }],
      })
      return result.canceled ? null : result.filePath
    },
    printToPDF: options => contents.printToPDF(options),
  })

  // Scope IPC to this window and only its trusted top frame, never subframes.
  const trusted = event => event.senderFrame === contents.mainFrame && event.senderFrame?.url === ENTRY
  const engine = createTexEngine()
  const transfer = transfers()
  let bridge, approved, asking = false
  async function tex(request) {
    if (request?.action !== 'compile') return engine.run(request)
    const declined = {ok:false,buildId:'',synctex:false,log:'未授权运行此版本的 TeX 源码。',error:'编译已取消。'}
    if (asking || !Array.isArray(request.files) || request.files.length>2048) return declined
    const hash=createHash('sha256').update(JSON.stringify([request.entry,request.engine]))
    for (const file of request.files) {
      hash.update(JSON.stringify([file.path,typeof file.text==='string'?'text':'binary'])).update('\0')
      hash.update(file.text??file.base64).update('\0')
    }
    const digest=hash.digest('hex')
    if (approved !== digest) {
      asking=true
      try {
        const {response}=await dialog.showMessageBox(win,{
          type:'warning', title:'运行本地 TeX 引擎', message:'仅编译你信任的源文件和依赖。',
          detail:`本次快照共 ${request.files.length} 个文件。Margin 将在临时目录中运行 TeX，关闭 shell escape 和自动安装。临时目录不能隔离系统，恶意源码仍可能读取本机文件。`,
          buttons:['取消','信任此版本并编译'],defaultId:0,cancelId:0,noLink:true,
        })
        if (response!==1 || win.isDestroyed()) return declined
        approved=digest
      } finally {asking=false}
    }
    return engine.run(request)
  }
  async function wordPrint(data) {
    if (asking) throw new DocumentError('请先完成上一次确认。')
    asking=true
    try {
      const {response}=await dialog.showMessageBox(win,{type:'question',title:'使用本机 Microsoft Word',
        message:'用 Word 为当前导出副本分页？',detail:'只为可信文档启用。Margin 会在临时目录中创建副本，以只读方式调用本机 Word 并关闭宏。不会修改原文件。',
        buttons:['取消','生成排版预览'],defaultId:1,cancelId:0,noLink:true})
      if (response!==1 || win.isDestroyed()) return null
      return await require('./word-print.cjs').wordPrint(data)
    } finally {asking=false}
  }
  const methods = {...io, pickTex:createTexPicker(options => dialog.showOpenDialog(win,options)),
    readPart:transfer.read, writePart:transfer.write, wordPrint,
    tex, ocr,
    bridge:request => (bridge ??= require('./bridge.cjs').createBridge()).run(request)}
  const release = () => {
    transfer.clear()
    void engine.dispose().catch(() => {})
    if (bridge) void Promise.resolve(bridge.dispose()).catch(() => {})
  }
  contents.once('destroyed', release)
  contents.once('render-process-gone', release)
  for (const method of Object.keys(methods)) {
    contents.ipc.handle(`margin:${method}`, async (event, request) => {
      if (!trusted(event)) return { error: '无权访问文件。' }
      try {
        const value=await methods[method](transfer.receive(method,request))
        return { value: method==='open'||method==='pickTex'?transfer.send(value):value }
      } catch (error) {
        if (method === 'ocr' && !error.code && /^[\u4e00-\u9fffA-Z][^/\\:]{0,150}$/.test(error.message)) return {error:error.message}
        if (method === 'bridge') return {error:'本机会话连接不可用，请检查 DSH 插件和配对状态。'}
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
    if (input.key === 'F5' && !input.shift) {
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
