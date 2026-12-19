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

    def test_cache(self):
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
