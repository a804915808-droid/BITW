import re

t = open(r"C:\Users\Administrator\Documents\deepseek-harness\default-workspace\app.js", encoding="utf-8", errors="replace").read()
for kw in ["draft", "gallery", "fc-pro", "fcpro", "matchday", "tournament"]:
    idxs = [m.start() for m in re.finditer(kw, t, re.I)]
    print(f"== {kw}: {len(idxs)}")
    for i in idxs[:8]:
        print("   ...", t[max(0, i-120):i+160].replace("\n", " "))
