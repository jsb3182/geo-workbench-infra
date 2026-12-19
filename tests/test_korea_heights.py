"""GBHM 출처 검증, 구역 경계와 표본화 회귀 시험."""
from unittest import TestCase
from unittest.mock import patch
from pathlib import Path
import numpy as np

from scripts import korea_heights as k


class TestHeights(TestCase):
    def test_windows_and_rounding(self):
        # 파일명은 실제 GeoTIFF 경위도 범위의 중앙값이다.
        self.assertEqual(k.KEYS, [(x,y) for x in (126,130) for y in (32,36,40)])
        grid = k.HeightGrid(Path('unused'))
        class Layer:
            width = height = 44529
            transform = (0.00009, 0., 128., 0., -0.00009, 38.)
        grid.layers[(130,36)] = Layer()
        data = np.zeros((1026,1026), dtype=np.uint16)
        data[0,0],data[0,1] = 1019,1993
        with patch.object(grid, '_window', return_value=data):
            result = grid.sample(np.array([128.00001,128.0001,128.002,129.5]),np.array([37.99999,37.99999,37.99999,34.5]))
        np.testing.assert_allclose(result, [10.2,19.9,0.,0.])

    def test_invalid_and_empty(self):
        grid=k.HeightGrid(Path('unused'))
        self.assertEqual(grid.sample([],[]).size,0)
        self.assertEqual(grid.sample([123.,130.,np.nan],[35.,50.,35.]).tolist(),[0.,0.,0.])
        with self.assertRaises(ValueError):
            grid.sample([130],[35,36])

    def test_cells(self):
        cells = np.array([199, 200, 1239, 30000, 30001, 65535], dtype=np.uint16)
        np.testing.assert_allclose(k.estimate(cells),[0, 2, 12.4, 300, 0, 0])

    def test_digest(self):
        with self.assertRaises(ValueError):
            k.check_file(126,1,'abc')
        for lon,(size,value) in k.ARCHIVES.items():
            k.check_file(lon,size,value)
            self.assertRegex(value, '^[a-f0-9]{32}$')
