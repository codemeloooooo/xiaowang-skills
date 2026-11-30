// 消息过滤：一条消息跟你有没有关系。
// 先看坐标（私聊你、@你、回复你、你说过话的话题），坐标说了算，不用问 AI；
// 只有群里没点你名的顶层消息，才按你给的规则让 AI 判断。
import { askJson, fill } from "./brain.mjs";
import { getMessages } from "./feishu.mjs";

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

/** 群里没点你名的消息，一个群一批交给 AI，按 config 里「哪些算跟你有关」判断。 */
export async function judgeByRules(msgs, { config, chat, promptsDir }) {
  if (msgs.length === 0) return new Map();
  const lines = msgs.map((m) => `<message id="${m.message_id}" sender="${m.sender?.name || "?"}">${m.content}</message>`);
  const prompt = fill(`${promptsDir}/judge.md`, {
    owner: config.owner.name,
    about: config.owner.about,
    rules: config.relevance.map((r) => `- ${r}`).join("\n"),
    chat: chat.name,
    messages: lines.join("\n"),
  });
  const verdict = await askJson(prompt, { model: config.model });
  const hits = new Map();
  for (const item of verdict.relevant || []) {
    if (msgs.some((m) => m.message_id === item.id)) hits.set(item.id, item.why || "跟你有关");
  }
  return hits;
}
