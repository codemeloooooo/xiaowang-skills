# 用户在用哪个 AI Agent

twin-start 不挑 Agent。用户在哪个 AI Agent 里装了这个 skill（也就是正在照着它做事的你），分身就用哪个：主程序判断群消息算不算跟他有关时问它，Multica 里的分身 agent 也跑在它上面。

先认出你自己是哪个 Agent，再把它写进 `config.json` 的 `agent`：

| 字段 | 写什么 |
|---|---|
| `name` | 给用户看的名字，比如 `Codex` |
| `provider` | Multica 里这台电脑的 runtime 叫什么，照 `multica runtime list --output json` 里的 `provider` 抄 |
| `ask` | 一次性问答的命令，写成参数数组，第一项是 `which` 查到的绝对路径。问题默认从标准输入喂进去；这个 Agent 只认参数的，在参数里写 `{prompt}`，问题会填在那里。判断这一步只要文字进、文字出，选只读或者不给工具的模式 |

常见的几个：

| Agent | `provider` | `ask` |
|---|---|---|
| Claude Code | `claude` | `["/绝对路径/claude", "-p", "--tools", "", "--no-session-persistence"]` |
| Codex | `codex` | `["/绝对路径/codex", "exec", "--skip-git-repo-check", "--sandbox", "read-only", "--ephemeral", "-"]` |
| Kimi Code | `kimi` | `["/绝对路径/kimi", "-p", "{prompt}"]` |

表里没有的，看它 `--help` 里「跑一句话、打印回答就退出」的那个模式（常叫 `-p`、`--print`、`exec`、`run`），照上面的格式写。

写完在 `my-twin/` 里跑 `node lib/brain.mjs ping`，打出「agent.ask 能用」就对了。报错的话：

- **起不来**：路径不对，重新 `which` 一下写绝对路径。
- **退出码不是 0**：这个 Agent 没登录或者额度用完了，让用户在终端里先用它聊一句试试。
- **没回合法的 JSON**：多半是把过程日志也打到了标准输出，换成只打印最后回答的选项。
