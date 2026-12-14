t = open(r"C:\Users\Administrator\Documents\deepseek-harness\default-workspace\app.js", encoding="utf-8", errors="replace").read()
key = "apiBase:l})"
i = t.find(key)
print(t[max(0, i-1500):i+1200])
