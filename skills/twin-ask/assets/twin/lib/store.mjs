// 分身的记性，全存在 data/ 下，关机重启接着用：
//   data/state.json      主程序自己的：看过哪些消息、你说过话的话题、每个会话拉到哪了、开单锚点
//   data/tasks/<单号>.json 每张任务单一份：哪条消息、哪个会话、放多少权、草稿、并进来的消息、主动提问、走到哪一步
//   data/twin-sent.txt   分身以你身份往工作台或群里主动发过的消息 id，拉回来时认得出不是你手打的
// 主程序和 tool.mjs 是两个进程，各写各的文件，不抢同一个。
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const DAY = 24 * 3600 * 1000;

function writeJson(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, JSON.stringify(data, null, 2));
  renameSync(`${path}.tmp`, path);
}

export class State {
  constructor(dataDir) {
    this.path = join(dataDir, "state.json");
    const empty = { startedAt: new Date().toISOString(), lastPoll: {}, seen: {}, mine: {}, threads: {}, anchors: {} };
    this.data = existsSync(this.path) ? { ...empty, ...JSON.parse(readFileSync(this.path, "utf8")) } : empty;
    if (!this.data.anchors) this.data.anchors = {};
  }

  save() {
    const now = Date.now();
    for (const map of [this.data.seen, this.data.mine]) {
      for (const [id, at] of Object.entries(map)) if (now - at > 7 * DAY) delete map[id];
    }
    for (const [id, t] of Object.entries(this.data.threads)) if (now - t.lastSeen > 7 * DAY) delete this.data.threads[id];
    for (const [id, a] of Object.entries(this.data.anchors)) if (now - (a.at || 0) > 30 * DAY) delete this.data.anchors[id];
    writeJson(this.path, this.data);
  }

  firstTime(id) {
    if (this.data.seen[id]) return false;
    this.data.seen[id] = Date.now();
    return true;
  }

  markMine(id, threadId, chatId) {
    this.data.mine[id] = Date.now();
    if (threadId) this.touchThread(threadId, chatId, true);
  }

  touchThread(threadId, chatId, mine = false) {
    const t = this.data.threads[threadId] || { chatId, mine: false };
    t.mine = t.mine || mine;
    t.lastSeen = Date.now();
    this.data.threads[threadId] = t;
  }

  /** 只把开单那句（或代问那句）记为锚点，普通归并评论不记，防止错并滚雪球。 */
  markAnchor(messageId, identifier) {
    if (!messageId || !identifier) return;
    this.data.anchors[messageId] = { issue: String(identifier).toUpperCase(), at: Date.now() };
  }

  anchorOf(messageId) {
    return this.data.anchors[messageId]?.issue || null;
  }
}

export class Tasks {
  constructor(dataDir) {
    this.dir = join(dataDir, "tasks");
    this.sentPath = join(dataDir, "twin-sent.txt");
  }

  path(identifier) { return join(this.dir, `${identifier}.json`); }

  get(identifier) {
    const p = this.path(String(identifier).toUpperCase());
    return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null;
  }

  put(task) {
    task.updatedAt = Date.now();
    writeJson(this.path(task.identifier), task);
    return task;
  }

  remove(identifier) {
    const p = this.path(String(identifier).toUpperCase());
    if (existsSync(p)) unlinkSync(p);
  }

  all() {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(join(this.dir, f), "utf8")));
  }

  /** 按消息 id 查它落在哪张单（开单原话、并进来的消息，或发出去的主动提问）。 */
  byMessage(messageId) {
    return this.all().find((t) =>
      t.source?.message_id === messageId
      || (t.messages || []).some((m) => m.message_id === messageId)
      || (t.asks || []).some((a) => a.messageId === messageId)
    ) || null;
  }

  /** 收到同事消息时，按 reply_to 或 thread_id 匹配分身之前主动发出去的提问，认回原任务单。 */
  byOutboundAsk(m) {
    const matches = [];
    for (const t of this.all()) {
      for (const a of t.asks || []) {
        if (m.reply_to && a.messageId === m.reply_to) matches.push({ task: t, ask: a, exact: true });
        else if (m.thread_id && a.threadId && a.threadId === m.thread_id) matches.push({ task: t, ask: a, exact: false });
      }
    }
    matches.sort((a, b) => Number(b.exact) - Number(a.exact) || (b.ask.at || 0) - (a.ask.at || 0));
    return matches[0] || null;
  }

  /** 等你点头的：草稿已经写好、还没发也没说不回的。 */
  pending() {
    return this.all().filter((t) => t.status === "pending").sort((a, b) => a.createdAt - b.createdAt);
  }

  byCard(messageId) {
    return this.all().find((t) => (t.cardIds || []).includes(messageId)) || null;
  }

  rememberSent(messageId) {
    mkdirSync(dirname(this.sentPath), { recursive: true });
    appendFileSync(this.sentPath, `${messageId}\n`);
  }

  sentIds() {
    return new Set(existsSync(this.sentPath) ? readFileSync(this.sentPath, "utf8").split("\n").filter(Boolean) : []);
  }
}
