# 播放器和场景

所有东西都在一个 `index.html` 里：播放器、各场、着色器、字。three.js 通过写死版本的 import map 从 CDN 加载，除此之外不加载任何东西。

## 文件骨架

```html
<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>分享标题</title>
<style>html,body{margin:0;height:100%;background:#000;overflow:hidden} #stage{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%)}</style>
<script>
  // 最先接住错误：播放器会把它们画到屏幕上，脚本也从这里读
  window.__errors = [];
  addEventListener('error', e => __errors.push(String(e.message || e.error)));
  addEventListener('unhandledrejection', e => __errors.push('Promise: ' + String(e.reason && (e.reason.stack || e.reason))));
</script>
<script type="importmap">{ "imports": {
  "three": "https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js",
  "three/addons/": "https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/" } }</script>
</head><body><canvas id="stage"></canvas>
<script type="module"> /* 播放器 + 各场 */ </script></body></html>
```

## 接口约定（脚本依赖它，原样照做）

```js
window.__deck = {
  next(), prev(),
  goto(scene, beat, opts),   // 从 1 数。opts: { at: 秒数 | 'end', freeze: true } 把这一拍定在那一刻；
                             //            { transition: 0..1 } 把「进入这一场」的转场定在那个进度
  info(),                    // { scene, beat, scenes, beats, beatsPerScene, name, t, dur, done,
                             //   transition, renderScale, notes, errors }
}
```

- `beats` 是当前场的拍数，`beatsPerScene` 是每场拍数的数组。
- `dur` 是当前拍的动画时长（秒），`t` 是已经播了多久。
- `goto` 必须是确定的：同一个 `(场, 拍, 时刻)` 永远画出同一个画面，不管之前在放什么。每一拍的状态都由 `(拍, t)` 直接算出来，不要逐帧累加。跳转、回退、截图都靠这一点。
- 地址栏 hash 跟着位置走：`#3-2` 打开第 3 场第 2 拍，`#3-2@1.5` 定在 1.5 秒，`#3-2@end` 定在结尾，`#3-2~0.5` 把进入这一场的转场定在一半。往前放时用 `history.replaceState` 更新 hash。
- 按键：→、空格、回车、PageDown、点击是下一拍；←、退格、PageUp 是上一拍；N 备注；F 全屏；P 帧率面板；A 自动播放（可选）。
- 一拍还在播时按下一拍，先把它跳到结尾，再按一次才前进。按上一拍时显示上一拍的结尾画面。

## 好用的结构

- **固定逻辑画布** 1920×1080，所有 2D 排版都按它来；真实画布按窗口等比缩放，比例不对加黑边。设备像素比最高取 2。
- **一张演示表**，用数据描述各场各拍：场名、转场类型、背景色；每拍有 `main`、`sub`、`dur`、`notes`，可选 `autoNext` 秒数。各场的类从这张表读。
- **每场一个类**，有 `render(renderer, target, beat, t, clock)`，画到自己的渲染目标上。每场有自己的 three.js `Scene` 和相机，物件在第一次显示时才建，只建一次。
- **转场** 把两个渲染目标合起来：离开的那场定在最后一拍结尾，进来的那场定在第一拍开头，中间用着色器或一个小的 3D 动作衔接。转场 1 到 1.5 秒，类型写在演示表里。
- **处处用缓动。** 每个动作都用缓动曲线（三次、回弹、弹簧），匀速运动看着很机械。一组东西要错开出场。

## 字

- 字用 canvas 2D 画成贴图，按 1920×1080 逻辑坐标排版，不用 DOM 覆盖层。这样字在片子里面，能跟着转场一起动，截图也是真实效果。
- 只用系统字体。中文：`"PingFang SC","Microsoft YaHei","Hiragino Sans GB","Noto Sans CJK SC",sans-serif`；衬线：`"Songti SC","STSong","SimSun","Noto Serif CJK SC",serif`。
- 主句 72 到 96 像素，小字 32 到 40 像素，字距放松一点，底下垫一层柔和的暗色渐变或暗角，压在什么画面上都看得清。
- 转场一开始，上一场的字先淡掉，下一场的字等转场快结束再出来，免得两句叠在一起。
- 字的内容变了才重画贴图，也只在那时上传到显卡（见 performance.md）。

## 开场那页无聊幻灯片

做得跟默认办公模板一模一样：白底，Arial 一类的标题，要点，灰色网格线的默认样式图表，页脚，页码，全部画在一张 canvas 上。蓝色选中框（细蓝边、方形控制点、旋转手柄）、文字光标、鼠标光标也画在同一张 canvas 上。打字时每个字的间隔不均匀；中文能做的话，把输入法的拼音组字过程（拼音带下划线，然后上屏成汉字）也做出来。

## 备注和角落信息

- N 打开备注面板：底部半透明深色，字约 28 像素，显示当前拍的备注和位置，比如 `3 / 7 · 第 2 / 3 拍`。地址里带 `?notes` 时一打开就显示。
- P 打开小帧率面板：当前帧率、渲染缩放、绘制次数。
- `__errors` 里的错误用红字画在角落，坏掉的场一眼就能看到。

## 声音（可选）

要加声音就用 WebAudio 合成，不用音频文件。声音要轻，用户第一次操作后才开始，按 M 静音。
