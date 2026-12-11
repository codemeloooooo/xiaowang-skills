#!/usr/bin/env node
// 数字分身主程序（twin-ask 版）：在 twin-merge 入口统一判定与合并的基础上，新增主动发问的回流识别与等待唤醒：
//   - 拉到同事回复了分身之前主动发出的提问（命中 task.asks）→ 认回原单：
//       * 单子还开着：把回复记进评论，确认没有在跑的轮次后叫醒续跑；
//       * 单子已结单：用 @all 安静记一笔，不再叫醒。
//
//   node twin.mjs        一直跑
//   node twin.mjs once   只跑一轮（调试用）
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getMessages, lark, listChats, listMessages, listThread, whoAmI } from "./lib/feishu.mjs";
import { judgeUnified, repliesToMe } from "./lib/filter.mjs";
import { CLOSED_STATUSES, comment, createIssue, getIssue, listOpenIssues, wakeIssue } from "./lib/multica.mjs";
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

/** 这一轮要拉的会话：工作台、你选的群、允许主动提问的群、最近活跃的几个私聊。 */
async function watchedChats({ config }) {
  const chats = [{ id: config.workbench.chatId, name: "工作台", kind: "workbench" }];
  const seenIds = new Set([config.workbench.chatId]);
  for (const g of config.groups) {
    seenIds.add(g.chatId);
    chats.push({ id: g.chatId, name: g.name, kind: "group", mode: g.mode });
  }
  for (const g of config.ask?.askableChats || []) {
    if (!g?.chatId || seenIds.has(g.chatId)) continue;
    seenIds.add(g.chatId);
    chats.push({ id: g.chatId, name: g.name || g.chatId, kind: "ask_only", mode: "draft" });
  }
  const p2pMode = config.privateChats?.mode || "off";
  if (p2pMode !== "off") {
    for (const c of await listChats({ types: ["p2p"], limit: config.privateChats.recent || 10 })) {
      if (c.p2p_target_type !== "user" || seenIds.has(c.chat_id)) continue;
      seenIds.add(c.chat_id);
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
    if (twinSent.has(m.message_id)) {
      if (m.sender?.id === me.openId) state.markMine(m.message_id, m.thread_id, chat.id);
      continue;
    }
    if (chat.kind === "workbench") {
      if (m.sender?.id === me.openId) await safely(() => fromWorkbench(m, ctx), "转你在工作台说的话", ctx);
      continue;
    }
    if (m.sender?.id === me.openId) { state.markMine(m.message_id, m.thread_id, chat.id); continue; }
    delete state.data.seen[m.message_id];
    incoming.push(m);
  }
  if (incoming.length) await handleIncoming(incoming, chat, ctx);
  state.data.lastPoll[chat.id] = polledAt;
}

function sinceFor(chatId, state) {
  const last = state.data.lastPoll[chatId];
  const at = last ? new Date(last).getTime() - 2 * 60 * 1000 : new Date(state.data.startedAt).getTime();
  return new Date(at).toISOString();
}

async function recentHistory(chat) {
  try {
    const data = await lark(["im", "+chat-messages-list", "--chat-id", chat.id, "--order", "desc", "--page-size", "20", "--no-reactions"]);
    return (data.messages || []).filter((m) => !m.deleted && m.msg_type !== "system").reverse();
  } catch {
    return [];
  }
}

async function loadCandidates(chat, { config, tasks }) {
  const openIssues = await listOpenIssues({ config }).catch(() => []);
  const enriched = openIssues.map((issue) => {
    const local = tasks.get(issue.identifier);
    return {
      identifier: issue.identifier,
      status: issue.status,
      title: issue.title,
      chatId: local?.chatId || "",
      chatName: local?.chatName || "",
      doing: local?.doing || (local?.reply ? `已写草稿：${short(local.reply, 40)}` : short(local?.source?.content, 40)),
      waiting: local?.waiting || (local?.status === "pending" ? "等主人点头" : (local?.note || "")),
    };
  });
  return enriched.sort((a, b) => (a.chatId === chat.id ? 0 : 1) - (b.chatId === chat.id ? 0 : 1));
}

async function handleIncoming(messages, chat, ctx) {
  const { state, me, tasks } = ctx;

  // 先检查有没有直接命中「分身主动发问」的回复，认回原单并按开单/结单决定叫醒还是安静记一笔
  const rest = [];
  for (const m of messages) {
    const hit = tasks.byOutboundAsk(m);
    if (hit) {
      state.firstTime(m.message_id);
      if (m.thread_id) state.touchThread(m.thread_id, chat.id, true);
      await safely(() => handleOutboundFollowup(hit.task, m, chat, ctx), `处理对 ${hit.task.identifier} 主动提问的回复`, ctx);
    } else if (chat.kind !== "ask_only") {
      rest.push(m);
    } else {
      state.firstTime(m.message_id);
    }
  }
  if (!rest.length) return;

  await repliesToMe(rest, ctx).catch((error) => log(`查回复对象出错：${error.message}`));
  const [history, candidates] = await Promise.all([
    recentHistory(chat),
    loadCandidates(chat, ctx),
  ]);
  const verdicts = await judgeUnified(rest, {
    config: ctx.config,
    chat,
    history,
    candidates,
    state,
    me,
    promptsDir: ctx.promptsDir,
  });

  const batchTargets = new Map();
  const groups = [];
  const mergeByIssue = new Map();

  for (let i = 0; i < rest.length; i += 1) {
    const m = rest[i];
    const { action, wake, why } = verdicts.get(m.message_id) || { action: "drop", wake: false, why: "未命中" };
    state.firstTime(m.message_id);
    const head = `「${chat.name}」${m.sender?.name || "?"}：${short(m.content, 40)}`;

    if (action === "drop") {
      log(`${head} → 跳过（${why}）`);
      continue;
    }
    if (m.thread_id) state.touchThread(m.thread_id, chat.id, true);

    if (/^merge\s+#(\d+)$/i.test(action)) {
      const ref = Number(action.match(/^merge\s+#(\d+)$/i)[1]);
      const targetGroup = batchTargets.get(ref);
      if (targetGroup) {
        targetGroup.items.push({ m, wake, why });
        batchTargets.set(i + 1, targetGroup);
        continue;
      }
    }

    if (/^merge\s+([A-Za-z]+-\d+)$/i.test(action)) {
      const id = action.match(/^merge\s+([A-Za-z]+-\d+)$/i)[1].toUpperCase();
      let group = mergeByIssue.get(id);
      if (!group) {
        group = { type: "merge", identifier: id, items: [] };
        mergeByIssue.set(id, group);
        groups.push(group);
      }
      group.items.push({ m, wake, why });
      batchTargets.set(i + 1, group);
      continue;
    }

    const group = { type: "new", why, items: [{ m, wake, why }] };
    groups.push(group);
    batchTargets.set(i + 1, group);
  }

  for (const g of groups) {
    if (g.type === "merge") {
      const ok = await safely(() => mergeBatchIntoTask(g.identifier, g.items, chat, ctx), `把「${chat.name}」消息合并进 ${g.identifier}`, ctx);
      if (ok) continue;
    }
    const first = g.items[0];
    const extras = g.items.slice(1).map((x) => x.m);
    await safely(() => openTask(first.m, chat, g.why, ctx, extras), `给「${chat.name}」${first.m.sender?.name || ""}那条开任务单`, ctx);
  }
}

/** 同事回复了分身主动发出的提问：单还开着就记评论并确认无在跑轮次后叫醒续跑；单已结单只用 @all 安静记一笔。 */
async function handleOutboundFollowup(task, m, chat, ctx) {
  const { config, tasks } = ctx;
  const sender = m.sender?.name || "?";
  const issue = await getIssue(task.identifier, { config }).catch(() => null);
  const closed = CLOSED_STATUSES.has(issue?.status);
  const quote = String(m.content).replace(/\n/g, "\n> ");

  if (closed) {
    const body = `[${sender}｜${m.create_time}]（原任务单已结单，只记一笔、不再叫醒）\n> ${quote}`;
    await comment(task.identifier, body, { config }, { quiet: true });
    task.messages = [...(task.messages || [task.source]), m];
    tasks.put(task);
    log(`「${chat.name}」${sender}：${short(m.content, 30)} → 命中已结单提问 ${task.identifier}（只记一笔，不叫醒）`);
    return;
  }

  const body = `[${sender}｜${m.create_time}]（回复了主动提问，原单 ${task.identifier}）：\n> ${quote}`;
  await comment(task.identifier, body, { config });
  task.messages = [...(task.messages || [task.source]), m];
  task.waiting = "";
  task.doing = `已收到 ${sender} 的回复，继续处理中`;
  task.status = "drafting";
  tasks.put(task);

  const wakeRes = await wakeIssue(task.identifier, { config });
  const wakeMsg = wakeRes.woken
    ? "已叫醒续跑"
    : wakeRes.reason === "task_in_flight"
      ? "已有轮次在跑，不打断"
      : "已评论";
  log(`「${chat.name}」${sender}：${short(m.content, 30)} → 认回原单 ${task.identifier}（${wakeMsg}）`);
}

/** 把同轮连发的补充消息合成一条评论合并进已有任务单：只要有一条需要叫醒就叫醒一次，全是旁白才安静记一笔。 */
async function mergeBatchIntoTask(identifier, items, chat, ctx) {
  const { config, tasks } = ctx;
  const task = tasks.get(identifier);
  if (!task) return false;
  const issue = await getIssue(identifier, { config }).catch(() => null);
  const closed = CLOSED_STATUSES.has(issue?.status);
  const wake = !closed && items.some((x) => x.wake);
  const quiet = closed || !wake || task.mode === "watch";
  const body = items.map(({ m, wake: w, why }) => {
    const sender = m.sender?.name || "?";
    return `[${sender}｜${m.create_time}]（${closed ? "已结单留痕" : (w ? "补充" : "旁白")}：${why}）\n> ${String(m.content).replace(/\n/g, "\n> ")}`;
  }).join("\n\n---\n\n");
  await comment(identifier, body, { config }, { quiet });
  task.messages = [...(task.messages || [task.source]), ...items.map((x) => x.m)];
  if (!closed && wake) {
    task.waiting = "";
    task.doing = "收到新补充，继续处理中";
  }
  tasks.put(task);
  if (!closed && wake) await wakeIssue(identifier, { config });
  const preview = items.map((x) => `${x.m.sender?.name || "?"}：${short(x.m.content, 20)}`).join(" / ");
  log(`「${chat.name}」${preview} → 合并进 ${identifier}（${items.length} 条合 1 评，${quiet ? "安静记一笔" : "叫醒分身"}）`);
  return true;
}

/** 一件新事 = 一张 Multica 任务单，并把开单第一句记为锚点（同批连发一并写进原话）。 */
async function openTask(m, chat, why, ctx, extras = []) {
  const { config, tasks, state } = ctx;
  const sender = m.sender?.name || "?";
  const context = await contextFor(m);
  const command = `${config.bins?.node || "node"} ${join(ROOT, "tool.mjs")}`;
  const allMsgs = [m, ...extras];
  const quoteLines = allMsgs.map((x) => `> ${x.sender?.name || "?"}：${String(x.content).replace(/\n/g, "\n> ")}`);
  const description = [
    `飞书「${chat.name}」里 ${sender} 发来${allMsgs.length > 1 ? ` ${allMsgs.length} 条` : "一条"}消息，要你替主人起草回复。`,
    "",
    `- 跟主人有关的原因：${why}`,
    `- 放权：${modeLabel(chat.mode)}`,
    `- 上下文：${context}`,
    "",
    "原话：",
    ...quoteLines,
    "",
    `工具：\`${command} draft <本单号> --text "草稿" --note "备注"\`，\`${command} ask <本单号> --text "问同事的话" --waiting "等谁给什么"\`，\`${command} send <本单号>\`，\`${command} cancel <本单号>\`，\`${command} split <本单号> --msg <message_id> --why "原因"\`。`,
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
    source: m, messages: allMsgs, why, status: watch ? "watch" : "drafting", createdAt: Date.now(),
  });
  state.markAnchor(m.message_id, identifier);
  if (watch) {
    await postToWorkbench(`${identifier} ${chat.name} · ${sender}（${why}）\n「${m.content}」\n\n这个会话只提醒不回，你自己看一眼。`, ctx);
  }
  log(`「${chat.name}」${sender}：${short(m.content, 30)}${extras.length ? `（+${extras.length}条连发）` : ""} → 跟你有关（${why}），开了任务单 ${task.identifier}，${watch ? "只提醒" : "派给分身起草"}`);
  return task;
}

async function contextFor(m) {
  if (!m.reply_to) return "（无）";
  const [parent] = await getMessages([m.reply_to]).catch(() => []);
  return parent ? `这条在回复 ${parent.sender?.name || "?"} 的「${parent.content}」` : "（无）";
}

async function fromWorkbench(m, ctx) {
  const { tasks, config } = ctx;
  const text = String(m.content || "").trim();
  const pending = tasks.pending();
  const ref = text.match(/^#?([A-Za-z]+-\d+)\s*/);
  // twin-report：不是在回哪张卡、也没带单号，开口就是「帮我 / 替我 / 给我」做件事，这是直接派活，开一张新单
  if (!tasks.byCard(m.reply_to) && !ref && JOB.test(text)) return openJob(m, ctx);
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

// 「帮我写个年终总结」「替我整理下这周干了啥」算派活；「帮我改成……」「帮我回一下」是在改眼前的草稿，不算
const JOB = /^(请)?(帮我|替我|给我)(?!.*(改成|改一下|回复|回一下|发出去|这条|草稿))/;

async function openJob(m, ctx) {
  const { config, tasks } = ctx;
  const text = String(m.content || "").trim();
  const command = `${config.bins?.node || "node"} ${join(ROOT, "tool.mjs")}`;
  const description = [
    "主人在飞书工作台直接派给你的活，不是替他回同事。照 agent 说明里「主人在工作台派活」那一节做。",
    "",
    "原话：",
    `> ${text.replace(/\n/g, "\n> ")}`,
    "",
    `查：\`${command} calendar <本单号> --from 开始 --to 结束\`，\`${command} tasks <本单号>\`，\`${command} chats <本单号> [--mine]\`，\`${command} search <本单号> --q "关键词" [--docs]\`，\`${command} doc <本单号> --doc "链接"\`。`,
    `交：\`${command} writedoc <本单号> --title "标题" --file 文件.md\`，\`${command} report <本单号> --text "交给主人的话" --link 链接\`。`,
  ].join("\n");
  const issue = await createIssue({ title: `工作台 · ${config.owner?.name || "主人"}派活：${short(text, 30)}`, description, assigneeId: config.multica.agentId }, { config });
  const identifier = issue.identifier || issue.issue?.identifier;
  tasks.put({
    identifier, issueId: issue.id || issue.issue?.id, chatId: config.workbench.chatId, chatName: "工作台", mode: "job",
    source: m, messages: [m], why: "主人在工作台派活", status: "working", createdAt: Date.now(),
  });
  await postToWorkbench(`${identifier} 收到，开始干：${short(text, 40)}`, ctx);
  log(`工作台派活「${short(text, 30)}」→ 开了任务单 ${identifier}`);
}

async function pollThreads(chats, ctx) {
  const { state, me, tasks } = ctx;
  const byId = new Map(chats.filter((c) => c.kind !== "workbench").map((c) => [c.id, c]));
  const startedAt = new Date(state.data.startedAt).getTime();
  const twinSent = tasks.sentIds();
  const recent = Object.entries(state.data.threads)
    .filter(([, t]) => t.mine && byId.has(t.chatId))
    .sort((a, b) => b[1].lastSeen - a[1].lastSeen)
    .slice(0, 20);
  for (const [threadId, t] of recent) {
    const fresh = [];
    for (const m of await listThread(threadId)) {
      if (state.data.seen[m.message_id]) continue;
      if (new Date(String(m.create_time).replace(" ", "T")).getTime() < startedAt - 60_000) continue;
      if (twinSent.has(m.message_id) || m.sender?.id === me.openId) {
        state.markMine(m.message_id, threadId, t.chatId);
        state.firstTime(m.message_id);
        continue;
      }
      fresh.push({ ...m, thread_id: m.thread_id || threadId });
    }
    if (fresh.length) await handleIncoming(fresh, byId.get(t.chatId), ctx);
  }
}

async function safely(fn, what, ctx) {
  try {
    return await fn();
  } catch (error) {
    log(`${what}失败：${error.message}`);
    await postToWorkbench(`${what}时出错了：${error.message}`, ctx).catch(() => {});
    return null;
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
