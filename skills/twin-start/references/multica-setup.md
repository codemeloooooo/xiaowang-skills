# Multica：装上、登录、让本机的 AI Agent 接单

分身靠 Multica 管任务：每条跟用户有关的消息开一张任务单，派给他的「分身」agent，agent 跑在他本机正在用的那个 AI Agent 上（Claude Code、Codex 这些，就是装了这个 skill 的那个）。用户在 Multica 看板上能看到每件事走到哪一步、agent 每一轮做了什么，也能在任务单评论里点头。

Multica 自己不带模型，它驱动用户已经装好、登录好的 AI Agent。先照 `references/agents.md` 确认这个 Agent 能一次性问答，再装 Multica。

## 1. 装 CLI

```bash
multica version
```

没有就装（macOS 和 Linux）：

```bash
curl -fsSL https://raw.githubusercontent.com/multica-ai/multica/main/scripts/install.sh | bash
```

Windows 用 PowerShell：`irm https://raw.githubusercontent.com/multica-ai/multica/main/scripts/install.ps1 | iex`。

不想碰终端的用户也可以装 Multica 桌面版（https://multica.ai/download），它自带后台程序，装好登录就把这台电脑接上了；CLI 照样要能在终端里用，桌面版装好后看 `multica version` 有没有。

## 2. 登录并启动后台

```bash
multica setup
```

它会打开浏览器让用户登录 multica.ai（没账号就当场注册，注册完自动有一个工作区），登录完自动启动本机的后台程序（daemon）。这一步要用户自己在浏览器里点，告诉他点完回来说一声。

确认：

- `multica auth status` 显示了他的账号。
- `multica daemon status` 是在跑。
- `multica runtime list --output json` 里有一条 `status` 是 `online`、`provider` 对得上他这个 Agent 的（Claude Code 是 `claude`，Codex 是 `codex`），就是这台电脑上的它，`provider` 记进 config 的 `agent.provider`。没有就 `multica daemon restart`，还没有说明 daemon 找不到这个 Agent 的命令，让他在同一个终端里确认它的 `--version` 能跑。

## 3. 记进 config.json

- `multica.workspaceId`：`multica workspace list --output json`，只有一个就用它；有好几个，列出名字问他放哪个。
- `multica.profile`：一般留空。用户另外配过 profile 才填。
- `bins.multica`：`which multica` 的绝对路径。

agent 由 `node setup-agent.mjs` 建，名字是「<他的名字>的分身」，说明照 `prompts/agent.md` 填好，`agentId` 和 `runtimeId` 它会自己写回 config。

## 常见问题

- **任务单开出来了，agent 一直没动**：看 `multica daemon status`，电脑睡眠或者重启以后 daemon 可能停了，`multica daemon start`。想开机自动起来：`multica daemon autostart --help`。
- **agent 跑了但报错**：在 Multica 网页里点开这张任务单看运行记录，或者 `multica issue runs <单号>`。最常见的是 agent 找不到 lark-cli，确认 config.json 里 `bins.larkCli` 是绝对路径。
