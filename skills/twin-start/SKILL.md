---
name: twin-start
description: 从零做一个自己的飞书数字分身：本机常驻程序注意着你选的飞书群和私聊，跟你有关的消息（私聊你、@你、回复你、你说过话的话题、按你给的规则判断相关的群消息）在 Multica 开一张任务单，派给跑在你本机 AI Agent 上的分身起草回复；草稿贴在任务单里，也同步到你的飞书工作台，你在任意一边说「行」它才以你本人的名义发出去，发过的都记在代发记录里。用户说「做数字分身」「做个飞书分身」「帮我注意飞书消息」「替我回飞书」「twin-start」，或者跟着小旺数字分身教程第 2 期做时使用。后面几期的 twin-* skill 都接着这个项目往上加。
compatibility: 需要 Node 22 以上、飞书账号、Multica 账号，和一个能在命令行一次性问答的 AI Agent（Claude Code、Codex 等，就是装这个 skill 的那个）。
---

# twin-start：做出你的第一个数字分身

做完以后，用户手上有一个跑在自己电脑上的分身：

- **消息过滤**：只理跟他有关的消息。私聊他、@他、回复他、他说过话的话题，这些看「坐标」就知道跟他有关；群里没点他名的，按他给的规则让 AI 判断。
- **任务单**：每条跟他有关的消息在 Multica 开一张任务单，派给他的分身 agent。看板上一眼看清有几件事、各走到哪一步、agent 每一轮干了什么。
- **放权**：每个会话由他定放多少权。「只提醒不回」只开单提醒他，「写好等你点头」草稿贴到任务单和飞书工作台等他说行，「直接回」写好直接发。
- **代发记录**：分身以他名义发出去的每一句，都记在项目里的 `代发记录.md`。

框架是定死的，不要问用户技术选择：

- 一个 Node 主程序隔 20 秒拉一次飞书，读写飞书全走官方 `lark-cli`，身份用 `--as user`，所以分身发的消息就是用户本人发的。
- 群里没点名的消息算不算跟他有关，主程序问他本机的 AI Agent，也就是正在照这个 skill 做事的你。调用方式写在 `config.json` 的 `agent`，见 `references/agents.md`。
- 任务管理和调度用 Multica：分身 agent 跑在他本机同一个 AI Agent 上，起草、改稿、发都在任务单里进行。
- agent 只能通过项目里的 `tool.mjs` 碰飞书，发消息前它会去任务单里找他点头的评论，没有就不发。
- 只有他自己的飞书群「工作台」同步草稿卡，他在手机上回「行」就会转成任务单评论。

用户只回答跟他工作场景有关的问题。他多半是不写代码的小白：每一步用大白话说清在干什么、他要做什么；需要他动手的（扫码、在浏览器里点）一次只给一件事。

## 流程

### 1. 检查环境

依次确认，缺什么带他装什么，装好一个再看下一个：

- Node 22 以上：`node -v`。
- 你自己能在命令行一次性问答：读 `references/agents.md`，认出你是哪个 Agent，记下 `agent` 的三项，第 2 步填进 config。
- lark-cli：`lark-cli --version`，没有就 `npm i -g @larksuite/cli`。
- 飞书应用和登录：`lark-cli auth status`。没配应用、没登录、或者缺消息相关的权限，读 `references/feishu-setup.md` 带他做完。最后 `identities.user` 和 `identities.bot` 都要是 ready（分身以他名义读写；自检时机器人扮同事）。
- Multica：`multica version`、`multica auth status`、`multica runtime list` 里有一条在线的、`provider` 对得上你这个 Agent 的。缺哪样读 `references/multica-setup.md` 带他做完。

### 2. 建项目

在当前目录建一个 `my-twin/`（目录已经有了就问他是接着用还是重做），把本 skill 的 `assets/twin/` 整个复制进去，`cd` 进去跑 `npm start` 之前什么都不用装。骨架代码不用改，个性化的只有 `config.json` 和 `persona.md`，下面一步步填。

先把机器上的东西写进 `config.json`（格式照 `config.example.json`）：`bins` 里 `lark-cli`、`multica` 用 `which` 查到的绝对路径，Multica 起 agent 时 PATH 不一定带着它们；`agent` 照 `references/agents.md` 填，填完跑 `node lib/brain.mjs ping` 确认能用；`multica.workspaceId` 照 `references/multica-setup.md` 第 3 节。

### 3. 建工作台和测试群

用他本人身份建两个群，建之前先跟他说一声要建什么、为什么：

- **工作台**：`lark-cli im +chat-create --as user --name "分身工作台" --description "只有我自己：分身的草稿同步到这里，我在这里点头"`。只有他自己。
- **测试群**：`lark-cli im +chat-create --as user --name "分身测试群" --bots <appId>`，把飞书应用的机器人拉进来，自检时它扮同事。`appId` 在 `lark-cli auth status` 里。

