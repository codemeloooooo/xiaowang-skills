// 唯一的代发出口。分身以你的名义往外发的每一句都从这里过：
// 先查这个会话你放了多少权；要你点头的，去任务单里找你点头的那条评论，找不到就不发；
// 发完记进 代发记录.md。agent 怎么想都绕不过这一关，因为发消息的命令只有这里有。
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { replyText, sendText } from "./feishu.mjs";
import { comments } from "./multica.mjs";

const MODES = { watch: "只提醒不回", draft: "写好等你点头", auto: "直接回" };
export const APPROVE = /^(行|可以|发|发吧|发了吧|好|好的|ok|okay|没问题|就这样|嗯|👌|👍)[\s。！!.~～]*$/i;
export const CANCEL = /^(不回|不用回|别回|算了|不发|取消)/;
export const DRAFT_MARK = "【草稿】";

export function modeLabel(mode) {
  return MODES[mode] || mode;
}

/** 你点没点头：草稿评论之后，有没有一条你（不是 agent）发的「行」。 */
export async function approvedAfterDraft(task, config) {
  const list = await comments(task.identifier, { config, asAgent: true });
  const lastDraft = list.map((c, i) => ({ c, i })).filter(({ c }) => c.author_type === "agent" && String(c.content).startsWith(DRAFT_MARK)).at(-1);
  if (!lastDraft) return false;
  return list.slice(lastDraft.i + 1).some((c) => c.author_type === "member" && APPROVE.test(String(c.content).trim()));
}

export async function sendAsMe(task, { config, tasks, logPath }) {
  if (task.mode === "watch") throw new Error(`「${task.chatName}」只提醒不回，不能代发`);
  if (!task.reply) throw new Error("还没有草稿，先跑 draft");
  let how = "直接回";
  if (task.mode === "draft") {
    if (!(await approvedAfterDraft(task, config))) throw new Error(`「${task.chatName}」要等主人点头才能发：最新草稿后面还没有主人说「行」的评论`);
    how = "你点头";
  }
  const src = task.source;
  const sent = await replyText(src.message_id, task.reply, { inThread: Boolean(src.thread_id), idempotencyKey: `twin-${task.identifier}-${(task.drafts || 1)}` });
  appendLog(logPath, { task, how, sentId: sent.message_id });
  return { sent, how };
}

/** 分身往你的工作台发消息。也是以你的身份发的，所以记下 id，主程序拉回来时认得出。 */
export async function postToWorkbench(text, { config, tasks }) {
  const sent = await sendText(config.workbench.chatId, text);
  tasks.rememberSent(sent.message_id);
  return sent;
}

function appendLog(path, { task, how, sentId }) {
  if (!existsSync(path)) {
    writeFileSync(path, "# 代发记录\n\n分身以你的名义发出去的每一条都在这里。\n\n| 时间 | 会话 | 谁说的 | 原话 | 代你发的 | 怎么发的 | 任务单 | 消息 id |\n|---|---|---|---|---|---|---|---|\n");
  }
  const cell = (s) => String(s ?? "").replace(/\|/g, "｜").replace(/\s*\n\s*/g, " ");
  const time = new Date().toLocaleString("zh-CN", { hour12: false });
  const src = task.source;
  appendFileSync(path, `| ${time} | ${cell(task.chatName)} | ${cell(src.sender?.name)} | ${cell(src.content)} | ${cell(task.reply)} | ${how} | ${task.identifier} | ${sentId} |\n`);
}
