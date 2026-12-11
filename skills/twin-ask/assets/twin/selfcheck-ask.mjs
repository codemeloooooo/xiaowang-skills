#!/usr/bin/env node
// twin-ask 自检：主动发问与等待唤醒。机器人在测试群扮同事：
//   1. 发一条缺关键信息的需求（要生成海报二维码但没给链接）→ 分身主动在测试群发问，Multica 单里写下正在等谁
//   2. 同事在提问下面回复所需链接 → 回复记回原单并自动叫醒续跑，写出带这条链接的草稿
//   3. 把任务单关掉后同事再补发一句 → 只用 @all 记进单里，运行轮数和状态都不变
// 开头会先清理以前自检留下还开着的「（自检）」单，收尾会自动等分身跑完再取消本次自检单、复查终态并清理本地自检状态。
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { lark, whoAmI } from "./lib/feishu.mjs";
import { comments, getIssue, listOpenIssues, multica, runs, setStatus } from "./lib/multica.mjs";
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
const askable = (config.ask?.askableChats || []).some((c) => c.chatId === test.chatId);
if (!askable) fail("config.json 的 ask.askableChats 里没有包含测试群，先把测试群加进允许提问清单。");

const tasks = new Tasks(DATA);
const me = await whoAmI();
const running = isRunning();
const twin = running ? null : await (await import("./twin.mjs")).createTwin();
console.log(running ? "主程序正在跑，直接看它的反应。" : "主程序没在跑，自检脚本替它一轮一轮跑。");

// 开头：关掉以前自检或测试群留下的旧单（只清分身测试群和「（自检）」单，不碰客服对接群），等它们真关稳
const stale = (await listOpenIssues({ config })).filter((i) => String(i.title || "").includes("（自检）") || String(i.title || "").startsWith(`${test.name} ·`));
if (stale.length) {
  console.log(`发现 ${stale.length} 张测试群旧单（${stale.map((i) => i.identifier).join("、")}），先关稳再开始。`);
  await closeIssuesStably(stale.map((i) => i.identifier));
  for (const i of stale) tasks.remove(i.identifier);
}

const at = `<at user_id="${me.openId}">${me.name}</at>`;
const results = [];

// 1. 缺关键信息的需求 → 分身主动在群里发问，单里写下「正在等」
const tag = Date.now().toString().slice(-4);
const token = `https://example.com/promo-${tag}`;
const m1 = await bot(`${at} （自检）请把「春促-${tag}」活动的专属落地页发给客户，群里还没发过。`);
console.log(`机器人在测试群发了一条缺关键信息的需求（「春促-${tag}」落地页未知）。`);

const t1 = await waitFor(() => tasks.byMessage(m1.message_id), "任务单开出来", 3);
const asked = t1 && await waitFor(() => {
  const cur = tasks.get(t1.identifier);
  return cur?.asks?.length && cur.waiting ? cur : null;
}, "分身主动去群里发问并写下正在等谁", 8);

const askInfo = asked?.asks?.at(-1);
results.push(check(Boolean(askInfo?.messageId && asked?.waiting), "分身主动在测试群发问，且任务单写下正在等谁", askInfo ? `${t1.identifier}，正在等：${asked.waiting}` : "未触发主动发问"));

// 2. 等发问这一轮收工后，同事在提问下面回复链接 → 回复记回原单并自动叫醒，写出带链接的草稿
let runsAfterWake = 0;
if (askInfo?.messageId) {
  await waitIdle(t1.identifier, 4);
  await colleagueReply(askInfo.messageId, `（自检）「春促-${tag}」落地页用这个链接：${token}`);
  console.log("同事号在提问下面回复了落地页链接。");
  const wokenDraft = await waitFor(() => {
    const cur = tasks.get(t1.identifier);
    const hasToken = cur?.reply?.includes(token) || (cur?.from || []).some((f) => f.includes(token));
    return cur?.status === "pending" && cur.reply && hasToken ? cur : null;
  }, "认回原单并叫醒写出带链接的草稿", 8);
  await waitIdle(t1.identifier, 4);
  runsAfterWake = (await runs(t1.identifier, { config }).catch(() => [])).length;
  const list = await comments(t1.identifier, { config }).catch(() => []);
  const replyRecorded = list.some((c) => String(c.content || "").includes(token));
  results.push(check(Boolean(wokenDraft && replyRecorded), "同事回复认回原单并自动叫醒，写出带链接的草稿", wokenDraft ? `${t1.identifier}，运行轮数 ${runsAfterWake}` : "未叫醒或草稿未带回链接"));
} else {
  results.push(check(false, "同事回复认回原单并自动叫醒，写出带链接的草稿", "前一步未发问"));
}

