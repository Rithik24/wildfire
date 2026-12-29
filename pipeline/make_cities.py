"""City lights for the Earth view: the most populous places from GeoNames (CC BY 4.0).

    npm pack all-the-cities && tar xzf all-the-cities-*.tgz
    python -m pipeline.make_cities package/cities.pbf

Writes public/data/cities.bin: N x int16 lon, N x int16 lat (1/90 degree), N x uint8 brightness
(log10 of the population, 4.0 -> 0 .. 7.4 -> 255), largest first.
"""

import math
import struct
import sys
from pathlib import Path

KEEP = 24000


def varint(buf, pos):
    out = shift = 0
    while True:
        b = buf[pos]
        pos += 1
        out |= (b & 0x7F) << shift
        if not b & 0x80:
            return out, pos
        shift += 7


def zigzag(v):
    return (v >> 1) ^ -(v & 1)


def read(buf):
    """(lon, lat, population) of every place; coordinates are stored as deltas."""
    pos = lon = lat = 0
    out = []
    while pos < len(buf):
        size, pos = varint(buf, pos)
        end = pos + size
        pop = 0
        while pos < end:
            key, pos = varint(buf, pos)
            if key & 7 == 2:
                n, pos = varint(buf, pos)
                pos += n
                continue
            v, pos = varint(buf, pos)
            tag = key >> 3
            if tag == 9:
                pop = v
            elif tag == 10:
                lon += zigzag(v)
            elif tag == 11:
                lat += zigzag(v)
        out.append((lon / 1e5, lat / 1e5, pop))
    return out


def main(src):
    rows = sorted((r for r in read(Path(src).read_bytes()) if r[2] > 0), key=lambda r: -r[2])[:KEEP]
    n = len(rows)
    level = [max(0, min(255, round((math.log10(p) - 4.0) / 3.4 * 255))) for _, _, p in rows]
    out = Path(__file__).parent.parent / "public" / "data" / "cities.bin"
    out.write_bytes(
        struct.pack(f"<{n}h", *(round(r[0] * 90) for r in rows))
        + struct.pack(f"<{n}h", *(round(r[1] * 90) for r in rows))
        + bytes(level)
    )
    print(f"{n} places, smallest {rows[-1][2]:,} people, {out.stat().st_size / 1024:.0f} KB; largest at {rows[0][:2]}")


if __name__ == "__main__":
    main(sys.argv[1])
