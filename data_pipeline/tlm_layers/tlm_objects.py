"""
swissTLM3D car parks and small objects -> app/public/data/<map>/tlm/objects.json

Reads the map's tlm3d_verkehrsareal, tlm3d_einzelobjekt, tlm3d_versorgungsbaute_pkt and tlm3d_leitung
caches (region.tlm_file; Zug: raw/tlm3d_<layer>_zug_v4.json). A missing cache counts as no features.

  bays     [x, z, yaw]            one painted parking bay (5.0 x 2.5 m), yaw = THREE rotation.y of its depth axis (+Z)
  cars     [x, z, yaw, colour]    toy cars parked in about a third of the bays
  shrines  [x, z, yaw, look?]     `Bildstock` wayside shrines; look = a model of its own, where a photo shows it
  monuments[x, z, yaw, look?]     `Denkmal`
  reservoirs [x, z, yaw]          `Wasserversorgung` (portal of an underground reservoir, facing downhill)
  antennas [x, z, baseY|null, h]  `Antenne klein`; baseY = roof height when it stands on a roof (TLM Z is
                                  well above the terrain there), null = on the ground (terrain at runtime)
  pylons / wires                  `LEITUNG` high-voltage line: in Zug none of it lies inside the world (stats say so)

Car parks: only `Oeffentliches Parkplatzareal` / `Privates Parkplatzareal`; a `Verkehrsflaeche` (in Zug the
Landsgemeindeplatz, the spawn plaza) gets no bays. Bays are dropped where they would touch a building
footprint or wall, a rail track, the lake, the station hall, or leave the outline.

Run:  python data_pipeline\\tlm_layers\\tlm_objects.py [--region <id>]
"""
import random

from _common import *
from spots import load_reviews


def parking(w, out, stats):
    canopies = [box(c["minX"], c["minZ"], c["maxX"], c["maxZ"]) for c in w.manifest.get("stationCanopies") or []]
    rng = random.Random(77)
    for f in load_raw("verkehrsareal")["features"]:
        kind = f["attrs"].get("OBJEKTART", "")
        poly = polygon_of(f)
        if poly.is_empty or not WORLD.contains(poly.centroid):
            continue
        st = stats.setdefault(kind, {"areas": 0, "bays": 0, "baysSkipped": 0, "cars": 0})
        st["areas"] += 1
        if "Parkplatz" not in kind:
            st["note"] = "not a car park (Landsgemeindeplatz): no bays"
            continue
        _, _, L, W, yaw = min_rect(poly)
        (ux, uz), (vx, vz) = rect_axes(yaw)
        inner = poly.buffer(-0.4)
        c = poly.centroid
        # double rows: bay(5) aisle(6) bay(5) = 16 m module across the width
        nv = int(W / 16) + 2
        nu = int(L / 2.5) + 2
        bays = []
        for kv in range(-nv, nv + 1):
            for side, off in ((-1, -5.5), (1, 5.5)):  # bay centres 2.5 m either side of a 6 m aisle
                v = kv * 16 + off * 1.0
                for ku in range(-nu, nu + 1):
                    u = ku * 2.5
                    x, z = c.x + u * ux + v * vx, c.y + u * uz + v * vz
                    corners = [(x + su * 1.25 * ux + sv * 2.5 * vx, z + su * 1.25 * uz + sv * 2.5 * vz)
                               for su in (-1, 1) for sv in (-1, 1)]
                    if not all(inner.contains(Point(*q)) for q in corners):
                        continue
                    xs = np.array([x] + [q[0] for q in corners])
                    zs = np.array([z] + [q[1] for q in corners])
                    if w.road(xs, zs).any():
                        st["baysOnRoad"] = st.get("baysOnRoad", 0) + 1
                        st["baysSkipped"] += 1
                        continue
                    if (w.building(xs, zs, 0.3).any() or w.lake(xs, zs).any() or (w.rail_dist(xs, zs) < 3.4).any()
                            or (w.tree_dist(xs, zs) < 1.6).any() or not w.props_clear(xs, zs, 0.4).all()
                            or any(cp.contains(Point(x, z)) for cp in canopies)):
                        st["baysSkipped"] += 1
                        continue
                    # depth axis points from the aisle into the bay
                    dyaw = math.atan2(vx * side, vz * side)
                    bays.append((x, z, dyaw))
        for x, z, dyaw in bays:
            out["bays"].append([r2(x), r2(z), r2(dyaw, 3)])
            if rng.random() < 0.36:
                out["cars"].append([r2(x), r2(z), r2(dyaw + rng.uniform(-0.05, 0.05), 3), rng.randint(0, 5)])
                st["cars"] += 1
        st["bays"] += len(bays)


def nudge(w, x, z, r):
    """Nearest free spot within 8 m (buildings, roads, rails, lake), or None."""
    if w.free(x, z, r=r, trunk_clear=r + 0.6)[0]:
        return x, z
    for rad in (1.5, 3, 4.5, 6, 8):
        for a in np.linspace(0, 2 * math.pi, 12, endpoint=False):
            px, pz = x + rad * math.cos(a), z + rad * math.sin(a)
            if w.free(px, pz, r=r, trunk_clear=r + 0.6)[0]:
                return px, pz
    return None


