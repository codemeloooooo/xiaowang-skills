// 工作台：只有你自己的群。分身把草稿发到这里，你在这里点头、改字、或者说不回。
import { askJson, fill } from "./brain.mjs";
import { postToWorkbench, sendAsMe } from "./outbox.mjs";

const APPROVE = /^(行|可以|发|发吧|发了吧|好|好的|ok|okay|没问题|就这样|嗯|👌|👍)[\s。！!.~～]*$/i;
const CANCEL = /^(不回|不用回|别回|算了|不发|取消)/;

export function draftCard(d) {
  const head = `#${d.no} ${d.chatName} · ${d.source.sender?.name || "?"}（${d.why}）`;
  const quote = `「${d.source.content}」`;
  if (!d.reply) return `${head}\n${quote}\n\n${d.note || "这条我觉得不用回。"}\n要回就直接告诉我怎么回。`;
  const note = d.note ? `\n备注：${d.note}` : "";
  return `${head}\n${quote}\n\n草稿：\n${d.reply}${note}\n\n回「行」我就发；想改直接说怎么改；回「不回」就算了。`;
}

export function watchCard(d) {
  return `#${d.no} ${d.chatName} · ${d.source.sender?.name || "?"}（${d.why}）\n「${d.source.content}」\n\n这个会话只提醒不回，你自己看一眼。`;
}

export function sentCard(d) {
  return `#${d.no} 已经替你回了 ${d.chatName} · ${d.source.sender?.name || "?"}\n「${d.source.content}」\n\n回的是：\n${d.reply}`;
}

/** 处理你在工作台打的一条字。 */
export async function handleOwnerMessage(msg, ctx) {
  const { state, config, promptsDir, log } = ctx;
  const text = String(msg.content || "").trim();
  const pending = state.pendingDrafts();
  const target = pickDraft(msg, text, pending);
  if (!target) {
    if (pending.length === 0) await postToWorkbench("现在没有等你点头的草稿。", ctx);
    else await postToWorkbench(`有 ${pending.length} 条草稿在等你：${pending.map((d) => `#${d.no}`).join("、")}。引用那张卡片回复，或者开头写编号，比如「#${pending[0].no} 行」。`, ctx);
    return;
  }
  const body = text.replace(/^#\d+\s*/, "");
  target.updatedAt = Date.now();

  if (CANCEL.test(body)) {
    target.status = "cancelled";
    await postToWorkbench(`好，#${target.no} 不回了。`, ctx);
    log(`#${target.no} 你说不回`);
    return;
  }
  if (APPROVE.test(body) && target.reply) {
    await sendAsMe(target, "你点头", { state, logPath: ctx.logPath });
    target.status = "sent";
    await postToWorkbench(`#${target.no} 发出去了。`, ctx);
    log(`#${target.no} 你点头，已代你回复 ${target.chatName}`);
    return;
  }

  // 其余都当成「改一下」：让 AI 按你的话改草稿，改完再给你看一眼。
  const revised = await askJson(fill(`${promptsDir}/revise.md`, {
    persona: ctx.persona,
    chat: target.chatName,
    sender: target.source.sender?.name || "?",
    message: target.source.content,
    draft: target.reply || "（之前没写草稿）",
    instruction: body,
  }), { model: config.model });
  target.reply = String(revised.reply || "").trim();
  target.note = revised.note || "";
  const card = await postToWorkbench(draftCard(target), ctx);
  target.cardIds = [...(target.cardIds || []), card.message_id];
  log(`#${target.no} 按你的意思改了草稿`);
}

function pickDraft(msg, text, pending) {
  const byQuote = pending.find((d) => (d.cardIds || []).includes(msg.reply_to));
  if (byQuote) return byQuote;
  const no = text.match(/^#(\d+)/)?.[1];
  if (no) return pending.find((d) => d.no === Number(no));
  // 只有一条在等，就是它；好几条在等又没指明，宁可问一句也不猜。
  return pending.length === 1 ? pending[0] : null;
}
