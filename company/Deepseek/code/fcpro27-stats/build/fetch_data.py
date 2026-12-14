"""Fetch FC Pro 27 Matchday 1/2 draft data and build site/data.json.

Data sources (all public):
  - gallery pages (SSR)  -> squad UUIDs
  - draft.fcpro.com/api/squads/<uuid>/  -> lineup (18 cards, FIELD/SUBSTITUTE)
  - www.fut.gg/api/fut/player-item-definitions/27/<eaId>/ -> player attrs + card image
  - www.fut.gg player pages -> numeric position id -> label (sampled, cached)

Everything is cached under build/.cache so re-runs only fetch what is new.
"""
import json
import os
import re
import socket
import ssl
import sys
import time
import urllib.parse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(ROOT, "build", ".cache")
SITE = os.path.join(ROOT, "site")
PROXY = ("127.0.0.1", 7890)

MATCHDAYS = [
    # dateLabel 取自 draft.fcpro.com 赛事卡上的日期区间（官方展示口径）。
    # 以后新增比赛，在这里加一条即可，页面标签会自动跟着日期走。
    {"id": "m1", "label": "11.29–11.30", "dateLabel": "2026年11月29日–11月30日",
     "start": "11.29", "end": "11.30", "slug": "fc-pro-open-27-matchday-1"},
    {"id": "m2", "label": "11.29–12.01", "dateLabel": "2026年11月29日–12月1日",
     "start": "11.29", "end": "12.01", "slug": "fc-pro-open-27-matchday-2"},
]

IMG_BASE = "https://game-assets.fut.gg/cdn-cgi/image/quality=90,width=260,format=auto/"
IMG_DIR = os.path.join(SITE, "img")


def local_card_image(ea_id, defn):
    """把卡图抓到本地 site/img/ 下，避免手机访问不到 fut.gg 的 CDN。"""
    rel = f"img/{ea_id}.png"
    dst = os.path.join(SITE, rel)
    if os.path.exists(dst) and os.path.getsize(dst) > 1024:
        return rel
    remote = defn.get("cardImagePath") or defn.get("imagePath")
    if not remote:
        return IMG_BASE
    try:
        st, body = get("game-assets.fut.gg",
                       "/cdn-cgi/image/quality=90,width=260,format=auto/" + remote)
        if " 200 " in st and len(body) > 1024:
            os.makedirs(IMG_DIR, exist_ok=True)
            with open(dst, "wb") as f:
                f.write(body)
            return rel
    except Exception:  # noqa: BLE001
        pass
    return IMG_BASE + remote

# 边路位置合并展示，避免 LM/LW、RM/RW 拆成两组
POS_MERGE = {
    "LM": "LM/LW", "LW": "LM/LW",
    "RM": "RM/RW", "RW": "RM/RW",
    "CM": "CM/CDM", "CDM": "CM/CDM",
}


def norm_pos(pos):
    return POS_MERGE.get((pos or "").upper(), pos)


# ---------------------------------------------------------------- http (proxy)
def _dechunk(body):
    out = bytearray()
    i = 0
    while i < len(body):
        j = body.find(b"\r\n", i)
        if j == -1:
            break
        try:
            size = int(body[i:j].split(b";")[0].strip(), 16)
        except ValueError:
            break
        i = j + 2
        if size == 0:
            break
        out += body[i:i + size]
        i += size + 2
    return bytes(out)


def get(host, path, timeout=60, retries=2):
    last = None
    for attempt in range(retries + 1):
        try:
            s = socket.create_connection(PROXY, timeout=timeout)
            s.sendall(f"CONNECT {host}:443 HTTP/1.1\r\nHost: {host}:443\r\n\r\n".encode())
            resp = b""
            while b"\r\n\r\n" not in resp:
                c = s.recv(4096)
                if not c:
                    raise RuntimeError("proxy closed")
                resp += c
            status = resp.split(b"\r\n", 1)[0].decode(errors="replace")
            if " 200 " not in status:
                raise RuntimeError(status)
            ctx = ssl.create_default_context()
            ctx.check_hostname = False
            ctx.verify_mode = ssl.CERT_NONE
            ss = ctx.wrap_socket(s, server_hostname=host)
            ss.sendall((
                f"GET {path} HTTP/1.1\r\nHost: {host}\r\n"
                "User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0\r\n"
                "Accept: application/json,text/html,*/*\r\n"
                "Accept-Language: en-US,en;q=0.9\r\nConnection: close\r\n\r\n"
            ).encode())
            data = b""
            while True:
                c = ss.recv(65536)
                if not c:
                    break
                data += c
            ss.close()
            head, _, body = data.partition(b"\r\n\r\n")
            if b"chunked" in head.lower():
                body = _dechunk(body)
            return status, body
        except Exception as exc:  # noqa: BLE001
            last = exc
            time.sleep(1 + attempt)
    raise last


