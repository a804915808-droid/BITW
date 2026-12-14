import json, re

paths = [
    r"C:\Users\Administrator\AppData\Local\Microsoft\Edge\User Data\Default\Service Worker\CacheStorage\379f1cbab5b08b6fc9e08681e42d8be311441c88\30c6b170-6bc0-47b3-be4c-443346becb93\aef5e5d68e75a06e_0",
    r"C:\Users\Administrator\AppData\Local\Microsoft\Edge\User Data\Default\Service Worker\CacheStorage\3cedfb74d44f2e84198d23075aef16c34a668ceb\a14523ce-0ec4-4188-a021-7276824cc652\ae1117001ef82e7d_0",
    r"C:\Users\Administrator\AppData\Local\Microsoft\Edge\User Data\Default\Service Worker\CacheStorage\3cedfb74d44f2e84198d23075aef16c34a668ceb\a14523ce-0ec4-4188-a021-7276824cc652\ae1117001ef82e7d_1",
]

for p in paths:
    data = open(p, "rb").read()
    print("=" * 80)
    print(p.split("\\")[-1], len(data))
    print("head:", data[:400])
    # find first '{' after headers
    for marker in (b"\r\n\r\n", b"\n\n"):
        i = data.find(marker)
        if i > 0:
            body = data[i + len(marker):]
            print("body head:", body[:300])
            break
