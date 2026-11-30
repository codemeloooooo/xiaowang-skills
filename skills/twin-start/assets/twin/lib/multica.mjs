// Multica 管任务：每条跟你有关的消息开一张任务单，派给你的「分身」agent（本机 Claude Code 在跑）。
// 看板上能看到每件事走到哪一步、agent 每一轮干了什么，你也在任务单评论里点头或说怎么改。
//
// 两种身份：
//   - 分身主程序（twin.mjs）以你本人的身份开单、转述你在工作台说的话，所以带上 config 里的 profile。
//   - 分身 agent 在 Multica 里跑时调 tool.mjs，评论要记在 agent 名下（你本人的评论会再把它叫醒，绕圈），
//     所以不带 profile，用 Multica 给这一轮准备好的环境。
import { execFile } from "node:child_process";

export function multica(args, { config, asAgent = false, timeoutMs = 60_000 } = {}) {
  const bin = config.bins?.multica || "multica";
  const base = [];
  if (!asAgent && config.multica.profile) base.push("--profile", config.multica.profile);
  base.push("--workspace-id", config.multica.workspaceId);
  return new Promise((resolve, reject) => {
    execFile(bin, [...base, ...args, "--output", "json"], { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) return reject(new Error(`multica ${args.slice(0, 2).join(" ")} 失败：${(stderr || stdout || error.message).trim().slice(0, 400)}`));
      try { resolve(stdout.trim() ? JSON.parse(stdout) : {}); } catch { resolve({ raw: stdout }); }
    });
  });
}

export async function createIssue({ title, description, assigneeId }, ctx) {
  // 同一个人在同一个群说同一句话（「在吗」）是常事，每条都是新的一件事，不让 Multica 当重复拦下。
  const args = ["issue", "create", "--title", title, "--description", description, "--allow-duplicate"];
  if (assigneeId) args.push("--assignee-id", assigneeId);
  return multica(args, ctx);
}

export function comment(issue, content, ctx, { parent } = {}) {
  const args = ["issue", "comment", "add", issue, "--content", content];
  if (parent) args.push("--parent", parent);
  return multica(args, ctx);
}

/**
 * agent 发评论挂在哪。被你的评论叫醒的那一轮，Multica 只许它回复在叫醒它的那条下面，
 * 不能另起一条；第一次接单（派单叫醒的）没有你的评论，就另起一条。
 */
export async function replyTarget(issue, ctx) {
  const list = await comments(issue, ctx);
  return list.filter((c) => c.author_type === "member").at(-1)?.id || null;
}

export async function comments(issue, ctx) {
  const out = await multica(["issue", "comment", "list", issue], ctx);
  return Array.isArray(out) ? out : out.comments || [];
}

export function setStatus(issue, status, ctx) {
  return multica(["issue", "status", issue, status], ctx);
}
