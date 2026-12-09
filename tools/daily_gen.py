"""Генерация новых раскрасок через Яндекс Alice AI ART по плану.

Запуск:
  python3 tools/daily_gen.py stats               — сколько раскрасок в каждой подгруппе + все названия (чтобы не повторяться)
  python3 tools/daily_gen.py gen plan.json OUT   — сгенерировать картинки по плану в папку OUT (6 потоков)
  python3 tools/daily_gen.py sheet OUT           — контактные листы OUT/_sheet-N.jpg (8 картинок на лист) для проверки глазами
  python3 tools/daily_gen.py add plan.json OUT   — скопировать картинки в images/ и дописать записи в content/raskraski.json

Ключ: переменная окружения YK (API-ключ Yandex Cloud), папка: YF (по умолчанию b1g4ua3eavfrd4u565ob).

plan.json — список объектов:
  {"slug": "raskraska-...", "group": "kotiki", "image": "kotik-....png", "title": "Раскраска «...»",
   "short": "...", "age": "3–6 лет", "text": ["...", "..."], "also": ["prostye"],
   "prompt": "сюжет для нейросети", "style": "kids" | "simple" | "adult"}
"""
import base64, json, os, sys, shutil, datetime, urllib.request, urllib.error
from concurrent.futures import ThreadPoolExecutor
from PIL import Image, ImageOps

R = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
F = os.environ.get("YF", "b1g4ua3eavfrd4u565ob")
URL = "https://llm.api.cloud.yandex.net/v1/images/generations"
TAIL = " Все контуры сплошные, замкнутые, без разрывов; весь рисунок на листе, ничего не обрезано."
STYLES = {
    "kids": "Чёрно-белая контурная иллюстрация-раскраска для детей. Крупный план: персонаж и сцена заполняют весь кадр от края до края. "
            "Толстые ровные чёрные линии, чистый белый фон, без цвета, без заливки, без теней, без серого, без текста, без рамки. "
            "Много крупных областей для раскрашивания, детали фона. Сюжет: ",
    "simple": "Очень простая чёрно-белая раскраска для малышей 2-3 лет. Один крупный предмет на весь лист, очень толстые чёрные контуры, "
              "крупные области, минимум деталей, белый фон, без цвета, без теней, без текста, без рамки. Рисунок: ",
    "adult": "Чёрно-белая детализированная раскраска-антистресс для взрослых. Тонкие чёткие чёрные линии, много мелких узоров, "
             "заполняет весь лист, белый фон, без цвета, без заливки, без теней, без серого, без текста, без рамки. Сюжет: ",
}


