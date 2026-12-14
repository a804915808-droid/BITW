import sys, socket, ssl, urllib.request

PROXY = ("127.0.0.1", 7890)

def fetch_https(host, path, timeout=25):
    s = socket.create_connection(PROXY, timeout=timeout)
    req = f"CONNECT {host}:443 HTTP/1.1\r\nHost: {host}:443\r\n\r\n"
    s.sendall(req.encode())
    resp = b""
    while b"\r\n\r\n" not in resp:
        chunk = s.recv(4096)
        if not chunk:
            raise RuntimeError("proxy closed during CONNECT: " + resp.decode(errors="replace"))
        resp += chunk
    line = resp.split(b"\r\n", 1)[0].decode()
    if "200" not in line:
        raise RuntimeError("CONNECT failed: " + line)
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    ss = ctx.wrap_socket(s, server_hostname=host)
    get = (
        f"GET {path} HTTP/1.1\r\nHost: {host}\r\n"
        "User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36\r\n"
        "Accept: text/html,application/xhtml+xml\r\n"
        "Accept-Language: zh-CN,zh;q=0.9,en;q=0.8\r\nConnection: close\r\n\r\n"
    )
    ss.sendall(get.encode())
    data = b""
    while True:
        chunk = ss.recv(65536)
        if not chunk:
            break
        data += chunk
    ss.close()
    return data

if __name__ == "__main__":
    host = sys.argv[1]
    path = sys.argv[2] if len(sys.argv) > 2 else "/"
    out = sys.argv[3] if len(sys.argv) > 3 else None
    try:
        data = fetch_https(host, path)
        print("OK bytes:", len(data))
        head = data.split(b"\r\n\r\n", 1)
        print("status:", head[0].split(b"\r\n", 1)[0].decode(errors="replace"))
        if out:
            open(out, "wb").write(data)
            print("saved:", out)
        else:
            print(data[:2000].decode(errors="replace"))
    except Exception as e:
        print("ERR:", type(e).__name__, e)
