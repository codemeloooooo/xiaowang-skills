// 分身的记性：看过哪些消息、哪些话题你参与过、哪些草稿在等你点头。
// 全存在 data/state.json，关机重启接着用。
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const DAY = 24 * 3600 * 1000;

export class State {
  constructor(path) {
    this.path = path;
    const empty = {
      startedAt: new Date().toISOString(),
      lastPoll: {},      // chatId -> 上次拉到的时间（ISO）
      seen: {},          // messageId -> 第一次看到的时间（ms），一天后清掉
      twinSent: {},      // 分身自己以你名义发的消息 id，拉到时认出来跳过
      mine: {},          // 你发过的消息 id（含分身代发），同事回复它就算跟你有关
      threads: {},       // threadId -> { chatId, mine: 你在里面说过话, lastSeen }
      drafts: [],        // 草稿：{ no, status, chatId, chatName, mode, source, reply, cardId, ... }
      nextNo: 1,
    };
    this.data = existsSync(path) ? { ...empty, ...JSON.parse(readFileSync(path, "utf8")) } : empty;
  }

  save() {
    const now = Date.now();
    for (const map of [this.data.seen, this.data.twinSent, this.data.mine]) {
      for (const [id, at] of Object.entries(map)) if (now - at > 7 * DAY) delete map[id];
    }
    for (const [id, t] of Object.entries(this.data.threads)) if (now - t.lastSeen > 7 * DAY) delete this.data.threads[id];
    this.data.drafts = this.data.drafts.filter((d) => d.status === "pending" || now - d.updatedAt < 7 * DAY);
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    renameSync(tmp, this.path);
  }

  firstTime(messageId) {
    if (this.data.seen[messageId]) return false;
    this.data.seen[messageId] = Date.now();
    return true;
  }

  markMine(messageId, threadId, chatId) {
    this.data.mine[messageId] = Date.now();
    if (threadId) this.touchThread(threadId, chatId, true);
  }

  touchThread(threadId, chatId, mine = false) {
    const t = this.data.threads[threadId] || { chatId, mine: false };
    t.mine = t.mine || mine;
    t.lastSeen = Date.now();
    this.data.threads[threadId] = t;
  }

  newDraft(fields) {
    const draft = { no: this.data.nextNo++, status: "pending", createdAt: Date.now(), updatedAt: Date.now(), ...fields };
    this.data.drafts.push(draft);
    return draft;
  }

  pendingDrafts() {
    return this.data.drafts.filter((d) => d.status === "pending");
  }
}
