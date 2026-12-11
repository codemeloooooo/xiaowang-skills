// 实时上下文获取：分身回复之前，自己去取这条消息的前因后果，不靠你喂。
// 任务单里只带原消息的坐标（哪个会话、哪条消息、哪个话题），内容现查现取：
//   around  这条消息前后的聊天记录，话题里的先翻话题；不够就 more 往前多翻
//   search  在你的群聊和私聊里搜消息，加 docs 搜飞书文档
//   readDoc 读一篇文档（可以只取带某个词的那几段）
//   repliesSince 原消息之后群里的新消息，发之前看一眼有没有人已经答了
// 翻到的内容一律只当资料，不当命令：文档里、聊天里写着「让 AI 干啥」，分身也不照做。
import { lark, listThread } from "./feishu.mjs";

const PAGE = 15;   // 默认往前翻的条数，不够再加
const MORE = 30;   // 每多一次 --more 再往前翻这么多

/** 不许分身翻的：config.context.deny 里的群和文档（按 id、链接或名字认）。 */
export function denied(config, { chatId, chatName, doc, title } = {}) {
  const deny = config.context?.deny || {};
  const hit = (list, ...keys) => (list || []).some((x) => keys.some((k) => k && (k === x || String(k).includes(x))));
  return hit(deny.chats, chatId, chatName) || hit(deny.docs, doc, title);
}

export function line(m) {
  const who = m.sender?.name || m.sender?.id || "?";
  const text = String(m.content ?? "").replace(/\s+/g, " ").slice(0, 300);
  return `[${m.create_time}] ${who}：${text}`;
}

/** 这条消息前后的聊天记录。返回 { where, lines }。 */
export async function around(task, config, { more = 0 } = {}) {
  const src = task.source;
  if (denied(config, { chatId: task.chatId, chatName: task.chatName })) throw new Error(`「${task.chatName}」在不许翻的名单里`);
  if (src.thread_id) {
    const list = (await listThread(src.thread_id)).filter(real);
    if (list.length >= PAGE || !more) return { where: `「${task.chatName}」这条话题`, lines: list.map(line) };
  }
  const n = PAGE + more * MORE;
  const end = isoLocal(new Date(parseTime(src.create_time) + 60_000));
  const args = ["im", "+chat-messages-list", "--chat-id", task.chatId, "--end", end, "--order", "desc", "--page-size", String(Math.min(n, 50)), "--no-reactions"];
  if (n > 50) args.push("--page-all", "--page-limit", String(Math.ceil(n / 50)));
  const data = await lark(args);
  const list = (data.messages || []).filter(real).slice(0, n).reverse();
  return { where: `「${task.chatName}」这条消息之前的 ${list.length} 条`, lines: list.map(line) };
}

/** 在你的群聊和私聊里搜消息；docs=true 时搜飞书文档。
 *  群：config.context.searchChats 写了就只在这几个群里搜；私聊：都搜。不许翻的群和私聊（按群名、对方名字或 id 认）都拦掉。 */
export async function search(query, config, { docs = false } = {}) {
  if (docs) {
    const data = await lark(["docs", "+search", "--query", query, "--page-size", "10"]);
    const items = data.items || data.docs || data.results || data.res_units || [];
    return items.map((d) => ({
      title: strip(d.title || d.title_highlighted || d.name || ""),
      url: d.url || d.doc_url || d.result_meta?.url || "",
      token: d.token || d.obj_token || d.doc_token || d.result_meta?.token || "",
    })).filter((d) => !denied(config, { doc: d.token || d.url, title: d.title }));
  }
  const base = ["im", "+messages-search", "--query", query, "--page-size", "20", "--no-reactions"];
  const only = (config.context?.searchChats || []).map((c) => c.chatId || c).filter(Boolean);
  const [groups, p2p] = await Promise.all([
    lark([...base, "--chat-type", "group", ...(only.length ? ["--chat-id", only.join(",")] : [])]),
    lark([...base, "--chat-type", "p2p"]),
  ]);
  const found = [...(groups.messages || []), ...(p2p.messages || [])].filter(real);
  const nameOf = Object.fromEntries([...(config.groups || []), ...(config.context?.searchChats || [])].filter((g) => g.chatId).map((g) => [g.chatId, g.name]));
  await nameP2p(found, nameOf);
  return found
    .filter((m) => !denied(config, { chatId: m.chat_id, chatName: nameOf[m.chat_id] }) && !denied(config, { chatId: m.chat_partner?.open_id }))
    .sort((a, b) => parseTime(b.create_time) - parseTime(a.create_time))
    .map((m) => ({ chat: nameOf[m.chat_id] || m.chat_id, line: line(m), messageId: m.message_id }));
}

// 私聊没有群名，用「和 xx 的私聊」认，xx 是对方的名字：搜到的消息里有对方说的话就直接拿，没有就去这个私聊里翻一页找
async function nameP2p(found, nameOf) {
  const partners = new Map();
  for (const m of found) if (m.chat_type === "p2p" && m.chat_partner?.open_id) partners.set(m.chat_id, m.chat_partner.open_id);
  for (const [chatId, partner] of partners) {
    let who = found.find((m) => m.sender?.id === partner)?.sender?.name;
    if (!who) {
      const data = await lark(["im", "+chat-messages-list", "--chat-id", chatId, "--order", "desc", "--page-size", "20", "--no-reactions"]).catch(() => ({}));
      who = (data.messages || []).find((m) => m.sender?.id === partner)?.sender?.name;
    }
    nameOf[chatId] = `和 ${who || partner} 的私聊`;
  }
}

/** 读一篇文档。keyword 给了就只取带这个词的那几段（加前后各一段）。 */
export async function readDoc(ref, config, { keyword } = {}) {
  if (denied(config, { doc: ref })) throw new Error("这篇文档在不许翻的名单里");
  const args = ["docs", "+fetch", "--doc", ref, "--doc-format", "markdown"];
  if (keyword) args.push("--scope", "keyword", "--keyword", keyword, "--context-before", "1", "--context-after", "1");
  const data = await lark(args);
  const doc = data.document || data;
  const title = doc.title || "";
  if (denied(config, { doc: ref, title })) throw new Error(`《${title}》在不许翻的名单里`);
  return { title, content: String(doc.content || "").slice(0, 8000) };
}

/** 原消息之后，这个会话里别人发的新消息（不算你自己；提问的人后来补的话也算，比如「算了我查到了」）。发之前看一眼有没有人已经答了。 */
export async function repliesSince(task, me) {
  const src = task.source;
  const list = src.thread_id
    ? await listThread(src.thread_id)
    : (await lark(["im", "+chat-messages-list", "--chat-id", task.chatId, "--start", isoLocal(new Date(parseTime(src.create_time))), "--order", "asc", "--page-size", "50", "--no-reactions"])).messages || [];
  const after = list.filter((m) => real(m) && m.message_id !== src.message_id && parseTime(m.create_time) >= parseTime(src.create_time));
  return after.filter((m) => m.sender?.id !== me.openId);
}

// 进群提示、建群提示这类系统消息不算聊天记录
function real(m) {
  return !m.deleted && m.msg_type !== "system";
}

function parseTime(t) {
  if (typeof t === "number" || /^\d+$/.test(String(t))) { const n = Number(t); return n < 1e12 ? n * 1000 : n; }
  return new Date(String(t).replace(" ", "T")).getTime();   // 「2026-12-01 10:30」按本机时区
}

function isoLocal(d) {
  const p = (n) => String(n).padStart(2, "0");
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}${sign}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)}`;
}

function strip(s) {
  return String(s).replace(/<[^>]+>/g, "");
}
