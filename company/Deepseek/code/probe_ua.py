import socket, ssl

PROXY = ("127.0.0.1", 7890)

def dechunk(body):
    out = bytearray(); i = 0
    while i < len(body):
        j = body.find(b"\r\n", i)
        if j == -1: break
        try: size = int(body[i:j].split(b";")[0].strip(), 16)
        except ValueError: break
        i = j + 2
        if size == 0: break
        out += body[i:i+size]; i += size + 2
    return bytes(out)

def get(host, path, ua="Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0", timeout=40):
    s = socket.create_connection(PROXY, timeout=timeout)
    s.sendall(f"CONNECT {host}:443 HTTP/1.1\r\nHost: {host}:443\r\n\r\n".encode())
    resp = b""
    while b"\r\n\r\n" not in resp:
        c = s.recv(4096)
        if not c: raise RuntimeError("closed")
        resp += c
    if b" 200 " not in resp.split(b"\r\n",1)[0]:
        return resp.split(b"\r\n",1)[0].decode(errors="replace"), b""
    ctx = ssl.create_default_context(); ctx.check_hostname=False; ctx.verify_mode=ssl.CERT_NONE
    ss = ctx.wrap_socket(s, server_hostname=host)
    ss.sendall((f"GET {path} HTTP/1.1\r\nHost: {host}\r\nUser-Agent: {ua}\r\n"
                "Accept: text/html,application/xhtml+xml,application/xml\r\nAccept-Language: en-US,en;q=0.9\r\n"
                "Connection: close\r\n\r\n").encode())
    data = b""
    while True:
        c = ss.recv(65536)
        if not c: break
        data += c
    ss.close()
    head, _, body = data.partition(b"\r\n\r\n")
    if b"chunked" in head.lower(): body = dechunk(body)
    return head.split(b"\r\n",1)[0].decode(errors="replace"), body

for ua_name, ua in [
    ("googlebot", "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"),
    ("bingbot", "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)"),
]:
    st, b = get("draft.fcpro.com", "/fc-pro/fc-pro-open/fc-pro-open-27-matchday-1/draft-gallery/", ua)
    txt = b.decode("utf-8", "replace")
    print(ua_name, st, len(b), "| has root-app:", 'fcpro-root-app' in txt, "| imgs:", txt.count("<img"))
