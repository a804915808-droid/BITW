import json

src = r"C:\Users\Administrator\Documents\deepseek-harness\default-workspace\share_extracted.json"
dst = r"C:\Users\Administrator\Documents\deepseek-harness\default-workspace\conv.md"
d = json.load(open(src, encoding="utf-8"))
out = []
for i, m in enumerate(d["messages"]):
    role = "用户" if m.get("role") == "user" else "ChatGPT"
    out.append(f"## [{i}] {role}")
    rs = m.get("reasoningSummary")
    if rs:
        out.append(f"> {rs}")
    out.append(m.get("content") or "")
    out.append("")
open(dst, "w", encoding="utf-8").write("\n".join(out))
print("written", dst, len(out), "blocks")
