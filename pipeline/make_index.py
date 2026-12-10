"""Write public/data/index.json, the incident catalogue the app opens with.

Live incidents (built by pipeline/live.py) come first, most significant first;
the curated archive follows, newest first.
"""

import datetime as dt
import json
import os

CURVE_STEP_H = 6
CURVE_MAX_D = 30


def growth_summary(m):
    """Compact growth curve and headline numbers for comparing fires side by side.

    curve: burned area (ha) every 6 h from the first detection, up to 30 days.
    t50_h / t90_h: hours from the first detection to 50% / 90% of the final area.
    """
    h = m.get("hourly") or {}
    t, a = h.get("t") or [], h.get("area_ha") or []
    if not t or not a:
        return {}
    first = dt.datetime.fromisoformat(m["stats"]["first_detection"].replace("Z", "+00:00")).timestamp()
    final = float(m["stats"].get("area_ha") or max(a)) or 1.0
    curve, k = [], 0
    for s in range(0, CURVE_MAX_D * 86400 + 1, CURVE_STEP_H * 3600):
        tt = first + s
        if tt > t[-1] + 3600:
            break
        while k + 1 < len(t) and t[k + 1] <= tt:
            k += 1
        curve.append(round(a[k]) if t[k] <= tt else 0)

    def reach(frac):
        for ti, ai in zip(t, a):
            if ai >= frac * final:
                return round(max(0.0, ti - first) / 3600, 1)
        return None

    days = m.get("days") or []
    peak = max(days, key=lambda d: d.get("growth_ha") or 0) if days else None
    out = {
        "first_detection": m["stats"]["first_detection"],
        "curve_step_h": CURVE_STEP_H,
        "curve": curve,
        "t50_h": reach(0.5),
        "t90_h": reach(0.9),
        "peak_frp_mw": m["stats"].get("peak_frp_mw"),
        "peak_day_ha": round(peak["growth_ha"]) if peak else None,
        "peak_day": peak["date"] if peak else None,
        "max_advance_km": round(max((d.get("advance_km") or 0) for d in days), 1) if days else None,
        "hotspots": m["stats"].get("hotspots"),
    }
    lc = (m.get("landcover") or {}).get("classes") or []
    burned = sum(c.get("burned_ha") or 0 for c in lc)
    if burned > 0:
        top = sorted(lc, key=lambda c: -(c.get("burned_ha") or 0))[:2]
        out["fuels"] = [{"label": c["label"], "color": c["color"], "pct": round(100 * c["burned_ha"] / burned)} for c in top if c.get("burned_ha")]
    return out


def main(out="public/data", archive_only=False):
    live, archive = [], []
    for d in sorted(os.listdir(out)):
        p = os.path.join(out, d, "incident.json")
        if not os.path.exists(p):
            continue
        m = json.load(open(p))
        item = {
            "id": m["id"], "name": m["name"], "region": m["region"], "country": m["country"],
            "start": m["t0"], "end": m["end"], "center": m["center"], "area_ha": m["stats"]["area_ha"],
            "detections": m["stats"]["detections"], "reported_acres": m.get("reported", {}).get("final_acres"),
            "thumb": f"{d}/thumb.jpg" if os.path.exists(os.path.join(out, d, "thumb.jpg")) else None,
            **growth_summary(m),
        }
        if m.get("live"):
            if archive_only:
                continue
            item["live"] = m["live"]
            live.append(item)
        else:
            archive.append(item)
    live.sort(key=lambda i: -i["live"].get("rank", 0))
    archive.sort(key=lambda i: i["start"], reverse=True)
    world = os.path.join(out, "live", "world.json")
    if archive_only:
        world = os.path.join(out, "no-such-file")
    idx = {
        "incidents": live + archive,
        "world": "live/world.json" if os.path.exists(world) else None,
        "updated": json.load(open(world))["updated"] if os.path.exists(world) else None,
    }
    with open(os.path.join(out, "index.json"), "w") as f:
        json.dump(idx, f, indent=1)
    print(f"{len(live)} live + {len(archive)} archived incidents")


if __name__ == "__main__":
    import sys
    main(archive_only="--archive-only" in sys.argv)
