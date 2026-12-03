#!/usr/bin/python3
"""Enter bwrap with exact UID/GID mapping (without newuidmap), optional directory prep, and optional seccomp-bpf."""
import ctypes
import errno
import os
import platform
import re
import signal
import struct
import sys

CLONE_NEWUSER = 0x10000000

# BPF constants for seccomp-bpf (classic struct sock_filter: code:H, jt:B, jf:B, k:I)
BPF_LD = 0x00
BPF_W = 0x00
BPF_ABS = 0x20
BPF_JMP = 0x05
BPF_JEQ = 0x10
BPF_K = 0x00
BPF_RET = 0x06

SECCOMP_RET_ALLOW = 0x7FFF0000
SECCOMP_RET_ERRNO = 0x00050000

AUDIT_ARCH_X86_64 = 0xC000003E
AUDIT_ARCH_AARCH64 = 0xC00000B7

# High-risk kernel/escape syscalls blocked in strict isolated Bot pool mode while
# remaining 100% compatible with Chrome, Xvfb, Node.js, Python, and Code CLIs.
BLOCKED_SYSCALLS_X86_64 = (
    101,  # ptrace
    165,  # mount
    166,  # umount2
    167,  # swapon
    168,  # swapoff
    169,  # reboot
    175,  # init_module
    176,  # delete_module
    155,  # pivot_root
    246,  # kexec_load
    248,  # add_key
    249,  # request_key
    250,  # keyctl
    298,  # perf_event_open
    310,  # process_vm_readv
    311,  # process_vm_writev
    313,  # finit_module
    320,  # kexec_file_load
    321,  # bpf
    323,  # userfaultfd
    425,  # io_uring_setup
    426,  # io_uring_enter
    427,  # io_uring_register
)

BLOCKED_SYSCALLS_AARCH64 = (
    117,  # ptrace
    40,   # mount
    39,   # umount2
    224,  # swapon
    225,  # swapoff
    142,  # reboot
    105,  # init_module
    106,  # delete_module
    41,   # pivot_root
    104,  # kexec_load
    217,  # add_key
    218,  # request_key
    219,  # keyctl
    241,  # perf_event_open
    270,  # process_vm_readv
    271,  # process_vm_writev
    273,  # finit_module
    294,  # kexec_file_load
    280,  # bpf
    282,  # userfaultfd
    425,  # io_uring_setup
    426,  # io_uring_enter
    427,  # io_uring_register
)


def bpf_stmt(code, k):
    return struct.pack("<HBBI", code, 0, 0, k)


def bpf_jump(code, k, jt, jf):
    return struct.pack("<HBBI", code, jt, jf, k)


def build_strict_seccomp_bpf():
    arch = platform.machine().lower()
    if arch in ("x86_64", "amd64"):
        expected_arch = AUDIT_ARCH_X86_64
        blocked = BLOCKED_SYSCALLS_X86_64
    elif arch in ("aarch64", "arm64"):
        expected_arch = AUDIT_ARCH_AARCH64
        blocked = BLOCKED_SYSCALLS_AARCH64
    else:
        return None

    insns = []
    # Load seccomp_data.arch (offset 4)
    insns.append(bpf_stmt(BPF_LD | BPF_W | BPF_ABS, 4))
    # If arch != expected_arch -> jump to ALLOW (let bwrap/kernel handle compat)
    insns.append(bpf_jump(BPF_JMP | BPF_JEQ | BPF_K, expected_arch, 0, len(blocked) + 1))
    # Load seccomp_data.nr (offset 0)
    insns.append(bpf_stmt(BPF_LD | BPF_W | BPF_ABS, 0))
    # Jump table to DENY (offset after ALLOW)
    for idx, nr in enumerate(blocked):
        jump_to_deny = len(blocked) - idx
        insns.append(bpf_jump(BPF_JMP | BPF_JEQ | BPF_K, nr, jump_to_deny, 0))
    # Default: ALLOW
    insns.append(bpf_stmt(BPF_RET | BPF_K, SECCOMP_RET_ALLOW))
    # Blocked: EPERM
    insns.append(bpf_stmt(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | (errno.EPERM & 0xFFFF)))
    return b"".join(insns)


