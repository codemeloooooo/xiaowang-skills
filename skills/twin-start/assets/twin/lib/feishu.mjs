// 读写飞书全走官方 lark-cli，身份固定是你本人（--as user）。
// 分身发出去的消息就是你本人发的，同事看不出区别，所以「发」只能从 outbox.mjs 走。
import { execFile } from "node:child_process";
import { delimiter, dirname } from "node:path";

// 装机时把 lark-cli 的绝对路径写进 config.json（bins.larkCli），由入口设到这个环境变量：
// 分身 agent 在 Multica 里跑时 PATH 不一定带着它。
const LARK = () => process.env.TWIN_LARK_CLI || "lark-cli";
// lark-cli 本身是个 node 脚本。Multica 起 agent 时 PATH 里不一定有 node，把正在跑的这个 node 补进去。
const ENV = () => ({ ...process.env, PATH: [dirname(process.execPath), process.env.PATH].join(delimiter) });

export class FeishuError extends Error {}

export function lark(args, { as = "user", timeoutMs = 60_000 } = {}) {
  const full = [...args, "--as", as, "--format", "json"];
  return new Promise((resolve, reject) => {
    execFile(LARK(), full, { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, env: ENV() }, (error, stdout, stderr) => {
      let body = null;
      try { body = JSON.parse(stdout); } catch { /* 下面统一报错 */ }
      if (body?.ok) return resolve(body.data ?? {});
      const detail = body?.error?.message || body?.msg || stderr || error?.message || stdout;
      const text = String(detail).trim().slice(0, 500);
      if (/token|auth|login|unauthor|过期/i.test(text)) {
        return reject(new FeishuError(`飞书授权失效了，运行 lark-cli auth login 重新登录。原始报错：${text}`));
      }
      reject(new FeishuError(`lark-cli ${args.slice(0, 2).join(" ")} 失败：${text}`));
    });
  });
}

/** 你是谁：open_id、名字，以及这个飞书应用（机器人）的 app_id。 */
export async function whoAmI() {
  const out = await new Promise((resolve, reject) => {
    execFile(LARK(), ["auth", "status"], { timeout: 30_000, env: ENV() }, (error, stdout) => {
      try { resolve(JSON.parse(stdout)); } catch { reject(new FeishuError(`读不到 lark-cli 登录状态：${error?.message || stdout}`)); }
    });
  });
  const user = out?.identities?.user;
  if (!user?.openId) throw new FeishuError("lark-cli 还没以你本人身份登录，先运行 lark-cli auth login。");
  return { openId: user.openId, name: user.userName, appId: out.appId };
}

export async function listChats({ types = ["group"], limit = 100 } = {}) {
  const data = await lark(["im", "+chat-list", "--types", types.join(","), "--sort", "active_time", "--page-size", String(Math.min(limit, 100))]);
  return data.chats || [];
}

/** 一个会话里 since 之后的消息，从旧到新。话题回复展开成普通消息，带上 thread_id。 */
export async function listMessages(chatId, sinceIso) {
  const data = await lark(["im", "+chat-messages-list", "--chat-id", chatId, "--start", sinceIso, "--order", "asc", "--no-reactions", "--page-all", "--page-limit", "5"]);
  return flatten(data.messages || []);
}

export async function listThread(threadId) {
  const data = await lark(["im", "+threads-messages-list", "--thread", threadId, "--order", "desc", "--page-size", "20", "--no-reactions"]);
  return flatten(data.messages || []).reverse();
}

export async function getMessages(ids) {
  if (ids.length === 0) return [];
  const data = await lark(["im", "+messages-mget", "--message-ids", ids.join(","), "--no-reactions"]);
  return flatten(data.messages || data.items || []);
}

export async function sendText(chatId, text, { idempotencyKey } = {}) {
  const args = ["im", "+messages-send", "--chat-id", chatId, "--text", text];
  if (idempotencyKey) args.push("--idempotency-key", idempotencyKey);
  return lark(args);
}

export async function replyText(messageId, text, { inThread = false, idempotencyKey } = {}) {
  const args = ["im", "+messages-reply", "--message-id", messageId, "--text", text];
  if (inThread) args.push("--reply-in-thread");
  if (idempotencyKey) args.push("--idempotency-key", idempotencyKey);
  return lark(args);
}

function flatten(messages) {
  const out = [];
  for (const m of messages) {
    if (m.deleted) continue;
    out.push(m);
    for (const r of m.thread_replies || []) if (!r.deleted) out.push({ ...r, thread_id: r.thread_id || m.thread_id });
  }
  return out;
}
