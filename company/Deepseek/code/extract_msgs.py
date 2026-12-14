import json

path = r"C:\Users\Administrator\Documents\deepseek-harness\default-workspace\share_clean.html"
html = open(path, "rb").read().decode("utf-8", "replace")

dec = json.JSONDecoder()

def decode_tagged(node):
    if isinstance(node, list) and node and isinstance(node[0], str):
        tag = node[0]
        if tag == "string":
            return node[1]
        if tag == "number":
            return node[1]
        if tag == "boolean":
            return node[1]
        if tag == "null":
            return None
        if tag == "array":
            return [decode_tagged(x) for x in node[1]]
        if tag == "object":
            return {k: decode_tagged(v) for k, v in node[1]}
    return node

def grab(key):
    marker = f'"{key}",["array",'
    i = html.find(marker)
    if i < 0:
        return None
    start = html.find("[", i + len(key) + 2)
    obj, end = dec.raw_decode(html, start)
    return decode_tagged(obj)

msgs = grab("messages")
rows = grab("rows")
print("messages:", type(msgs), len(msgs) if msgs else 0)
print("rows:", type(rows), len(rows) if rows else 0)

if msgs:
    print("--- first 3 messages ---")
    for m in msgs[:3]:
        print(json.dumps(m, ensure_ascii=False)[:400])
if rows:
    print("--- first 3 rows ---")
    for r in rows[:3]:
        print(json.dumps(r, ensure_ascii=False)[:400])

out = {"messages": msgs, "rows": rows}
json.dump(out, open(r"C:\Users\Administrator\Documents\deepseek-harness\default-workspace\share_extracted.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print("saved share_extracted.json")