def cached_json(rel, host, path):
    p = os.path.join(CACHE, rel)
    if os.path.exists(p):
        with open(p, encoding="utf-8") as f:
            return json.load(f)
    st, body = get(host, path)
    data = json.loads(body.decode("utf-8", "replace"))
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)
    return data


# --------------------------------------------------------------------- sources
def gallery_squads(slug):
    rel = f"gallery-{slug}.html"
    p = os.path.join(CACHE, rel)
    if os.path.exists(p):
        html = open(p, encoding="utf-8", errors="replace").read()
    else:
        _, body = get("draft.fcpro.com", f"/fc-pro/fc-pro-open/{slug}/draft-gallery/")
        html = body.decode("utf-8", "replace")
        os.makedirs(CACHE, exist_ok=True)
        open(p, "w", encoding="utf-8").write(html)
    return sorted(set(re.findall(r"/squad/([0-9a-f\-]{36})/", html)))


def squad(uuid):
    return cached_json(os.path.join("squads", f"{uuid}.json"),
                       "draft.fcpro.com", f"/api/squads/{uuid}/")


def player_def(ea_id):
    return cached_json(os.path.join("players", f"{ea_id}.json"),
                       "www.fut.gg", f"/api/fut/player-item-definitions/27/{ea_id}/")


def position_label(ea_id, defn):
    """Sample the public player page once per numeric position id."""
    cache_path = os.path.join(CACHE, "positions.json")
    table = {}
    if os.path.exists(cache_path):
        table = json.load(open(cache_path, encoding="utf-8"))
    pid = str(defn.get("position"))
    if pid in table:
        return table[pid]
    url = defn.get("url") or ""
    label = "?"
    try:
        _, body = get("www.fut.gg", url)
        t = body.decode("utf-8", "replace")
        m = re.search(r"Position</span><span[^>]*>([A-Z]{2,3})</span>", t)
        if m:
            label = m.group(1)
    except Exception:  # noqa: BLE001
        pass
    table[pid] = label
    os.makedirs(CACHE, exist_ok=True)
    json.dump(table, open(cache_path, "w", encoding="utf-8"), ensure_ascii=False)
    return label


def pos_label_by_id(pid):
    """阵容里的 positionOverride 是位置 id，用采样表转成 GK/CB/LM 这类标签。"""
    cache_path = os.path.join(CACHE, "positions.json")
    if not os.path.exists(cache_path):
        return None
    table = json.load(open(cache_path, encoding="utf-8"))
    return table.get(str(pid))


