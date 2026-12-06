# decode reports of robo/diag_window.c (files with hex bytes, one report each)
#   python3 decode_window.py ctl1.hex ctl2.hex press.hex
# The last file is the press run; bits that changed in it but in none of
# the others are marked "<-- only with press".
import sys


def parse(path):
    lines = [l for l in open(path).read().splitlines() if l.strip()]
    b = bytes.fromhex(lines[-1])
    masked, changed, n = int.from_bytes(b[0:2], 'little'), int.from_bytes(b[2:4], 'little'), b[4]
    ent = {}
    for k in range(n):
        e = b[5 + 5 * k: 10 + 5 * k]
        ent[int.from_bytes(e[0:2], 'little')] = (e[2], e[3], e[4])
    return masked, changed, ent


def where(a):
    return "port" if a < 0x400 else "TA+0x%03x" % (a - 0x400) if a < 0x600 else "firmware RAM"


runs = [(p, *parse(p)) for p in sys.argv[1:]]
for p, masked, changed, ent in runs:
    print(f"{p}: {masked} bits masked, {changed} bytes changed in the window")
*ctl, (pp, _, _, press) = runs
others = {}
for _, _, _, ent in ctl:
    for a, (_, bits, _) in ent.items():
        others[a] = others.get(a, 0) | bits
print(f"\n{pp}:")
for a, (val, bits, t) in sorted(press.items()):
    new = bits & ~others.get(a, 0)
    mark = f"  <-- only with press: {new:08b}" if new else ""
    print(f"  0x{a:04x} {where(a):13} value 0x{val:02x} bits {bits:08b} at {t / 10:4.1f} s{mark}")
