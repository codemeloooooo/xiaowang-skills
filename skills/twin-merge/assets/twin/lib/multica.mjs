// Multica 管任务：每件跟你有关的事开一张任务单，同一件事的补充合并进同一张单。
// 两种身份：
//   - 分身主程序（twin.mjs）以你本人的身份开单、合并评论、转述工作台的话，所以带上 config 里的 profile。
//   - 分身 agent 在 Multica 里跑时调 tool.mjs，评论要记在 agent 名下，所以不带 profile。
// 安静留痕（quiet: true）：评论正文开头加 [@all](mention://all/all)，Multica 看到 @all 广播就不触发指派人的自动唤醒。
import { execFile } from "node:child_process";

export const CANDIDATE_STATUSES = ["todo", "in_progress", "in_review", "blocked"];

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
  const args = ["issue", "create", "--title", title, "--description", description, "--allow-duplicate"];
  if (assigneeId) args.push("--assignee-id", assigneeId);
  return multica(args, ctx);
}

export const ALL_MENTION = "[@all](mention://all/all)";

export function comment(issue, content, ctx, { parent, quiet = false } = {}) {
  const text = quiet && !String(content).startsWith(ALL_MENTION) ? `${ALL_MENTION}\n${content}` : content;
  const args = ["issue", "comment", "add", issue, "--content", text];
  if (parent) args.push("--parent", parent);
  return multica(args, ctx);
}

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

export function getIssue(issue, ctx) {
  return multica(["issue", "get", issue], ctx);
}

/** 列出当前还开着的任务单（todo / in_progress / in_review / blocked），按最近活跃排序。 */
export async function listOpenIssues(ctx) {
  const out = await multica([
    "issue", "list", "--limit", "100",
    "--fields", "id,identifier,title,status,updated_at,last_activity_at",
  ], ctx);
  const list = Array.isArray(out) ? out : out.issues || [];
  return list
    .filter((i) => CANDIDATE_STATUSES.includes(i.status))
    .sort((a, b) => new Date(b.last_activity_at || b.updated_at || 0) - new Date(a.last_activity_at || a.updated_at || 0));
}

export async function runs(issue, ctx) {
  const out = await multica(["issue", "runs", issue], ctx);
  return Array.isArray(out) ? out : out.runs || [];
}