# ----------------------------------------------------------------------- build
def main():
    os.makedirs(SITE, exist_ok=True)
    matchdays = []
    players = {}

    for md in MATCHDAYS:
        uuids = gallery_squads(md["slug"])
        print(f"[{md['label']}] squads: {len(uuids)}")
        squads = []
        for idx, uuid in enumerate(uuids, 1):
            payload = squad(uuid)["data"]
            inner = payload["data"]
            user = payload.get("user") or {}
            pro = user.get("username") or "Unknown"
            cards = []
            for slot in inner.get("activeGroupPositions", []):
                ea_id = slot.get("playerEaId")
                if not ea_id:
                    continue
                groups = slot.get("group")
                defn = player_def(ea_id)["data"]
                pos = norm_pos(position_label(ea_id, defn))
                # 选手实际使用的位置：阵容里有 positionOverride 就按它（客串），否则按卡面主位置
                override = slot.get("positionOverride")
                override_label = pos_label_by_id(override) if override is not None else None
                used_pos = norm_pos(override_label) if override_label else pos
                rarity = defn.get("rarity") or {}
                name = defn.get("commonName") or " ".join(
                    x for x in [defn.get("firstName"), defn.get("lastName")] if x)
                card = {
                    "eaId": ea_id,
                    "name": name,
                    "overall": defn.get("overall"),
                    "rarity": rarity.get("name"),
                    "raritySlug": rarity.get("slug"),
                    "position": used_pos,
                    "cardPosition": pos,
                    "usedOverride": bool(override_label),
                    "starter": groups == "FIELD",
                    "group": groups,
                    "slot": slot.get("positionIdx"),
                    "baseId": defn.get("basePlayerEaId"),
                    "image": local_card_image(ea_id, defn),
                }
                cards.append(card)

                key = str(card["baseId"] or ea_id)
                p = players.setdefault(key, {
                    "key": key,
                    "name": name,
                    "baseId": card["baseId"],
                    "overall": card["overall"],
                    "position": used_pos,
                    "cardPosition": pos,
                    "rarity": card["rarity"],
                    "image": card["image"],
                    "versions": {},
                    "picks": [],
                    "posCount": {},
                    "eaCount": {},
                })
                p["posCount"][used_pos] = p["posCount"].get(used_pos, 0) + 1
                p["eaCount"][str(ea_id)] = p["eaCount"].get(str(ea_id), 0) + 1
                p["overall"] = max(p["overall"] or 0, card["overall"] or 0)
                p["versions"][str(ea_id)] = {
                    "eaId": ea_id, "overall": card["overall"], "rarity": card["rarity"],
                    "raritySlug": card["raritySlug"], "image": card["image"], "position": pos,
                }
                p["picks"].append({
                    "pro": pro, "matchday": md["id"], "starter": card["starter"],
                    "position": used_pos, "cardPosition": pos,
                    "overall": card["overall"], "rarity": card["rarity"],
                    "eaId": ea_id,
                })
            squads.append({
                "uuid": uuid, "pro": pro, "team": user.get("groups"),
                "formation": inner.get("activeFormationId"),
                "cards": cards,
            })
            print(f"  {idx}/{len(uuids)} {pro}: {len(cards)} cards")
        matchdays.append({**md, "squads": squads})

    ids = [m["id"] for m in MATCHDAYS]
    for p in players.values():
        for md in ids:
            picks = [x for x in p["picks"] if x["matchday"] == md]
            p[md] = {
                "starters": sum(1 for x in picks if x["starter"]),
                "subs": sum(1 for x in picks if not x["starter"]),
                "total": len(picks),
                "pros": sorted({x["pro"] for x in picks}),
            }
        p["total"] = {
            "starters": sum(1 for x in p["picks"] if x["starter"]),
            "subs": sum(1 for x in p["picks"] if not x["starter"]),
            "total": len(p["picks"]),
            "pros": sorted({x["pro"] for x in p["picks"]}),
        }
        p["versions"] = list(p["versions"].values())

    for p in players.values():
        # 卡图/评分/卡种取「被使用次数最多的那张卡」；位置取选手实际使用最多的位置
        cnt = p.pop("eaCount", {}) or {}
        if cnt:
            top = max(cnt, key=cnt.get)
            versions = p["versions"] if isinstance(p["versions"], list) else list(p["versions"].values())
            ver = next((v for v in versions if str(v.get("eaId")) == top), None)
            if ver:
                p["image"] = ver.get("image") or p["image"]
                p["overall"] = ver.get("overall") or p["overall"]
                p["rarity"] = ver.get("rarity") or p["rarity"]
                p["cardPosition"] = ver.get("position") or p.get("cardPosition")
        if p.get("posCount"):
            p["position"] = max(p["posCount"], key=p["posCount"].get)
        p.pop("posCount", None)

    starts = [m["start"] for m in MATCHDAYS if m.get("start")]
    ends = [m["end"] for m in MATCHDAYS if m.get("end")]
    total_label = f"{min(starts)}–{max(ends)}" if starts and ends else "合计"

    out = {
        "generatedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
        "totalLabel": total_label,
        "matchdays": [
            {
                "id": m["id"], "label": m["label"], "dateLabel": m.get("dateLabel"),
                "slug": m["slug"],
                "teams": len(m["squads"]),
                "squads": m["squads"],
            }
            for m in matchdays
        ],
        "players": sorted(players.values(), key=lambda x: (-x["total"]["total"], x["name"])),
    }
    path = os.path.join(SITE, "data.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False)
    # 同时产出一份 JS，保证 file:// 直接双击打开也能读到数据
    with open(os.path.join(SITE, "data.js"), "w", encoding="utf-8") as f:
        f.write("window.__DATA__ = ")
        json.dump(out, f, ensure_ascii=False)
        f.write(";\n")
    print("wrote", path, len(out["players"]), "players")


if __name__ == "__main__":
    main()
