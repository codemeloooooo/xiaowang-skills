---
name: twin-ask
description: 给 twin-merge 做出来的飞书数字分身加上「主动发问」：干到一半翻完记录还缺关键信息、且群开着提问权限时，分身自己去群里问同事（原地追问或去允许的群新发一条），把提问绑回原任务单并记下在等谁给什么；同事回复后认回原单、确认没有在跑的轮次再叫醒续跑；单已结单收到回复只用 @all 记一笔不叫醒；碰到必须先问本人的敏感事项还是写草稿等他。用户说「给我的分身加上主动发问」「缺信息让分身自己去群里问」「twin-ask」，或者跟着小旺数字分身教程第 5 期做时使用。要先有 twin-start、twin-context 和 twin-merge 做好的 my-twin/ 项目。
compatibility: 需要 twin-start、twin-context 和 twin-merge 做好、自检通过的 my-twin/ 项目，飞书 lark-cli 已以用户本人身份登录，Multica daemon 在跑，和一个能在命令行一次性问答的 AI Agent（就是装这个 skill 的那个）。
---

# twin-ask：缺东西自己去群里问，回了叫醒接着干

上期的分身已经会把同一件事的消息合并进同一张任务单了，但它遇到缺链接、缺数据的时候，还是只能写一句「我确认下」原地干等，你不在工位它就一直卡着。

做完这一步，你的分身会学会**主动发问**：

- **缺信息且群开权限才开口问**：翻完聊天记录和文档还缺关键信息，而且目标群在允许提问清单里，分身才会去群里问同事；平常不会替你乱答话。
- **问出去绑回原单，写清在等谁**：答案就在当前讨论串里的就接着原串问，不在这个群的就去允许提问的群新发一条消息；同时把提问绑回原任务单，在单里写清楚「正在等谁给什么」，这一轮先停下来等回复。
- **同事一回复，认回原单再叫醒**：同事在提问下面回一句，分身靠问出去时绑好的单号认回原来那张任务单，先确认没有正在跑的轮次（免得掐断正在跑的活），再把任务单叫醒接着往下干。
- **结单不乱叫醒，敏感事先问你**：任务单已经结单后同事才补回一句，只用 `@all` 安静记进单里留痕，不再叫醒；碰到你定下的敏感情况（比如对外报价、改活动时间、删东西），还是先写草稿问你本人，不去问同事。

框架是定死的，不要问用户技术选择：

- 提问统一走 `tool.mjs ask`，只有 `config.json` 的 `ask.askableChats` 里列出的群允许发问，发出的提问消息记录在 `data/tasks/<单号>.json` 的 `asks` 里并绑定原任务单号。
- `twin.mjs` 拉到回复命中已发出的提问时（回复那条消息或同一话题），先查 Multica 任务单当前状态：还在开着就写入评论、检查当前没有运行中的轮次后调用 `multica issue rerun` 叫醒续跑；已经结单（`done` / `cancelled`）就只发一条 `[@all](mention://all/all)` 开头的新评论留痕，不叫醒。
- `ask.askOwnerFirst` 里列出的敏感情况，在 `prompts/agent.md` 里写明必须先问主人，不去问同事。

他多半是不写代码的小白：每一步用大白话说清在干什么、他要做什么。

## 流程

### 1. 检查上期的分身和任务合并在不在

在当前目录和上一级找 `my-twin/`（有 `twin.mjs` 和 `config.json` 的目录）。

- 没找到：跟他说这一步是加在前面三期分身上的，得先把 `twin-start`、`twin-context` 和 `twin-merge` 做完再来。
- 找到了：确认上期 `twin-merge` 的东西也在（`selfcheck-merge.mjs`、`prompts/judge.md`、`config.json` 里有 `merge`），跟他确认就是这个分身，进 `my-twin/` 跑一次 `node selfcheck-merge.mjs` 确认上期自检通过（没过的话先按报错把上期修好）。

### 2. 沿用上期飞书权限，不用重新扫码

这期用到的飞书读写（发群消息 `im +messages-send`、回消息 `im +messages-reply`、拉群消息 `im +chat-messages-list`、拉话题 `im +threads-messages-list`、读消息 `im +messages-mget`、列群 `im +chat-list`）全在 `twin-start` 和 `twin-context` 已经开过的权限范围里，**不用重新扫码授权**，直接跑 `lark-cli auth status` 确认 `identities.user` 还是 ready 就行。如果授权刚好过期了，再带他跑一次 `lark-cli auth login` 续上。

### 3. 问两件场景上的事

读 `references/questions.md`，一次问一件，每件给一个跟他岗位接近的例子：

1. 缺东西时，允许分身主动去哪几个群问同事（先用 `lark-cli im +chat-list --types group` 列出他在的群让他挑）。
2. 哪些重要情况必须先停下来问他本人，不能直接去群里问同事（比如对外报价、改活动时间、删东西、对外承诺）。

