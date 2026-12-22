#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
# Repair the function-name subsection count in a linked wasm's name section.
#
# wasm-ld / LLVM 22 can emit a name section whose function-name subsection
# count disagrees with the number of entries (seen with the 3.18 kbuild:
# 16624 declared, 16617 entries). Tools that parse the name section
# (wasm-opt and some engines) reject the module; the function bodies are
# fine. This rewrites the ULEB count in place before lowering. It is
# idempotent and leaves the file untouched when the count already matches.
import sys
from pathlib import Path


def uleb(data, i):
    r = s = 0
    while True:
        b = data[i]
        i += 1
        r |= (b & 0x7f) << s
        if not b & 0x80:
            return r, i
        s += 7


def enc(v):
    out = bytearray()
    while True:
        b = v & 0x7f
        v >>= 7
        if v:
            out.append(b | 0x80)
        else:
            out.append(b)
            return out


def main():
    if len(sys.argv) != 2:
        sys.exit(f"usage: {sys.argv[0]} vmlinux.wasm")
    path = Path(sys.argv[1])
    d = bytearray(path.read_bytes())
    if d[:4] != b"\x00asm":
        return
    pos = 8
    while pos < len(d):
        sid = d[pos]
        pos += 1
        size, pos = uleb(d, pos)
        end = pos + size
        if sid == 0:
            nl, p = uleb(d, pos)
            nm = bytes(d[p : p + nl]).decode("utf-8", "replace")
            p += nl
            if nm == "name":
                while p < end:
                    sub = d[p]
                    p += 1
                    ss, p = uleb(d, p)
                    send = p + ss
                    if sub == 1:
                        cntoff = p
                        cnt, p2 = uleb(d, p)
                        n = 0
                        while p2 < send:
                            idx, p2 = uleb(d, p2)
                            l, p2 = uleb(d, p2)
                            p2 += l
                            n += 1
                        if n != cnt:
                            path.write_bytes(
                                d[:cntoff] + enc(n) + d[cntoff + len(enc(cnt)) :]
                            )
                        break
                    p = send
                break
        pos = end


if __name__ == "__main__":
    main()
