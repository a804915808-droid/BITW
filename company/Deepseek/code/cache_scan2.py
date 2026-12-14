import os

roots = [
    os.path.expandvars(r"%LOCALAPPDATA%\Microsoft\Edge\User Data\Default"),
    os.path.expandvars(r"%LOCALAPPDATA%\Microsoft\Edge\User Data\Profile 1"),
]
needles = [b"draft.fcpro.com", b"fcpro.com", b"fc-pro-open"]
hits = []
for root in roots:
    if not os.path.isdir(root):
        continue
    for dirpath, _, files in os.walk(root):
        for fn in files:
            p = os.path.join(dirpath, fn)
            try:
                sz = os.path.getsize(p)
            except OSError:
                continue
            if sz > 120 * 1024 * 1024 or sz < 64:
                continue
            try:
                data = open(p, "rb").read()
            except OSError:
                continue
            found = [n for n in needles if n in data]
            if found:
                hits.append((p, sz, found))
print("hits:", len(hits))
for p, sz, f in hits[:60]:
    print(f"{sz:>10d}  {p}  {f}")
