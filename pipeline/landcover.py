"""Land cover under an incident from ESA WorldCover 2021 (10 m, v200), on the incident grid.

Writes landcover.png (8-bit WorldCover class codes, 0 = no data) next to incident.json and
adds meta["landcover"] with the hectares of each class in the grid and inside the burn scar.
The browser uses it twice: the spread model treats water, bare ground, ice and towns as
(mostly) non-burnable and spreads faster through grass than through forest, and the overview
breaks the burned area down by what was growing there.

    python -m pipeline.landcover park-2024 [more ids...]   # or --all
"""

import argparse
import json
import math
import os
import sys

import numpy as np
from PIL import Image

URL = "/vsicurl/https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_{tile}_Map.tif"

# official WorldCover legend colours
CLASSES = {
    10: ("Tree cover", "#006400"),
    20: ("Shrubland", "#ffbb22"),
    30: ("Grassland", "#ffff4c"),
    40: ("Cropland", "#f096ff"),
    50: ("Built-up", "#fa0000"),
    60: ("Bare / sparse vegetation", "#b4b4b4"),
    70: ("Snow and ice", "#f0f0f0"),
    80: ("Permanent water", "#0064c8"),
    90: ("Herbaceous wetland", "#0096a0"),
    95: ("Mangroves", "#00cf75"),
    100: ("Moss and lichen", "#fae6a0"),
}

NEVER = 65535


def tile_name(lon, lat):
    """WorldCover tiles are 3x3 degrees, named after their south-west corner (N39W123)."""
    la = int(math.floor(lat / 3) * 3)
    lo = int(math.floor(lon / 3) * 3)
    return f"{'N' if la >= 0 else 'S'}{abs(la):02d}{'E' if lo >= 0 else 'W'}{abs(lo):03d}"


def tiles_for(bbox):
    w, s, e, n = bbox
    out = []
    for la in range(int(math.floor(s / 3) * 3), int(math.floor(n / 3) * 3) + 1, 3):
        for lo in range(int(math.floor(w / 3) * 3), int(math.floor(e / 3) * 3) + 1, 3):
            out.append(tile_name(lo + 0.5, la + 0.5))
    return out


def overview_level(ground_res_m):
    """Coarsest WorldCover overview that still has >= 2 samples per grid cell (None = full res)."""
    level, f = None, 2
    k = 0
    while 10 * f <= ground_res_m / 2 and k < 6:
        level, f, k = k, f * 2, k + 1
    return level


def burned_mask(out_dir, shape):
    rgba = np.asarray(Image.open(os.path.join(out_dir, "arrival.png")).convert("RGBA"))
    steps = (rgba[..., 0].astype(np.uint32) << 8) | rgba[..., 1]
    m = steps != NEVER
    if m.shape != shape:
        raise ValueError(f"arrival.png is {m.shape}, grid is {shape}")
    return m


def run(incident_id, out="public/data"):
    import rasterio
    from rasterio.enums import Resampling
    from rasterio.transform import from_origin
    from rasterio.warp import reproject, transform_bounds

    out_dir = os.path.join(out, incident_id)
    meta_path = os.path.join(out_dir, "incident.json")
    m = json.load(open(meta_path))
    g = m["grid"]
    W, H = g["width"], g["height"]
    dst_transform = from_origin(g["x0"], g["y1"], g["res_mercator"], g["res_mercator"])
    bbox = transform_bounds("EPSG:3857", "EPSG:4326", g["x0"], g["y1"] - H * g["res_mercator"], g["x0"] + W * g["res_mercator"], g["y1"])
    lc = np.zeros((H, W), np.uint8)
    level = overview_level(g["res_m"])
    env = dict(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tif", GDAL_HTTP_TIMEOUT="60", GDAL_HTTP_MAX_RETRY="3", GDAL_HTTP_RETRY_DELAY="2")
    used = []
    with rasterio.Env(**env):
        for tile in tiles_for(bbox):
            url = URL.format(tile=tile)
            try:
                ds = rasterio.open(url, overview_level=level) if level is not None else rasterio.open(url)
            except rasterio.errors.RasterioIOError:
                continue  # open ocean: WorldCover has no tile
            with ds:
                part = np.zeros((H, W), np.uint8)
                reproject(
                    source=rasterio.band(ds, 1), destination=part, src_nodata=0, dst_nodata=0,
                    dst_transform=dst_transform, dst_crs="EPSG:3857", resampling=Resampling.mode,
                )
            fill = (lc == 0) & (part != 0)
            lc[fill] = part[fill]
            used.append(tile)
    if not used:
        raise RuntimeError("no WorldCover tile covers this incident")
    # cells with no land-cover tile at all are ocean
    lc[lc == 0] = 80
    Image.fromarray(lc, "L").save(os.path.join(out_dir, "landcover.png"), optimize=True)

    burned = burned_mask(out_dir, lc.shape)
    cell_ha = g["res_m"] ** 2 / 1e4
    classes = []
    for code, (label, color) in CLASSES.items():
        tot = int((lc == code).sum())
        if not tot:
            continue
        b = int((burned & (lc == code)).sum())
        classes.append({"code": code, "label": label, "color": color, "ha": round(tot * cell_ha, 1), "burned_ha": round(b * cell_ha, 1)})
    m["landcover"] = {
        "source": "ESA WorldCover 2021 v200 (10 m), resampled by majority",
        "year": 2021,
        "tiles": used,
        "classes": classes,
    }
    with open(meta_path, "w") as f:
        json.dump(m, f, separators=(",", ":"))
    burned_tot = sum(c["burned_ha"] for c in classes) or 1
    top = sorted(classes, key=lambda c: -c["burned_ha"])[:3]
    print(f"{incident_id}: land cover from {', '.join(used)}; burned " + ", ".join(f"{c['label']} {100 * c['burned_ha'] / burned_tot:.0f}%" for c in top), file=sys.stderr)
    return m["landcover"]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("ids", nargs="*")
    ap.add_argument("--all", action="store_true", help="every incident under --out")
    ap.add_argument("--out", default="public/data")
    a = ap.parse_args()
    ids = a.ids
    if a.all:
        ids = sorted(d for d in os.listdir(a.out) if os.path.exists(os.path.join(a.out, d, "incident.json")))
    bad = 0
    for i in ids:
        try:
            run(i, a.out)
        except Exception as exc:
            bad += 1
            print(f"{i}: land cover failed: {exc}", file=sys.stderr)
    sys.exit(1 if bad and bad == len(ids) else 0)


if __name__ == "__main__":
    main()
