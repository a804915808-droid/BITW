import re, json

path = r"C:\Users\Administrator\Documents\deepseek-harness\default-workspace\share_clean.html"
html = open(path, "rb").read().decode("utf-8", "replace")
scripts = re.findall(r'<script[^>]*>(.*?)</script>', html, re.S)
print("scripts:", len(scripts))
for idx, s in enumerate(scripts):
    if '"role":"user"' in s or '"messages"' in s:
        print(f"script {idx} len={len(s)}")
        try:
            d = json.loads(s, strict=False)
            print("  JSON OK, keys:", list(d.keys())[:30])
            json.dump(d, open(r"C:\Users\Administrator\Documents\deepseek-harness\default-workspace\share_data.json", "w", encoding="utf-8"), ensure_ascii=False)
            print("  saved share_data.json")
        except Exception as e:
            print("  JSON FAIL:", str(e)[:200])
