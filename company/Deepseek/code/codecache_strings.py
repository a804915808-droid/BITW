import os, re

files = [
    r"C:\Users\Administrator\AppData\Local\Microsoft\Edge\User Data\Default\Code Cache\js\41ea86c7e9762a8b_0",
    r"C:\Users\Administrator\AppData\Local\Microsoft\Edge\User Data\Default\Code Cache\js\59c269aeb0db9ad9_0",
    r"C:\Users\Administrator\AppData\Local\Microsoft\Edge\User Data\Default\Code Cache\js\e034dc85c4c3614a_0",
    r"C:\Users\Administrator\AppData\Local\Microsoft\Edge\User Data\Default\Code Cache\js\9026b955f0921ba4_0",
    r"C:\Users\Administrator\AppData\Local\Microsoft\Edge\User Data\Default\Code Cache\js\c4539ff6caf4358a_0",
    r"C:\Users\Administrator\AppData\Local\Microsoft\Edge\User Data\Default\Code Cache\js\c87059b5c1b78ff3_0",
]

pat = re.compile(rb"[ -~]{6,200}")
seen = set()
for p in files:
    if not os.path.exists(p):
        print("missing", p)
        continue
    data = open(p, "rb").read()
    strs = [s.decode("latin-1") for s in pat.findall(data)]
    for s in strs:
        if re.search(r"(/api/|live-score|tournament|draft-gallery|participants|fcpro)", s, re.I):
            key = s.strip()
            if key not in seen and len(key) < 200:
                seen.add(key)

for s in sorted(seen):
    print(s)
print("total", len(seen))
