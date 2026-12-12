# decode the report of robo/diag_ramuse.c (hex bytes on stdin)
import sys
b = bytes.fromhex(sys.stdin.read())
def blocks(bits):
    out, n = [], 0
    for byte in bits:
        for i in range(8):
            if byte >> i & 1: out.append(n)
            n += 1
    return out
def ranges(bl):
    r, start, prev = [], None, None
    for n in bl + [None]:
        if start is None: start = prev = n; continue
        if n is not None and n == prev + 1: prev = n; continue
        r.append(f"0x{0x4000 + start * 256:04x}-0x{0x4000 + prev * 256 + 255:04x}")
        start = prev = n
    return ", ".join(r) or "none"
print("non-zero at start:", ranges(blocks(b[:24])))
print("changed during run:", ranges(blocks(b[24:48])))