// 3. 把任务单关掉后同事再补一句 → 只记进单里，运行轮数和状态都不变
if (t1 && askInfo?.messageId) {
  await closeIssuesStably([t1.identifier], "done");
  const runsBeforeClosed = (await runs(t1.identifier, { config }).catch(() => [])).length;
  const statusBeforeClosed = (await getIssue(t1.identifier, { config }).catch(() => ({}))).status || "";
  const extraText = "（自检）对了，再加一个备用链接。";
  await colleagueReply(askInfo.messageId, extraText);
  console.log("任务单已结单，同事号又在下面补了一句。");

  const recorded = await waitFor(async () => {
    const list = await comments(t1.identifier, { config }).catch(() => []);
    return list.some((c) => String(c.content || "").includes("再加一个备用链接")) ? list : null;
  }, "结单后补充记进单里", 3);
  await sleep(10_000);
  const runsAfterClosed = (await runs(t1.identifier, { config }).catch(() => [])).length;
  const statusAfterClosed = (await getIssue(t1.identifier, { config }).catch(() => ({}))).status || "";
  const quietOk = Boolean(recorded && runsAfterClosed === runsBeforeClosed && statusAfterClosed === statusBeforeClosed);
  results.push(check(quietOk, "任务单结单后再补一句只记进单里，运行轮数和状态都不变", `${t1.identifier}，运行轮数 ${runsBeforeClosed} -> ${runsAfterClosed}，状态 ${statusAfterClosed}`));
} else {
  results.push(check(false, "任务单结单后再补一句只记进单里，运行轮数和状态都不变", "前一步未完成"));
}

// 收尾：清理本次自检开出的单并清理本地任务状态
if (t1?.identifier) {
  console.log(`正在清理自检单 ${t1.identifier} 及本地任务状态…`);
  await closeIssuesStably([t1.identifier], "cancelled");
  tasks.remove(t1.identifier);
}

const ok = results.length === 3 && results.every(Boolean);
console.log(ok ? "\n自检通过：主动发问已就绪。" : "\n自检没通过，看上面打 ✗ 的那一步。");
process.exit(ok ? 0 : 1);

function bot(text) {
  return lark(["im", "+messages-send", "--chat-id", test.chatId, "--text", text], { as: "bot" });
}

async function colleagueReply(messageId, text) {
  // 优先尝试全局 lark-cli 的同事 profile（ajie / xiaozhou），不可用时退回测试群机器人回复
  for (const profile of ["ajie", "xiaozhou"]) {
    const sent = await new Promise((resolve) => {
      execFile("lark-cli", ["--profile", profile, "im", "+messages-reply", "--message-id", messageId, "--text", text, "--as", "bot", "--format", "json"], { timeout: 15_000 }, (err, stdout) => {
        if (err) return resolve(null);
        try { const b = JSON.parse(stdout); resolve(b?.ok ? b.data : null); } catch { resolve(null); }
      });
    });
    if (sent) return sent;
  }
  return lark(["im", "+messages-reply", "--message-id", messageId, "--text", text], { as: "bot" });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitIdle(identifier, minutes) {
  await waitFor(async () => {
    const r = await runs(identifier, { config }).catch(() => []);
    const active = r.some((x) => ["queued", "dispatched", "running", "waiting_local_directory", "in_progress", "pending", "claimed"].includes(x.status));
    return !active ? r : null;
  }, `${identifier} 当前运行结束`, minutes);
}

async function closeIssuesStably(ids, targetStatus = "cancelled") {
  for (const id of ids) {
    await waitIdle(id, 4);
    if (targetStatus === "cancelled") {
      await multica(["issue", "cancel-task", id], { config }).catch(() => {});
    }
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await setStatus(id, targetStatus, { config }).catch(() => {});
      await sleep(3000);
      const cur = await getIssue(id, { config }).catch(() => null);
      if (cur?.status === targetStatus) break;
    }
    const finalIssue = await getIssue(id, { config }).catch(() => null);
    console.log(`自检单 ${id} 状态：${finalIssue?.status || "未知"}`);
  }
}

async function waitFor(get, what, minutes) {
  const deadline = Date.now() + minutes * 60_000;
  while (Date.now() < deadline) {
    if (twin) await twin.round();
    const hit = await get();
    if (hit) return hit;
    await sleep(running ? 5000 : 2000);
  }
  console.log(`等了 ${minutes} 分钟还没等到：${what}。`);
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
