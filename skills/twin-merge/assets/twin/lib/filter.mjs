// 入口统一判定：新消息进来，结合最近群聊和还开着的任务单，一次回答两件事：
//   1. 这条落到哪：不收（drop）、并进旧单（merge <单号>）、并进本批前面某条（merge #<编号>），还是新开单（new）
//   2. 要不要叫醒分身：推进了活要回（wake: true），还是旁白留个记录（wake: false）
// 同一个人短时间内连着发几条、中间没人插话，合起来认归属与落点。
import { askJson, fill } from "./brain.mjs";
import { getMessages } from "./feishu.mjs";

export const SAME_SPEAKER_GAP_SECONDS = 120;

export function byCoordinates(msg, { me, chat, state }) {
  if (chat.kind === "p2p") return { relevant: true, why: "私聊你" };
  if ((msg.mentions || []).some((m) => m.id === me.openId)) return { relevant: true, why: "@你" };
  if (msg.reply_to && state.data.mine[msg.reply_to]) return { relevant: true, why: "回复你的消息" };
  const inThread = msg.thread_id && msg.thread_message_position !== "-1";
  if (inThread) {
    if (state.data.threads[msg.thread_id]?.mine) return { relevant: true, why: "你说过话的话题" };
    return { relevant: false, why: "别人的话题，没点你" };
  }
  if (msg.reply_to) return { relevant: null, why: "回复了别人的消息" };
  return { relevant: null, why: "群里没点你名" };
}

/** reply_to 指向的消息不在记录里（比如分身启动前你发的），去飞书查一下是不是你发的。 */
export async function repliesToMe(msgs, { me, state }) {
  const unknown = [...new Set(msgs.map((m) => m.reply_to).filter((id) => id && !state.data.mine[id]))];
  if (unknown.length === 0) return;
  const parents = await getMessages(unknown.slice(0, 50));
  for (const p of parents) if (p.sender?.id === me.openId) state.markMine(p.message_id, p.thread_id, p.chat_id);
}

/** 同一个人短时间内连着发、中间没人插话，找同一串里前面或后面那条，合起来认归属。 */
export function sameSpeakerNeighbor(messages, index, { me, chat, state, gapSeconds = SAME_SPEAKER_GAP_SECONDS } = {}) {
  if (!Array.isArray(messages) || chat?.kind === "p2p") return null;
  const self = messages[index];
  const senderId = self?.sender?.id || self?.sender?.name;
  if (!senderId) return null;
  const at = parseTs(self.create_time);
  if (!Number.isFinite(at)) return null;

  const scan = (step) => {
    for (let i = index + step, prev = at; i >= 0 && i < messages.length; i += step) {
      const other = messages[i];
      const otherId = other?.sender?.id || other?.sender?.name;
      const ts = parseTs(other?.create_time);
      if (otherId !== senderId) return null;
      if (!Number.isFinite(ts) || Math.abs(ts - prev) > gapSeconds * 1000) return null;
      const coord = byCoordinates(other, { me, chat, state });
      if (coord.relevant === true) return { index: i + 1, mark: coord.why };
      prev = ts;
    }
    return null;
  };
  return scan(-1) || scan(1);
}

