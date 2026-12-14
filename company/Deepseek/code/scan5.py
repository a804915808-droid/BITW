import re

t = open(r"C:\Users\Administrator\Documents\deepseek-harness\default-workspace\app.js", encoding="utf-8", errors="replace").read()
for m in re.finditer(r'live-score', t):
    i = m.start()
    print(">>>", t[max(0, i-300):i+200].replace("\n", " "))
    print()

# also look for anything like https://...fcpro.com/api or baseUrl config
for m in re.finditer(r'https?://[a-z0-9\.\-]*fcpro\.com[a-z0-9/_\-\.]*', t, re.I):
    print("URL:", m.group(0))
