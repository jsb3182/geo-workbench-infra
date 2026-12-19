"""Overture Maps 건물과 공개 높이 추정치를 한국 범위의 정적 타일로 만든다."""
import gzip
import hashlib
import io
import json
from pathlib import Path
import re
import sys
import tempfile
import time
from urllib.request import HTTPRedirectHandler, build_opener
from http.client import HTTPException

import numpy as np
import pyarrow.parquet as pq
import shapely as geom
from scripts.korea_buildings import MAX_RAW, MAX_COMPRESSED, tiles_for

host = 'https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/'
stac = 'https://stac.overturemaps.org/'
MB = 1024**2


class Direct(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise ValueError('원본 주소가 변경됐습니다.')


def read(url, limit, target=None):
    for attempt in range(5):
        sink = io.BytesIO() if target is None else target.open('wb')
        try:
            with sink, build_opener(Direct).open(url, timeout=80) as response:
                if response.status != 200 or int(response.headers.get('Content-Length') or 0) > limit:
                    raise ValueError('원본 응답 오류')
                while chunk := response.read(MB):
                    if sink.tell()+len(chunk) > limit:
                        raise ValueError('원본 용량 초과')
                    sink.write(chunk)
                if target is None:
                    return sink.getvalue()
                if sink.tell() != limit:
                    raise OSError('원본 파일 길이 불일치')
                return
        except (OSError, HTTPException):
            if attempt == 4:
                raise
            time.sleep(2**attempt)


def verified_area(rows):
    if len(rows) != 1:
        raise ValueError('한국 추출 경계 개수 확인 필요')
    area, = rows
    west, south, east, north = area.bounds
    if (not area.is_valid or not (124 <= west < 125 and 32 < south < 33.2
            and 131.86 < east < 132.5 and 38.4 < north < 39)
            or not 12 < area.area < 26 or not geom.contains_xy(area,
                [131.86957, 126.53, 130.90, 126.98, 129.36], [37.23991, 33.5, 37.48, 37.57, 36.02]).all()):
        raise ValueError('한국 범위 확인 필요')
    geom.prepare(area)
    return area


def national_rows(file):
    for group in range(file.num_row_groups):
        rg = file.metadata.row_group(group)

        def stat(name):
            return rg.column(file.schema.names.index(name)).statistics

        # 나라 전체가 들어갈 수 있는 묶음에서만 경계를 읽는다.
        if (stat('subtype').min <= 'country' <= stat('subtype').max
                and stat('country').min <= 'KR' <= stat('country').max
                and stat('xmin').min < 125 and stat('xmax').max > 131.86
                and stat('ymin').min < 33.2 and stat('ymax').max > 38.4):
            data = file.read_row_group(group, columns=['subtype','country','is_territorial'])
            for i, row in enumerate(data.to_pylist()):
                if row['subtype']=='country' and row['country']=='KR' and row['is_territorial']:
                    raw = file.read_row_group(group, columns=['geometry'])['geometry'][i].as_py()
                    if len(raw) > 10*MB:
                        raise ValueError('한국 경계 크기 확인 필요')
                    yield geom.from_wkb(raw)


def boundary(items, release):
    from pyarrow import fs
    bucket = fs.S3FileSystem(anonymous=True, region='us-west-2', connect_timeout=12, request_timeout=60)
    rows = []
    for item in items:
        b = item['bbox']
        if (item['collection']=='division_area' and b['xmin'] < 128 < b['xmax']
                and b['ymin'] < 36 < b['ymax']):
            url, size = asset(release, item['assets']['aws'], divisions=True)
            with bucket.open_input_file('overturemaps-us-west-2/'+url[len(host):]) as stream:
                if stream.size() != size:
                    raise ValueError('경계 파일 길이 불일치')
                with pq.ParquetFile(stream) as file:
                    rows.extend(national_rows(file))
    return verified_area(rows)


def asset(release, data, divisions=False):
    url, size = data['href'], data['file:size']
    layer = 'divisions/type=division_area' if divisions else 'buildings/type=building'
    prefix = host+'release/'+release+'/theme='+layer+'/'
    if (not url.startswith(prefix) or not re.fullmatch(
            r'part-\d{5}-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}-c\d{3}\.zstd\.parquet', url[len(prefix):])
            or type(size) is not int or not 0 < size <= 1024*MB):
        raise ValueError('배포 경로나 크기 확인 필요')
    return url, size


def catalog():
    release = json.loads(read(stac+'catalog.json', 2*MB))['latest']
    if not re.fullmatch(r'20\d\d-\d{2}-\d{2}\.\d{1,2}', release):
        raise ValueError('건물 버전 오류')
    raw = read(stac+release+'/collections.parquet', 4*MB)
    items = pq.read_table(io.BytesIO(raw), columns=['collection','bbox','assets']).to_pylist()
    area = boundary(items, release)
    west, south, east, north = area.bounds
    sources = []
    for item in items:
        b = item['bbox']
        if (item['collection']=='building' and b['xmin'] < east and b['xmax'] > west
                and b['ymin'] < north and b['ymax'] > south):
            sources.append(asset(release, item['assets']['aws']))
    if not 1 <= len(sources) <= 16 or len(set(sources)) != len(sources) or sum(n for _,n in sources) > 6*1024*MB:
        raise ValueError('한국 범위의 원본 개수 또는 크기 확인 필요')
    print('Overture', release, '원본 수', len(sources), flush=True)
    return release, sorted(sources), area


def tags(row):
    # Overture는 중첩 외곽을 이미 통합한다. 속성 제공자와 외곽 제공자를 분리한다.
    base = next((s['dataset'] for s in row if s.get('property') in ('',None,'/','/geometry')), '') if row else ''
    return 0 if base=='OpenStreetMap' else 1 if base=='doi:10.5281/zenodo.8174931' else 2


def convert(batch, area, grid):
    # 낱개 WKB를 파이썬 객체로 반복 변환하지 않고 한 묶음씩 벡터 연산한다.
    shapes = geom.from_wkb(batch['geometry'].to_numpy(zero_copy_only=False))
    flags = batch['is_underground'].to_numpy(zero_copy_only=False)
    use = np.flatnonzero((flags != True) & ~geom.is_missing(shapes))
    shapes, parent = geom.get_parts(shapes[use], return_index=True)
    use = use[parent]
    ok = (geom.get_type_id(shapes)==3) & ~geom.is_empty(shapes)
    shapes, use = shapes[ok], use[ok]
    if not len(shapes):
        return
    points = geom.point_on_surface(shapes)
    x, y = geom.get_x(points), geom.get_y(points)
    take = geom.contains_xy(area, x, y) & geom.is_valid(shapes)
    if not take.any():
        return
    shapes, use = shapes[take], use[take]
    x, y = x[take], y[take]
    values = batch['height'].to_numpy(zero_copy_only=False)[use].astype(float)
    floors = batch['num_floors'].to_numpy(zero_copy_only=False)[use].astype(float)
    values = np.where((values >= .5) & (values <= 1000), np.round(values,2), 0)
    floors = np.where((floors >= 1) & (floors <= 200) & (floors==np.floor(floors)),floors,0)
    missing = (values==0) & (floors==0)
    estimates = np.zeros(len(values))
    if missing.any():
        z = grid.sample(x[missing], y[missing])
        estimates[missing] = np.where((z >= 2) & (z <= 300), z, 0)
    sources = batch['sources'].to_pylist()
    _, coords, (ring, face) = geom.to_ragged_array(shapes, include_z=False)
    coords = np.rint(coords*1e6).astype(np.int64)
    for i, idx in enumerate(use):
        rings = [coords[ring[j]:ring[j+1]].ravel().tolist() for j in range(face[i],face[i+1])]
        yield float(values[i]), int(floors[i]), rings, tags(sources[idx]), round(float(estimates[i]),1)


def records(sources, area, grid):
    columns = ['geometry','height','num_floors','is_underground','sources.list.element.property',
               'sources.list.element.dataset']
    with tempfile.TemporaryDirectory() as tmp:
        for i, (url, size) in enumerate(sources):
            path = Path(tmp)/'source.parquet'
            read(url, size, path)
            with path.open('rb') as f:
                print('건물 원본', i+1, hashlib.file_digest(f, 'sha256').hexdigest(), flush=True)
            with pq.ParquetFile(path) as file:
                if file.metadata.num_rows > 12_000_000:
                    raise ValueError('건물 원본 행 수 확인 필요')
                for batch in file.iter_batches(columns=columns, batch_size=32768):
                    yield from convert(batch, area, grid)
            path.unlink()


def write(rows, output, release):
    tiles = {}
    count = skipped = total = 0
    heights = dict(record=0, floors=0, satellite=0, assumed=0)
    footprints = dict(osm=0, eastAsia=0, overture=0)
    for height, levels, rings, source, estimate in rows:
        keys = tiles_for(rings)
        if not keys:
            skipped += 1
            continue
        count += 1
        heights['record' if height else 'floors' if levels else 'satellite' if estimate else 'assumed'] += 1
        footprints[('osm','eastAsia','overture')[source]] += 1
        item = json.dumps([count,height,levels,rings,source,estimate], separators=(',',':')).encode()
        for key in keys:
            buf = tiles.setdefault(key, bytearray())
            buf.extend(b',' if buf else b'[')
            buf.extend(item)
            total += len(item)+1
            if len(buf)+1 > MAX_RAW or total > 3800*MB:
                raise ValueError('건물 타일 압축 전 용량 초과')
    if not count:
        raise ValueError('건물 누락')
    output.mkdir(parents=True)
    info = dict(version=2, count=count, skipped=skipped, tiles={}, release=release, heights=heights,
                footprints=footprints, license='ODbL 1.0', source='Overture Maps Foundation / © OpenStreetMap contributors / Overture Divisions',
                shapeCredit='Shi et al., East Asian buildings, doi:10.5281/zenodo.8174931 (CC BY 4.0)',
                heightCredit='Chen et al., GBHM 10 m, doi:10.5281/zenodo.13285155 (CC BY 4.0)')
    compressed = 0
    for key in sorted(tiles):
        buf = tiles.pop(key)
        buf.extend(b']')
        data = gzip.compress(buf, compresslevel=5, mtime=0)
        compressed += len(data)
        if len(data) > MAX_COMPRESSED or compressed > 900*MB:
            raise ValueError('건물 타일 압축 크기 초과')
        (output/(key+'.bin')).write_bytes(data)
        info['tiles'][key] = hashlib.sha256(data).hexdigest()
    (output/'index.json').write_text(json.dumps(info, separators=(',',':')), encoding='utf8')
    return info


if __name__ == '__main__':
    from scripts.korea_heights import HeightGrid
    release, sources, area = catalog()
    with HeightGrid(Path(sys.argv[1])) as grid:
        result = write(records(sources, area, grid), Path(sys.argv[2]), release)
    print('건물 타일',len(result.pop('tiles')),result)
