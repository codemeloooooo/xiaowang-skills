// 唯一的代发出口。分身以你的名义往外发的每一句都从这里过：
// 先查这个会话你放了多少权，再发，发完记进 代发记录.md。
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { replyText, sendText } from "./feishu.mjs";

const MODES = {
  watch: "只提醒不回",
  draft: "写好等你点头",
  auto: "直接回",
};

export function modeLabel(mode) {
  return MODES[mode] || mode;
}

/**
 * 以你的名义回复 draft.source 那条消息。
 * how = "你点头" | "直接回"。只提醒的会话一律不发；等你点头的会话没点头不发。
 */
export async function sendAsMe(draft, how, { state, logPath }) {
  if (draft.mode === "watch") throw new Error(`「${draft.chatName}」只提醒不回，不能代发`);
  if (draft.mode === "draft" && how !== "你点头") throw new Error(`「${draft.chatName}」要等你点头才能发`);
  const src = draft.source;
  const inThread = Boolean(src.thread_id);
  const sent = await replyText(src.message_id, draft.reply, { inThread, idempotencyKey: `twin-${src.message_id}-${draft.no}` });
  state.data.twinSent[sent.message_id] = Date.now();
  state.markMine(sent.message_id, src.thread_id || sent.thread_id, draft.chatId);
  appendLog(logPath, { draft, how, sentId: sent.message_id });
  return sent;
}

/** 分身往你的工作台发消息（草稿卡片、通知）。也是以你的身份发的，所以记下 id，拉回来时认得出。 */
export async function postToWorkbench(text, { config, state }) {
  const sent = await sendText(config.workbench.chatId, text);
  state.data.twinSent[sent.message_id] = Date.now();
  return sent;
}

function appendLog(path, { draft, how, sentId }) {
  if (!existsSync(path)) {
    writeFileSync(path, "# 代发记录\n\n分身以你的名义发出去的每一条都在这里。\n\n| 时间 | 会话 | 谁说的 | 原话 | 代你发的 | 怎么发的 | 消息 id |\n|---|---|---|---|---|---|---|\n");
  }
  const cell = (s) => String(s ?? "").replace(/\|/g, "｜").replace(/\s*\n\s*/g, " ");
  const time = new Date().toLocaleString("zh-CN", { hour12: false });
  const src = draft.source;
  appendFileSync(path, `| ${time} | ${cell(draft.chatName)} | ${cell(src.sender?.name)} | ${cell(src.content)} | ${cell(draft.reply)} | ${how} | ${sentId} |\n`);
}
