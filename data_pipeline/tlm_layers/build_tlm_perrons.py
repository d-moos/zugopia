"""
swissTLM3D TLM_VERKEHRSBAUTE_PLY 'Perron' -> app/public/data/<map>/tlm/perrons.json

Surveyed station platform outlines with height. Each outline is
  * clipped to the world and cut back to 1.6 m from every rail centreline (manifest.railTracks), so a
    2.75 m train body never clips the platform edge (the survey edge sits 1.2-1.8 m from the axis);
  * resampled to <= 5 m edges with the surveyed height interpolated along the original ring;
  * tagged per edge with `t = 1` where the edge faces a track (tactile safety line goes there);
  * given one shelter (roof on posts + benches + station name board) when it is not under the
    Bahnhof hall (manifest.stationCanopies) and is wide enough.

Output: {"source", "platforms": [{"name", "ring": [[x, z, y], ...], "t": [0|1 per edge],
         "hall": bool, "shelter": {"x", "z", "yaw", "len", "w"} | null}]}
Heights are surveyed tops (local y); the layer drops skirts to the runtime terrain.

Run: python data_pipeline\\tlm_layers\\build_tlm_perrons.py [--region <id>]
"""
import math

from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import unary_union

from _tlm_common import MAX_X, MAX_Z, MIN_X, MIN_Z, in_world, load_manifest, load_tlm, to_local, write_json

TRACK_CLEAR = 1.6     # m from rail axis to platform edge
TACTILE_DIST = 2.4    # edge midpoint this close to a rail axis -> track-facing edge
MAX_EDGE = 5.0


def ring_height_fn(ring3):
    """Returns f(x, z) -> height interpolated along the nearest edge of the surveyed ring."""
    segs = [(ring3[i], ring3[(i + 1) % len(ring3)]) for i in range(len(ring3))]

    def f(x, z):
        best, by = 1e18, ring3[0][2]
        for a, b in segs:
            dx, dz = b[0] - a[0], b[1] - a[1]
            L2 = dx * dx + dz * dz
            t = 0.0 if L2 < 1e-9 else max(0.0, min(1.0, ((x - a[0]) * dx + (z - a[1]) * dz) / L2))
            px, pz = a[0] + dx * t, a[1] + dz * t
            d = (px - x) ** 2 + (pz - z) ** 2
            if d < best:
                best, by = d, a[2] + (b[2] - a[2]) * t
        return by

    return f


def resample(coords, max_len):
    out = []
    n = len(coords)
    for i in range(n):
        a, b = coords[i], coords[(i + 1) % n]
        L = math.dist(a, b)
        k = max(1, int(math.ceil(L / max_len)))
        for j in range(k):
            t = j / k
            out.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
    return out


