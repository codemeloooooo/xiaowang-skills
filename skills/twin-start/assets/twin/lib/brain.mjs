// 消息过滤里「群里没点你名的算不算跟你有关」，交给你本机的 AI Agent 判断：每次用它的一次性问答模式问一句，用完就走。
// 用哪个 Agent、怎么调，写在 config.json 的 agent.ask（参数数组）。参数里有 {prompt} 就把问题填进去，没有就从标准输入喂。
// 起草不在这里，起草是 Multica 里的分身 agent 干的。这一步只要文字进、文字出，ask 里选只读或者不给工具的模式。
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";

function command() {
  const raw = process.env.TWIN_ASK;
  const argv = raw ? JSON.parse(raw) : null;
  if (!Array.isArray(argv) || !argv.length) {
    throw new Error("config.json 里没写 agent.ask：填上你的 AI Agent 一次性问答的命令（见 twin-start 的 references/agents.md）。");
  }
  return argv;
}

export function ask(prompt, { timeoutMs = 180_000 } = {}) {
  const [bin, ...rest] = command();
  const inline = rest.some((a) => a.includes("{prompt}"));
  const args = rest.map((a) => a.replaceAll("{prompt}", prompt));
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const timer = setTimeout(() => { child.kill("SIGTERM"); reject(new Error(`${bin} 超时`)); }, timeoutMs);
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("error", (e) => { clearTimeout(timer); reject(new Error(`起不来 ${bin}：${e.message}。确认这个 AI Agent 已安装并登录。`)); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out.trim());
      else reject(new Error(`${bin} 退出码 ${code}：${(err || out).trim().slice(0, 300)}`));
    });
    child.stdin.end(inline ? "" : prompt);
  });
}

/** 要它只回一段 JSON。有的 Agent 会包一层 ```json 或带几行别的字，这里取第一个 { 到最后一个 }；解析失败就重问一次。 */
export async function askJson(prompt, opts = {}) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const text = await ask(prompt, opts);
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    try {
      return JSON.parse(text.slice(start, end + 1));
    } catch { /* 再问一次 */ }
  }
  throw new Error("AI Agent 两次都没回合法的 JSON");
}

/** prompts/ 下的模板，{{名字}} 换成变量。 */
export function fill(templatePath, vars) {
  const template = readFileSync(templatePath, "utf8");
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => (vars[key] ?? "").toString());
}

// node lib/brain.mjs ping：在 my-twin/ 里跑，确认 config.json 里的 agent.ask 能用
if (process.argv[2] === "ping") {
  const config = JSON.parse(readFileSync("config.json", "utf8"));
  process.env.TWIN_ASK = JSON.stringify(config.agent?.ask || []);
  askJson('只回一行 JSON，不要别的字：{"ok":true}')
    .then((r) => { console.log(r.ok ? "agent.ask 能用" : `回了：${JSON.stringify(r)}`); })
    .catch((e) => { console.error(e.message); process.exit(1); });
}
