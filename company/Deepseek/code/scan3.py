import re

t = open(r"C:\Users\Administrator\Documents\deepseek-harness\default-workspace\app.js", encoding="utf-8", errors="replace").read()
urls = set()
for m in re.finditer(r'url:\s*[`"\']([^`"\']{1,120})[`"\']', t):
    urls.add(m.group(1))
for u in sorted(urls):
    print(u)
print("---- total", len(urls))
