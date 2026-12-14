import os, sys

roots = [
    os.path.expandvars(r"%LOCALAPPDATA%\Microsoft\Edge\User Data\Default\Cache"),
    os.path.expandvars(r"%LOCALAPPDATA%\Microsoft\Edge\User Data\Default\Service Worker"),
    os.path.expandvars(r"%LOCALAPPDATA%\Microsoft\Edge\User Data\Default\Code Cache"),
]

needles = [b"fc-pro-open-27-matchday", b"fcpro-open-27", b"live-score", b"\"participants\"", b"matchday-1"]
hits = []
scanned = 0
total_bytes = 0

for root in roots:
    if not os.path.isdir(root):
        print("missing:", root)
        continue
    for dirpath, _, files in os.walk(root):
        for fn in files:
            p = os.path.join(dirpath, fn)
            try:
                sz = os.path.getsize(p)
            except OSError:
                continue
            scanned += 1
            total_bytes += sz
            if sz > 80 * 1024 * 1024:
                continue
            try:
                with open(p, "rb") as f:
                    data = f.read()
            except OSError:
                continue
            low = data.lower()
            found = [n for n in needles if n in low]
            if found:
                hits.append((p, sz, found))

print(f"scanned {scanned} files, {total_bytes/1e6:.1f} MB")
print(f"hits: {len(hits)}")
for p, sz, found in hits[:40]:
    print(f"{sz:>10d}  {p}  {found}")
