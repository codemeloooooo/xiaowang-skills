#!/usr/bin/env node
// 分身 agent 在 Multica 任务单里干活时用的三个命令。agent 只能通过它们碰飞书：
//
//   node tool.mjs draft  <单号> --text "草稿" [--note "给主人的备注"]   贴草稿到任务单，同步一张卡到飞书工作台
//   node tool.mjs send   <单号>                                         用主人的号发出去（要他点过头，直接回的会话除外）
//   node tool.mjs cancel <单号>                                         主人说不回
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { comment, replyTarget, setStatus } from "./lib/multica.mjs";
import { DRAFT_MARK, modeLabel, postToWorkbench, sendAsMe } from "./lib/outbox.mjs";
import { Tasks } from "./lib/store.mjs";

const ROOT = dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(readFileSync(join(ROOT, "config.json"), "utf8"));
if (config.bins?.larkCli) process.env.TWIN_LARK_CLI = config.bins.larkCli;
const tasks = new Tasks(join(ROOT, "data"));
const ctx = { config, tasks, asAgent: true, logPath: join(ROOT, "代发记录.md") };
const say = async (text) => comment(task.identifier, text, ctx, { parent: await replyTarget(task.identifier, ctx) });

const [cmd, id, ...rest] = process.argv.slice(2);
const flag = (name) => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] : ""; };
const task = id && tasks.get(id);
if (!task) fail(`找不到任务单 ${id || "（没给单号）"}。用法见文件开头。`);

try {
  if (cmd === "draft") await draft();
  else if (cmd === "send") await send();
  else if (cmd === "cancel") await cancel();
  else fail(`不认识的命令 ${cmd}：draft、send、cancel`);
} catch (error) {
  fail(error.message);
}

async function draft() {
  const text = flag("text").trim();
  if (!text) fail("草稿是空的：--text \"要发出去的原话\"");
  task.reply = text;
  task.note = flag("note").trim();
  task.drafts = (task.drafts || 0) + 1;
  task.status = "pending";
  const how = task.mode === "auto" ? "这个会话放权是直接回，马上发。" : "回「行」我就发；想改直接说怎么改；回「不回」就算了。";
  await say(`${DRAFT_MARK}\n${text}${task.note ? `\n\n备注：${task.note}` : ""}\n\n${how}`);
  if (task.mode !== "auto") {
    const card = await postToWorkbench(cardText(task), ctx);
    task.cardIds = [...(task.cardIds || []), card.message_id];
  }
  tasks.put(task);
  console.log(`草稿已贴到 ${task.identifier}${task.mode === "auto" ? "" : "，也发到了工作台，等主人点头"}`);
}

async function send() {
  const { how } = await sendAsMe(task, ctx);
  task.status = "sent";
  tasks.put(task);
  await say(`已用主人的号回复「${task.chatName}」${task.source.sender?.name || ""}：\n${task.reply}`);
  await setStatus(task.identifier, "done", ctx).catch(() => {});
  await postToWorkbench(`${task.identifier} 发出去了（${how}）：${task.reply}`, ctx);
  console.log(`已发出，记进代发记录（${how}）`);
}

async function cancel() {
  task.status = "cancelled";
  tasks.put(task);
  await say("主人说不回，这张单关了。");
  await setStatus(task.identifier, "cancelled", ctx).catch(() => {});
  await postToWorkbench(`好，${task.identifier} 不回了。`, ctx);
  console.log("已取消");
}

function cardText(t) {
  const note = t.note ? `\n备注：${t.note}` : "";
  return `${t.identifier} ${t.chatName} · ${t.source.sender?.name || "?"}（${t.why}，${modeLabel(t.mode)}）\n「${t.source.content}」\n\n草稿：\n${t.reply}${note}\n\n回「行」我就发；想改直接说怎么改；回「不回」就算了。在 Multica 任务单里回也一样。`;
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
