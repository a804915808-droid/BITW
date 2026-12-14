import sys, socket, ssl

PROXY = ("127.0.0.1", 7890)

def dechunk(body: bytes) -> bytes:
    out = bytearray()
    i = 0
    n = len(body)
    while i < n:
        j = body.find(b"\r\n", i)
        if j == -1:
            break
        size_line = body[i:j].split(b";")[0].strip()
        try:
            size = int(size_line, 16)
        except ValueError:
            break
        i = j + 2
        if size == 0:
            break
        out += body[i:i + size]
        i += size + 2
    return bytes(out)

def fetch(host, path, timeout=40):
    s = socket.create_connection(PROXY, timeout=timeout)
    s.sendall(f"CONNECT {host}:443 HTTP/1.1\r\nHost: {host}:443\r\n\r\n".encode())
    resp = b""
    while b"\r\n\r\n" not in resp:
        c = s.recv(4096)
        if not c:
            raise RuntimeError("proxy closed")
        resp += c
    if b" 200 " not in resp.split(b"\r\n", 1)[0]:
        raise RuntimeError(resp.split(b"\r\n", 1)[0].decode(errors="replace"))
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    ss = ctx.wrap_socket(s, server_hostname=host)
    ss.sendall((
        f"GET {path} HTTP/1.1\r\nHost: {host}\r\n"
        "User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36\r\n"
        "Accept: text/html,application/xhtml+xml\r\n"
        "Accept-Language: zh-CN,zh;q=0.9,en;q=0.8\r\nConnection: close\r\n\r\n"
    ).encode())
    data = b""
    while True:
        c = ss.recv(65536)
        if not c:
            break
        data += c
    ss.close()
    head, _, body = data.partition(b"\r\n\r\n")
    if b"transfer-encoding: chunked" in head.lower():
        body = dechunk(body)
    return head, body

if __name__ == "__main__":
    host, path, out = sys.argv[1], sys.argv[2], sys.argv[3]
    head, body = fetch(host, path)
    open(out, "wb").write(body)
    print("status:", head.split(b"\r\n", 1)[0].decode(errors="replace"))
    print("body bytes:", len(body))
    print("saved:", out)