/** 入口统一判定：一次问清「落到哪」和「叫不叫醒」。 */
export async function judgeUnified(msgs, { config, chat, history = [], candidates = [], state, me, promptsDir }) {
  if (msgs.length === 0) return new Map();

  const gap = config.merge?.sameSpeakerGapSeconds || SAME_SPEAKER_GAP_SECONDS;
  const burstChats = config.merge?.burstChats || [];
  const quietPhrases = config.merge?.quietPhrases || ["收到", "好的", "辛苦了", "我先看下别的"];

  const incomingIds = new Set(msgs.map((m) => m.message_id));
  const historyLines = history
    .filter((m) => !incomingIds.has(m.message_id))
    .slice(-15)
    .map((m) => {
      const anchor = state.anchorOf(m.message_id);
      const tag = anchor ? ` → ${anchor}` : "";
      const who = m.sender?.name || "?";
      return `[${m.create_time}] ${who}：${clean(m.content)}${tag}`;
    });

  const candidateLines = candidates.slice(0, 15).map((c) => {
    const parts = [`状态：${c.status}`];
    if (c.chatName) parts.push(`会话：${c.chatName}`);
    if (c.doing) parts.push(`在做什么：${c.doing}`);
    if (c.waiting) parts.push(`正在等：${c.waiting}`);
    return `- ${c.identifier}（${parts.join("｜")}）：${clean(c.title, 100)}`;
  });

  const msgLines = msgs.map((m, i) => {
    const coord = byCoordinates(m, { me, chat, state });
    const marks = [];
    if (coord.relevant === true) marks.push(coord.why);
    else if (coord.relevant === false) marks.push(coord.why);
    else {
      const nb = sameSpeakerNeighbor(msgs, i, { me, chat, state, gapSeconds: gap });
      if (nb) marks.push(`和 #${nb.index} 是同一人连着说的（#${nb.index} ${nb.mark}）`);
      else if (i > 0 && isSameBurst(msgs[i - 1], m, gap)) marks.push(`和 #${i} 是同一人连着说的`);
    }
    const markStr = marks.length ? `  【${marks.join("；")}】` : "";
    return `#${i + 1} [${m.create_time}] ${m.sender?.name || "?"}：${clean(m.content)}${markStr}`;
  });

  const prompt = fill(`${promptsDir}/judge.md`, {
    owner: config.owner.name,
    about: config.owner.about,
    rules: (config.relevance || []).map((r) => `- ${r}`).join("\n"),
    chat: chat.name,
    isBurstChat: burstChats.includes(chat.name) ? "（这个群里同事常把一件事拆成几条发，注意合并）" : "",
    quietPhrases: quietPhrases.map((p) => `「${p}」`).join("、"),
    history: historyLines.length ? historyLines.join("\n") : "（无）",
    candidates: candidateLines.length ? candidateLines.join("\n") : "（当前没有还开着的任务单）",
    messages: msgLines.join("\n"),
    count: String(msgs.length),
  });

  const verdict = await askJson(prompt);
  const validIds = new Set(candidates.map((c) => c.identifier));
  const out = new Map();

  for (const item of verdict.decisions || []) {
    const idx = Number(item.index);
    if (!Number.isInteger(idx) || idx < 1 || idx > msgs.length) continue;
    const m = msgs[idx - 1];
    let action = String(item.action || "").trim();
    let wake = item.wake !== false;
    const why = String(item.why || "").trim() || "入口判定";

    if (/^merge\s+#(\d+)$/i.test(action)) {
      const ref = Number(action.match(/^merge\s+#(\d+)$/i)[1]);
      if (ref < 1 || ref >= idx) action = "new";
    } else if (/^merge\s+([A-Za-z]+-\d+)$/i.test(action)) {
      const id = action.match(/^merge\s+([A-Za-z]+-\d+)$/i)[1].toUpperCase();
      action = validIds.has(id) ? `merge ${id}` : "new";
    } else if (/^new$/i.test(action)) {
      action = "new";
    } else {
      action = "drop";
      wake = false;
    }

    // 坐标明确说过「@你」「私聊你」「回复你」且 AI 误判 drop 时，兜底收下
    const coord = byCoordinates(m, { me, chat, state });
    if (action === "drop" && coord.relevant === true) {
      action = "new";
      wake = true;
    }

    out.set(m.message_id, { action, wake, why });
  }

  for (let i = 0; i < msgs.length; i += 1) {
    const m = msgs[i];
    if (out.has(m.message_id)) continue;
    const coord = byCoordinates(m, { me, chat, state });
    out.set(m.message_id, coord.relevant === true ? { action: "new", wake: true, why: coord.why } : { action: "drop", wake: false, why: coord.why });
  }
  return out;
}

/** 兼容旧调用 */
export async function judgeByRules(msgs, { config, chat, promptsDir }) {
  if (msgs.length === 0) return new Map();
  const lines = msgs.map((m) => `<message id="${m.message_id}" sender="${m.sender?.name || "?"}">${m.content}</message>`);
  const prompt = fill(`${promptsDir}/judge.md`, {
    owner: config.owner.name,
    about: config.owner.about,
    rules: (config.relevance || []).map((r) => `- ${r}`).join("\n"),
    chat: chat.name,
    isBurstChat: "",
    quietPhrases: "「收到」「好的」「辛苦了」",
    history: "（无）",
    candidates: "（无）",
    messages: lines.join("\n"),
    count: String(msgs.length),
  });
  const verdict = await askJson(prompt);
  const hits = new Map();
  for (const item of verdict.decisions || []) {
    if (item.action !== "drop" && msgs[Number(item.index) - 1]) {
      hits.set(msgs[Number(item.index) - 1].message_id, item.why || "跟你有关");
    }
  }
  return hits;
}

function isSameBurst(prev, curr, gapSeconds) {
  const a = prev?.sender?.id || prev?.sender?.name;
  const b = curr?.sender?.id || curr?.sender?.name;
  if (!a || a !== b) return false;
  const ta = parseTs(prev.create_time);
  const tb = parseTs(curr.create_time);
  return Number.isFinite(ta) && Number.isFinite(tb) && Math.abs(tb - ta) <= gapSeconds * 1000;
}

function parseTs(t) {
  if (typeof t === "number" || /^\d+$/.test(String(t))) { const n = Number(t); return n < 1e12 ? n * 1000 : n; }
  return new Date(String(t).replace(" ", "T")).getTime();
}

function clean(s, max = 300) {
  return String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}
