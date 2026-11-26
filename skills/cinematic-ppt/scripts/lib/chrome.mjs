// Starts a private headless Chrome and talks to it over CDP. No npm dependencies (Node 22+).
// It always launches its own browser on a free port with a throwaway profile, so it never
// touches a Chrome the user (or another tool) already has open with remote debugging.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'

const CANDIDATES = {
  darwin: [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ],
  linux: ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge'],
  win32: [
    `${process.env['PROGRAMFILES']}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env['PROGRAMFILES(X86)']}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env['LOCALAPPDATA']}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env['PROGRAMFILES(X86)']}\\Microsoft\\Edge\\Application\\msedge.exe`,
  ],
}

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME
  for (const c of CANDIDATES[process.platform] || []) {
    if (c.includes(path.sep) ? fs.existsSync(c) : whichSync(c)) return c
  }
  throw new Error('Chrome not found. Install Google Chrome or set CHROME=/path/to/chrome')
}

function whichSync(bin) {
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (fs.existsSync(path.join(dir, bin))) return true
  }
  return false
}

function freePort() {
  return new Promise((ok, fail) => {
    const s = net.createServer()
    s.unref()
    s.on('error', fail)
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)) })
  })
}

export const sleep = ms => new Promise(r => setTimeout(r, ms))

// gpu: 'real'  -> hardware GPU (Metal on macOS, default ANGLE elsewhere)
//      'soft'  -> SwiftShader software rendering, a stand-in for a weak laptop
export async function launch({ width = 1920, height = 1080, dpr = 1, gpu = 'real' } = {}) {
  const port = await freePort()
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cinematic-ppt-'))
  const gpuFlags = gpu === 'soft'
    ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
    : ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-gpu-rasterization',
       process.platform === 'darwin' ? '--use-angle=metal' : '--use-angle=default']
  const args = [
    '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    `--window-size=${width},${height}`, `--force-device-scale-factor=${dpr}`,
    '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--mute-audio',
    '--autoplay-policy=no-user-gesture-required', ...gpuFlags, 'about:blank',
  ]
  const proc = spawn(findChrome(), args, { stdio: 'ignore' })
  let ver
  for (let i = 0; i < 100 && !ver; i++) {
    try { ver = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json() } catch { await sleep(150) }
  }
  if (!ver) { proc.kill(); throw new Error('Chrome did not start') }

  const ws = new WebSocket(ver.webSocketDebuggerUrl)
  await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = fail })
  let id = 0
  const pending = new Map()
  const listeners = []
  ws.onmessage = e => {
    const m = JSON.parse(e.data)
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); p(m) }
    else if (m.method) listeners.forEach(fn => fn(m))
  }
  const send = (method, params = {}, sessionId) => new Promise(ok => {
    const i = ++id; pending.set(i, ok)
    ws.send(JSON.stringify({ id: i, method, params, sessionId }))
  })

  const { result: { targetId } } = await send('Target.createTarget', { url: 'about:blank' })
  const { result: { sessionId } } = await send('Target.attachToTarget', { targetId, flatten: true })
  const call = (method, params) => send(method, params, sessionId)
  await call('Page.enable'); await call('Runtime.enable')
  await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dpr, mobile: false })

  const consoleErrors = []
  listeners.push(m => {
    if (m.sessionId !== sessionId) return
    if (m.method === 'Runtime.exceptionThrown') consoleErrors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text)
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') consoleErrors.push(m.params.args.map(a => a.value ?? a.description).join(' '))
  })

  const evaluate = async (expression, { awaitPromise = true } = {}) => {
    const r = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise })
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text)
    return r.result?.result?.value
  }

  const open = async file => {
    const url = /^https?:|^file:/.test(file) ? file : 'file://' + fs.realpathSync(file)
    await call('Page.navigate', { url })
    for (let i = 0; i < 200; i++) {
      if (await evaluate('!!(window.__deck && window.__deck.info)').catch(() => false)) return
      await sleep(150)
    }
    throw new Error('window.__deck never appeared. Check the player contract in references/player.md')
  }

  const screenshot = async (file, { format = 'png', quality } = {}) => {
    const r = await call('Page.captureScreenshot', { format, quality, captureBeyondViewport: false })
    fs.writeFileSync(file, Buffer.from(r.result.data, 'base64'))
  }

  const renderer = () => evaluate(`(() => { const c = document.createElement('canvas').getContext('webgl2') || document.createElement('canvas').getContext('webgl');
    if (!c) return 'no webgl'; const e = c.getExtension('WEBGL_debug_renderer_info'); return e ? c.getParameter(e.UNMASKED_RENDERER_WEBGL) : c.getParameter(c.RENDERER) })()`)

  const close = async () => {
    try { await send('Browser.close') } catch {}
    ws.close(); proc.kill()
    try { fs.rmSync(profile, { recursive: true, force: true }) } catch {}
  }

  return { call, evaluate, open, screenshot, renderer, close, consoleErrors, port }
}

// Beat count of every scene, e.g. [4, 2, 3]. Uses info().beatsPerScene when the player
// provides it, otherwise visits each scene and reads info().beats.
export async function deckShape(b) {
  const info = await b.evaluate('JSON.stringify(window.__deck.info())').then(JSON.parse)
  if (Array.isArray(info.beatsPerScene)) return info.beatsPerScene
  return JSON.parse(await b.evaluate(`JSON.stringify(Array.from({ length: __deck.info().scenes }, (_, i) => {
    __deck.goto(i + 1, 1); return __deck.info().beats }))`))
}

export function parseArgs(argv, defaults) {
  const out = { ...defaults, _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const k = a.slice(2)
      const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true
      out[k] = typeof defaults[k] === 'number' ? Number(v) : v
    } else out._.push(a)
  }
  return out
}
