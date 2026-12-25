# decode the report of robo/diag_watch.c (hex bytes on stdin or in a file)
import sys

lines = [l for l in (open(sys.argv[1]) if len(sys.argv) > 1 else sys.stdin).read().splitlines() if l.strip()]
b = bytes.fromhex(lines[-1])
n = b[0]
print(f"{n} changes{' (log full, more were lost)' if b[1 + 6 * n] else ''}:")
for k in range(n):
    e = b[1 + 6 * k: 7 + 6 * k]
    t, a = int.from_bytes(e[0:2], 'little'), int.from_bytes(e[2:4], 'little')
    print(f"  {t / 100:6.2f} s  0x{a:04x}  {e[4]:02x} -> {e[5]:02x}  (changed bits {e[4] ^ e[5]:08b})")
