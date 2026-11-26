#!/usr/bin/env node
// 在真显卡上逐拍、逐转场测帧率。
//
//   node fps.mjs deck.html                 # 1920x1080，两倍像素（Retina 屏、4K 投影）
//   node fps.mjs deck.html --weak          # 1280x720 软件渲染，模拟弱电脑
//   选项：--w 1920 --h 1080 --dpr 2 --min 50 --ms 2500 --json out.json
//
// 每拍输出：
//   anim  这一拍动画播放时的帧率（从拍头开始测）
//   low   最慢 5% 帧的帧率（卡顿先在这里露出来）
//   idle  这一拍播完后每秒的 WebGL 绘制次数，静止画面应该接近 0
//   scale 播放器当前的渲染缩放（有自动调分辨率时）
// 有任何一拍或转场低于 --min（默认 50）时退出码为 1。
import fs from 'node:fs'
import { launch, deckShape, parseArgs, sleep } from './lib/chrome.mjs'

const opt = parseArgs(process.argv.slice(2), { w: 1920, h: 1080, dpr: 2, min: 50, ms: 2500, weak: false, json: '' })
const [deck] = opt._
if (!deck) { console.error('usage: node fps.mjs <deck.html> [--weak]'); process.exit(2) }
if (opt.weak) Object.assign(opt, { w: 1280, h: 720, dpr: 1, min: 24 })

const b = await launch({ width: opt.w, height: opt.h, dpr: opt.dpr, gpu: opt.weak ? 'soft' : 'real' })
try {
  // Count WebGL draw calls so we can tell a truly still frame from one that is redrawn every frame.
  await b.call('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.__draws = 0;
    for (const P of [window.WebGLRenderingContext, window.WebGL2RenderingContext].filter(Boolean).map(c => c.prototype))
      for (const f of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements'])
        if (P[f]) { const o = P[f]; P[f] = function () { window.__draws++; return o.apply(this, arguments) } }` })
  await b.open(deck)
  const gpu = await b.renderer()
  console.log(`renderer: ${gpu}`)
  if (!opt.weak && /swiftshader|llvmpipe|software|basic render/i.test(gpu)) {
    console.log('WARNING: this is software rendering, not the real GPU. Numbers below say nothing about real performance.')
  }
  console.log(`viewport ${opt.w}x${opt.h} @${opt.dpr}x, target >= ${opt.min} fps\n`)

  await b.evaluate(`window.__measure = ms => new Promise(res => {
    const ts = []; const st = performance.now();
    function f(t) { ts.push(t); if (t - st < ms) requestAnimationFrame(f); else {
      const d = []; for (let i = 1; i < ts.length; i++) d.push(ts[i] - ts[i - 1]); d.sort((a, b) => a - b);
      const avg = (ts[ts.length - 1] - ts[0]) / (ts.length - 1), p95 = d[Math.floor(d.length * 0.95)] || avg;
      res({ fps: 1000 / avg, low: 1000 / p95 }); } }
    requestAnimationFrame(f); })`)
  await b.evaluate(`window.__idle = ms => new Promise(res => { const d0 = window.__draws; setTimeout(() => res((window.__draws - d0) * 1000 / ms), ms) })`)

  const shape = await deckShape(b)
  // Warm-up pass: compile every shader before measuring.
  for (let s = 1; s <= shape.length; s++)
    for (let bt = 1; bt <= shape[s - 1]; bt++) { await b.evaluate(`__deck.goto(${s},${bt},{at:0.5})`); await sleep(opt.weak ? 600 : 250) }

  const rows = []
  const fmt = n => n == null ? '  -  ' : n.toFixed(1).padStart(5)
  console.log('beat      anim   low   idle  scale')
  for (let s = 1; s <= shape.length; s++) {
    if (s > 1) {
      const p = shape[s - 2]
      await b.evaluate(`__deck.goto(${s - 1},${p},{at:'end'})`); await sleep(300)
      await b.evaluate('__deck.next()')
      const r = await b.evaluate('__measure(1200)')
      rows.push({ id: `${s - 1}->${s}`, kind: 'transition', ...r })
      console.log(`${(s - 1) + '->' + s}`.padEnd(8), fmt(r.fps), fmt(r.low))
    }
    for (let bt = 1; bt <= shape[s - 1]; bt++) {
      await b.evaluate(`__deck.goto(${s},${bt},{at:0})`)
      if (opt.weak) await sleep(5000) // let adaptive resolution settle
      const dur = await b.evaluate('__deck.info().dur || 0')
      const r = await b.evaluate(`__measure(${opt.ms})`)
      const scale = await b.evaluate('__deck.info().renderScale ?? null')
      await b.evaluate(`__deck.goto(${s},${bt},{at:'end'})`); await sleep(600)
      const idle = await b.evaluate('__idle(1000)')
      rows.push({ id: `${s}-${bt}`, kind: 'beat', dur, ...r, idle, scale })
      console.log(`${s}-${bt}`.padEnd(8), fmt(r.fps), fmt(r.low), String(Math.round(idle)).padStart(6), scale == null ? '' : String(scale).padStart(5))
    }
  }

  const bad = rows.filter(r => r.fps < opt.min)
  const errors = await b.evaluate('JSON.stringify(window.__errors || [])').then(JSON.parse)
  console.log()
  console.log(bad.length ? `FAIL: ${bad.length} under ${opt.min} fps: ${bad.map(r => r.id).join(', ')}` : `PASS: every beat and transition >= ${opt.min} fps`)
  const busyIdle = rows.filter(r => r.kind === 'beat' && r.idle > 30)
  if (busyIdle.length) console.log(`note: still redrawing after the beat ended: ${busyIdle.map(r => r.id).join(', ')} (fine only if something on screen keeps moving)`)
  if (errors.length) console.log('page errors:', errors)
  if (opt.json) fs.writeFileSync(opt.json, JSON.stringify({ renderer: gpu, opt, rows }, null, 2))
  if (bad.length || errors.length) process.exitCode = 1
} finally {
  await b.close()
}
