import sys, socket, ssl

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

def get(host, path, timeout=25):
    s = socket.create_connection(PROXY, timeout=timeout)
    s.sendall(f"CONNECT {host}:443 HTTP/1.1\r\nHost: {host}:443\r\n\r\n".encode())
    resp = b""
    while b"\r\n\r\n" not in resp:
        c = s.recv(4096)
        if not c: raise RuntimeError("proxy closed")
        resp += c
    if b" 200 " not in resp.split(b"\r\n",1)[0]:
        return resp.split(b"\r\n",1)[0].decode(errors="replace"), b""
    ctx = ssl.create_default_context(); ctx.check_hostname=False; ctx.verify_mode=ssl.CERT_NONE
    ss = ctx.wrap_socket(s, server_hostname=host)
    ss.sendall((f"GET {path} HTTP/1.1\r\nHost: {host}\r\nUser-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0\r\nAccept: application/json,text/html,*/*\r\nConnection: close\r\n\r\n").encode())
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
    for p in sys.argv[1:]:
        try:
            st, body = get("draft.fcpro.com", p)
            print(f"{st:40s} {len(body):7d}  {p}")
            if body and len(body) < 800:
                print("   ", body[:300].decode("utf-8", "replace").replace("\n", " ")[:300])
        except Exception as e:
            print("ERR", p, e)
