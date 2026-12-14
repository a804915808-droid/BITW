import json

path = r"C:\Users\Administrator\Documents\deepseek-harness\default-workspace\share_clean.html"
html = open(path, "rb").read().decode("utf-8", "replace")
dec = json.JSONDecoder()

i = html.find('"rows":[')
print("rows idx:", i)
rows = None
if i >= 0:
    start = html.find("[", i)
    rows, end = dec.raw_decode(html, start)
    print("rows count:", len(rows))
    for r in rows:
        fr = r.get("frame", {})
        txt = fr.get("text") or ""
        print("----", r.get("key"), fr.get("role"), len(txt))
        print(txt[:1200])
