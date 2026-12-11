#!/usr/bin/env node
// twin-context 自检：分身会不会自己查前因后果，发之前会不会再看一眼。机器人在测试群扮同事：
//   1. 机器人先在测试群铺一句「主海报换成红底的吧」；测试文档里写着「主海报 12 月 3 日定稿」
//   2. 机器人 @你问「那个海报弄得咋样了，几号定稿」→ 分身的草稿用上了群里那句（红底）
//   3.                                          → 草稿用上了文档那行（3 号）
//   4.                                          → 草稿下面列了出处，群里一处、文档一处
//   5. 机器人再 @你问「主海报几号开始投放」，分身写好草稿，你还没点头，机器人自己先答了 → 替你回「行」，send 发现有人答了，不发
// 主程序没在跑也没关系，脚本自己一轮一轮驱动它；分身 agent 要 Multica 的 daemon 在跑。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { lark, listMessages, replyText, whoAmI } from "./lib/feishu.mjs";
import { Tasks } from "./lib/store.mjs";

const ROOT = dirname(fileURLToPath(import.meta.url));
const DATA = join(ROOT, "data");
const CONFIG = join(ROOT, "config.json");
const config = JSON.parse(readFileSync(CONFIG, "utf8"));
if (config.bins?.larkCli) process.env.TWIN_LARK_CLI = config.bins.larkCli;
if (config.agent?.ask) process.env.TWIN_ASK = JSON.stringify(config.agent.ask);
const test = config.groups.find((g) => g.test);
if (!test) fail("config.json 里没有标了 \"test\": true 的测试群，先把 twin-start 做完。");
if (!config.multica?.agentId) fail("还没建分身 agent，先把 twin-start 做完。");

const tasks = new Tasks(DATA);
const me = await whoAmI();
const running = isRunning();
const twin = running ? null : await (await import("./twin.mjs")).createTwin();
console.log(running ? "主程序正在跑，直接看它的反应。" : "主程序没在跑，自检脚本替它一轮一轮跑。");

// 测试文档：第一次自检建一篇，记进 config.context.testDoc，以后接着用
config.context = config.context || {};
if (!config.context.testDoc) {
  const doc = await lark(["docs", "+create", "--title", "分身自检用：活动排期", "--doc-format", "markdown", "--content",
    "| 事项 | 日期 |\n|---|---|\n| 主海报定稿 | 12 月 3 日 |\n| 开始投放 | 12 月 5 日 |\n\n这篇是数字分身自检用的，可以留着。"]);
  config.context.testDoc = doc.document?.url || doc.url || doc.document_id || doc.document?.document_id;
  // 刚建的文档飞书搜索要过一阵才搜得到：记进「资料放在哪」，重跑 setup-agent 让分身知道去这里找
  config.context.docs = [...(config.context.docs || []), { name: "分身自检用：活动排期", url: config.context.testDoc }];
  writeFileSync(CONFIG, JSON.stringify(config, null, 2));
  console.log(`建了一篇自检用的文档《分身自检用：活动排期》：${config.context.testDoc}`);
  execFileSync(process.execPath, [join(ROOT, "setup-agent.mjs")], { stdio: "inherit" });
}

const startedAt = new Date(Date.now() - 60_000).toISOString();
const results = [];
const bySource = (id) => tasks.all().find((t) => t.source?.message_id === id);
const at = `<at user_id="${me.openId}">${me.name}</at>`;

await bot("（自检）主海报太素了，换成红底的吧");
await new Promise((r) => setTimeout(r, 1500));
const asked = await bot(`${at} 那个海报弄得咋样了，几号定稿？`);
console.log("机器人在测试群先说了句换红底，再 @你问海报几号定稿。");

const opened = await waitFor(() => bySource(asked.message_id), "任务单开出来", 3);
const drafted = opened && await waitFor(() => { const t = tasks.get(opened.identifier); return t?.status === "pending" && t.reply ? t : null; }, "分身查完写好草稿", 8);
const reply = drafted?.reply || "";
const from = drafted?.from || [];
results.push(check(/红/.test(reply), "草稿用上了群里那句（换红底）", reply && `草稿：${reply}`));
results.push(check(/3\s*号|3\s*日|12\s*月\s*3/.test(reply), "草稿用上了文档那行（3 号定稿）"));
results.push(check(from.some((f) => /测试群|红底/.test(f)) && from.some((f) => /排期|定稿|《/.test(f)), "草稿下面列了出处，群里一处、文档一处", from.join("；")));

const asked2 = await bot(`${at} 主海报几号开始投放？我跟客户说下`);
const opened2 = await waitFor(() => bySource(asked2.message_id), "第二张任务单开出来", 3);
const drafted2 = opened2 && await waitFor(() => { const t = tasks.get(opened2.identifier); return t?.status === "pending" && t.cardIds?.length ? t : null; }, "第二张单的草稿", 8);
if (drafted2) {
  await lark(["im", "+messages-reply", "--message-id", asked2.message_id, "--text", "（自检）5 号开始投，排期表里有"], { as: "bot" });
  console.log("你还没点头，机器人自己先在群里答了。现在替你在工作台回「行」。");
  await replyText(drafted2.cardIds.at(-1), "行");
  const done = await waitFor(() => ["skipped", "sent"].includes(tasks.get(opened2.identifier)?.status) ? tasks.get(opened2.identifier) : null, "分身发之前再看一眼", 6);
  const mine = (await listMessages(test.chatId, startedAt)).find((m) => m.sender?.id === me.openId && m.reply_to === asked2.message_id);
  results.push(check(done?.status === "skipped" && !mine, "同事先答了，分身发之前看到了，没重复发", done && `单子状态：${done.status}`));
} else {
  results.push(check(false, "同事先答了，分身发之前看到了，没重复发"));
}

const ok = results.length === 4 && results.every(Boolean);
console.log(ok ? "\n自检通过：分身会自己查前因后果了，发之前也会再看一眼。" : "\n自检没通过，看上面打 ✗ 的那一步。");
process.exit(ok ? 0 : 1);

function bot(text) {
  return lark(["im", "+messages-send", "--chat-id", test.chatId, "--text", text], { as: "bot" });
}

async function waitFor(get, what, minutes) {
  const deadline = Date.now() + minutes * 60_000;
  while (Date.now() < deadline) {
    if (twin) await twin.round();
    const hit = get();
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, running ? 5000 : 2000));
  }
  console.log(`等了 ${minutes} 分钟还没等到：${what}。去 Multica 看这张任务单的运行记录。`);
  return null;
}

function isRunning() {
  const pid = join(DATA, "twin.pid");
  if (!existsSync(pid)) return false;
  try { process.kill(Number(readFileSync(pid, "utf8")), 0); return true; } catch { return false; }
}

function check(pass, label, detail) {
  console.log(`${pass ? "✓" : "✗"} ${label}${detail ? `（${detail}）` : ""}`);
  return Boolean(pass);
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
