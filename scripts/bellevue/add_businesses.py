"""Add Bellevue's real businesses (from OpenStreetMap) to public/data/bellevue.json.

usage: python3 scripts/bellevue/add_businesses.py <biz.json> public/data/bellevue.json

<biz.json> is an Overpass result (out center tags) for the map's bounding box
(47.530,-122.235,47.665,-122.080):
  nwr["shop"]["name"]; nwr["amenity"~"^(restaurant|cafe|fast_food|bar|pub|bank|clinic|doctors|dentist|pharmacy|
  hospital|ice_cream|food_court)$"]["name"]; nwr["healthcare"]["name"]; nwr["craft"]["name"]
The sim names its businesses after these (nearest unused one of the right kind), plus the offices already in "pois".
Output: "businesses": [[name, category, x, y], ...], category one of restaurant, store, dealer, bank, clinic, office, tech.
"""
import json, math, sys

src, out = sys.argv[1], sys.argv[2]
d = json.load(open(out))
LON0, LAT0, LON1, LAT1 = -122.235, 47.530, -122.080, 47.665
LATM = (LAT0 + LAT1) / 2
MY = 111132.954 - 559.822 * math.cos(2 * math.radians(LATM))
MX = 111320.0 * math.cos(math.radians(LATM))


def xy(lon, lat):
    return ((lon - LON0) * MX, (lat - LAT0) * MY)


assert abs(xy(-122.08, 47.665)[0] - (LON1 - LON0) * MX) < 1e-6

FOOD = {'restaurant', 'cafe', 'fast_food', 'bar', 'pub', 'ice_cream', 'food_court'}
CLINIC = {'clinic', 'doctors', 'dentist'}


def category(t):
    a, s = t.get('amenity'), t.get('shop')
    if a in FOOD or s in ('bakery', 'pastry', 'coffee', 'tea', 'confectionery'):
        return 'restaurant'
    if a == 'bank':
        return 'bank'
    if a in CLINIC or t.get('healthcare'):
        return 'clinic'
    if s == 'car':
        return 'dealer'
    if s or a == 'pharmacy':
        return 'store'
    return None


# the big employers are simulated as themselves: their own offices aren't names for other businesses
import re
ANCHORS = re.compile(r"\b(amazon|t-mobile|meta|microsoft|paccar|puget sound energy|salesforce|openai|sap|concur|bungie|valve|ebay)\b", re.I)
rows, seen = [], set()
for e in json.load(open(src))['elements']:
    t = e.get('tags', {})
    c = e.get('center') or ({'lat': e['lat'], 'lon': e['lon']} if 'lat' in e else None)
    cat = category(t)
    if not c or not cat or not t.get('name') or ANCHORS.search(t['name']):
        continue
    x, y = xy(c['lon'], c['lat'])
    if not (0 <= x <= d['size'] and 0 <= y <= d['size']):
        continue
    key = (t['name'], round(x / 30), round(y / 30))
    if key in seen:
        continue
    seen.add(key)
    rows.append([t['name'], cat, round(x), round(y)])
for p in d.get('pois', []):
    if p['kind'].startswith('office:') and not ANCHORS.search(p['name']) and p['kind'] not in ('office:government', 'office:diplomatic', 'office:religion', 'office:educational_institution', 'office:charity', 'office:association'):
        techy = p['kind'] in ('office:it', 'office:telecommunication', 'office:software') or any(w in p['name'].lower() for w in ('software', 'tech', 'systems', 'digital', 'data', 'cloud', 'labs', 'solutions', '.io', 'ai ', 'networks', 'games'))
        rows.append([p['name'], 'tech' if techy else 'office', p['x'], p['y']])
d['businesses'] = rows
json.dump(d, open(out, 'w'), separators=(',', ':'))
from collections import Counter
print(len(rows), Counter(r[1] for r in rows))
