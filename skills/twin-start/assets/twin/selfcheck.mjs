#!/usr/bin/env node
// 自检：让飞书应用的机器人在测试群里扮同事，走一遍完整流程，看分身是不是真的做成了。
//   1. 机器人 @你 问一句 → 草稿应该出现在工作台
//   2. 机器人发一句跟你无关的 → 应该被跳过
//   3. 替你在工作台回「行」 → 分身应该以你的名义回复机器人那句，并记进 代发记录.md
// 分身没在跑也没关系，脚本自己一轮一轮驱动它。
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { lark, listMessages, replyText, whoAmI } from "./lib/feishu.mjs";

const ROOT = dirname(fileURLToPath(import.meta.url));
const STATE = join(ROOT, "data", "state.json");
const PID = join(ROOT, "data", "twin.pid");
const LOG = join(ROOT, "代发记录.md");

const config = JSON.parse(readFileSync(join(ROOT, "config.json"), "utf8"));
const test = config.groups.find((g) => g.test);
if (!test) fail("config.json 里没有标了 \"test\": true 的测试群。");
if (test.mode !== "draft") fail(`测试群要设成「写好等你点头」（mode: "draft"），现在是 ${test.mode}。`);

const me = await whoAmI();
const running = isRunning();
const twin = running ? null : await (await import("./twin.mjs")).createTwin();
console.log(running ? "分身正在跑，直接看它的反应。" : "分身没在跑，自检脚本替它一轮一轮跑。");

const startedAt = new Date(Date.now() - 60_000).toISOString();
const results = [];

// 1 和 2：机器人扮同事发两句
const asked = await lark(["im", "+messages-send", "--chat-id", test.chatId, "--text", `<at user_id="${me.openId}">${me.name}</at> 自检：收到的话回我一句「收到」`], { as: "bot" });
const noise = await lark(["im", "+messages-send", "--chat-id", test.chatId, "--text", "（自检）今天下午茶是奶茶，放前台了，大家自己拿"], { as: "bot" });
console.log("机器人在测试群发了两句：一句 @你，一句跟你无关的。");

const draft = await waitFor(() => drafts().find((d) => d.source?.message_id === asked.message_id && d.cardIds?.length), "草稿出现在工作台");
results.push(check(draft, "@你的那句，草稿发到了工作台", draft && `草稿：${draft.reply || "（空，分身觉得不用回）"}`));
const noiseSkipped = Boolean(seen()[noise.message_id]) && !drafts().some((d) => d.source?.message_id === noise.message_id);
results.push(check(noiseSkipped, "跟你无关的那句被跳过了"));

if (draft?.reply) {
  await replyText(draft.cardIds.at(-1), "行");
  console.log("替你在工作台回了「行」。");
  const sent = await waitFor(() => drafts().find((d) => d.no === draft.no && d.status === "sent"), "分身代你发出去");
  const inGroup = (await listMessages(test.chatId, startedAt)).find((m) => m.sender?.id === me.openId && m.reply_to === asked.message_id);
  results.push(check(sent && inGroup, "点头以后，以你的名义回复了测试群", inGroup && `群里看到你说：${inGroup.content}`));
  const logged = existsSync(LOG) && readFileSync(LOG, "utf8").includes(inGroup?.message_id || "没有这条");
  results.push(check(logged, "代发记录.md 记下了这一条"));
}

const ok = results.every(Boolean) && results.length === 4;
console.log(ok ? "\n自检通过：你的分身做成了。" : "\n自检没通过，看上面打 ✗ 的那一步。");
process.exit(ok ? 0 : 1);

async function waitFor(get, what, timeoutMs = 4 * 60 * 1000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (twin) await twin.round();
    const hit = get();
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, running ? 5000 : 1000));
  }
  console.log(`等了 ${timeoutMs / 60000} 分钟还没等到：${what}`);
  return null;
}

function readState() {
  return existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : { drafts: [], seen: {} };
}
function drafts() { return readState().drafts || []; }
function seen() { return readState().seen || {}; }

function isRunning() {
  if (!existsSync(PID)) return false;
  try { process.kill(Number(readFileSync(PID, "utf8")), 0); return true; } catch { return false; }
}

function check(pass, label, detail) {
  console.log(`${pass ? "✓" : "✗"} ${label}${detail ? `（${detail}）` : ""}`);
  return Boolean(pass);
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
