import re, json

path = r"C:\Users\Administrator\Documents\deepseek-harness\default-workspace\share_page.html"
html = open(path, "rb").read().decode("utf-8", "replace")
scripts = re.findall(r'<script[^>]*>(.*?)</script>', html, re.S)
s0 = max(scripts, key=len)
try:
    data = json.loads(s0, strict=False)
    print("JSON OK, top keys:", list(data.keys())[:40])
    def walk(o, path="", depth=0):
        if depth > 3:
            return
        if isinstance(o, dict):
            for k, v in o.items():
                print("  " * depth + f"{path}.{k} -> {type(v).__name__}", (str(v)[:80] if not isinstance(v, (dict, list)) else f"len={len(v)}"))
                walk(v, f"{path}.{k}", depth + 1)
        elif isinstance(o, list) and o:
            print("  " * depth + f"{path}[0] -> {type(o[0]).__name__}")
            walk(o[0], f"{path}[0]", depth + 1)
    walk(data)
except Exception as e:
    print("JSON FAIL:", e)
    print(s0[:300])
