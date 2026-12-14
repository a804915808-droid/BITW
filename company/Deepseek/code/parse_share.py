import re, json, sys

path = r"C:\Users\Administrator\Documents\deepseek-harness\default-workspace\share_page.html"
raw = open(path, "rb").read()
html = raw.decode("utf-8", "replace")
print("len:", len(html))

markers = ["linear_conversation", '"mapping"', '"parts"', '"author"', "__NEXT_DATA__",
           "__next_f", "application/json", "conversation_id", "create_time", "message_id"]
for m in markers:
    print(f"{m}: {html.count(m)}")

# find script tags with JSON payload
scripts = re.findall(r'<script[^>]*>(.*?)</script>', html, re.S)
print("scripts:", len(scripts))
big = sorted(scripts, key=len, reverse=True)[:5]
for i, s in enumerate(big):
    print(f"--- script {i} len={len(s)} head={s[:120]!r}")
