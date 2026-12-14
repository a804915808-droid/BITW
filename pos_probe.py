import re
exec(open(r"C:\Users\Administrator\Documents\deepseek-harness\default-workspace\probe3.py").read().split("if __name__")[0])

st, b = get("www.fut.gg", "/players/262138-castello-lukeba/27-50593786/")
t = b.decode("utf-8", "replace")
for m in re.finditer(r"position", t, re.I):
    i = m.start()
    ctx = t[max(0, i-120):i+160].replace("\n", " ")
    print("...", ctx[:280])
    print()