def main():
    m = load_manifest()
    rails = [LineString([(p[0], p[2]) for p in t["pts"]]) for t in m.get("railTracks", []) if len(t["pts"]) >= 2]
    rail_union = unary_union(rails)
    rail_clear = rail_union.buffer(TRACK_CLEAR, quad_segs=4)
    halls = [box(c["minX"], c["minZ"], c["maxX"], c["maxZ"]) for c in m.get("stationCanopies", [])]
    world = box(MIN_X, MIN_Z, MAX_X, MAX_Z)

    stops = []
    for f in load_tlm("haltestelle")["features"]:
        if f["attrs"].get("OBJEKTART") == "Haltestelle Bahn":
            x, z, _ = to_local(f["paths"][0][0])
            stops.append((f["attrs"]["NAME"], x, z))

    feats = load_tlm("verkehrsbaute_ply")["features"]
    platforms, n_src, n_out_world = [], 0, 0
    for f in feats:
        if f["attrs"].get("OBJEKTART") != "Perron":
            continue
        n_src += 1
        ring3 = [to_local(p) for p in f["paths"][0]]
        if ring3[0][:2] == ring3[-1][:2]:
            ring3 = ring3[:-1]
        pg = Polygon([(x, z) for x, z, _ in ring3])
        if not pg.is_valid:
            pg = pg.buffer(0)
        cen = pg.centroid
        if not in_world(cen.x, cen.y):
            n_out_world += 1
            continue
        hfn = ring_height_fn(ring3)
        cut = pg.intersection(world).difference(rail_clear)
        parts = [cut] if cut.geom_type == "Polygon" else list(getattr(cut, "geoms", []))
        name = min(stops, key=lambda s: (s[1] - cen.x) ** 2 + (s[2] - cen.y) ** 2) if stops else None
        st_name = name[0] if name and math.hypot(name[1] - cen.x, name[2] - cen.y) < 400 else ""
        for part in parts:
            if part.geom_type != "Polygon" or part.area < 12.0:
                continue
            part = part.simplify(0.12, preserve_topology=True)
            if part.is_empty or part.geom_type != "Polygon":
                continue
            ext = list(part.exterior.coords)[:-1]
            if Polygon(ext).exterior.is_ccw is False:
                pass
            pts = resample(ext, MAX_EDGE)
            ring = [[round(x, 2), round(z, 2), round(hfn(x, z), 2)] for x, z in pts]
            tact = []
            for i in range(len(pts)):
                a, b = pts[i], pts[(i + 1) % len(pts)]
                mid = Point((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
                tact.append(1 if rail_union.distance(mid) < TACTILE_DIST and math.dist(a, b) > 0.3 else 0)
            in_hall = any(part.intersection(h).area > 0.25 * part.area for h in halls)
            under_hall = any(part.intersects(h) for h in halls)

            # Shelter: platforms are thin (mean width ~3 m) and often curved, so place it on the local
            # centre line next to the track-facing edge closest to the platform centroid.
            shelter = None
            mean_w = 2.0 * part.area / part.length
            if not under_hall and part.area >= 120 and mean_w >= 2.4:
                cen_p = part.centroid
                cand = [i for i in range(len(pts)) if tact[i]]
                if cand:
                    i = min(cand, key=lambda k: Point(pts[k]).distance(cen_p))
                    a, b = pts[i], pts[(i + 1) % len(pts)]
                    L = math.dist(a, b)
                    ux, uz = (b[0] - a[0]) / L, (b[1] - a[1]) / L
                    mx, mz = (a[0] + b[0]) / 2, (a[1] + b[1]) / 2
                    # inward normal: whichever side lies inside the polygon
                    nx, nz = -uz, ux
                    if not part.contains(Point(mx + nx * 0.8, mz + nz * 0.8)):
                        nx, nz = -nx, -nz
                    sw = min(3.0, mean_w - 0.9)
                    px, pz = mx + nx * (mean_w * 0.5), mz + nz * (mean_w * 0.5)
                    yaw = math.atan2(ux, uz)  # rotation about +Y mapping local +Z onto the platform axis
                    for sl in (12.0, 10.0, 8.0, 6.0, 5.0):
                        rect = Polygon([
                            (px + ux * sl / 2 + nx * sw / 2, pz + uz * sl / 2 + nz * sw / 2),
                            (px - ux * sl / 2 + nx * sw / 2, pz - uz * sl / 2 + nz * sw / 2),
                            (px - ux * sl / 2 - nx * sw / 2, pz - uz * sl / 2 - nz * sw / 2),
                            (px + ux * sl / 2 - nx * sw / 2, pz + uz * sl / 2 - nz * sw / 2),
                        ])
                        if part.buffer(0.35).contains(rect):
                            # local +X of the shelter points away from the track (back wall side)
                            shelter = {"x": round(px, 2), "z": round(pz, 2), "yaw": round(yaw, 4),
                                       "len": sl, "w": round(sw, 2), "back": [round(nx, 3), round(nz, 3)]}
                            break
            platforms.append({"name": st_name, "ring": ring, "t": tact, "hall": in_hall, "shelter": shelter})

    out = {
        "source": "swissTLM3D 2026-02 TLM_VERKEHRSBAUTE_PLY (Perron), (c) swisstopo",
        "platforms": platforms,
    }
    path = write_json("perrons.json", out)
    n_sh = sum(1 for p in platforms if p["shelter"])
    n_t = sum(sum(p["t"]) for p in platforms)
    print(f"[perrons] {n_src} Perron polygons ({n_out_world} outside the world) -> {len(platforms)} platform parts, "
          f"{n_sh} shelters, {n_t} tactile edge pieces -> {path}")
    for p in platforms:
        ys = [v[2] for v in p["ring"]]
        print(f"   {p['name'] or '?':<16} verts {len(p['ring']):3d}  top {min(ys):.2f}..{max(ys):.2f}  hall={p['hall']}  shelter={'yes' if p['shelter'] else 'no'}")


if __name__ == "__main__":
    main()
