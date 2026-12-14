import re

t = open(r"C:\Users\Administrator\Documents\deepseek-harness\default-workspace\app.js", encoding="utf-8", errors="replace").read()

# find definition of _i
for m in re.finditer(r'\b_i\s*=\s*["\']([^"\']{1,60})["\']', t):
    print("_i =", m.group(1), "at", m.start())

for m in re.finditer(r'namespace', t):
    i = m.start()
    print("...", t[max(0, i-120):i+160].replace("\n", " ")[:280])
    print()
