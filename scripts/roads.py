"""공개 OSM 한국 도로망을 정적 브라우저용 방향 그래프로 변환한다. 좌표는 경위도 1e-5, 길이는 0.1m."""
from array import array
from datetime import datetime, timezone
import gzip
import hashlib
import json
import math
from pathlib import Path
import sys

import osmium

ROADS = {"motorway", "trunk", "primary", "secondary", "tertiary", "residential",
         "unclassified", "living_street", "service"}
ROADS.update(k + "_link" for k in ("motorway", "trunk", "primary", "secondary", "tertiary"))


def direction(tags):
    road = tags.get("highway")
    if road not in ROADS or tags.get("area") == "yes" or tags.get("service") in ("parking_aisle", "driveway"):
        return 0
    access = next((tags.get(k) for k in ("motorcar", "motor_vehicle", "vehicle", "access") if tags.get(k)), "")
    if access not in ("", "yes", "permissive", "designated"):
        return 0
    flag = tags.get("oneway")
    if flag in ("-1", "reverse"):
        return -1
    if flag in ("yes", "true", "1") or (not flag and (road == "motorway" or tags.get("junction") == "roundabout")):
        return 1
    return 2


class Crossings(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.seen, self.keep = set(), set()

    def way(self, way):
        if not direction(way.tags):
            return
        for p in way.nodes:
            k = p.ref
            if k in self.seen:
                self.keep.add(k)
            else:
                self.seen.add(k)


class Network(osmium.SimpleHandler):
    def __init__(self, keep):
        super().__init__()
        self.keep = keep
        self.ids = {}
        self.x, self.y = array("I"), array("I")
        self.start, self.end, self.length = array("I"), array("I"), array("I")

    def index(self, k, a, b):
        if k not in self.ids:
            self.ids[k] = len(self.x)
            self.x.append(round(a * 100000))
            self.y.append(round(b * 100000))
        return self.ids[k]

    def link(self, a, b, d):
        self.start.append(a)
        self.end.append(b)
        self.length.append(max(1, round(d * 10)))

    def way(self, way):
        direct = direction(way.tags)
        if not direct or len(way.nodes) < 2:
            return
        last = len(way.nodes) - 1
        src = None
        total = 0
        for i, p in enumerate(way.nodes):
            if not p.location.valid():
                src, total = None, 0
                continue
            a, b = p.lon, p.lat
            if src is None:
                src = self.index(p.ref, a, b)
            else:
                total += 111195 * math.hypot(b - y, (a - x) * math.cos(math.radians((y + b) / 2)))
                if i == last or p.ref in self.keep or total >= 90:
                    dst = self.index(p.ref, a, b)
                    if dst != src and total:
                        if direct != -1:
                            self.link(src, dst, total)
                        if direct != 1:
                            self.link(dst, src, total)
                    src, total = dst, 0
            x, y = a, b

    def write(self, output):
        n, m = len(self.x), len(self.start)
        if not m or sys.byteorder != "little" or self.x.itemsize != 4:
            raise ValueError("빈 그래프 또는 지원하지 않는 저장 형식")
        counts = array("I", [0]) * (n + 1)
        for a in self.start:
            counts[a + 1] += 1
        for i in range(n):
            counts[i + 1] += counts[i]
        cursor = counts[:]
        targets, weights = array("I", [0]) * m, array("I", [0]) * m
        for a, b, d in zip(self.start, self.end, self.length):
            j = cursor[a]
            targets[j], weights[j] = b, d
            cursor[a] += 1
        raw = b"".join(v.tobytes() for v in (array("I", [n, m]), self.x, self.y, counts, targets, weights))
        payload = gzip.compress(raw, compresslevel=5, mtime=0)
        size = 12 * 1024 ** 2
        for i in range(0, len(payload), size):
            (output / f"{i // size}.bin").write_bytes(payload[i:i+size])
        meta = dict(nodes=n, links=m, parts=math.ceil(len(payload) / size), size=len(payload),
                    sha256=hashlib.sha256(payload).hexdigest(), built=datetime.now(timezone.utc).date().isoformat(),
                    license="ODbL 1.0", source="© OpenStreetMap contributors / Geofabrik")
        (output / "index.json").write_text(json.dumps(meta), encoding="utf8")
        print(n, m, len(payload), flush=True)


def build(path, output):
    output.mkdir(exist_ok=True, parents=True)
    crossings = Crossings()
    crossings.apply_file(str(path))
    del crossings.seen
    graph = Network(crossings.keep)
    graph.apply_file(str(path), locations=True, idx="flex_mem")
    graph.ids.clear()
    graph.write(output)


if __name__ == "__main__":
    build(Path(sys.argv[1]), Path(sys.argv[2]))
