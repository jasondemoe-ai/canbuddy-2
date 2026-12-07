#!/usr/bin/env python3
"""Draw the app icon (a can on a blue square) as PNGs without any image libraries."""
import zlib, struct, os
OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'icons')

def png(path, n):
    rows = []
    for j in range(n):
        y = (j + .5) / n
        row = bytearray([0])
        for i in range(n):
            x = (i + .5) / n
            c = (31, 79, 179)                                    # blue background
            # can body
            if .32 < x < .68 and .2 < y < .82:
                c = (236, 240, 245)
                if .40 < y < .62: c = (24, 165, 88)              # green label band
                if abs(x - .5) > .16 and .2 < y < .26: c = (200, 206, 214)
            # rounded top & bottom of can
            if (.2 <= y <= .26 or .78 <= y <= .84) and .32 < x < .68:
                c = (200, 206, 214)
            # circle in label (recycle dot)
            if (x - .5) ** 2 + (y - .51) ** 2 < .06 ** 2: c = (255, 255, 255)
            row += bytes(c)
        rows.append(bytes(row))
    raw = zlib.compress(b''.join(rows), 9)
    def chunk(t, d): return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    data = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', n, n, 8, 2, 0, 0, 0)) + chunk(b'IDAT', raw) + chunk(b'IEND', b'')
    open(path, 'wb').write(data)

os.makedirs(OUT, exist_ok=True)
for n in (180, 192, 512): png(os.path.join(OUT, f'icon-{n}.png'), n)
print('icons written to', OUT)
