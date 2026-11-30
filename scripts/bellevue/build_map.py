"""
Build public/data/bellevue.json, the Bellevue world's map, from OpenStreetMap
extracts (Overpass JSON) and Terrarium elevation tiles. Run once offline:

  python build_map.py <osm_dir> <dem_dir> <out.json>

Needs shapely, numpy, pillow. Map data (c) OpenStreetMap contributors, ODbL.
Elevation: Mapzen/AWS Terrain Tiles (public domain sources: USGS 3DEP etc).

Coordinates: metres east (x) and north (y) of the map's south-west corner,
an equirectangular projection around Bellevue (good to a few cm here).
"""
import base64, json, math, sys, os
import numpy as np
from PIL import Image
from shapely.geometry import Polygon, MultiPolygon, LineString, Point, box
from shapely.ops import unary_union, linemerge, polygonize
from shapely import prepared

OSM, DEM, OUT = sys.argv[1], sys.argv[2], sys.argv[3]

LON0, LAT0, LON1, LAT1 = -122.235, 47.530, -122.080, 47.665
LATM = (LAT0 + LAT1) / 2
MX = 111320.0 * math.cos(math.radians(LATM))
MY = 111132.954 - 559.822 * math.cos(2 * math.radians(LATM))
W = (LON1 - LON0) * MX
H = (LAT1 - LAT0) * MY
SIZE = math.ceil(max(W, H) / 100) * 100  # square map side (m)
TILE = 20
N = SIZE // TILE
print(f"map {W:.0f} x {H:.0f} m, square {SIZE} m, grid {N}x{N}")

def xy(lon, lat):
    return ((lon - LON0) * MX, (lat - LAT0) * MY)

def load(name):
    return json.load(open(os.path.join(OSM, name + '.json')))['elements']

MAPBOX = box(-50, -50, SIZE + 50, SIZE + 50)

# ------------------------------------------------------------ polygons from ways/relations
def ring(geom):
    return [xy(p['lon'], p['lat']) for p in geom]

def area_of(el):
    """A shapely (Multi)Polygon for a closed way or a multipolygon relation, or None."""
    try:
        if el['type'] == 'way':
            g = el.get('geometry')
            if not g or len(g) < 4 or (g[0]['lat'], g[0]['lon']) != (g[-1]['lat'], g[-1]['lon']):
                return None
            p = Polygon(ring(g))
            return p.buffer(0) if not p.is_valid else p
        outers, inners = [], []
        for m in el.get('members', []):
            if m.get('type') != 'way' or not m.get('geometry'):
                continue
            (inners if m.get('role') == 'inner' else outers).append(LineString(ring(m['geometry'])))
        def polys(lines):
            if not lines: return []
            merged = linemerge(unary_union(lines))
            return list(polygonize(merged))
        o = unary_union(polys(outers)) if outers else None
        if o is None or o.is_empty: return None
        i = polys(inners)
        if i: o = o.difference(unary_union(i))
        return o.buffer(0)
    except Exception as e:
        return None

# ------------------------------------------------------------ elevation
def dem_grid():
    z = 14
    tiles = {}
    for f in os.listdir(DEM):
        if f.endswith('.png'):
            _, x, y = f[:-4].split('_'); tiles[(int(x), int(y))] = os.path.join(DEM, f)
    xs = sorted({k[0] for k in tiles}); ys = sorted({k[1] for k in tiles})
    mos = np.zeros(((ys[-1] - ys[0] + 1) * 256, (xs[-1] - xs[0] + 1) * 256), dtype=np.float32)
    for (tx, ty), f in tiles.items():
        a = np.asarray(Image.open(f).convert('RGB')).astype(np.float32)
        h = a[:, :, 0] * 256 + a[:, :, 1] + a[:, :, 2] / 256 - 32768
        mos[(ty - ys[0]) * 256:(ty - ys[0] + 1) * 256, (tx - xs[0]) * 256:(tx - xs[0] + 1) * 256] = h
    n = 2 ** z
    out = np.zeros((N, N), dtype=np.float32)
    for j in range(N):
        y = (j + 0.5) * TILE
        lat = LAT0 + y / MY
        r = math.radians(lat)
        py = ((1 - math.asinh(math.tan(r)) / math.pi) / 2 * n - ys[0]) * 256 - 0.5
        xsm = (np.arange(N) + 0.5) * TILE
        lon = LON0 + xsm / MX
        px = ((lon + 180) / 360 * n - xs[0]) * 256 - 0.5
        px = np.clip(px, 0, mos.shape[1] - 2); pyc = min(max(py, 0), mos.shape[0] - 2)
        x0 = np.floor(px).astype(int); fx = px - x0; y0 = int(math.floor(pyc)); fy = pyc - y0
        row = (mos[y0, x0] * (1 - fx) + mos[y0, x0 + 1] * fx) * (1 - fy) + (mos[y0 + 1, x0] * (1 - fx) + mos[y0 + 1, x0 + 1] * fx) * fy
        out[j] = row
    return out