def postprocess(src, dst):
    im = Image.open(src).convert("L").point(lambda v: 255 if v > 150 else 0)
    box = ImageOps.invert(im).getbbox()
    if box:
        l, t, r, b = box
        im = im.crop((max(l - 30, 0), max(t - 30, 0), min(r + 30, im.width), min(b + 30, im.height)))
    im.thumbnail((866, 1240), Image.LANCZOS)
    if im.width < 866 and im.height < 1240:  # маленькую картинку увеличиваем
        k = min(866 / im.width, 1240 / im.height)
        im = im.resize((int(im.width * k), int(im.height * k)), Image.LANCZOS)
    im = im.point(lambda v: 255 if v > 150 else 0)
    out = Image.new("L", (906, 1280), 255)
    out.paste(im, ((906 - im.width) // 2, (1280 - im.height) // 2))
    out.save(dst, optimize=True)


def gen_one(item, outdir):
    dst = os.path.join(outdir, item["image"])
    if os.path.exists(dst):
        return "есть", item["image"]
    prompt = STYLES[item.get("style", "kids")] + item["prompt"] + TAIL
    body = {"model": f"art://{F}/aliceai-image-art-3.0/latest", "prompt": prompt, "size": "1024x1536"}
    req = urllib.request.Request(URL, data=json.dumps(body).encode(), headers={
        "Authorization": "Api-Key " + os.environ["YK"], "OpenAI-Project": F, "Content-Type": "application/json"})
    for attempt in range(3):
        try:
            j = json.load(urllib.request.urlopen(req, timeout=240))
            raw = dst + ".raw.png"
            open(raw, "wb").write(base64.b64decode(j["data"][0]["b64_json"]))
            postprocess(raw, dst); os.remove(raw)
            return "ok", item["image"]
        except urllib.error.HTTPError as e:
            err = f"HTTP {e.code}: {e.read()[:300]!r}"
            if e.code in (401, 403):
                return "ОШИБКА КЛЮЧА", err
        except Exception as e:  # сеть, таймаут
            err = repr(e)
    return "ошибка", f"{item['image']}: {err}"


def cmd_stats():
    secs = json.load(open(f"{R}/content/sections.json")); pages = json.load(open(f"{R}/content/raskraski.json"))
    print("Всего раскрасок:", len(pages))
    for s in secs:
        for g in s["groups"]:
            lst = [p for p in pages if p["group"] == g["slug"]]
            print(f"\n[{s['slug']}/{g['slug']}] {g['title']} — {len(lst)}")
            print("  " + "; ".join(p["short"] for p in lst))
    print("\nВсе картинки:", " ".join(sorted(os.listdir(f"{R}/images"))))


def cmd_gen(plan, outdir):
    items = json.load(open(plan)); os.makedirs(outdir, exist_ok=True)
    images = set(os.listdir(f"{R}/images")); slugs = {p["slug"] for p in json.load(open(f"{R}/content/raskraski.json"))}
    for it in items:
        assert it["slug"] not in slugs, f"slug уже есть: {it['slug']}"
        assert it["image"] not in images, f"картинка уже есть: {it['image']}"
    with ThreadPoolExecutor(6) as ex:
        for status, info in ex.map(lambda it: gen_one(it, outdir), items):
            print(status, info, flush=True)
            if status == "ОШИБКА КЛЮЧА":
                print("Ключ YK не подходит или кончились деньги на балансе Yandex Cloud."); os._exit(2)


def cmd_sheet(outdir):
    files = sorted(f for f in os.listdir(outdir) if f.endswith(".png") and not f.endswith(".raw.png"))
    for n in range(0, len(files), 8):
        sheet = Image.new("L", (4 * 460, 2 * 650), 255)
        for i, f in enumerate(files[n:n + 8]):
            im = Image.open(os.path.join(outdir, f)).convert("L"); im.thumbnail((450, 600))
            sheet.paste(im, ((i % 4) * 460 + 5, (i // 4) * 650 + 5))
            from PIL import ImageDraw
            ImageDraw.Draw(sheet).text(((i % 4) * 460 + 10, (i // 4) * 650 + 615), f, fill=0)
        p = os.path.join(outdir, f"_sheet-{n // 8 + 1}.jpg"); sheet.save(p, quality=80); print(p)


def cmd_add(plan, outdir):
    items = json.load(open(plan)); pages = json.load(open(f"{R}/content/raskraski.json"))
    groups = {g["slug"] for s in json.load(open(f"{R}/content/sections.json")) for g in s["groups"]}
    today = datetime.date.today().isoformat(); added = 0
    for it in items:
        src = os.path.join(outdir, it["image"])
        if not os.path.exists(src):
            print("нет картинки, пропускаю:", it["image"]); continue
        assert it["group"] in groups, f"нет подгруппы {it['group']}"
        shutil.copy(src, f"{R}/images/{it['image']}")
        e = {k: it[k] for k in ("slug", "group", "image", "title", "short", "age") if k in it}
        e["added"] = today; e["text"] = it["text"]
        if it.get("also"): e["also"] = it["also"]
        pages.append(e); added += 1
    json.dump(pages, open(f"{R}/content/raskraski.json", "w"), ensure_ascii=False, indent=2)
    open(f"{R}/content/raskraski.json", "a").write("\n")
    print(f"добавлено {added}, всего {len(pages)}")


if __name__ == "__main__":
    c = sys.argv[1] if len(sys.argv) > 1 else ""
    {"stats": lambda: cmd_stats(), "gen": lambda: cmd_gen(sys.argv[2], sys.argv[3]),
     "sheet": lambda: cmd_sheet(sys.argv[2]), "add": lambda: cmd_add(sys.argv[2], sys.argv[3])}.get(c, lambda: print(__doc__))()
