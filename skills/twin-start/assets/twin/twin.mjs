#!/usr/bin/env node
// 数字分身主程序：隔一会儿拉一次飞书，跟你有关的消息在 Multica 开一张任务单派给你的分身 agent；
// agent 写好草稿贴到任务单，也同步到你的飞书工作台；你在任意一边回「行」，它才以你的名义发出去。
//
//   node twin.mjs        一直跑
//   node twin.mjs once   只跑一轮（调试用）
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getMessages, listChats, listMessages, listThread, whoAmI } from "./lib/feishu.mjs";
import { byCoordinates, judgeByRules, repliesToMe } from "./lib/filter.mjs";
import { comment, createIssue } from "./lib/multica.mjs";
import { modeLabel, postToWorkbench } from "./lib/outbox.mjs";
import { State, Tasks } from "./lib/store.mjs";

const ROOT = dirname(fileURLToPath(import.meta.url));
const DATA = join(ROOT, "data");
const PID_PATH = join(DATA, "twin.pid");

export function log(line) {
  const time = new Date().toLocaleTimeString("zh-CN", { hour12: false });
  console.log(`[${time}] ${line}`);
}

export async function createTwin() {
  const config = JSON.parse(readFileSync(join(ROOT, "config.json"), "utf8"));
  if (config.bins?.larkCli) process.env.TWIN_LARK_CLI = config.bins.larkCli;
  if (config.agent?.ask) process.env.TWIN_ASK = JSON.stringify(config.agent.ask);
  const me = await whoAmI();
  const ctx = { config, me, state: new State(DATA), tasks: new Tasks(DATA), promptsDir: join(ROOT, "prompts"), log };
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
    for (const c of await listChats({ types: ["p2p"], limit: config.privateChats.recent || 10 })) {
      if (c.p2p_target_type !== "user") continue; // 跟机器人的私聊不算
      chats.push({ id: c.chat_id, name: `私聊·${c.name}`, kind: "p2p", mode: p2pMode });
    }
  }
  return chats;
}

