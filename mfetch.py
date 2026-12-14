import json, urllib.parse, sys
exec(open(r"C:\Users\Administrator\Documents\deepseek-harness\default-workspace\probe3.py").read().split("if __name__")[0])

url = sys.argv[1]
out = sys.argv[2]
u = urllib.parse.quote(url, safe="")
p = ("/?url=" + u +
     "&meta=false&data.html.selector=html&data.html.type=text"
     "&waitUntil=networkidle2&timeout=50s")
st, b = get("api.microlink.io", p, )
print(st, len(b))
data = json.loads(b.decode("utf-8", "replace"))
text = data.get("data", {}).get("html") or ""
print("status:", data.get("status"), "text len:", len(text))
open(out, "w", encoding="utf-8").write(text)
print("saved", out)
