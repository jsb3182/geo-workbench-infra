"""한국 OSM 건물 면을 0.1도별 정적 타일로 만든다. 좌표 단위는 10⁻⁶도다."""
import gzip
import hashlib
import json
from pathlib import Path
import re
import sys

import osmium


MAX_RAW = 64 * 1024**2
MAX_COMPRESSED = 24 * 1024**2
MAX_TOTAL = 200 * 1024**2
UNIT = 100_000
EXCLUDE = {'', 'no', 'false', '0', 'demolished', 'razed', 'destroyed', 'proposed', 'construction'}


def dimensions(tags):
    """명확한 미터와 지상층만 사용하고, 알 수 없는 값은 0으로 구분한다."""
    raw = (tags.get('height') or '').strip()
    h = float(raw.rstrip('m')) if re.fullmatch(r'[0-9]{1,4}(?:\.[0-9]+)?(?: ?m)?', raw) else 0
    raw = (tags.get('building:levels') or '').strip()
    floors = int(raw) if re.fullmatch('[0-9]{1,3}', raw) else 0
    return (h if .5 <= h <= 1000 else 0, floors if 1 <= floors <= 200 else 0)


def coordinates(nodes):
    # OSM 정수(10⁻⁷도)에서 반올림해 인접한 두 점이 같아지면 하나만 쓴다.
    values = []
    for node in nodes:
        loc = node.location
        if not loc.valid():
            return []
        x, y = (loc.x + 5) // 10, (loc.y + 5) // 10
        if not values or x != values[-2] or y != values[-1]:
            values.extend((x, y))
    return values


def tiles_for(rings):
    """브라우저가 읽을 수 있는 건물만 골라 외곽이 걸친 모든 칸에 같은 번호로 싣는다."""
    if not 1 <= len(rings) <= 40:
        return []
    for ring in rings:
        if not 8 <= len(ring) <= 2400 or len(ring) % 2 or ring[:2] != ring[-2:]:
            return []
        if not sum(ring[i]*ring[i+3] - ring[i+1]*ring[i+2] for i in range(0, len(ring)-2, 2)):
            return []
    xs, ys = rings[0][::2], rings[0][1::2]
    west, east, south, north = min(xs), max(xs), min(ys), max(ys)
    if not (124000000 <= west < east <= 132500000 and 32000000 <= south < north <= 40000000):
        return []
    if east-west > 9000 or north-south > 8000 or sum(map(len, rings)) > 60_000:
        return []
    for hole in rings[1:]:
        if not (west <= min(hole[::2]) <= max(hole[::2]) <= east and
                south <= min(hole[1::2]) <= max(hole[1::2]) <= north):
            return []
    return [f'{x}-{y}' for x in range(west // UNIT, east // UNIT + 1)
            for y in range(south // UNIT, north // UNIT + 1)]


def polygons(source):
    # 멀티폴리곤의 외곽은 따로 세고, 안뜰은 해당 외곽에만 연결한다.
    areas = (osmium.FileProcessor(source).with_locations('flex_mem').with_areas()
             .with_filter(osmium.filter.EntityFilter(osmium.osm.AREA))
             .with_filter(osmium.filter.KeyFilter('building')))
    for area in areas:
        if area.tags.get('building') in EXCLUDE:
            continue
        height, floors = dimensions(area.tags)
        for outer in area.outer_rings():
            rings = [coordinates(outer)]
            rings.extend(coordinates(hole) for hole in area.inner_rings(outer))
            yield height, floors, rings


def build(source, output):
    tiles = {}
    count = skipped = 0
    for height, floors, rings in polygons(source):
        keys = tiles_for(rings)
        if not keys:
            skipped += 1
            continue
        count += 1
        row = json.dumps([count, height, floors, rings], separators=(',', ':')).encode()
        for key in keys:
            tile = tiles.setdefault(key, bytearray())
            tile.extend(b',' if tile else b'[')
            tile.extend(row)
            if len(tile)+1 > MAX_RAW:
                raise ValueError('건물 타일 압축 전 용량 한도 초과')
    if not count:
        raise ValueError('건물 면이 없어 배포 중단')
    output.mkdir(exist_ok=True, parents=True)
    index = dict(version=1, count=count, skipped=skipped, tiles={},
                 license='ODbL 1.0', source='© OpenStreetMap contributors / Geofabrik')
    total = largest = 0
    for key in sorted(tiles):
        raw = tiles.pop(key)
        raw.extend(b']')
        largest = max(largest, len(raw))
        compressed = gzip.compress(raw, compresslevel=5, mtime=0)
        total += len(compressed)
        if len(compressed) > MAX_COMPRESSED or total > MAX_TOTAL:
            raise ValueError('건물 타일 압축 후 용량 한도 초과')
        (output / (key + '.bin')).write_bytes(compressed)
        index['tiles'][key] = hashlib.sha256(compressed).hexdigest()
    (output / 'index.json').write_text(json.dumps(index, separators=(',', ':')), encoding='utf8')
    return count, skipped, len(index['tiles']), largest, total


if __name__ == '__main__':
    result = build(sys.argv[1], Path(sys.argv[2]))
    print('건물·제외·타일·최대 평문 바이트·압축 합계 바이트', *result)