async function pollChat(chat, ctx) {
  const { state, me, tasks } = ctx;
  const polledAt = new Date().toISOString();
  const messages = (await listMessages(chat.id, sinceFor(chat.id, state))).filter((m) => !state.data.seen[m.message_id]);
  const twinSent = tasks.sentIds();

  const incoming = [];
  for (const m of messages) {
    if (m.thread_id) state.touchThread(m.thread_id, chat.id);
    state.firstTime(m.message_id);
    if (twinSent.has(m.message_id)) continue; // 分身自己发到工作台的
    if (chat.kind === "workbench") {
      if (m.sender?.id === me.openId) await safely(() => fromWorkbench(m, ctx), "转你在工作台说的话", ctx);
      continue;
    }
    if (m.sender?.id === me.openId) { state.markMine(m.message_id, m.thread_id, chat.id); continue; } // 你自己（或分身代你）说的
    delete state.data.seen[m.message_id]; // 下面处理完才算看过，AI 判断失败下一轮重来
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
  const hits = await judgeByRules(ask, { config: ctx.config, chat, promptsDir: ctx.promptsDir });
  for (const m of ask) verdicts.set(m.message_id, { relevant: hits.has(m.message_id), why: hits.get(m.message_id) || "按你的规则跟你无关" });

  for (const m of messages) {
    const { relevant, why } = verdicts.get(m.message_id);
    state.firstTime(m.message_id);
    const head = `「${chat.name}」${m.sender?.name || "?"}：${short(m.content, 40)}`;
    if (!relevant) { log(`${head} → 跳过（${why}）`); continue; }
    if (m.thread_id) state.touchThread(m.thread_id, chat.id, true);
    await safely(() => openTask(m, chat, why, ctx), `给「${chat.name}」${m.sender?.name || ""}那条开任务单`, ctx);
  }
}

/** 一条跟你有关的消息 = 一张 Multica 任务单。只提醒的会话不派给 agent，留在看板上给你自己看。 */
async function openTask(m, chat, why, ctx) {
  const { config, tasks } = ctx;
  const sender = m.sender?.name || "?";
  const context = await contextFor(m);
  const command = `${config.bins?.node || "node"} ${join(ROOT, "tool.mjs")}`;
  const description = [
    `飞书「${chat.name}」里 ${sender} 发来一条消息，要你替主人起草回复。`,
    "",
    `- 跟主人有关的原因：${why}`,
    `- 放权：${modeLabel(chat.mode)}`,
    `- 上下文：${context}`,
    "",
    "原话：",
    `> ${String(m.content).replace(/\n/g, "\n> ")}`,
    "",
    `工具：\`${command} draft <本单号> --text "草稿" --note "备注"\`，\`${command} send <本单号>\`，\`${command} cancel <本单号>\`。`,
  ].join("\n");
  const watch = chat.mode === "watch";
  const issue = await createIssue({
    title: `${chat.name} · ${sender}：${short(m.content, 30)}`,
    description,
    assigneeId: watch ? null : config.multica.agentId,
  }, { config });
  const identifier = issue.identifier || issue.issue?.identifier;
  const task = tasks.put({
    identifier, issueId: issue.id || issue.issue?.id, chatId: chat.id, chatName: chat.name, mode: chat.mode,
    source: m, why, status: watch ? "watch" : "drafting", createdAt: Date.now(),
  });
  if (watch) {
    await postToWorkbench(`${identifier} ${chat.name} · ${sender}（${why}）\n「${m.content}」\n\n这个会话只提醒不回，你自己看一眼。`, ctx);
  }
  log(`「${chat.name}」${sender}：${short(m.content, 30)} → 跟你有关（${why}），开了任务单 ${task.identifier}，${watch ? "只提醒" : "派给分身起草"}`);
}

/** 02 期只带上「这条在回复哪句」。翻聊天记录和文档是下一期（twin-context）的事。 */
async function contextFor(m) {
  if (!m.reply_to) return "（无）";
  const [parent] = await getMessages([m.reply_to]).catch(() => []);
  return parent ? `这条在回复 ${parent.sender?.name || "?"} 的「${parent.content}」` : "（无）";
}

/** 你在工作台打的字，原样转到对应任务单的评论里，你的评论会叫醒分身 agent。 */
async function fromWorkbench(m, ctx) {
  const { tasks, config } = ctx;
  const text = String(m.content || "").trim();
  const pending = tasks.pending();
  const ref = text.match(/^#?([A-Za-z]+-\d+)\s*/);
  const target = tasks.byCard(m.reply_to) || (ref && tasks.get(ref[1])) || (pending.length === 1 ? pending[0] : null);
  if (!target) {
    const hint = pending.length
      ? `有 ${pending.length} 条草稿在等你：${pending.map((t) => t.identifier).join("、")}。引用那张卡片回复，或者开头写单号，比如「${pending[0].identifier} 行」。`
      : "现在没有等你点头的草稿。";
    await postToWorkbench(hint, ctx);
    return;
  }
  const body = ref && !tasks.byCard(m.reply_to) ? text.slice(ref[0].length) : text;
  await comment(target.identifier, body, { config });
  log(`工作台「${short(body, 20)}」→ 转到 ${target.identifier}`);
}

/** 你说过话的话题，新回复不一定出现在群消息流里，单独拉。 */
async function pollThreads(chats, ctx) {
  const { state, me, tasks } = ctx;
  const byId = new Map(chats.filter((c) => c.kind !== "workbench").map((c) => [c.id, c]));
  const startedAt = new Date(state.data.startedAt).getTime();
  const recent = Object.entries(state.data.threads)
    .filter(([, t]) => t.mine && byId.has(t.chatId))
    .sort((a, b) => b[1].lastSeen - a[1].lastSeen)
    .slice(0, 20);
  for (const [threadId, t] of recent) {
    const fresh = [];
    for (const m of await listThread(threadId)) {
      if (state.data.seen[m.message_id]) continue;
      if (new Date(String(m.create_time).replace(" ", "T")).getTime() < startedAt - 60_000) continue;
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

function short(text, n) {
  const s = String(text || "").replace(/\s+/g, " ");
  return s.length > n ? `${s.slice(0, n)}…` : s;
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
  mkdirSync(DATA, { recursive: true });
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
