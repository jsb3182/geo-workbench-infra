"""지형의 동서 경계, 파일 무결성, 좌표 순서와 무자료 처리를 검증한다."""
import gzip
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import numpy as np

from scripts import korea_terrain as terrain


def decode(payload):
    raw = gzip.decompress(payload)
    return np.frombuffer(raw, "<i2").reshape(901, 901).cumsum(axis=1).astype("<i2")


class PublicTerrain(unittest.TestCase):
    def test_layout(self):
        coords = [name for x, y in terrain.SOURCES for name, _, _ in terrain.blocks(x, y)]
        self.assertEqual(len(coords), 1088)
        self.assertEqual(set(coords), {f"{x}-{y}" for x in range(496, 530) for y in range(128, 160)})

    def test_hgt(self):
        raw = np.zeros((3601, 3601), dtype=">i2")
        raw[0, :4] = [1936, -32768, -2500, 0]
        raw[1, 0] = 321
        grid = terrain.unpack(gzip.compress(raw.tobytes(), compresslevel=1))
        tile = grid[:901, :901]
        np.testing.assert_array_equal(tile, raw[:901, :901])
        payload = terrain.pack(tile)
        np.testing.assert_array_equal(decode(payload), raw[:901, :901])
        self.assertEqual(payload, terrain.pack(tile))

    def test_invalid(self):
        for data in (b"invalid", gzip.compress(b"short"), gzip.compress(bytes(3601**2 * 2 + 1))):
            with self.assertRaises((ValueError, OSError)):
                terrain.unpack(data)

    def test_land(self):
        # 내륙과 바다의 높이를 유지하며 양수인 표면만 1m 단위로 반올림한다.
        src = np.array([[11, 0, -4, -4, -3, -32768, 2], [8]*7], dtype=">i2")
        dem = np.array([[400, 2.8, 0, -2, 0.1, 5]], dtype="float32")
        self.assertEqual(terrain.supplement(src, dem), 2)
        np.testing.assert_array_equal(src, [[11, 3, -4, -4, 1, -32768, 2], [8]*7])
        for bad in (np.nan, np.inf, 5000):
            dem[0, 0] = bad
            with self.assertRaises(ValueError):
                terrain.supplement(src, dem)

    def test_neighbors(self):
        # 남동쪽 한 장에만 보충 자료가 있어도 4개 원본의 공유 꼭짓점은 같다.
        def blank():
            return np.full((3, 3), -4, dtype=">i2")

        sw, se, nw, ne = [blank() for _ in range(4)]
        terrain.supplement(se, np.array([[11, 5], [6, 9]], dtype="float32"))
        south = terrain.share_edges({125: sw, 126: se}, {})
        terrain.share_edges({125: nw, 126: ne}, south)
        self.assertEqual([sw[0, -1], se[0, 0], nw[-1, -1], ne[-1, 0]], [11]*4)
        np.testing.assert_array_equal(sw[:, -1], se[:, 0])
        np.testing.assert_array_equal(nw[-1, :], sw[0, :])
        np.testing.assert_array_equal(ne[-1, :], se[0, :])
        np.testing.assert_array_equal(nw[:, -1], ne[:, 0])
        self.assertEqual(ne[-1, 1], 5)
        self.assertEqual(sw[1, -1], 6)

    def test_cog_header(self):
        for bad in (b"", b"invalid", b"II", b"MM\x00*"):
            with self.assertRaises(ValueError):
                terrain.read_cog(bad, 126, 37)

    def test_cog(self):
        from rasterio.io import MemoryFile
        from rasterio.transform import from_origin
        step = 1/3600
        with MemoryFile() as mem:
            with mem.open(driver="GTiff", width=3600, height=3600, count=1, dtype="float32",
                          crs="EPSG:4326", compress="deflate", tiled=True, blockxsize=1024, blockysize=1024,
                          transform=from_origin(126-step/2, 38+step/2, step, step)) as image:
                image.write(np.array([[11.48]], dtype="float32"), 1, window=((2187, 2188), (2297, 2298)))
            data = mem.read()
        self.assertAlmostEqual(float(terrain.read_cog(data, 126, 37)[2187, 2297]), 11.48, places=4)
        with self.assertRaises(ValueError):
            terrain.read_cog(data, 127, 37)
        with self.assertRaises(ValueError):
            terrain.read_cog(b"invalid", 126, 37)

    def test_catalog(self):
        with patch.object(terrain, "download", return_value=(b"partial", "")):
            with self.assertRaises(ValueError):
                terrain.catalog()
            with self.assertRaises(ValueError):
                terrain.copernicus(126, 37)

    @patch.object(terrain, "catalog", return_value=set())
    @patch.object(terrain, "RAW_DIGEST", hashlib.sha256(b"").hexdigest())
    @patch.object(terrain, "ETAG_DIGEST", hashlib.sha256(b"").hexdigest())
    def test_cache(self, _catalog):
        grid = np.zeros((3601, 3601), dtype=">i2")
        grid[900, 0], grid[1800, 900], grid[1801, 0] = 41, 517, -36
        digest = hashlib.sha256(hashlib.sha256(grid).hexdigest().encode()).hexdigest()
        with TemporaryDirectory() as root, patch.object(terrain, "SOURCES", [(127, 37)]), \
                patch.object(terrain, "fetch", return_value=grid):
            path = Path(root) / "terrain"
            with patch.object(terrain, "SOURCE_DIGEST", digest):
                terrain.build(path)
            manifest = json.loads((path / "index.json").read_text())
            self.assertEqual(manifest["version"], 1)
            self.assertEqual(len(manifest["tiles"]), 16)

            def read(key):
                payload = (path / f"{key}.bin").read_bytes()
                self.assertEqual(manifest["tiles"][key], hashlib.sha256(payload).hexdigest())
                return decode(payload)

            a, b, c = map(read, ("508-150", "509-150", "508-149"))
            self.assertEqual([a[0, 0], a[-1, -1], c[1, 0]], [41, 517, -36])
            np.testing.assert_array_equal(a[:, -1], b[:, 0])
            np.testing.assert_array_equal(a[-1, :], c[0, :])
            with self.assertRaises(ValueError):
                terrain.build(Path(root) / "invalid")
            self.assertFalse((Path(root) / "invalid" / "index.json").exists())
