#!/usr/bin/python3
"""In-sandbox loopback proxy forwarder for Isolated Bot Pool (--unshare-net).

Binds 127.0.0.1:<port> inside the Bot's private network namespace and relays every
TCP stream strictly to the single host-managed AF_UNIX socket bind-mounted at
--socket (e.g. /run/dim-proxy.sock). Never writes to stdout so NDJSON/CLI streams
remain 100% intact.
"""
import os
import signal
import socket
import subprocess
import sys
import threading


def relay_half(src, dst):
    try:
        while True:
            data = src.recv(32768)
            if not data:
                break
            dst.sendall(data)
    except OSError:
        pass
    finally:
        try:
            dst.shutdown(socket.SHUT_WR)
        except OSError:
            pass


def handle_client(client_sock, unix_path):
    upstream = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        upstream.connect(unix_path)
    except OSError:
        try:
            client_sock.close()
        except OSError:
            pass
        try:
            upstream.close()
        except OSError:
            pass
        return

    t1 = threading.Thread(target=relay_half, args=(client_sock, upstream), daemon=True)
    t2 = threading.Thread(target=relay_half, args=(upstream, client_sock), daemon=True)
    t1.start()
    t2.start()
    t1.join()
    t2.join()
    try:
        client_sock.close()
    except OSError:
        pass
    try:
        upstream.close()
    except OSError:
        pass


def accept_loop(server_sock, unix_path, stop_event):
    while not stop_event.is_set():
        try:
            client, _ = server_sock.accept()
        except OSError:
            break
        try:
            client.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        except OSError:
            pass
        threading.Thread(target=handle_client, args=(client, unix_path), daemon=True).start()


def main():
    args = sys.argv[1:]
    unix_path = "/run/dim-proxy.sock"
    listen_port = 0
    scheme = "http"

    idx = 0
    while idx < len(args):
        tok = args[idx]
        if tok == "--":
            idx += 1
            break
        if tok == "--socket" and idx + 1 < len(args):
            unix_path = args[idx + 1]
            idx += 2
        elif tok == "--port" and idx + 1 < len(args):
            listen_port = int(args[idx + 1])
            idx += 2
        elif tok == "--scheme" and idx + 1 < len(args):
            scheme = args[idx + 1].strip().lower()
            idx += 2
        else:
            break

    cmd = args[idx:]
    if not cmd:
        sys.exit(64)

    if not os.path.exists(unix_path):
        sys.stderr.write("dimension-proxy-shim: isolated proxy socket missing (fail-closed)\n")
        sys.stderr.flush()
        sys.exit(126)

    server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    server.bind(("127.0.0.1", listen_port))
    server.listen(128)
    actual_port = server.getsockname()[1]

    stop_event = threading.Event()
    accepter = threading.Thread(target=accept_loop, args=(server, unix_path, stop_event), daemon=True)
    accepter.start()

    env = os.environ.copy()
    if scheme in ("socks5", "socks5h"):
        proxy_url = f"socks5h://127.0.0.1:{actual_port}"
    else:
        proxy_url = f"http://127.0.0.1:{actual_port}"

    for key in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"):
        env[key] = proxy_url
    env["NO_PROXY"] = "localhost,127.0.0.1,::1"
    env["no_proxy"] = "localhost,127.0.0.1,::1"
    env["DIMENSION_ISOLATED_PROXY_PORT"] = str(actual_port)

    proc = subprocess.Popen(cmd, env=env)

    def forward_signal(signum, _frame):
        try:
            proc.send_signal(signum)
        except OSError:
            pass

    for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        try:
            signal.signal(sig, forward_signal)
        except (ValueError, OSError):
            pass

    rc = proc.wait()
    stop_event.set()
    try:
        server.close()
    except OSError:
        pass
    sys.exit(rc)


if __name__ == "__main__":
    main()