答完写进 `my-twin/config.json` 的 `ask` 字段（格式照 `assets/config.ask.example.json`），念给他听，他说行再往下走。

### 4. 给分身装上新本事

把本 skill 的 `assets/twin/` 整个复制进 `my-twin/`，同名文件覆盖（更新 `twin.mjs`、`tool.mjs`、`setup-agent.mjs`、`lib/multica.mjs`、`lib/outbox.mjs`、`lib/store.mjs`、`prompts/agent.md`、`prompts/judge.md`，新加 `selfcheck-ask.mjs`）。`config.json`、`persona.md`、`data/`、`代发记录.md`、`lib/context.mjs`、`lib/filter.mjs`、`lib/feishu.mjs`、`lib/brain.mjs` 是他自己的和上期留下的，不动。

然后在 `my-twin/` 里跑 `node setup-agent.mjs`，把分身 agent 的说明更新成新版（把 `ask.askableChats` 和 `ask.askOwnerFirst` 填进说明，教会它什么时候用 `tool.mjs ask`、什么时候先写草稿问主人）。

如果主程序 `node twin.mjs` 正在后台跑着，先停掉旧的，再重新在后台启动让新代码生效。

### 5. 自检

在 `my-twin/` 里跑 `node selfcheck-ask.mjs`，要几分钟，跑的时候请他打开 Multica 看板看着。它让机器人在测试群扮同事做三件事：

1. 发一条缺关键信息的需求（问海报二维码但群里没给链接），确认分身主动在测试群发问、Multica 任务单里写下正在等谁。
2. 同事号在提问下面回复所需链接，确认回复记回原单并自动叫醒续跑、写出带这条链接的草稿。
3. 把这张任务单关掉后同事再补发一句，确认分身只把这句话记进单里，运行轮数和状态都不变。

三条测试全打勾才算做成。脚本开头会先关掉以前留下的自检单，跑完会自动等分身收工并把本次自检开出的单取消、清理本地自检状态。哪一步打叉，按报错修好再跑。常见问题：

- 没去群里问而是写了「我确认下」：检查 `config.json` 的 `ask.askableChats` 里有没有包含测试群，以及 `node setup-agent.mjs` 有没有重跑。
- 同事回复后没认回原单或没叫醒：看 `data/twin.log` 有没有命中提问记录并触发 `wakeIssue`，确认提问消息 id 已记进 `data/tasks/<单号>.json` 的 `asks`。
- 结单后补发又把单叫醒了：检查 `twin.mjs` 的 `handleOutboundFollowup` 有没有先查 `getIssue` 状态、已结单时是否传了 `{ quiet: true }`。

### 6. 交给他

自检过了，告诉他三件事：

- 现在分身干到一半缺信息时，会自己去你允许的群里问同事，不用你当跑腿再问一遍。
- 提问发出去后，Multica 任务单里会写明正在等谁给什么，同事一回复就自动叫醒原单接着干；如果单子已经关了，同事再补一句也只会安静记一笔，不会乱唤醒。
- 想增减允许发问的群，或者补充必须先问你本人的敏感情况，改 `config.json` 的 `ask`，重跑一下 `node setup-agent.mjs` 并重启主程序就生效。

## 代码在哪

在 `twin-merge` 的骨架上升级的：

| 文件 | 管什么 |
|---|---|
| `twin.mjs` | 拉到回复命中 `task.asks` 时走 `handleOutboundFollowup`：开着的单写入回复、确认无在跑轮次后 `wakeIssue` 叫醒续跑；已结单的用 `@all` 静默记一笔不唤醒 |
| `tool.mjs` | 新增 `ask` 命令：校验目标群在 `askableChats`、调 `askColleague` 发问、在单里写下 `waiting`（正在等谁给什么）并把状态设为 `in_review` |
| `lib/outbox.mjs` | 新增 `askColleague`：同群回复原串、跨群发新消息，返回消息与话题 id 绑定原单 |
| `lib/multica.mjs` | 新增 `wakeIssue`（查 `runs` 确认无在跑轮次后再 `issue rerun`，防掐断正在跑的任务） |
| `lib/store.mjs` | `Tasks` 新增 `byOutboundAsk`（按 `reply_to` 或 `thread_id` 匹配 `task.asks` 认回原单）与 `remove`（清理自检本地状态） |
| `prompts/agent.md` | 教分身缺关键信息且非敏感事项时用 `tool.mjs ask` 去群里问，敏感事项先写草稿问主人，收到提问回复后接着起草 |
| `prompts/judge.md` | 候选单带出 `正在等` 信息，同事没点回复直接接话时也能对回正在等的单 |
| `setup-agent.mjs` | 把 `ask.askableChats` 和 `ask.askOwnerFirst` 填进分身 agent 说明 |
| `selfcheck-ask.mjs` | 三项自检脚本 |
