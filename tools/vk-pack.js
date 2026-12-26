// Пачка готовых постов для группы ВК, чтобы поставить их в «Отложенные записи» вручную.
//   node tools/vk-pack.js <папка-вывода> <файл-уже-опубликованного.txt> [постов=7] [приоритетные-разделы]
// В каждом посте до 10 раскрасок одного раздела: картинки 01.jpg…10.jpg и текст post.txt.
// Слаги взятых раскрасок дописываются в файл уже опубликованного, чтобы не повторяться.
// Нужен Python с Pillow (для перевода PNG в JPG на белом фоне).
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const cfg = require(path.join(ROOT, "site.config.js"));
const sections = require(path.join(ROOT, "content/sections.json"));
const pages = require(path.join(ROOT, "content/raskraski.json"));
const [outDir, stateFile, nArg] = process.argv.slice(2);
if (!outDir || !stateFile) { console.error("Укажите папку вывода и файл уже опубликованного"); process.exit(1); }
const N = Number(nArg || 7);
const opt = Object.assign({ from: "2026-12-09", perPost: 10, hashtags: "" }, cfg.vkPost || {});
const B = (cfg.basePath || "").replace(/\/$/, "");

const groupBySlug = {};
for (const s of sections) for (const g of s.groups) { g.section = s; groupBySlug[g.slug] = g; }
const sec = (p) => groupBySlug[p.group].section;
const url = (p) => `${cfg.url}${B}/${sec(p).slug}/${p.group}/${p.slug}/`;

const done = new Set(fs.existsSync(stateFile) ? fs.readFileSync(stateFile, "utf8").split(/\s+/).filter(Boolean) : []);
const queue = pages.map((p, i) => ({ p, i }))
  .filter(({ p }) => p.added >= opt.from && !done.has(p.slug) && /\.(png|jpe?g)$/i.test(p.image))
  .sort((a, b) => a.p.added.localeCompare(b.p.added) || a.i - b.i).map(({ p }) => p);

// Раскладываем по разделам в порядке появления, режем по perPost
const bySec = new Map();
for (const p of queue) { const k = sec(p).slug; if (!bySec.has(k)) bySec.set(k, []); bySec.get(k).push(p); }
// Разделы чередуются, чтобы посты подряд были разными. Разделы из 4-го аргумента
// (через запятую, например prazdniki) идут первыми: так к празднику выходят праздничные.
const prio = (process.argv[5] || "").split(",").filter(Boolean);
const cut = (list) => { const out = []; for (let i = 0; i < list.length; i += opt.perPost) out.push(list.slice(i, i + opt.perPost)); return out; };
const full = [], scraps = [];
const add = (post) => (post.length >= 4 ? full : scraps).push(post);
for (const k of prio) cut(bySec.get(k) || []).forEach(add);
const lists = [...bySec.entries()].filter(([k]) => !prio.includes(k)).map(([, list]) => cut(list));
for (let r = 0; lists.some((l) => l[r]); r++) for (const l of lists) if (l[r]) add(l[r]);
// Обрывки (меньше 4 шт.) — в конец
const chosen = full.concat(scraps).slice(0, N);

fs.mkdirSync(outDir, { recursive: true });
const conv = [];
chosen.forEach((list, k) => {
  const dir = path.join(outDir, `post-${String(k + 1).padStart(2, "0")}`);
  fs.mkdirSync(dir, { recursive: true });
  const s = sec(list[0]);
  const topics = [...new Set(list.map((p) => groupBySlug[p.group].title))].slice(0, 3).join(", ");
  const head = list.length === 1 ? `🎨 Новая раскраска: ${list[0].short}` : `🎨 ${list.length} новых раскрасок: ${topics || s.title}`;
  const lines = list.map((p, j) => `${j + 1}. ${p.short} — ${url(p)}`).join("\n");
  const text = `${head}\n\nСкачать бесплатно и распечатать на А4:\n${lines}\n\nВсе раскраски 👉 ${cfg.url}${B}/\n\n${opt.hashtags}\n`;
  fs.writeFileSync(path.join(dir, "post.txt"), text);
  list.forEach((p, j) => conv.push([path.join(ROOT, "images", p.image), path.join(dir, `${String(j + 1).padStart(2, "0")}.jpg`)]));
  list.forEach((p) => done.add(p.slug));
});
execFileSync("python3", ["-I", "-c", `
import sys, json
from PIL import Image
for src, dst in json.load(sys.stdin):
    im = Image.open(src).convert("RGBA")
    bg = Image.new("RGB", im.size, "white"); bg.paste(im, mask=im.split()[3])
    bg.thumbnail((1200, 1600)); bg.save(dst, quality=88)
`], { input: JSON.stringify(conv) });
fs.writeFileSync(stateFile, [...done].join("\n") + "\n");
console.log(`Постов: ${chosen.length}, раскрасок: ${conv.length}. Осталось в очереди: ${queue.length - conv.length}`);