def ensure_isolated_dir(path, uid, gid):
    if ".." in path.split("/"):
        raise ValueError("invalid ensure-dir path")
    ok = (
        re.fullmatch(r"/var/lib/dimension/isolated-homes/bot-[0-9a-f]{32}", path)
        or re.fullmatch(r"/var/lib/dimension-cli-homes/isolated/bot-[0-9a-f]{32}/[a-z0-9_-]{1,40}", path)
    )
    if not ok:
        raise ValueError("ensure-dir outside allowed isolated roots")
    parent = os.path.dirname(path)
    os.makedirs(parent, mode=0o755, exist_ok=True)
    if os.path.islink(parent):
        raise RuntimeError("isolated parent must not be a symlink")
    os.makedirs(path, mode=0o700, exist_ok=True)
    if os.path.islink(path):
        raise RuntimeError("isolated directory must not be a symlink")
    if os.geteuid() == 0:
        os.chown(path, uid, gid)
        os.chmod(path, 0o700)


def write(path, value):
    with open(path, "w", encoding="ascii") as stream:
        stream.write(value)


def main():
    args = sys.argv[1:]
    map_uid = 1000
    map_gid = 1002
    seccomp_profile = "none"
    ensure_dirs = []

    while args:
        if args[0] == "--map-uid" and len(args) >= 2:
            map_uid = int(args[1])
            args = args[2:]
        elif args[0] == "--map-gid" and len(args) >= 2:
            map_gid = int(args[1])
            args = args[2:]
        elif args[0] == "--seccomp-profile" and len(args) >= 2:
            seccomp_profile = args[1]
            args = args[2:]
        elif args[0] == "--ensure-dir" and len(args) >= 2:
            ensure_dirs.append(args[1])
            args = args[2:]
        else:
            break

    if not args or map_uid < 1000 or map_uid > 60000 or map_gid < 1000 or map_gid > 60000:
        raise SystemExit(64)

    for d in ensure_dirs:
        ensure_isolated_dir(d, map_uid, map_gid)

    seccomp_fd = -1
    if seccomp_profile == "strict":
        bpf = build_strict_seccomp_bpf()
        if bpf:
            seccomp_fd = os.memfd_create("dim-seccomp", 0)
            os.write(seccomp_fd, bpf)
            os.lseek(seccomp_fd, 0, os.SEEK_SET)
            os.set_inheritable(seccomp_fd, True)

    ready_read, ready_write = os.pipe()
    proceed_read, proceed_write = os.pipe()
    pid = os.fork()
    if pid:
        os.close(ready_write)
        os.close(proceed_read)
        descriptor = -1
        reaped = False
        try:
            if os.read(ready_read, 1) != b"r":
                raise RuntimeError("user namespace setup failed")
            is_root = (os.geteuid() == 0)
            write(f"/proc/{pid}/setgroups", "allow" if is_root else "deny")
            write(f"/proc/{pid}/uid_map", f"{map_uid} {map_uid} 1\n")
            write(f"/proc/{pid}/gid_map", f"{map_gid} {map_gid} 1\n")
            descriptor = os.open(f"/proc/{pid}/ns/user", os.O_RDONLY)
            os.set_inheritable(descriptor, True)
            os.write(proceed_write, b"p")
            os.close(proceed_write)
            proceed_write = -1
            os.close(ready_read)
            ready_read = -1
            _, status = os.waitpid(pid, 0)
            reaped = True
            if not os.WIFEXITED(status) or os.WEXITSTATUS(status) != 0:
                raise RuntimeError("user namespace holder failed")
            if is_root:
                os.setgroups([map_gid])
                os.setresgid(map_gid, map_gid, map_gid)
                os.setresuid(map_uid, map_uid, map_uid)
            arguments = ["/usr/bin/bwrap", "--userns", str(descriptor)]
            if seccomp_fd >= 0:
                arguments += ["--seccomp", str(seccomp_fd)]
            arguments += args
            os.execv(arguments[0], arguments)
        except BaseException:
            for fd in (descriptor, seccomp_fd, proceed_write, ready_read):
                if fd >= 0:
                    try:
                        os.close(fd)
                    except OSError:
                        pass
            if not reaped:
                try:
                    os.kill(pid, signal.SIGKILL)
                except OSError:
                    pass
                try:
                    os.waitpid(pid, 0)
                except OSError:
                    pass
            raise

    os.close(ready_read)
    os.close(proceed_write)
    if seccomp_fd >= 0:
        os.close(seccomp_fd)
    if os.geteuid() == 0:
        os.setgroups([map_gid])
        os.setresgid(map_gid, map_gid, map_gid)
        os.setresuid(map_uid, map_uid, map_uid)
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.unshare(CLONE_NEWUSER) != 0:
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error))
    os.write(ready_write, b"r")
    os.close(ready_write)
    if os.read(proceed_read, 1) != b"p":
        raise SystemExit(125)
    os.close(proceed_read)
    raise SystemExit(0)


if __name__ == "__main__":
    main()
