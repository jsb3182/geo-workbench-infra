"""공개 도로 그래프의 통행 방향·단위·분할 파일을 검증한다."""
from pathlib import Path
from tempfile import TemporaryDirectory
import gzip
import struct
import unittest
import json

from scripts.roads import direction, build


class PublicRoads(unittest.TestCase):
    def test_access(self):
        for extra, expected in [({}, 2), ({"oneway": "-1"}, -1), ({"junction": "roundabout"}, 1),
                                ({"access": "private"}, 0), ({"motor_vehicle": "no"}, 0)]:
            self.assertEqual(direction({"highway": "secondary", **extra}), expected)
        self.assertEqual(direction({"highway": "footway"}), 0)

    def test_distances(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            path = root / "sample.osm"
            path.write_text("""<osm version="0.6">
              <node id="1" lat="37" lon="127"/><node id="2" lat="37.001" lon="127"/>
              <node id="3" lat="37.002" lon="127"/>
              <way id="1"><nd ref="1"/><nd ref="2"/><nd ref="3"/>
              <tag k="highway" v="primary"/><tag k="oneway" v="yes"/></way></osm>""")
            build(path, root)
            meta = json.loads((root / "index.json").read_text())
            raw = gzip.decompress(b"".join((root / f"{i}.bin").read_bytes() for i in range(meta["parts"])))
            data = struct.unpack(f"<{len(raw)//4}I", raw)
            self.assertEqual(data[:2], (3, 2))
            self.assertEqual(data[8:14], (0, 1, 2, 2, 1, 2))
            self.assertAlmostEqual(sum(data[-2:]) / 10, 222.4, delta=1)