def downhill_yaw(w, x, z):
    gx = float(w.height(x + 3, z) - w.height(x - 3, z))
    gz = float(w.height(x, z + 3) - w.height(x, z - 3))
    if abs(gx) + abs(gz) < 1e-3:
        return 0.0
    return math.atan2(-gx, -gz)  # rotation.y turning +Z downhill


def main():
    w = World()
    out = {k: [] for k in ("bays", "cars", "shrines", "monuments", "reservoirs", "antennas", "pylons", "wires")}
    stats = {}
    parking(w, out, stats)

    looks = load_reviews("monuments")
    kinds = {"Bildstock": ("shrines", 0.6), "Denkmal": ("monuments", 1.2), "Wasserversorgung": ("reservoirs", 3.5)}
    for f in load_raw("einzelobjekt")["features"]:
        art = f["attrs"].get("OBJEKTART", "")
        x, z, y = to_local(f["paths"][0][0])
        if not (X0 < x < X1 and Z0 < z < Z1):
            continue
        st = stats.setdefault(art, {"points": 0, "drawn": 0, "skipped": []})
        st["points"] += 1
        if art not in kinds:
            st["skipped"].append(f"({x:.0f}, {z:.0f}): kind not drawn")
            continue
        key, r = kinds[art]
        p = nudge(w, x, z, r)
        if p is None:
            st["skipped"].append(f"({x:.0f}, {z:.0f}): no free spot within 8 m")
            continue
        moved = math.dist(p, (x, z))
        if moved > 2.0 and y - float(w.height(x, z)) > 5.0:
            # TLM puts it well above the ground inside a footprint: on a building or terrace we cannot see
            st["skipped"].append(f"({x:.0f}, {z:.0f}): TLM Z {y - float(w.height(x, z)):+.1f} m above terrain inside a footprint")
            continue
        # what it is comes from the survey; how it looks, where a photo shows it, from ../spot_reviews.json
        look = looks.get("tlm:" + f["attrs"].get("UUID", "").strip("{}"), {})
        yaw = math.pi - math.radians(look["face"]) if "face" in look else downhill_yaw(w, *p)
        out[key].append([r2(p[0]), r2(p[1]), r2(yaw, 3), *([look["is"]] if look else [])])
        st["drawn"] += 1
        print(f"  {art:16s} ({x:7.1f}, {z:7.1f}) tlmY-terrain {y - float(w.height(x, z)):+5.1f}  moved {moved:.1f} m")

    st = stats.setdefault("Antenne klein", {"points": 0, "onRoof": 0, "onGround": 0, "skipped": []})
    for f in load_raw("versorgungsbaute_pkt")["features"]:
        x, z, y = to_local(f["paths"][0][0])
        if not (X0 < x < X1 and Z0 < z < Z1):
            continue
        st["points"] += 1
        terr = float(w.height(x, z))
        roof = w.roof_height(x, z) if w.building(x, z)[0] else None
        if roof is not None:
            h = min(12.0, max(3.0, y - roof))
            out["antennas"].append([r2(x), r2(z), r2(roof - 0.1), r2(h)])
            st["onRoof"] += 1
            print(f"  antenna on roof   ({x:7.1f}, {z:7.1f}) roof {roof:6.1f}  mast {h:4.1f} m (TLM top {y:6.1f})")
        else:
            p = nudge(w, x, z, 0.8)
            if p is None:
                st["skipped"].append(f"({x:.0f}, {z:.0f}): no free spot")
                continue
            h = min(30.0, max(6.0, y - terr))
            out["antennas"].append([r2(p[0]), r2(p[1]), None, r2(h)])
            st["onGround"] += 1
            print(f"  antenna on ground ({x:7.1f}, {z:7.1f}) terrain {terr:6.1f}  mast {h:4.1f} m (TLM top {y:6.1f})")

    # High-voltage line: keep only what lies inside the world (in 2026-02 nothing does)
    n_in = 0
    for f in load_raw("leitung")["features"]:
        for path in f["paths"]:
            pts = [to_local(p) for p in path]
            if any(X0 <= p[0] <= X1 and Z0 <= p[1] <= Z1 for p in pts):
                n_in += 1
                out["pylons"].extend([[r2(p[0]), r2(p[1]), r2(p[2])] for p in pts
                                      if X0 <= p[0] <= X1 and Z0 <= p[1] <= Z1])
    stats["Leitung"] = {"linesInsideWorld": n_in,
                        "note": "the Mettlen-Samstagern line runs ~1.2 km north of the world (z < -3100); nothing to draw"
                        if n_in == 0 else ""}
    out["stats"] = stats
    for k, v in stats.items():
        print(f"  {k:30s} {v}")
    print("  counts:", {k: len(v) for k, v in out.items() if isinstance(v, list)})
    write_json("objects.json", out)


if __name__ == "__main__":
    main()