def rasterize(geoms, grid, value):
    """Set grid cells whose centre lies in any of the geometries."""
    for g in geoms:
        if g is None or g.is_empty: continue
        g = g.intersection(MAPBOX)
        if g.is_empty: continue
        pg = prepared.prep(g)
        minx, miny, maxx, maxy = g.bounds
        i0, i1 = max(0, int(minx // TILE)), min(N - 1, int(maxx // TILE))
        j0, j1 = max(0, int(miny // TILE)), min(N - 1, int(maxy // TILE))
        for j in range(j0, j1 + 1):
            yc = (j + 0.5) * TILE
            for i in range(i0, i1 + 1):
                if pg.contains(Point((i + 0.5) * TILE, yc)): grid[j, i] = value

def simp(g, tol):
    g = g.intersection(MAPBOX).simplify(tol, preserve_topology=True)
    out = []
    for p in (g.geoms if hasattr(g, 'geoms') else [g]):
        if p.geom_type != 'Polygon' or p.area < 400: continue
        out.append([[round(c, 1) for xy_ in p.exterior.coords[:-1] for c in xy_]] + [[round(c, 1) for xy_ in r.coords[:-1] for c in xy_] for r in p.interiors if Polygon(r).area > 400])
    return out

def b64(arr):
    return base64.b64encode(arr.tobytes()).decode()

# ------------------------------------------------------------ boundary
bel = None
for el in load('boundary'):
    if el['type'] == 'relation': bel = area_of(el)
assert bel is not None and not bel.is_empty, 'no boundary'
print('city area km2', round(bel.area / 1e6, 1))

# ------------------------------------------------------------ water and land
water_polys, wet_polys, names = [], [], {}
for el in load('water'):
    a = area_of(el)
    if a is None or a.is_empty: continue
    t = el.get('tags', {})
    if t.get('natural') == 'wetland': wet_polys.append(a)
    else:
        water_polys.append(a)
        if t.get('name') and a.area > 20000: names[t['name']] = a
water = unary_union(water_polys)

LU = {'none': 0, 'house': 1, 'flats': 2, 'office': 3, 'retail': 4, 'industry': 5, 'park': 6, 'forest': 7, 'golf': 8, 'civic': 9, 'cemetery': 10, 'rail': 11}
lu_polys = {k: [] for k in LU}
for el in load('landuse'):
    t = el.get('tags', {})
    a = area_of(el)
    if a is None or a.is_empty: continue
    lu, le = t.get('landuse'), t.get('leisure')
    k = None
    if le == 'golf_course': k = 'golf'
    elif le == 'nature_reserve' or lu in ('forest',) : k = 'forest'
    elif le == 'park' or lu in ('grass', 'recreation_ground', 'village_green', 'meadow'): k = 'park'
    elif lu == 'residential': k = 'flats' if t.get('residential') in ('apartments', 'multi_family', 'urban') else 'house'
    elif lu in ('commercial',): k = 'office'
    elif lu == 'retail': k = 'retail'
    elif lu in ('industrial', 'construction', 'depot', 'railway'): k = 'industry' if lu != 'railway' else 'rail'
    elif lu in ('education', 'institutional', 'religious', 'military'): k = 'civic'
    elif lu == 'cemetery': k = 'cemetery'
    if k: lu_polys[k].append(a)

height = dem_grid()
landuse = np.zeros((N, N), dtype=np.uint8)
order = ['house', 'flats', 'office', 'retail', 'industry', 'civic', 'cemetery', 'rail', 'golf', 'park', 'forest']
for k in order:
    rasterize(lu_polys[k], landuse, LU[k])
    print('landuse', k, len(lu_polys[k]))
wmask = np.zeros((N, N), dtype=np.uint8)
rasterize([water], wmask, 1)
rasterize(wet_polys, wmask, 2)  # marsh: soft ground, can't build
city = np.zeros((N, N), dtype=np.uint8)
rasterize([bel], city, 1)
print('water tiles', int((wmask == 1).sum()), 'city tiles', int(city.sum()))

# heights relative to Lake Washington (about 6.4 m above sea level)
LAKE = 6.4
hrel = height - LAKE
hrel[wmask == 1] = -1.5
hdm = np.clip(np.round(hrel * 10), -32000, 32000).astype(np.int16)

# ------------------------------------------------------------ roads
CLS = {'motorway': 0, 'trunk': 0, 'motorway_link': 1, 'trunk_link': 1, 'primary': 2, 'primary_link': 2, 'secondary': 3, 'secondary_link': 3,
       'tertiary': 4, 'tertiary_link': 4, 'unclassified': 5, 'residential': 5, 'living_street': 5}
ways = []
use = {}
for el in load('roads'):
    t = el.get('tags', {})
    if t.get('highway') not in CLS or not el.get('geometry'): continue
    if t.get('access') in ('private', 'no'): continue
    pts = [(round(p['lon'], 7), round(p['lat'], 7)) for p in el['geometry']]
    ways.append((pts, CLS[t['highway']], t.get('name') or t.get('ref') or '', t))
    for k in pts: use[k] = use.get(k, 0) + 1
junction = set(k for k, c in use.items() if c > 1)
for pts, *_ in ways: junction.add(pts[0]); junction.add(pts[-1])

def dp(points, tol):
    if len(points) < 3: return points
    ls = LineString(points).simplify(tol, preserve_topology=False)
    return list(ls.coords)

node_id, nodes = {}, []
def nid(p):
    if p not in node_id:
        node_id[p] = len(nodes); nodes.append(p)
    return node_id[p]

name_idx, name_list = {}, ['']
def nameof(s):
    if s not in name_idx: name_idx[s] = len(name_list); name_list.append(s)
    return name_idx[s] if s else 0

edges = set()
edge_list = []
bridge_list = []
for pts, cls, nm, t in ways:
    # split at junctions, simplify each piece (curves keep their shape within 2.5 m)
    piece = [pts[0]]
    for p in pts[1:]:
        piece.append(p)
        if p in junction:
            m = [xy(*q) for q in piece]
            s = dp(m, 2.5)
            ids = [nid(piece[0])] + [nid(('v', round(q[0], 1), round(q[1], 1))) for q in s[1:-1]] + [nid(piece[-1])]
            for q, idq in zip(s[1:-1], ids[1:-1]):
                nodes[idq] = ('xy', q)
            for a, b in zip(ids, ids[1:]):
                if a == b: continue
                key = (min(a, b), max(a, b))
                if key in edges: continue
                edges.add(key)
                lanes = t.get('lanes')
                try: lanes = int(str(lanes).split(';')[0])
                except: lanes = 0
                edge_list.append((a, b, cls, nameof(nm), lanes, 1 if t.get('bridge') == 'yes' else (2 if t.get('tunnel') == 'yes' else 0), 1 if t.get('oneway') == 'yes' or cls == 0 else 0))
            piece = [p]

nxy = []
for n in nodes:
    if isinstance(n, tuple) and n[0] == 'xy': nxy.append(n[1])
    else: nxy.append(xy(n[0], n[1]))
# drop everything off the map
keep = [(-30 <= x <= SIZE + 30 and -30 <= y <= SIZE + 30) for x, y in nxy]
remap, out_nodes = {}, []
for i, (x, y) in enumerate(nxy):
    if keep[i]: remap[i] = len(out_nodes); out_nodes.append((round(x, 1), round(y, 1)))
out_edges = [(remap[a], remap[b], c, nm, ln, br, ow) for a, b, c, nm, ln, br, ow in edge_list if a in remap and b in remap]
print('road nodes', len(out_nodes), 'edges', len(out_edges))

# ------------------------------------------------------------ buildings
def obb(poly):
    r = poly.minimum_rotated_rectangle
    c = list(r.exterior.coords)[:4]
    e1 = (c[1][0] - c[0][0], c[1][1] - c[0][1]); e2 = (c[2][0] - c[1][0], c[2][1] - c[1][1])
    l1, l2 = math.hypot(*e1), math.hypot(*e2)
    ang = math.atan2(e1[1], e1[0])
    cx, cy = r.centroid.x, r.centroid.y
    return cx, cy, ang, l1, l2

BT = {'house': 0, 'flats': 1, 'office': 2, 'retail': 3, 'industry': 4, 'civic': 5, 'school': 6, 'hospital': 7, 'hotel': 8, 'garage': 9, 'other': 10, 'church': 11, 'shed': 12}
HOUSE = {'house', 'detached', 'semidetached_house', 'bungalow', 'terrace', 'townhouse', 'duplex', 'cabin', 'farm'}
FLATS = {'apartments', 'residential', 'dormitory', 'condominium'}
OFFICE = {'office', 'commercial'}
RETAIL = {'retail', 'supermarket', 'kiosk', 'mall', 'restaurant'}
INDUS = {'industrial', 'warehouse', 'manufacture', 'service', 'storage_tank', 'hangar'}
CIVIC = {'public', 'government', 'civic', 'fire_station', 'police', 'library', 'community_centre', 'train_station', 'transportation'}
SCHOOL = {'school', 'university', 'college', 'kindergarten'}
SHED = {'shed', 'garage', 'garages', 'carport', 'roof', 'greenhouse', 'hut'}
blds = []
bnames = {}
els = load('buildings') if os.path.exists(os.path.join(OSM, 'buildings.json')) else []
for el in els:
    t = el.get('tags', {})
    a = area_of(el) if el['type'] == 'way' else None
    if a is None or a.is_empty or a.area < 12: continue
    if a.geom_type != 'Polygon': a = max(a.geoms, key=lambda g: g.area)
    cx, cy, ang, l1, l2 = obb(a)
    if not (0 <= cx <= SIZE and 0 <= cy <= SIZE): continue
    b = t.get('building', 'yes')
    lv = t.get('building:levels')
    try: lv = float(str(lv).split(';')[0])
    except: lv = 0
    ht = t.get('height')
    try: ht = float(str(ht).replace('m', '').split(';')[0])
    except: ht = 0
    if not lv and ht: lv = max(1, round(ht / 3.6))
    i, j = min(N - 1, int(cx // TILE)), min(N - 1, int(cy // TILE))
    lu = landuse[j, i]
    if b in SHED or (a.area < 35 and b == 'yes'): k = 'shed'
    elif b in HOUSE: k = 'house'
    elif b in FLATS: k = 'flats' if (a.area > 500 or lv >= 3 or b == 'apartments') else 'house'
    elif b in OFFICE: k = 'office'
    elif b in RETAIL: k = 'retail'
    elif b in INDUS: k = 'industry'
    elif b in CIVIC: k = 'civic'
    elif b in SCHOOL: k = 'school'
    elif b == 'hospital': k = 'hospital'
    elif b == 'hotel': k = 'hotel'
    elif b in ('church', 'chapel', 'temple', 'mosque', 'synagogue', 'religious'): k = 'church'
    elif b == 'parking': k = 'garage'
    else:
        # building=yes: guess from the land use around it and its size
        if lu == LU['house']: k = 'house' if a.area < 450 else 'flats'
        elif lu == LU['flats']: k = 'flats' if a.area > 250 else 'house'
        elif lu == LU['office']: k = 'office'
        elif lu == LU['retail']: k = 'retail'
        elif lu == LU['industry']: k = 'industry'
        elif lu == LU['civic']: k = 'school' if a.area > 1500 else 'civic'
        else: k = 'house' if a.area < 300 else 'other'
    if t.get('amenity') == 'hospital' or t.get('healthcare') == 'hospital': k = 'hospital'
    if t.get('amenity') in ('school', 'college', 'university'): k = 'school'
    nm = t.get('name') or ''
    blds.append((round(cx, 1), round(cy, 1), round(ang, 3), round(l1, 1), round(l2, 1), int(lv), BT[k], nameof(nm) if nm else 0, int(city[j, i]), round(a.area)))
print('buildings', len(blds))

# ------------------------------------------------------------ rail and places
rail, stations = [], []
if os.path.exists(os.path.join(OSM, 'rail.json')):
    for el in load('rail'):
        t = el.get('tags', {})
        if el['type'] == 'way' and t.get('railway') == 'light_rail' and el.get('geometry'):
            rail.append([round(c, 1) for p in el['geometry'] for c in xy(p['lon'], p['lat'])])
        if el['type'] == 'node' and t.get('railway') == 'station' and t.get('name'):
            x, y = xy(el['lon'], el['lat'])
            if 0 <= x <= SIZE and 0 <= y <= SIZE: stations.append({'name': t['name'], 'x': round(x), 'y': round(y), 'light': t.get('station') == 'light_rail' or 'light_rail' in t.get('train', '') or t.get('light_rail') == 'yes'})
pois = []
if os.path.exists(os.path.join(OSM, 'pois.json')):
    for el in load('pois'):
        t = el.get('tags', {})
        c = el.get('center') or ({'lat': el.get('lat'), 'lon': el.get('lon')} if el.get('lat') else None)
        if not c or not t.get('name'): continue
        x, y = xy(c['lon'], c['lat'])
        if not (0 <= x <= SIZE and 0 <= y <= SIZE): continue
        kind = t.get('office') and 'office:' + t['office'] or t.get('shop') and 'shop:' + t['shop'] or 'amenity:' + t.get('amenity', '')
        pois.append({'name': t['name'], 'kind': kind, 'x': round(x), 'y': round(y), 'operator': t.get('operator', '')})

lakes = [{'name': k, 'x': round(v.intersection(MAPBOX).representative_point().x), 'y': round(v.intersection(MAPBOX).representative_point().y)} for k, v in names.items() if not v.intersection(MAPBOX).is_empty]

out = {
    'attribution': 'Map data (c) OpenStreetMap contributors (ODbL). Elevation: AWS Terrain Tiles (USGS 3DEP and others).',
    'origin': {'lon': LON0, 'lat': LAT0, 'mx': MX, 'my': MY}, 'size': SIZE, 'tile': TILE, 'n': N,
    'height': b64(hdm), 'water': b64(wmask), 'landuse': b64(landuse), 'city': b64(city),
    'landuseCodes': LU, 'buildingCodes': BT,
    'boundary': simp(bel, 8),
    'waterPolys': simp(water, 3),
    'roads': {'nodes': [c for n in out_nodes for c in n], 'edges': [v for e in out_edges for v in e], 'fields': ['a', 'b', 'cls', 'name', 'lanes', 'bridge', 'oneway'],
              'classes': ['freeway', 'ramp', 'primary', 'secondary', 'tertiary', 'local']},
    'names': name_list,
    'buildings': {'fields': ['x', 'y', 'angle', 'w', 'd', 'levels', 'type', 'name', 'inCity', 'area'], 'rows': [v for b in blds for v in b]},
    'rail': rail, 'stations': stations, 'pois': pois, 'lakes': lakes,
}
json.dump(out, open(OUT, 'w'), separators=(',', ':'))
print('wrote', OUT, os.path.getsize(OUT) // 1024, 'KB')
