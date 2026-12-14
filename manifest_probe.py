import json

m = json.load(open(r"C:\Users\Administrator\Documents\deepseek-harness\default-workspace\manifest.json", encoding="utf-8"))
print("total entries:", len(m))
entries = [(k, v) for k, v in m.items() if v.get("isEntry")]
print("entry count:", len(entries))
for k, v in entries:
    print("ENTRY", k, "->", v.get("file"), "name:", v.get("name"))
print("--- names with draft/gallery/fcpro ---")
for k, v in m.items():
    n = (v.get("name") or "") + k
    if any(s in n.lower() for s in ["draft", "gallery", "fcpro", "live"]):
        print(k, "->", v.get("file"), "name:", v.get("name"), "entry:", v.get("isEntry"))
