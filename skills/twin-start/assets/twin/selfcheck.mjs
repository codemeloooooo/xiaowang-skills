#!/usr/bin/env node
// 自检：让飞书应用的机器人在测试群里扮同事，走一遍完整流程，看分身是不是真的做成了。
//   1. 机器人 @你 问一句 → Multica 里开出一张任务单，派给你的分身 agent
//   2. 分身写好草稿 → 贴在任务单里，也发到你的飞书工作台
//   3. 机器人再发一句跟你无关的 → 应该被跳过，不开单
//   4. 替你在工作台回「行」→ 转到任务单，分身被叫醒，用你的号回复机器人那句
//   5. 代发记录.md 记下这一条
// 主程序没在跑也没关系，脚本自己一轮一轮驱动它；分身 agent 要 Multica 的 daemon 在跑。
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { lark, listMessages, replyText, whoAmI } from "./lib/feishu.mjs";
import { Tasks } from "./lib/store.mjs";

const ROOT = dirname(fileURLToPath(import.meta.url));
const DATA = join(ROOT, "data");
const LOG = join(ROOT, "代发记录.md");
const config = JSON.parse(readFileSync(join(ROOT, "config.json"), "utf8"));
if (config.bins?.larkCli) process.env.TWIN_LARK_CLI = config.bins.larkCli;
const test = config.groups.find((g) => g.test);
if (!test) fail("config.json 里没有标了 \"test\": true 的测试群。");
if (test.mode !== "draft") fail(`测试群要设成「写好等你点头」（mode: "draft"），现在是 ${test.mode}。`);
if (!config.multica?.agentId) fail("还没建分身 agent，先跑 node setup-agent.mjs。");

const tasks = new Tasks(DATA);
const me = await whoAmI();
const running = isRunning();
const twin = running ? null : await (await import("./twin.mjs")).createTwin();
console.log(running ? "主程序正在跑，直接看它的反应。" : "主程序没在跑，自检脚本替它一轮一轮跑。");

const startedAt = new Date(Date.now() - 60_000).toISOString();
const results = [];
const bySource = (id) => tasks.all().find((t) => t.source?.message_id === id);

const asked = await lark(["im", "+messages-send", "--chat-id", test.chatId, "--text", `<at user_id="${me.openId}">${me.name}</at> 自检：收到的话回我一句「收到」`], { as: "bot" });
const noise = await lark(["im", "+messages-send", "--chat-id", test.chatId, "--text", "（自检）今天下午茶是奶茶，放前台了，大家自己拿"], { as: "bot" });
console.log("机器人在测试群发了两句：一句 @你，一句跟你无关的。");

const opened = await waitFor(() => bySource(asked.message_id), "任务单开出来", 3);
results.push(check(opened, "@你的那句，Multica 里开了任务单", opened?.identifier));
const drafted = opened && await waitFor(() => { const t = tasks.get(opened.identifier); return t?.status === "pending" && t.cardIds?.length ? t : null; }, "分身写好草稿", 6);
results.push(check(drafted, "分身写好草稿，发到了工作台", drafted && `草稿：${drafted.reply}`));
results.push(check(!bySource(noise.message_id), "跟你无关的那句被跳过了，没开单"));

if (drafted) {
  await replyText(drafted.cardIds.at(-1), "行");
  console.log("替你在工作台回了「行」，等分身被叫醒发出去。");
  const sent = await waitFor(() => tasks.get(opened.identifier)?.status === "sent", "分身代你发出去", 6);
  const inGroup = (await listMessages(test.chatId, startedAt)).find((m) => m.sender?.id === me.openId && m.reply_to === asked.message_id);
  results.push(check(sent && inGroup, "点头以后，分身用你的号回复了测试群", inGroup && `群里看到你说：${inGroup.content}`));
  results.push(check(existsSync(LOG) && readFileSync(LOG, "utf8").includes(opened.identifier), "代发记录.md 记下了这一条"));
}

const ok = results.length === 5 && results.every(Boolean);
console.log(ok ? "\n自检通过：你的分身做成了。" : "\n自检没通过，看上面打 ✗ 的那一步。");
process.exit(ok ? 0 : 1);

async function waitFor(get, what, minutes) {
  const deadline = Date.now() + minutes * 60_000;
  while (Date.now() < deadline) {
    if (twin) await twin.round();
    const hit = get();
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, running ? 5000 : 2000));
  }
  console.log(`等了 ${minutes} 分钟还没等到：${what}。去 Multica 看这张任务单的运行记录，通常是 daemon 没在跑或 agent 报错了。`);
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
