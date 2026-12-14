import re

t = open(r"C:\Users\Administrator\Documents\deepseek-harness\default-workspace\app.js", encoding="utf-8", errors="replace").read()
print("len", len(t))
pats = [r'https?://[A-Za-z0-9\.\-/_%:]+', r'["\'](/[A-Za-z0-9_\-/\.]{3,80})["\']']
seen = set()
for p in pats:
    for m in re.finditer(p, t):
        v = m.group(0).strip("\"'")
        if any(k in v.lower() for k in ["api", "draft", "gallery", "event", "tournament"]):
            if v not in seen:
                seen.add(v)
for v in sorted(seen):
    print(v)
