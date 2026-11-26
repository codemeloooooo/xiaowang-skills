#!/usr/bin/env node
// 逐拍截图：每拍截中途和结尾，每个转场截中途，再拼成一张缩略图，一张图看完整部片。
//
//   node shoot.mjs deck.html out/            # 全部场
//   node shoot.mjs deck.html out/ --scene 3  # 只截第 3 场（含进入它的转场）
//   选项：--w 1920 --h 1080 --dpr 1 --gpu real|soft --settle 700
//
// 输出：out/<场>-<拍>-mid.jpg、out/<场>-<拍>-end.jpg、out/<场>-in.jpg、out/sheet.jpg、out/report.json
// 页面有报错，或某个转场的中途帧几乎是一整片纯色（空转场）时，退出码为 1。
import fs from 'node:fs'
import path from 'node:path'
import { launch, deckShape, parseArgs, sleep } from './lib/chrome.mjs'

const opt = parseArgs(process.argv.slice(2), { w: 1920, h: 1080, dpr: 1, gpu: 'real', settle: 700, scene: 0 })
const [deck, outDir = 'shots'] = opt._
if (!deck) { console.error('usage: node shoot.mjs <deck.html> [outDir] [--scene N]'); process.exit(2) }
fs.mkdirSync(outDir, { recursive: true })

const b = await launch({ width: opt.w, height: opt.h, dpr: opt.dpr, gpu: opt.gpu })
const shots = []
try {
  await b.open(deck)
  const gpu = await b.renderer()
  const shape = await deckShape(b)
  console.log(`renderer: ${gpu}`)
  console.log(`deck: ${shape.length} scenes, ${shape.reduce((a, n) => a + n, 0)} beats`)

  // Warm up once so shader compiles don't land in the first screenshots.
  for (let s = 1; s <= shape.length; s++) { await b.evaluate(`__deck.goto(${s},1,{at:'end',freeze:true})`); await sleep(150) }

  const take = async (name, js) => {
    await b.evaluate(js)
    await sleep(opt.settle)
    const info = await b.evaluate('JSON.stringify(__deck.info())').then(JSON.parse)
    const file = path.join(outDir, `${name}.jpg`)
    await b.screenshot(file, { format: 'jpeg', quality: 85 })
    shots.push({ name, file: path.basename(file), scene: info.scene, beat: info.beat, title: info.name || '' })
    process.stdout.write('.')
  }

  for (let s = 1; s <= shape.length; s++) {
    if (opt.scene && s !== opt.scene) continue
    if (s > 1) await take(`${s}-in`, `__deck.goto(${s},1,{transition:0.5})`)
    for (let bt = 1; bt <= shape[s - 1]; bt++) {
      const dur = await b.evaluate(`(__deck.goto(${s},${bt}), __deck.info().dur || 0)`)
      if (dur > 0.4) await take(`${s}-${bt}-mid`, `__deck.goto(${s},${bt},{at:${(dur / 2).toFixed(2)},freeze:true})`)
      await take(`${s}-${bt}-end`, `__deck.goto(${s},${bt},{at:'end',freeze:true})`)
    }
  }
  console.log()

  const pageErrors = await b.evaluate('JSON.stringify(window.__errors || [])').then(JSON.parse)
  const errors = [...new Set([...pageErrors, ...b.consoleErrors])]

  // Contact sheet: a plain HTML grid screenshotted by the same browser.
  const cols = 4, tw = 480, th = Math.round(tw * opt.h / opt.w), lab = 26
  const rows = Math.ceil(shots.length / cols)
  const sheetW = cols * tw, sheetH = rows * (th + lab)
  const html = `<!doctype html><meta charset=utf-8><style>body{margin:0;background:#111;font:15px/26px system-ui,sans-serif;color:#ddd}
    .g{display:grid;grid-template-columns:repeat(${cols},${tw}px)}.c{width:${tw}px}img{display:block;width:${tw}px;height:${th}px;object-fit:cover}
    span{display:block;height:${lab}px;padding:0 8px;white-space:nowrap;overflow:hidden}</style><div class=g>
    ${shots.map(s => `<div class=c><img src="${s.file}"><span>${s.name} ${s.title}</span></div>`).join('')}</div>`
  const sheetHtml = path.join(outDir, 'sheet.html')
  fs.writeFileSync(sheetHtml, html)
  await b.call('Emulation.setDeviceMetricsOverride', { width: sheetW, height: sheetH, deviceScaleFactor: 1, mobile: false })
  await b.call('Page.navigate', { url: 'file://' + fs.realpathSync(sheetHtml) })
  await sleep(800)
  await b.screenshot(path.join(outDir, 'sheet.jpg'), { format: 'jpeg', quality: 80 })

  // 转场中途帧要同时看得到前后两场的东西。几乎整屏一个颜色（黑场、白场、只剩一个光点）说明转场是空的。
  // 图片用 data URL 传进页面，file:// 图片会污染 canvas，读不了像素。
  await b.evaluate(`window.__flat = src => new Promise(ok => { const img = new Image(); img.onload = () => {
    const c = document.createElement('canvas'); c.width = 160; c.height = 90; const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, 160, 90); const d = g.getImageData(0, 0, 160, 90).data; const h = new Array(32).fill(0);
    for (let i = 0; i < d.length; i += 4) h[Math.min(31, (0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2]) >> 3)]++;
    const m = h.indexOf(Math.max(...h)); ok(((h[m - 1] || 0) + h[m] + (h[m + 1] || 0)) / (160 * 90)) }; img.src = src })`)
  for (const s of shots) {
    const data = fs.readFileSync(path.join(outDir, s.file)).toString('base64')
    s.flat = +(await b.evaluate(`__flat('data:image/jpeg;base64,${data}')`)).toFixed(3)
  }
  const emptyTransitions = shots.filter(s => s.name.endsWith('-in') && s.flat > 0.9).map(s => s.name)

  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify({ renderer: gpu, shape, shots, errors, emptyTransitions }, null, 2))
  console.log(`${shots.length} shots -> ${outDir}/ (contact sheet: ${outDir}/sheet.jpg)`)
  if (emptyTransitions.length) {
    console.log(`EMPTY TRANSITIONS: ${emptyTransitions.join(', ')} — the middle frame is almost one flat colour; both scenes' objects should be visible`)
    process.exitCode = 1
  }
  if (errors.length) { console.log('ERRORS:'); errors.forEach(e => console.log('  ' + e)); process.exitCode = 1 }
  else console.log('no page errors')
} finally {
  await b.close()
}
