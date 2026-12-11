#!/usr/bin/env node
// twin-merge 自检：任务驱动与合并、旁白不叫醒。机器人在测试群扮同事：
//   1. 连发同一件事的三条（问海报进度、补要竖版、补加二维码）→ 只开一张任务单且三条都在里面
//   2. 再发一句纯旁白（「好的收到，辛苦了」）→ 并进同一张单，任务单没有新的一轮运行、状态没变
//   3. 再发一件别的事（要双十二活动文案）→ 另开一张之前不存在的新单，没有误并
// 开头会先清理以前自检留下还开着的「（自检）」单，收尾会自动等分身跑完再取消本次自检单并复查终态。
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

const tasks = new Tasks(DATA);
const me = await whoAmI();
const running = isRunning();
const twin = running ? null : await (await import("./twin.mjs")).createTwin();
console.log(running ? "主程序正在跑，直接看它的反应。" : "主程序没在跑，自检脚本替它一轮一轮跑。");

// 开头：关掉以前自检留下还开着的「（自检）」单，等它们真关稳
const stale = (await listOpenIssues({ config })).filter((i) => String(i.title || "").includes("（自检）"));
if (stale.length) {
  console.log(`发现 ${stale.length} 张以前留下的自检单（${stale.map((i) => i.identifier).join("、")}），先关稳再开始。`);
  await closeIssuesStably(stale.map((i) => i.identifier));
}

const existingBefore = new Set((await listOpenIssues({ config })).map((i) => i.identifier));
const at = `<at user_id="${me.openId}">${me.name}</at>`;
const results = [];

// 1. 同一件事连发三条
const m1 = await bot(`${at} （自检）双十二主海报好了没？`);
await sleep(1500);
const m2 = await bot("（自检）对了要竖版的");
await sleep(1500);
const m3 = await bot("（自检）再加个二维码");
console.log("机器人在测试群连发了同一件事的三条消息（问海报进度、要竖版、加二维码）。");

const t1 = await waitFor(() => tasks.byMessage(m1.message_id), "第一张任务单开出来", 3);
const allThreeInOne = t1 && await waitFor(() => {
  const cur = tasks.get(t1.identifier);
  const ids = new Set((cur?.messages || []).map((m) => m.message_id));
  return ids.has(m1.message_id) && ids.has(m2.message_id) && ids.has(m3.message_id) ? cur : null;
}, "三条消息合并进同一张单", 3);

const separate2 = tasks.byMessage(m2.message_id);
const separate3 = tasks.byMessage(m3.message_id);
const sameIssue = Boolean(allThreeInOne && separate2?.identifier === t1.identifier && separate3?.identifier === t1.identifier);
results.push(check(sameIssue, "连发三条同一件事的消息只开了一张单，且三条都在里面", t1?.identifier));

// 等第一轮草稿或运行稳定下来，再测旁白不叫醒
let runsBefore = 0;
let statusBefore = "";
if (sameIssue) {
  await waitIdle(t1.identifier, 6);
  runsBefore = (await runs(t1.identifier, { config }).catch(() => [])).length;
  statusBefore = (await getIssue(t1.identifier, { config }).catch(() => ({}))).status || "";

  // 2. 纯旁白不叫醒
  const m4 = await bot("（自检）好的收到，辛苦了");
  console.log("机器人在测试群发了一句纯旁白（「好的收到，辛苦了」）。");
  const mergedQuiet = await waitFor(() => {
    const cur = tasks.get(t1.identifier);
    return (cur?.messages || []).some((m) => m.message_id === m4.message_id) ? cur : null;
  }, "旁白合并进同一张单", 3);
  await sleep(10_000);
  const runsAfter = (await runs(t1.identifier, { config }).catch(() => [])).length;
  const statusAfter = (await getIssue(t1.identifier, { config }).catch(() => ({}))).status || "";
  const list = await comments(t1.identifier, { config }).catch(() => []);
  const inComments = list.some((c) => String(c.content || "").includes("好的收到，辛苦了"));
  const quietOk = Boolean(mergedQuiet && inComments && runsAfter === runsBefore && statusAfter === statusBefore);
  results.push(check(quietOk, "纯旁白合并进同一张单，且没有叫醒分身重跑", `${t1.identifier}，运行轮数 ${runsBefore} -> ${runsAfter}，状态 ${statusAfter}`));
} else {
  results.push(check(false, "纯旁白合并进同一张单，且没有叫醒分身重跑", "前一步未通过"));
}

// 3. 另一件事必须另开一张「之前不存在的」新单
const m5 = await bot(`${at} （自检）双十二活动文案写好了吗？`);
console.log("机器人在测试群发了一件别的事（要双十二活动文案）。");
const t2 = await waitFor(() => tasks.byMessage(m5.message_id), "另一件事落单", 3);
const isBrandNew = Boolean(t2 && !existingBefore.has(t2.identifier) && (!t1 || t2.identifier !== t1.identifier));
const newDetail = t2
  ? (isBrandNew ? t2.identifier : `误合并进了旧单 ${t2.identifier}`)
  : "超时未落单";
results.push(check(isBrandNew, "另一件事另开了一张新单，没有误并", newDetail));

// 收尾：等本次自检开出的单都跑完再取消并复查终态
const createdNow = [...new Set([t1?.identifier, isBrandNew ? t2?.identifier : null].filter(Boolean))];
if (createdNow.length) {
  console.log(`正在等待自检单收工并清理：${createdNow.join("、")}…`);
  await closeIssuesStably(createdNow);
}

const ok = results.length === 3 && results.every(Boolean);
console.log(ok ? "\n自检通过：任务驱动与合并已就绪。" : "\n自检没通过，看上面打 ✗ 的那一步。");
process.exit(ok ? 0 : 1);

function bot(text) {
  return lark(["im", "+messages-send", "--chat-id", test.chatId, "--text", text], { as: "bot" });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitIdle(identifier, minutes) {
  await waitFor(async () => {
    const r = await runs(identifier, { config }).catch(() => []);
    const active = r.some((x) => ["queued", "dispatched", "running", "waiting_local_directory"].includes(x.status));
    return !active ? r : null;
  }, `${identifier} 当前运行结束`, minutes);
}

async function closeIssuesStably(ids) {
  for (const id of ids) {
    await waitIdle(id, 4);
    await multica(["issue", "cancel-task", id], { config }).catch(() => {});
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await setStatus(id, "cancelled", { config }).catch(() => {});
      await sleep(3000);
      const cur = await getIssue(id, { config }).catch(() => null);
      if (cur?.status === "cancelled") break;
    }
    const finalIssue = await getIssue(id, { config }).catch(() => null);
    console.log(`清理自检单 ${id}：终态 ${finalIssue?.status || "未知"}`);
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
