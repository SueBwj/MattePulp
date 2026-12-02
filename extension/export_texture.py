#!/usr/bin/env python3
import base64
import pathlib
import struct
import sys
import zlib


def chunk(kind, data):
    return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data) & 0xffffffff)


def main():
    if len(sys.argv) != 3:
        raise SystemExit('usage: python3 export_texture.py ClassicMatte-15.bgra texture.js')
    source = pathlib.Path(sys.argv[1]).read_bytes()
    if len(source) != 512 * 512 * 4:
        raise SystemExit('expected a 512 × 512 BGRA tile')
    raw = bytearray()
    for y in range(512):
        raw.append(0)
        for x in range(512):
            b, g, r, a = source[(y * 512 + x) * 4:(y * 512 + x + 1) * 4]
            channels = (r, g, b)
            raw.extend((*(min(255, round(c * 255 / a)) if a else 0 for c in channels), a))
    header = struct.pack('>IIBBBBB', 512, 512, 8, 6, 0, 0, 0)
    png = (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', header)
           + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b''))
    encoded = base64.b64encode(png).decode('ascii')
    pathlib.Path(sys.argv[2]).write_text(f'export const textureData = "data:image/png;base64,{encoded}";\n', encoding='utf-8')


if __name__ == '__main__':
    main()
