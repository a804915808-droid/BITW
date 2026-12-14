import re
exec(open(r"C:\Users\Administrator\Documents\deepseek-harness\default-workspace\probe3.py").read().split("if __name__")[0])

st, b = get("www.fut.gg", "/players/262138-castello-lukeba/27-50593786/")
t = b.decode("utf-8", "replace")
print(st, len(t))
m = re.findall(r'https?://[^"\'<> ]*27-50593786[^"\'<> ]*', t)
for x in m[:8]:
    print(x)
