# 小旺的 Skills

AI说书人小旺开源的 [Claude Code](https://claude.com/claude-code) skills。装上以后，你只管说想要什么、看着成品说感受，细活交给 AI。

| Skill | 做什么 |
|---|---|
| [cinematic-ppt](skills/cinematic-ppt) | 把演讲主题做成电影感的全屏 3D 演示 |

## 安装

方式一，用插件市场（装一次，以后新 skill 也从这里装）：

```
/plugin marketplace add codemeloooooo/xiaowang-skills
/plugin install cinematic-ppt@xiaowang-skills
```

方式二，只复制需要的 skill 目录：

```bash
git clone https://github.com/codemeloooooo/xiaowang-skills
cp -r xiaowang-skills/skills/cinematic-ppt ~/.claude/skills/
```

---

## cinematic-ppt

把一个演讲主题变成一部「按一下走一拍」的电影感演示：全屏 3D 画面，用看得见摸得着的东西代替图表，转场用实物衔接，自带演讲者备注，Retina 屏和 4K 投影上也是 60 帧。

![示例：大模型迭代本质就是潮汕牛肉火锅](skills/cinematic-ppt/assets/example/sheet.jpg)

你只做三件事：给主题和素材，看分镜说行不行，看成片说感受。分镜自查、逐场搭建、截图自检、真显卡测帧率和优化，都由 AI 自己完成。

**需要**：Node 22 以上，Google Chrome。脚本会自己起一个无头 Chrome 来截图和测帧率，不碰你已经打开的浏览器。

**用法**：在一个空文件夹里打开 Claude Code，说：

> 用 cinematic-ppt 帮我做一份演示，主题是《……》，素材在 素材.md

1. 它先写分镜，给你看总览表。你只说感受：「第 4 场有点无聊」「太满了」。说「行」它才开工。
2. 它一场一场地做，每做完一场自己截图检查，改到满意再做下一场。
3. 做完在真显卡上逐拍测帧率，卡就自己找原因、自己优化。
4. 交给你 `index.html` 和一张全片缩略图。你看完继续说感受，它接着改。

放映：→、空格或点击下一拍，← 上一拍，N 备注，F 全屏，P 帧率面板。

**里面有什么**：

```
skills/cinematic-ppt/
├── SKILL.md                  流程
├── references/
│   ├── techniques.md         七个导演招式
│   ├── storyboard.md         分镜模板和自查清单
│   ├── player.md             播放器规格
│   ├── visual-check.md       截图验收清单、把感受翻译成改动
│   └── performance.md        性能标准和优化方法
├── scripts/
│   ├── shoot.mjs             逐拍截图、缩略图、报错和空转场检查
│   └── fps.mjs               真显卡逐拍测帧率
└── assets/example/           火锅主题的完整成片
```

**致谢**：导演招式受 claude.ai 上一份公开演示 *The Last Boring Slide* 启发，这里只总结手法，不包含它的任何代码。

---

## English

Open-source Claude Code skills by 小旺 (AI说书人小旺).

- **cinematic-ppt** — turns a talk topic and its material into a cinematic, full-screen three.js presentation: one beat per keypress, physical metaphors instead of charts, object-based transitions, speaker notes, 60 fps at 2× pixels. You give the topic and your reactions; the skill handles the storyboard, scene-by-scene building with screenshot self-review, and real-GPU performance tuning. Requires Node 22+ and Google Chrome.

Install: `/plugin marketplace add codemeloooooo/xiaowang-skills`, then `/plugin install cinematic-ppt@xiaowang-skills`; or copy a folder from `skills/` into `~/.claude/skills/`.

MIT License.
