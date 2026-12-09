// Публикация новых раскрасок в группу ВКонтакте.
// Запускается сам по расписанию (.github/workflows/vk.yml), руками ничего делать не нужно.
//
// Как работает: берёт раскраски, добавленные начиная с даты vkPost.from (site.config.js),
// которых ещё нет в списке content/vk-posted.json, и публикует ОДИН пост-подборку:
// до vkPost.perPost картинок и ссылки на каждую раскраску. После публикации дописывает
// эти раскраски в content/vk-posted.json, чтобы не повторяться.
//
// Ключ доступа берётся из секрета VK_TOKEN (в настройках репозитория на GitHub).
// VK_CHECK=1 — только проверить ключ, ничего не публикуя.
// VK_DRY=1   — показать текст поста, ничего не отправляя (ключ не нужен).
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const cfg = require(path.join(ROOT, "site.config.js"));
const sections = require(path.join(ROOT, "content/sections.json"));
const pages = require(path.join(ROOT, "content/raskraski.json"));
const STATE = path.join(ROOT, "content/vk-posted.json");

const opt = Object.assign({ from: "2026-12-09", perPost: 10, hashtags: "" }, cfg.vkPost || {});
const TOKEN = (process.env.VK_TOKEN || "").trim();
const CHECK = process.env.VK_CHECK === "1";
const DRY = process.env.VK_DRY === "1";
const V = "5.199";
const B = (cfg.basePath || "").replace(/\/$/, "");

const groupBySlug = {};
for (const s of sections) for (const g of s.groups) { g.section = s; groupBySlug[g.slug] = g; }
const pageUrl = (p) => `${cfg.url}${B}/${groupBySlug[p.group].section.slug}/${p.group}/${p.slug}/`;

function out(name, value) {
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

async function vk(method, params) {
  const body = new URLSearchParams({ ...params, access_token: TOKEN, v: V });
  const r = await fetch(`https://api.vk.ru/method/${method}`, { method: "POST", body });
  const j = await r.json();
  if (j.error) {
    const e = new Error(`${method}: ошибка ВК ${j.error.error_code} — ${j.error.error_msg}`);
    e.code = j.error.error_code;
    throw e;
  }
  return j.response;
}

async function groupId() {
  const name = String(cfg.vk || "").replace(/\/+$/, "").split("/").pop();
  const r = await vk("groups.getById", { group_id: name });
  const g = (r.groups || r)[0];
  return g.id;
}

async function uploadPhoto(gid, file) {
  const srv = await vk("photos.getWallUploadServer", { group_id: gid });
  const fd = new FormData();
  fd.append("photo", new Blob([fs.readFileSync(file)], { type: "image/png" }), path.basename(file));
  const up = await (await fetch(srv.upload_url, { method: "POST", body: fd })).json();
  if (!up.photo || up.photo === "[]") throw new Error("ВК не принял картинку " + path.basename(file));
  const saved = await vk("photos.saveWallPhoto", { group_id: gid, photo: up.photo, server: up.server, hash: up.hash });
  return `photo${saved[0].owner_id}_${saved[0].id}`;
}

async function isLive(url) {
  try { return (await fetch(url, { method: "HEAD" })).ok; } catch { return false; }
}

function message(list) {
  const tags = opt.hashtags ? `\n\n${opt.hashtags}` : "";
  if (list.length === 1) {
    const p = list[0];
    return `🎨 Новая раскраска: ${p.title.replace(/^Раскраска\s*/, "")}\n\n${p.text[0]}\n\nСкачать бесплатно и распечатать на А4 👉 ${pageUrl(p)}${tags}`;
  }
  const lines = list.map((p) => `✏️ ${p.short} — ${pageUrl(p)}`).join("\n");
  return `🎨 Новые раскраски на сайте!\n\n${lines}\n\nВсё бесплатно: скачать и распечатать на А4 👉 ${cfg.url}${B}/${tags}`;
}

(async () => {
  const posted = new Set(fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, "utf8")) : []);
  const queue = pages
    .map((p, i) => ({ p, i }))
    .filter(({ p }) => p.added >= opt.from && !posted.has(p.slug) && /\.(png|jpe?g)$/i.test(p.image))
    .sort((a, b) => a.p.added.localeCompare(b.p.added) || a.i - b.i)
    .map(({ p }) => p);
  console.log(`В очереди на публикацию: ${queue.length}`);

  if (!TOKEN && !DRY) {
    console.log("Ключ VK_TOKEN не добавлен в настройки репозитория — публикация пропущена.");
    return;
  }

  if (CHECK) {
    const gid = await groupId();
    console.log(`Группа найдена: id ${gid}`);
    await vk("photos.getWallUploadServer", { group_id: gid });
    console.log("Загрузка картинок на стену разрешена. Ключ подходит!");
    return;
  }

  const list = [];
  for (const p of queue) {
    if (list.length >= opt.perPost) break;
    if (DRY || (await isLive(pageUrl(p)))) list.push(p);
    else console.log(`Пока не открывается на сайте, отложено: ${p.slug}`);
  }
  if (!list.length) { console.log("Нового нечего публиковать."); return; }

  const text = message(list);
  if (DRY) { console.log("\n--- Пост (не отправлен) ---\n" + text); return; }

  const gid = await groupId();
  let attachments = [];
  try {
    for (const p of list) attachments.push(await uploadPhoto(gid, path.join(ROOT, "images", p.image)));
  } catch (e) {
    // Если ключ не разрешает загружать картинки, публикуем со ссылкой — ВК сам покажет превью.
    console.log(`Картинки не загрузились (${e.message}). Публикую пост со ссылкой.`);
    attachments = [pageUrl(list[0])];
  }
  const r = await vk("wall.post", { owner_id: -gid, from_group: 1, message: text, attachments: attachments.join(",") });
  console.log(`Опубликовано: https://vk.ru/wall-${gid}_${r.post_id} (${list.length} шт.)`);

  for (const p of list) posted.add(p.slug);
  fs.writeFileSync(STATE, JSON.stringify([...posted], null, 1) + "\n");
  out("posted", list.length);
})().catch((e) => {
  console.error(e.message);
  if (e.code === 5) console.error("Ключ недействителен: создайте новый и замените секрет VK_TOKEN.");
  if (e.code === 15 || e.code === 27 || e.code === 7) console.error("ВК не разрешает этому ключу публиковать на стене. Нужен другой ключ (см. README, раздел «Автопостинг в ВК»).");
  process.exit(1);
});
