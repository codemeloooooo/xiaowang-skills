#!/usr/bin/env node
// 数字分身主程序：隔一会儿拉一次飞书，跟你有关的消息起草回复发到工作台，
// 你点头了再以你的名义发出去，发过的都记在 代发记录.md。
//
//   node twin.mjs        一直跑
//   node twin.mjs once   只跑一轮（调试用）
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { askJson, fill } from "./lib/brain.mjs";
import { getMessages, listChats, listMessages, listThread, whoAmI } from "./lib/feishu.mjs";
import { byCoordinates, judgeByRules, repliesToMe } from "./lib/filter.mjs";
import { modeLabel, postToWorkbench, sendAsMe } from "./lib/outbox.mjs";
import { State } from "./lib/state.mjs";
import { draftCard, handleOwnerMessage, sentCard, watchCard } from "./lib/workbench.mjs";

const ROOT = dirname(fileURLToPath(import.meta.url));
const PROMPTS = join(ROOT, "prompts");
const LOG_PATH = join(ROOT, "代发记录.md");
const PID_PATH = join(ROOT, "data", "twin.pid");

export function log(line) {
  const time = new Date().toLocaleTimeString("zh-CN", { hour12: false });
  console.log(`[${time}] ${line}`);
}

export async function createTwin() {
  const config = JSON.parse(readFileSync(join(ROOT, "config.json"), "utf8"));
  const persona = readFileSync(join(ROOT, "persona.md"), "utf8");
  const me = await whoAmI();
  const state = new State(join(ROOT, "data", "state.json"));
  const ctx = { config, persona, me, state, promptsDir: PROMPTS, logPath: LOG_PATH, log };
  return { ctx, round: () => round(ctx) };
}

async function round(ctx) {
  const chats = await watchedChats(ctx);
  for (const chat of chats) {
    try {
      await pollChat(chat, ctx);
    } catch (error) {
      log(`拉「${chat.name}」出错，下一轮重试：${error.message}`);
    }
    ctx.state.save();
  }
  await pollThreads(chats, ctx).catch((error) => log(`拉话题出错：${error.message}`));
  ctx.state.save();
}

/** 这一轮要拉的会话：工作台、你选的群、最近活跃的几个私聊。 */
async function watchedChats({ config }) {
  const chats = [{ id: config.workbench.chatId, name: "工作台", kind: "workbench" }];
  for (const g of config.groups) chats.push({ id: g.chatId, name: g.name, kind: "group", mode: g.mode });
  const p2pMode = config.privateChats?.mode || "off";
  if (p2pMode !== "off") {
    const p2p = await listChats({ types: ["p2p"], limit: config.privateChats.recent || 10 });
    for (const c of p2p) {
      if (c.p2p_target_type !== "user") continue; // 跟机器人的私聊不算
      chats.push({ id: c.chat_id, name: `私聊·${c.name}`, kind: "p2p", mode: p2pMode });
    }
  }
  return chats;
}

async function pollChat(chat, ctx) {
  const { state, me } = ctx;
  const polledAt = new Date().toISOString();
  const messages = (await listMessages(chat.id, sinceFor(chat.id, state))).filter((m) => !state.data.seen[m.message_id]);

  const incoming = [];
  for (const m of messages) {
    if (m.thread_id) state.touchThread(m.thread_id, chat.id);
    if (state.data.twinSent[m.message_id]) { state.firstTime(m.message_id); continue; } // 分身自己发的
    if (m.sender?.id === me.openId && chat.kind !== "workbench") {
      state.markMine(m.message_id, m.thread_id, chat.id); // 你在别处说的话，记下来
      state.firstTime(m.message_id);
      continue;
    }
    if (chat.kind === "workbench") {
      state.firstTime(m.message_id);
      if (m.sender?.id !== me.openId) continue;
      await safely(() => handleOwnerMessage(m, ctx), "处理你在工作台说的话", ctx); // 你打的字，是给分身的话
      continue;
    }
    incoming.push(m);
  }
  if (incoming.length) await handleIncoming(incoming, chat, ctx);
  state.data.lastPoll[chat.id] = polledAt;
}

/** 第一次拉某个会话从分身启动那一刻开始，不翻旧账；之后每次往回多看两分钟，防止漏。 */
function sinceFor(chatId, state) {
  const last = state.data.lastPoll[chatId];
  const at = last ? new Date(last).getTime() - 2 * 60 * 1000 : new Date(state.data.startedAt).getTime();
  return new Date(at).toISOString();
}

async function handleIncoming(messages, chat, ctx) {
  const { state, me } = ctx;
  await repliesToMe(messages, ctx).catch((error) => log(`查回复对象出错：${error.message}`));
  const verdicts = new Map();
  const ask = [];
  for (const m of messages) {
    const v = byCoordinates(m, { me, chat, state });
    if (v.relevant === null) ask.push(m);
    else verdicts.set(m.message_id, v);
  }
  // AI 判断失败会直接抛出去：这批消息都没标成看过，下一轮重来。
  const hits = await judgeByRules(ask, { config: ctx.config, chat, promptsDir: ctx.promptsDir });
  for (const m of ask) {
    verdicts.set(m.message_id, { relevant: hits.has(m.message_id), why: hits.get(m.message_id) || "按你的规则跟你无关" });
  }

  for (const m of messages) {
    const { relevant, why } = verdicts.get(m.message_id);
    state.firstTime(m.message_id);
    const head = `「${chat.name}」${m.sender?.name || "?"}：${short(m.content)}`;
    if (!relevant) { log(`${head} → 跳过（${why}）`); continue; }
    if (m.thread_id) state.touchThread(m.thread_id, chat.id, true);
    log(`${head} → 跟你有关（${why}），${modeLabel(chat.mode)}`);
    await safely(() => act(m, chat, why, ctx), `处理「${chat.name}」${m.sender?.name || ""}那条`, ctx);
  }
}

