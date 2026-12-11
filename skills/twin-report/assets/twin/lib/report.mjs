// 写周报、月报、年终总结时要翻的几个地方（twin-report 加的）。全是只读，身份照旧是你本人（--as user）。
//
// 平时回同事只需要翻这条消息附近；写总结要把一段时间里的事从头捋一遍，所以这里是「整段拿」：
//   日程：日历里这段时间的全部日程，周会这种重复的每一次都展开
//   任务：跟你有关的飞书任务，做完的和没做完的、截止日期
//   聊天：你在的群里的全部消息（他说了不许翻的不拿），也可以只拿你自己发的
//   写文档：总结写成一篇飞书文档放进你的云空间
import { denied, line } from "./context.mjs";
import { lark } from "./feishu.mjs";

const day = (iso) => String(iso || "").slice(0, 10);
const ms = (t) => (t ? new Date(Number(t)).toLocaleDateString("sv-SE") : "");

/** 这段时间的日程，从早到晚。from、to 是 YYYY-MM-DD。 */
export async function agenda(from, to) {
  const data = await lark(["calendar", "+agenda", "--start", `${from}T00:00:00+08:00`, "--end", `${to}T23:59:59+08:00`]);
  const list = Array.isArray(data) ? data : data.events || data.items || [];
  return list
    .filter((e) => e.status !== "cancelled")
    .map((e) => ({ date: day(e.start_time?.datetime || e.start_time?.date), start: e.start_time?.datetime || "", end: e.end_time?.datetime || "", title: e.summary || "（无标题）" }))
    .sort((a, b) => a.start.localeCompare(b.start));
}

/** 跟你有关的飞书任务：标题、截止日、做完没有、什么时候做完的。 */
export async function myTasks() {
  const data = await lark(["task", "+get-related-tasks", "--page-all"]);
  return (data.items || []).map((t) => ({
    title: t.summary,
    due: t.due?.timestamp ? ms(t.due.timestamp) : "",
    done: t.status === "done",
    doneAt: day(t.completed_at),
  })).sort((a, b) => (a.due || "9").localeCompare(b.due || "9"));
}

/** 你在的群里的全部消息，按群分好。mine 只留你自己发的。 */
export async function allChats(config, { me, mine = false } = {}) {
  const groups = [...(config.groups || []), ...(config.context?.searchChats || [])]
    .filter((g, i, all) => g.chatId && all.findIndex((x) => x.chatId === g.chatId) === i)
    .filter((g) => !denied(config, { chatId: g.chatId, chatName: g.name }));
  const out = [];
  for (const g of groups) {
    const data = await lark(["im", "+chat-messages-list", "--chat-id", g.chatId, "--order", "asc", "--no-reactions", "--page-all", "--page-limit", "20", "--page-size", "50"]);
    const msgs = (data.messages || []).filter((m) => !m.deleted && m.msg_type !== "system" && (!mine || m.sender?.id === me?.openId));
    out.push({ name: g.name, lines: msgs.map(line) });
  }
  return out;
}

/** 写一篇飞书文档（Markdown），返回链接。 */
export async function writeDoc(title, markdown) {
  const data = await lark(["docs", "+create", "--title", title, "--doc-format", "markdown", "--content", markdown]);
  return data.document?.url || data.url || "";
}
