# 小旺的 Skills

AI说书人小旺开源的 skills，照 Anthropic 官方的 [Agent Skills 规范](https://agentskills.io/specification) 写，Claude Code、Codex 这些支持 skill 的 AI Agent 都能装。装上以后，你只管说想要什么、看着成品说感受，细活交给 AI。

| Skill | 做什么 |
|---|---|
| [cinematic-ppt](skills/cinematic-ppt) | 把演讲主题做成电影感的全屏 3D 演示 |
| [twin-start](skills/twin-start) | 从零做一个飞书数字分身：替你起草回复，你说「行」才用你的号发 |

## 安装

方式一，Claude Code 可以用插件市场（装一次，以后新 skill 也从这里装）：

```
/plugin marketplace add codemeloooooo/xiaowang-skills
/plugin install cinematic-ppt@xiaowang-skills
/plugin install twin-start@xiaowang-skills
```

方式二，任何 AI Agent 都行：把需要的 skill 目录复制到它读 skill 的地方，比如 Claude Code 是 `~/.claude/skills/`，Codex 是 `~/.codex/skills/`，别的 Agent 看它的文档，很多也认 `~/.agents/skills/`：

```bash
git clone https://github.com/codemeloooooo/xiaowang-skills
cp -r xiaowang-skills/skills/twin-start ~/.codex/skills/
```

---

## cinematic-ppt

把一个演讲主题变成一部「按一下走一拍」的电影感演示：全屏 3D 画面，用看得见摸得着的东西代替图表，转场用实物衔接，自带演讲者备注，Retina 屏和 4K 投影上也是 60 帧。

![示例：大模型迭代本质就是潮汕牛肉火锅](skills/cinematic-ppt/assets/example/sheet.jpg)

你只做三件事：给主题和素材，看分镜说行不行，看成片说感受。分镜自查、逐场搭建、截图自检、真显卡测帧率和优化，都由 AI 自己完成。

**需要**：Node 22 以上，Google Chrome。脚本会自己起一个无头 Chrome 来截图和测帧率，不碰你已经打开的浏览器。

**用法**：在一个空文件夹里打开你的 AI Agent，说：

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

## twin-start

数字分身教程第 2 期配套的 skill。做完以后，你电脑上跑着一个自己的飞书分身：

- **消息过滤**：私聊你、@你、回复你、你说过话的话题，它直接接过来；群里没点你名的，照你给的规则让 AI 判断，闲聊不理。
- **任务单**：每条跟你有关的消息在 [Multica](https://multica.ai) 开一张任务单，派给跑在你电脑 AI Agent 上的分身，看板上一眼看清每件事走到哪了。
- **放权**：每个群你定放多少权，只提醒不回，写好等你点头，或者直接回。
- **代发记录**：它用你的号发出去的每一句，都记在 `代发记录.md`，每行带着任务单号。

草稿贴在任务单里，也同步到一个只有你自己的飞书群「分身工作台」。在哪边回都行：「行」就发，直接说怎么改它就改，「不回」就算了。

**需要**：Node 22 以上，一个装得上 skill 的 AI Agent（Claude Code、Codex 等，判断消息和起草回复都用它），飞书账号，Multica 账号（免费注册）。lark-cli（飞书官方命令行）和 Multica CLI 没装的话 skill 会带你装，建飞书应用、扫码授权、登录 Multica 也会一步步带着做。

**用法**：在一个空文件夹里打开你的 AI Agent，把 skill 的链接丢给它，说一句：

> https://github.com/codemeloooooo/xiaowang-skills/tree/main/skills/twin-start 帮我做个数字分身

不用先装，它会自己把 skill 拿下来。已经装过的直接说「用 twin-start 帮我做一个数字分身」。

它会查环境、在你的飞书里建工作台和测试群，然后只问你工作上的事：做什么工作，要它注意哪几个群，群里哪些话算跟你有关，每个群放多少权，平时怎么说话（它会先翻你最近的消息自己总结）。接着在 Multica 建好你的分身 agent，最后跑自检：机器人在测试群里 @你，开出任务单，分身写好草稿同步到工作台，替你回「行」，消息发出去，记进代发记录，五项全过才算做成。

**里面有什么**：

```
skills/twin-start/
├── SKILL.md                  流程
├── references/
│   ├── feishu-setup.md       建飞书应用、授权、机器人权限
│   ├── agents.md             你用的 AI Agent 怎么接进来
│   ├── multica-setup.md      装 Multica、登录、让本机的 AI Agent 接单
│   └── questions.md          要问你的五件事和例子
└── assets/twin/              分身的完整代码，复制到你的项目里
    ├── twin.mjs              主程序：拉飞书、消息过滤、开任务单
    ├── tool.mjs              分身 agent 用的 draft、send、cancel
    ├── setup-agent.mjs       在 Multica 建分身 agent
    ├── lib/                  发出口和代发记录、飞书、Multica、AI Agent 的封装
    ├── prompts/              判断规则和分身 agent 的说明
    └── selfcheck.mjs         自检
```

后面几期的 twin-* skill 都接着这个项目往上加：回复前先翻聊天记录和文档，同一件事的几条消息并成一个任务，缺东西自己去问同事，经验你点头了才记。

---

## English

Open-source skills by 小旺 (AI说书人小旺), written to Anthropic's [Agent Skills specification](https://agentskills.io/specification), so they work in Claude Code, Codex and other agents that load skills.

- **cinematic-ppt** — turns a talk topic and its material into a cinematic, full-screen three.js presentation: one beat per keypress, physical metaphors instead of charts, object-based transitions, speaker notes, 60 fps at 2× pixels. You give the topic and your reactions; the skill handles the storyboard, scene-by-scene building with screenshot self-review, and real-GPU performance tuning. Requires Node 22+ and Google Chrome.

- **twin-start** — builds your own Feishu (Lark) digital twin from scratch, episode 2 of the 小旺 digital-twin tutorial. A small Node process on your machine watches the chats you pick, drafts replies to messages that concern you (DMs, @mentions, replies to you, threads you joined, plus group messages matching rules you give), opens a Multica issue for each one and assigns it to a twin agent running on your local AI agent (Claude Code, Codex, ...); the agent drafts the reply in the issue and mirrors it to a private "workbench" group, and sends it as you only after you reply "行" in either place. Every message sent on your behalf is logged. Uses the official lark-cli, Multica and whichever AI agent you installed the skill into. Requires Node 22+, an agent that supports skills, a Feishu account and a Multica account.

Install: `/plugin marketplace add codemeloooooo/xiaowang-skills`, then `/plugin install <skill>@xiaowang-skills`; or, in any agent, copy a folder from `skills/` into its skills directory (`~/.claude/skills/`, `~/.codex/skills/`, `~/.agents/skills/`, ...).

MIT License.