async function act(m, chat, why, ctx) {
  const { state, config } = ctx;
  const base = { chatId: chat.id, chatName: chat.name, mode: chat.mode, source: m, why };
  if (chat.mode === "watch") {
    const d = state.newDraft({ ...base, status: "seen" });
    await postToWorkbench(watchCard(d), ctx);
    return;
  }
  const written = await askJson(fill(`${ctx.promptsDir}/draft.md`, {
    persona: ctx.persona,
    chat: chat.name,
    sender: m.sender?.name || "?",
    why,
    context: await contextFor(m),
    message: m.content,
  }), { model: config.model });
  const d = state.newDraft({ ...base, reply: String(written.reply || "").trim(), note: written.note || "" });

  if (chat.mode === "auto" && d.reply) {
    await sendAsMe(d, "直接回", { state, logPath: ctx.logPath });
    d.status = "sent";
    await postToWorkbench(sentCard(d), ctx);
    log(`#${d.no} 已直接代你回复`);
    return;
  }
  const card = await postToWorkbench(draftCard(d), ctx);
  d.cardIds = [card.message_id];
  log(`#${d.no} 草稿发到工作台，等你点头`);
}

/** 02 期只带上「这条在回复哪句」。翻聊天记录和文档是下一期（twin-context）的事。 */
async function contextFor(m) {
  if (!m.reply_to) return "（无）";
  const [parent] = await getMessages([m.reply_to]).catch(() => []);
  return parent ? `这条是在回复 ${parent.sender?.name || "?"} 的：「${parent.content}」` : "（无）";
}

/** 你说过话的话题，新回复不一定出现在群消息流里，单独拉。 */
async function pollThreads(chats, ctx) {
  const { state, me } = ctx;
  const byId = new Map(chats.filter((c) => c.kind !== "workbench").map((c) => [c.id, c]));
  const startedAt = new Date(state.data.startedAt).getTime();
  const recent = Object.entries(state.data.threads)
    .filter(([, t]) => t.mine && byId.has(t.chatId))
    .sort((a, b) => b[1].lastSeen - a[1].lastSeen)
    .slice(0, 20);
  for (const [threadId, t] of recent) {
    const msgs = (await listThread(threadId))
      .filter((m) => !state.data.seen[m.message_id])
      .filter((m) => new Date(String(m.create_time).replace(" ", "T")).getTime() >= startedAt - 60_000);
    const fresh = [];
    for (const m of msgs) {
      if (state.data.twinSent[m.message_id]) { state.firstTime(m.message_id); continue; }
      if (m.sender?.id === me.openId) { state.markMine(m.message_id, threadId, t.chatId); state.firstTime(m.message_id); continue; }
      fresh.push({ ...m, thread_id: m.thread_id || threadId });
    }
    if (fresh.length) await handleIncoming(fresh, byId.get(t.chatId), ctx);
  }
}

/** 一条消息处理失败不拖累别的：记日志，在工作台告诉你一声。 */
async function safely(fn, what, ctx) {
  try {
    await fn();
  } catch (error) {
    log(`${what}失败：${error.message}`);
    await postToWorkbench(`${what}时出错了：${error.message}`, ctx).catch(() => {});
  }
}

function short(text) {
  const s = String(text || "").replace(/\s+/g, " ");
  return s.length > 40 ? `${s.slice(0, 40)}…` : s;
}

async function main() {
  const once = process.argv[2] === "once";
  if (existsSync(PID_PATH) && !once) {
    const pid = Number(readFileSync(PID_PATH, "utf8"));
    try { process.kill(pid, 0); console.error(`分身已经在跑了（pid ${pid}），不要开两个。`); process.exit(1); } catch { /* 上次没正常退出 */ }
  }
  const { ctx, round: runRound } = await createTwin();
  const p2p = (ctx.config.privateChats?.mode || "off") !== "off" ? " + 私聊" : "";
  log(`分身上岗：${ctx.me.name}，工作台 + ${ctx.config.groups.length} 个群${p2p}，每 ${ctx.config.pollSeconds || 20} 秒看一次`);
  if (once) { await runRound(); return; }
  mkdirSync(dirname(PID_PATH), { recursive: true });
  writeFileSync(PID_PATH, String(process.pid));
  const stop = () => { try { unlinkSync(PID_PATH); } catch { /* 已经没了 */ } process.exit(0); };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  for (;;) {
    try { await runRound(); } catch (error) { log(`这一轮出错：${error.message}`); }
    await new Promise((r) => setTimeout(r, (ctx.config.pollSeconds || 20) * 1000));
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
