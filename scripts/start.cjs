// Some terminal hosts set this to run their own extensions under Node.
const { spawn } = require('node:child_process')
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const child = spawn(require('electron'), ['.'], { stdio: 'inherit', env })
child.once('exit', code => { process.exitCode = code ?? 1 })
