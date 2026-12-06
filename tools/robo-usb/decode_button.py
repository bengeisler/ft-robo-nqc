# decode the report of robo/diag_button.c (hex bytes on stdin)
import sys
b = bytes.fromhex(sys.stdin.read())
noisy, first, n = int.from_bytes(b[0:2], 'little'), int.from_bytes(b[2:4], 'little'), b[4]
print(f"noisy bits ignored: {noisy}")
print("no change before the timeout" if first == 0xFFFF else f"first change {first * 10} ms after arming")
print(f"{n} changed bytes:")
for k in range(n):
    e = b[5 + 4 * k: 9 + 4 * k]
    addr, val, bits = int.from_bytes(e[0:2], 'little'), e[2], e[3]
    where = "port/AD" if addr < 0x400 else "transfer area +0x%03x" % (addr - 0x400) if addr < 0x600 else "firmware RAM"
    print(f"  0x{addr:04x}  value 0x{val:02x}  changed bits {bits:08b}  ({where})")
