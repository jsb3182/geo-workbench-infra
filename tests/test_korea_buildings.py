"""합성 OSM으로 타일 경계·내부 링·단위·무결성과 배포 한도를 점검한다."""
import gzip
import hashlib
import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import osmium
from scripts import korea_buildings as kb


def source():
    # 두 경계를 넘는 단일 건물과 안뜰이 있는 별도 건물이다.
    points = [(126.9999, 37.4999), (127.0001, 37.4999), (127.0001, 37.5001),
              (126.9999, 37.5001), (127.002, 37.502), (127.006, 37.502),
              (127.006, 37.506), (127.002, 37.506), (127.003, 37.503),
              (127.005, 37.503), (127.005, 37.505), (127.003, 37.505)]
    tags = '<tag k="building" v="yes"/>'
    nodes = ''.join(f'<node id="{i}" lon="{x}" lat="{y}"/>' for i, (x, y) in enumerate(points, 1))

    def way(id_, start, attrs=''):
        refs = ''.join(f'<nd ref="{start + n}"/>' for n in [0, 1, 2, 3, 0])
        return f'<way id="{id_}">{refs}{attrs}</way>'

    ways = way(1, 1, tags + '<tag k="height" v="13.5 m"/><tag k="building:levels" v="4"/>'
                           '<tag k="name" v="private"/><tag k="addr:street" v="not-shared"/>')
    ways += way(2, 5) + way(3, 9) + way(4, 1, '<tag k="building" v="no"/>')
    relation = ('<relation id="5"><member type="way" ref="2" role="outer"/>'
                '<member type="way" ref="3" role="inner"/><tag k="type" v="multipolygon"/>'
                + tags + '</relation>')
    return osmium.io.FileBuffer(f'<osm version="0.6">{nodes}{ways}{relation}</osm>'.encode(), 'osm')


class KoreaBuildings(unittest.TestCase):
    def test_tiles(self):
        with TemporaryDirectory() as tmp:
            dest = Path(tmp) / 'buildings'
            kb.build(source(), dest)
            index = json.loads((dest / 'index.json').read_bytes())
            self.assertEqual((index['version'], index['count'], index['skipped']), (1, 2, 0))
            self.assertEqual(set(index['tiles']), {'1269-374', '1269-375', '1270-374', '1270-375'})
            results = {}
            for tile, sha in index['tiles'].items():
                raw = (dest / (tile + '.bin')).read_bytes()
                self.assertEqual(hashlib.sha256(raw).hexdigest(), sha)
                data = gzip.decompress(raw)
                self.assertNotIn(b'private', data)
                self.assertNotIn(b'not-shared', data)
                results[tile] = json.loads(data)
            first, second = sorted(results['1270-375'], key=lambda r: -r[1])
            for tile in ['1269-374', '1269-375', '1270-374']:
                self.assertEqual(results[tile], [first])
            self.assertNotEqual(first[0], second[0])
            self.assertEqual(first[1:3], [13.5, 4])
            self.assertEqual(second[1:3], [0, 0])
            self.assertEqual(len(second[3]), 2)
            self.assertEqual(min(first[3][0][::2]), 126999900)
            for ring in first[3] + second[3]:
                self.assertEqual(ring[:2], ring[-2:])
                self.assertEqual(len(ring), 10)
                self.assertTrue(all(type(v) is int for v in ring))

    def test_units(self):
        self.assertEqual(kb.dimensions({'height': '1000', 'building:levels': '200'}), (1000, 200))
        self.assertEqual(kb.dimensions({'height': '0.5 m', 'building:levels': '1'}), (0.5, 1))
        for invalid in ['NaN', 'inf', '201m;2m', '-2', '0', '1e3', '3층', '1001', '0.45']:
            self.assertEqual(kb.dimensions({'height': invalid, 'building:levels': invalid}), (0, 0))

    def test_geometry_guard(self):
        square = [126999999, 37500000, 127000001, 37500000, 127000001, 37500002,
                  126999999, 37500002, 126999999, 37500000]
        self.assertTrue(kb.tiles_for([square]))
        self.assertFalse(kb.tiles_for([]))
        for bad in [square[:-2], [127000000, 37500000] * 4, square * 241,
                    square[:2] + [127050000] + square[3:], [120000000] + square[1:]]:
            self.assertFalse(kb.tiles_for([bad]))
        self.assertFalse(kb.tiles_for([square] * 41))

    def test_limits(self):
        for attr in ('MAX_RAW', 'MAX_COMPRESSED', 'MAX_TOTAL'):
            with self.subTest(attr=attr), TemporaryDirectory() as tmp, patch.object(kb, attr, 1):
                with self.assertRaises(ValueError):
                    kb.build(source(), Path(tmp))
                self.assertFalse((Path(tmp) / 'index.json').exists())

    def test_reject_empty(self):
        with TemporaryDirectory() as tmp, self.assertRaises(ValueError):
            kb.build(osmium.io.FileBuffer(b'<osm version="0.6"></osm>', 'osm'), Path(tmp))
