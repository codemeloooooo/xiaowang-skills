#!/usr/bin/env node
// 在 Multica 里建（或更新）你的分身 agent（twin-ask 版）：跑在本机你用的那个 AI Agent 上，说明照 prompts/agent.md 填好。
// 建完把 agentId 和本机 node 的路径写回 config.json。改了 prompts/agent.md 再跑一次就更新。
import { readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fill } from "./lib/brain.mjs";
import { multica } from "./lib/multica.mjs";

const ROOT = dirname(fileURLToPath(import.meta.url));
const CONFIG = join(ROOT, "config.json");
const config = JSON.parse(readFileSync(CONFIG, "utf8"));
config.bins = { ...config.bins, node: process.execPath };
const ctx = { config };

const docs = (config.context?.docs || []).map((d) => d.name ? `${d.name}${d.url ? `（${d.url}）` : ""}` : d).join("、") || "没说，按关键词搜";
const askableChats = (config.ask?.askableChats || []).map((c) => c.name || c).join("、") || "未设置";
const askOwnerFirst = (config.ask?.askOwnerFirst || []).join("、") || "对外报价、改活动时间、删东西、对外承诺";
const instructions = fill(join(ROOT, "prompts", "agent.md"), {
  owner: config.owner.name,
  root: ROOT,
  node: process.execPath,
  docs,
  askableChats,
  askOwnerFirst,
});

let runtimeId = config.multica.runtimeId;
if (!runtimeId) {
  const out = await multica(["runtime", "list"], ctx);
  const list = Array.isArray(out) ? out : out.runtimes || [];
  const provider = config.agent?.provider;
  const online = list.filter((r) => r.status === "online");
  const mine = online.filter((r) => r.provider === provider);
  const here = mine.find((r) => String(r.name).includes(hostname().split(".")[0])) || mine[0];
  if (!here) {
    const seen = [...new Set(online.map((r) => r.provider))].join("、") || "没有";
    console.error(`Multica 里没找到在线的「${provider}」runtime（在线的有：${seen}）。确认 Multica 的 daemon 在跑（multica daemon start），config.json 的 agent.provider 跟 multica runtime list 里的 provider 写得一样。`);
    process.exit(1);
  }
  runtimeId = here.id;
  config.multica.runtimeId = runtimeId;
  console.log(`用这台电脑上的 ${config.agent?.name || provider}：${here.name}`);
}

const name = `${config.owner.name}的分身`;
if (!config.multica.agentId) {
  const out = await multica(["agent", "list"], ctx);
  const same = (Array.isArray(out) ? out : out.agents || []).find((a) => a.name === name);
  if (same) { config.multica.agentId = same.id; console.log(`工作区里已经有「${name}」，接着用它。`); }
}

if (config.multica.agentId) {
  await multica(["agent", "update", config.multica.agentId, "--instructions", instructions], ctx);
  console.log("分身 agent 的说明更新好了。");
} else {
  const agent = await multica(["agent", "create",
    "--name", name,
    "--description", `替${config.owner.name}起草飞书回复，他点头了才用他的号发。`,
    "--runtime-id", runtimeId,
    "--instructions", instructions,
    "--max-concurrent-tasks", "3",
  ], ctx);
  config.multica.agentId = agent.id || agent.agent?.id;
  console.log(`建好了 agent：${name}`);
}
writeFileSync(CONFIG, `${JSON.stringify(config, null, 2)}\n`);
