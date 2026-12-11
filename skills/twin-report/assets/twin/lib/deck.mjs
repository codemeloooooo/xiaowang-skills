// 年终述职 PPT（twin-report 加的）：分身把要讲的内容填成一份 JSON，这里套进 deck/deck.html 出一个能翻页的演示网页。
// 样子是定死的（暖白底、珊瑚橙、得意黑），分身只管内容，不碰样式，所以每次出来都一样好看。
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "deck");

/** data 照 deck/example.json 的格式；返回生成的 index.html 路径。 */
export function renderDeck(data, outDir) {
  for (const k of ["title", "name", "wins"]) if (!data[k] || (Array.isArray(data[k]) && !data[k].length)) throw new Error(`PPT 内容缺 ${k}，格式照 lib/deck/example.json`);
  const bad = tooLong(data);
  if (bad.length) throw new Error(`PPT 有几处字太长，放不下会叠到别的字上，改短再跑：\n- ${bad.join("\n- ")}`);
  mkdirSync(outDir, { recursive: true });
  const json = JSON.stringify(data).replace(/</g, "\\u003c");
  const html = readFileSync(join(HERE, "deck.html"), "utf8")
    .replace("__TITLE__", String(data.title).replace(/[【】<>&]/g, ""))
    .replace("__DATA__", () => json);
  const out = join(outDir, "index.html");
  writeFileSync(out, html);
  copyFileSync(join(HERE, "smiley.woff2"), join(outDir, "smiley.woff2"));
  return out;
}

// 页面是按 1920×1080 定死排的，字一长就折行压到下面的东西。按显示宽度量（汉字算 1，字母数字算半个），超了就拦回去让分身改短。
const width = (t) => [...String(t ?? "").replace(/[【】]/g, "")].reduce((n, c) => n + (/[\x00-\xff]/.test(c) ? 0.55 : 1), 0);
function tooLong(d) {
  const bad = [], chk = (what, t, max) => { if (width(t) > max) bad.push(`${what}「${String(t).replace(/\n/g, "\\n")}」超过 ${max} 个字宽`); };
  const lines = String(d.title).split("\n");
  if (lines.length > 2) bad.push(`title 最多两行，现在 ${lines.length} 行`);
  lines.forEach((l) => chk("title 每行", l, 8));
  (d.pins || []).forEach((p) => chk("pins.text", p.text, 8));
  (d.wins || []).forEach((w, i) => {
    chk(`wins[${i}].number`, w.number, 5);
    chk(`wins[${i}].title`, w.title, 16);
    (w.from || []).slice(0, 2).forEach((f) => chk(`wins[${i}].from.text`, f.text, 18));
    const v = w.viz || {};
    if (v.badge) chk(`wins[${i}].viz.badge`, v.badge, 3);
    if (v.caption) chk(`wins[${i}].viz.caption`, v.caption, 14);
    if (v.stamp) chk(`wins[${i}].viz.stamp`, v.stamp, 4);
    (v.type === "stack" ? v.items : []).forEach((x) => chk(`wins[${i}].viz.items`, x, 7));
    (v.type === "compare" ? v.items : []).forEach((x) => { chk(`wins[${i}].viz.items.value`, x.value, 5); chk(`wins[${i}].viz.items.label`, x.label, 7); });
  });
  (d.me || []).forEach((m, i) => chk(`me[${i}].title`, m.title, 10));
  (d.todo || []).forEach((t, i) => chk(`todo[${i}].line`, t.line, 34));
  (d.slips || []).forEach((x, i) => { chk(`slips[${i}].what`, x.what, 24); chk(`slips[${i}].fix`, x.fix, 34); });
  if (d.busiest?.text) chk("busiest.text", d.busiest.text, 30);
  return bad;
}