两个群的 `chat_id` 记进 `config.json`。测试群写成 `{"chatId": "...", "name": "分身测试群", "mode": "draft", "test": true}`。建好提醒他在飞书里把工作台置顶。

### 4. 问场景，填配置

读 `references/questions.md`，按顺序问五件事：做什么工作、要它注意哪几个群、群里没 @ 他的哪些算跟他有关、每个会话放多少权、说话什么风格。一次问一件，每件都给一个跟他岗位接近的例子，他答得模糊就帮他改成具体的再跟他确认。

答完写好 `config.json` 和 `persona.md`（格式照 `config.example.json` 和 `persona.example.md`），把这两个文件的要点用几句话念给他听，他说行再往下走。

### 5. 建分身 agent

在 `my-twin/` 里跑 `node setup-agent.mjs`。它在他的 Multica 工作区建一个「<他的名字>的分身」agent，跑在这台电脑上他用的这个 AI Agent 里，说明照 `prompts/agent.md` 填好（读 `persona.md`、写草稿、等点头、只用 `tool.mjs` 发），`agentId` 写回 config。告诉他去 Multica 里能看到这个新同事。

### 6. 自检

在 `my-twin/` 里跑 `node selfcheck.mjs`，要几分钟，跑的时候请他打开 Multica 看板看着。它让机器人在测试群 @他问一句、再发一句跟他无关的；看 Multica 有没有开出任务单、分身有没有写好草稿并同步到工作台、无关的有没有跳过；再替他在工作台回「行」，看分身有没有被叫醒、以他名义回复、记进代发记录。

五项全打勾才算做成。哪一步打叉，按报错修好再跑，不要跳过。常见问题：

- 机器人发不出消息：应用缺 bot 发消息权限，报错里有 `console_url`，带他去开发者后台开通。
- 任务单开了但草稿迟迟不来：Multica daemon 没在跑或者 agent 报错，看 `references/multica-setup.md`「常见问题」。
- 主程序这头报错：单跑 `node twin.mjs once` 看输出，通常是 lark-cli 授权过期。

### 7. 让它一直跑

自检过了，在 `my-twin/` 后台起 `node twin.mjs`，把输出写到 `data/twin.log`。告诉他四件事：

- 跟他有关的消息会在 Multica 开任务单，草稿贴在单子里，也同步到飞书「分身工作台」。在哪边回都行：「行」就发；直接说怎么改它就改；「不回」就算了。工作台里好几条在等时，引用那张卡片回复，或者开头写单号，比如「DEMO-12 行」。
- 发过的都在 `my-twin/代发记录.md`，每行带着任务单号，点回去能看到当时怎么写、谁点的头。
- 电脑重启或者关掉终端，主程序就停了，回到这个目录跑 `npm start` 重新起来；Multica 的 daemon 也要在跑。
- 飞书授权大约七天过期，到时候跑 `lark-cli auth login --domain im` 重新登录。

最后请他拿同事或者另一个号，在他选的群里真 @ 他一次，一起看任务单开出来、草稿到工作台、他回「行」、消息发出去。

## 改配置

想加群、换放权、改规则改 `config.json`，然后重启 `node twin.mjs`；改口吻、补「我知道的事」改 `persona.md`，不用重启，分身每次接单都会重读。想从「写好等你点头」改成「直接回」的，先提醒他：这个会话里分身发的话他事前看不到，只能事后翻代发记录和任务单。

## 代码在哪

`assets/twin/` 是完整能跑的骨架，后面几期的 skill 都在它上面加东西，所以别重写结构：

| 文件 | 管什么 |
|---|---|
| `twin.mjs` | 主程序：拉会话、消息过滤、开任务单、把工作台里的话转进任务单 |
| `tool.mjs` | 分身 agent 用的三个命令：draft、send、cancel |
| `setup-agent.mjs` | 在 Multica 建或更新分身 agent |
| `lib/filter.mjs` | 消息过滤：坐标判断加按规则问 AI |
| `lib/outbox.mjs` | 唯一的代发出口：查放权、查点头、发、写代发记录 |
| `lib/multica.mjs` | Multica CLI 封装：开单、评论、改状态 |
| `lib/feishu.mjs` | lark-cli 封装，全部 `--as user` |
| `lib/brain.mjs` | 用 `config.json` 的 `agent.ask` 问本机 AI Agent，只做判断 |
| `lib/store.mjs` | `data/` 下的记性：看过的消息、每张任务单 |
| `prompts/` | 判断规则和分身 agent 的说明 |
| `selfcheck.mjs` | 自检 |
