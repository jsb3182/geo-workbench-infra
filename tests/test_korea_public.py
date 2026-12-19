"""전국 건물의 공개 출처·높이·배포 경계를 합성 입력으로 검증한다."""
import gzip
import json
from pathlib import Path
import tempfile
import unittest

import numpy as np
import pyarrow as pa
import shapely as s
from scripts import korea_public as public


def records():
    rows = []
    for i in range(9):
        lon = 129.36 + .00025*i if i != 7 else 130.1
        box = s.box(lon, 36.02, lon+.0001, 36.0201)
        rows.append(dict(geometry=s.to_wkb(box), num_floors=5 if i == 1 else None,
                         height=12.75 if i == 0 else None, is_underground=i == 5,
                         sources=[{'property': '', 'dataset': 'OpenStreetMap' if i < 2 else
                                  'doi:10.5281/zenodo.8174931'}]))
    rows[4]['geometry'] = s.to_wkb(s.Point(129.36, 36.02))
    rows[6]['geometry'] = None
    rows[8]['geometry'] = s.to_wkb(s.Polygon([(129.36, 36.02), (129.361, 36.021),
                                          (129.36, 36.021), (129.361, 36.02), (129.36, 36.02)]))
    return pa.Table.from_pylist(rows)


class Heights:
    def sample(self, lon, lat):
        return np.where(lon < 129.3607, 13.2, 0)


class National(unittest.TestCase):
    def test_release(self):
        release='2026-12-16.0'
        prefix=public.host+'release/'+release+'/theme=buildings/type=building/'
        obj=dict(href=prefix+'part-00497-'+'a'*8+('-'+'b'*4)*3+'-'+'c'*12+'-c000.zstd.parquet')
        obj['file:size']=530000000
        self.assertEqual(public.asset(release,obj)[0],obj['href'])
        for url in ['http://example.com',obj['href']+'?args',prefix+'../x',prefix+'x/abc']:
            with self.assertRaises(ValueError):
                public.asset(release,dict(obj,href=url))
        with self.assertRaises(ValueError):
            public.asset(release,{**obj,'file:size':10**10})

    def test_boundary(self):
        bounds=s.union(s.box(124.4,33,128,38.6),s.box(127,37,132.1,37.6))
        bounds=s.union(bounds,s.box(128,35,130,36.1))
        self.assertEqual(public.verified_area([bounds]),bounds)
        for rows in ([],[bounds,bounds],[s.box(125,33,130.95,38.6)],[s.box(100,10,150,50)]):
            with self.assertRaises(ValueError):
                public.verified_area(rows)

    def test_priority(self):
        rows=list(public.convert(records(),s.box(129,36,130,37),Heights()))
        self.assertEqual([(r[0],r[1],r[3],r[4]) for r in rows],
                         [(12.75,0,0,0),(0,5,0,0),(0,0,1,13.2),(0,0,1,0)])
        self.assertTrue(all(row[2][0][:2]==row[2][0][-2:] for row in rows))

    def test_tile(self):
        with tempfile.TemporaryDirectory() as d:
            path=Path(d)/'cache'
            src=public.convert(records(),s.box(129,36,130,37),Heights())
            info=public.write(src,path,'2026-12-16.0')
            self.assertEqual(info['version'],2)
            self.assertEqual(info['count'],4)
            self.assertEqual(info['heights'],dict(record=1,floors=1,satellite=1,assumed=1))
            self.assertEqual(info['footprints'],dict(osm=2,eastAsia=2,overture=0))
            rows=json.loads(gzip.decompress((path/'1293-360.bin').read_bytes()))
            self.assertEqual(rows[2][4:],[1,13.2])
            self.assertEqual(len(rows),4)

    def test_zero(self):
        with tempfile.TemporaryDirectory() as d, self.assertRaises(ValueError):
            public.write([],Path(d)/'empty','2026-12-16.0')
