import re
exec(open(r"C:\Users\Administrator\Documents\deepseek-harness\default-workspace\probe3.py").read().split("if __name__")[0])

host = "awesome-held-treo-suffering.trycloudflare.com"
st, b = get(host, "/data.js")
print("data.js:", st, len(b))
m = re.search(rb'"totalLabel"\s*:\s*"([^"]+)"', b)
print("totalLabel:", m.group(1).decode() if m else "n/a")

st2, b2 = get(host, "/app.js")
t = b2.decode("utf-8", "replace")
print("app.js has tab__tag:", "tab__tag" in t, "| has totalLabel use:", "totalLabel" in t)
