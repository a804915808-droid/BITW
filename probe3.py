import socket, ssl, urllib.parse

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

def get_once(host, path):
    s = socket.create_connection(PROXY, timeout=45)
    s.sendall(f"CONNECT {host}:443 HTTP/1.1\r\nHost: {host}:443\r\n\r\n".encode())
    resp = b""
    while b"\r\n\r\n" not in resp:
        c = s.recv(4096)
        if not c: raise RuntimeError("closed")
        resp += c
    if b" 200 " not in resp.split(b"\r\n", 1)[0]:
        return resp.split(b"\r\n", 1)[0].decode(errors="replace"), resp, b""
    ctx = ssl.create_default_context(); ctx.check_hostname=False; ctx.verify_mode=ssl.CERT_NONE
    ss = ctx.wrap_socket(s, server_hostname=host)
    ss.sendall((f"GET {path} HTTP/1.1\r\nHost: {host}\r\nUser-Agent: Mozilla/5.0 Chrome/131.0\r\n"
                "Accept: application/json,text/html,*/*\r\nConnection: close\r\n\r\n").encode())
    data = b""
    while True:
        c = ss.recv(65536)
        if not c: break
        data += c
    ss.close()
    head, _, body = data.partition(b"\r\n\r\n")
    if b"chunked" in head.lower(): body = dechunk(body)
    return head.split(b"\r\n",1)[0].decode(errors="replace"), head, body

def get(host, path, max_hops=5):
    for _ in range(max_hops):
        st, head, body = get_once(host, path)
        if " 301 " in st or " 302 " in st or " 307 " in st or " 308 " in st:
            loc = None
            for line in head.split(b"\r\n"):
                if line.lower().startswith(b"location:"):
                    loc = line.split(b":", 1)[1].strip().decode()
            if not loc:
                return st, body
            u = urllib.parse.urljoin(f"https://{host}{path}", loc)
            p = urllib.parse.urlparse(u)
            host, path = p.netloc, p.path + (("?" + p.query) if p.query else "")
            print("  -> redirect", host, path)
            continue
        return st, body
    return "too many redirects", b""

if __name__ == "__main__":
    for host, path in [
        ("www.fut.gg", "/api/fut/live-score/tournaments/?slugs=fc-pro-open-27-matchday-1"),
        ("www.fut.gg", "/api/fut/live-score/tournaments/fc-pro-open-27-matchday-1/"),
    ]:
        try:
            st, b = get(host, path)
            print(st, len(b), host + path)
            print(b[:400].decode("utf-8", "replace"))
        except Exception as e:
            print("ERR", host, path, e)
