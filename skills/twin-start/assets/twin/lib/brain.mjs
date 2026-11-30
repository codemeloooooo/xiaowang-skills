// 消息过滤里「群里没点你名的算不算跟你有关」，靠本机的 Claude Code 判断：每次起一个 claude -p，用完就走。
// 起草不在这里，起草是 Multica 里的分身 agent 干的。
// 不给它任何工具（--tools ""），它只读我们塞进去的文字、只回文字，碰不到你的文件和飞书。
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";

const CLAUDE = () => process.env.TWIN_CLAUDE_CLI || "claude";

export function ask(prompt, { model, timeoutMs = 180_000 } = {}) {
  const args = ["-p", "--tools", "", "--output-format", "text", "--no-session-persistence"];
  if (model) args.push("--model", model);
  return new Promise((resolve, reject) => {
    const child = spawn(CLAUDE(), args, { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const timer = setTimeout(() => { child.kill("SIGTERM"); reject(new Error("claude -p 超时")); }, timeoutMs);
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("error", (e) => { clearTimeout(timer); reject(new Error(`起不来 claude：${e.message}。确认 Claude Code 已安装并登录。`)); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out.trim());
      else reject(new Error(`claude -p 退出码 ${code}：${(err || out).trim().slice(0, 300)}`));
    });
    child.stdin.end(prompt);
  });
}

/** 要它只回一段 JSON。模型偶尔会包一层 ```json，这里剥掉；解析失败就重问一次。 */
export async function askJson(prompt, opts = {}) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const text = await ask(prompt, opts);
    const json = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "");
    const start = json.indexOf("{");
    const end = json.lastIndexOf("}");
    try {
      return JSON.parse(json.slice(start, end + 1));
    } catch { /* 再问一次 */ }
  }
  throw new Error("claude 两次都没回合法的 JSON");
}

/** prompts/ 下的模板，{{名字}} 换成变量。 */
export function fill(templatePath, vars) {
  const template = readFileSync(templatePath, "utf8");
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => (vars[key] ?? "").toString());
}
