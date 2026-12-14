import socket, ssl, sys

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

def get(host, path, extra_headers=""):
    s = socket.create_connection(PROXY, timeout=45)
    s.sendall(f"CONNECT {host}:443 HTTP/1.1\r\nHost: {host}:443\r\n\r\n".encode())
    resp = b""
    while b"\r\n\r\n" not in resp:
        c = s.recv(4096)
        if not c: raise RuntimeError("closed")
        resp += c
    line = resp.split(b"\r\n", 1)[0].decode(errors="replace")
    if " 200 " not in line:
        return line, b""
    ctx = ssl.create_default_context(); ctx.check_hostname=False; ctx.verify_mode=ssl.CERT_NONE
    ss = ctx.wrap_socket(s, server_hostname=host)
    req = (f"GET {path} HTTP/1.1\r\nHost: {host}\r\n"
           "User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0\r\n"
           f"{extra_headers}Connection: close\r\n\r\n")
    ss.sendall(req.encode())
    data = b""
    while True:
        c = ss.recv(65536)
        if not c: break
        data += c
    ss.close()
    head, _, body = data.partition(b"\r\n\r\n")
    if b"chunked" in head.lower(): body = dechunk(body)
    return head.split(b"\r\n",1)[0].decode(errors="replace"), body

if __name__ == "__main__":
    mode = sys.argv[1]
    if mode == "jina":
        target = sys.argv[2]
        out = sys.argv[3]
        st, body = get("r.jina.ai", "/" + target, "Accept: text/plain\r\n")
        open(out, "wb").write(body)
        print(st, len(body), out)
    else:
        targets = [
            ("api.fcpro.com", "/api/fut/live-score/tournaments/?slugs=fc-pro-open-27-matchday-1"),
            ("draft.fcpro.com", "/api/fut/live-score/tournaments/fc-pro-open%3A27%3Amatchday-1/"),
            ("draft.fcpro.com", "/api/live-score/tournaments/fc-pro-open-27-matchday-1/"),
            ("draft.fcpro.com", "/api/fcpro/tournaments/fc-pro-open-27-matchday-1/"),
            ("draft.fcpro.com", "/api/tournaments/fc-pro-open-27-matchday-1/participants/"),
        ]
        for host, path in targets:
            try:
                st, body = get(host, path)
                print(f"{st:32s} {len(body):6d} {host}{path}")
                if body and len(body) < 500:
                    print("   ", body[:200].decode("utf-8", "replace"))
            except Exception as e:
                print("ERR", host, path, e)
