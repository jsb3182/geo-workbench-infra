"""Skadi 격자의 해안 저지대를 Copernicus GLO-30의 양수 표면으로 보충하고 0.25도 단위의 정적 파일로 만든다.

출처 https://registry.opendata.aws/terrain-tiles/
https://copernicus-dem-30m.s3.amazonaws.com/readme.html
한국 육지 USGS SRTM·GMTED2010, 해저 NOAA ETOPO1. 브이월드 자료는 사용하지 않는다.
"""
from concurrent.futures import ThreadPoolExecutor
import gzip
import hashlib
import io
from itertools import groupby
import json
from pathlib import Path
import sys
import time
from urllib.request import HTTPRedirectHandler, build_opener

import numpy as np


# 위도 32~40, 경도 124~132.5를 덮는다. 동쪽 마지막 원본은 절반만 쓴다.
SOURCES = [(x, y) for y in range(32, 40) for x in range(124, 133)]
# 각 HGT 원본을 해제한 뒤의 SHA-256(소문자 16진수)을 위 순서대로 이어 붙인 값의 SHA-256.
# 갱신 시에는 표고 범위와 결측, 이웃 1도 격자의 공유 경계를 다시 검사한다.
SOURCE_DIGEST = "dc374d19166f40d05db0bce86d2988742f993522ce109662d055ddb3306efee8"
MB = 1024**2
COG_ROOT = "https://copernicus-dem-30m.s3.amazonaws.com/"
# 한국 범위의 공개 타일 이름 49개와 남서→북동 순서의 S3 객체 식별자 목록을 고정한다.
CATALOG_DIGEST = "a56ec955b149dada343dcb8396630dcd69bd36ffc45e3703d5d4ba340652f823"
ETAG_DIGEST = "998bcb21a7d3c192f52ee37e30542aafb05b265482b9bc3d57fa8e8dd6f38907"
RAW_DIGEST = "ca9c781ffb0651e9540d6a2964a79262fa75fc5078f3b9a94446e9519d1e15c9"
SONGDO_DIGEST = "f530dd28308ecd6c5ceb0405dc1ffb7113bcafdec30d023de50f16dc433a274f"


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise ValueError("공개 지형 원본 주소 변경 확인 필요")


def unpack(payload):
    # 최대 3,601²개의 정수만 읽고 잘림·초과 및 gzip 무결성 오류를 거부한다.
    size = 3601 ** 2 * 2
    with gzip.GzipFile(fileobj=io.BytesIO(payload)) as stream:
        raw = stream.read(size + 1)
    if len(raw) != size:
        raise ValueError("지형 원본 격자 크기 확인 필요")
    return np.frombuffer(raw, ">i2").reshape(3601, 3601)


def download(url, limit):
    for attempt in range(4):
        try:
            with build_opener(NoRedirect).open(url, timeout=50) as response:
                size = response.headers.get("Content-Length")
                if response.status != 200 or not size or not 0 < int(size) <= limit:
                    raise ValueError("공개 지형 원본 응답 크기 확인 필요")
                payload = response.read(limit + 1)
                if len(payload) != int(size):
                    raise EOFError("공개 지형 원본 잘림")
                return payload, response.headers.get("ETag", "").strip('"')
        except (OSError, EOFError):
            if attempt == 3:
                raise
            time.sleep(2 ** attempt)


def fetch(x, y):
    url = f"https://s3.amazonaws.com/elevation-tiles-prod/skadi/N{y}/N{y}E{x}.hgt.gz"
    return unpack(download(url, 24*MB)[0])


def name(x, y):
    return f"Copernicus_DSM_COG_10_N{y}_00_E{x}_00_DEM"


def catalog():
    data, _ = download(COG_ROOT + "tileList.txt", 2*MB)
    published = set(data.decode("ascii").splitlines())
    keys = {k for k in SOURCES if name(*k) in published}
    listing = "\n".join(sorted(name(*k) for k in keys))
    if hashlib.sha256(listing.encode()).hexdigest() != CATALOG_DIGEST:
        raise ValueError("한국 GLO-30 제공 범위 변경 확인 필요")
    return keys


def read_cog(payload, x, y):
    if not payload.startswith(b"II*\x00"):
        raise ValueError("GLO-30 원본 형식 확인 필요")
    # HGT 경계·무결성 검사는 GeoTIFF 판독과 독립적으로 사용할 수 있다.
    from rasterio.io import MemoryFile
    with MemoryFile(payload) as mem, mem.open(driver="GTiff") as src:
        # 셀의 중심이 북서쪽 정각에서 시작한다. 반 칸 이동한 자료는 사용하지 않는다.
        step = 1/3600
        expected = (step, 0, x-step/2, 0, -step, y+1+step/2)
        if (src.shape != (3600, 3600) or src.dtypes != ("float32",) or src.block_shapes != [(1024, 1024)]
                or src.crs is None or src.crs.to_epsg() != 4326 or src.nodata is not None
                or not np.allclose(src.transform[:6], expected, rtol=0, atol=1e-10)):
            raise ValueError("GLO-30 크기 또는 좌표 확인 필요")
        return src.read(1)


def copernicus(x, y):
    tile = name(x, y)
    data, etag = download(f"{COG_ROOT}{tile}/{tile}.tif", 56*MB)
    checksum = hashlib.sha256(data).hexdigest()
    if len(etag) != 32 or (x == 126 and y == 37 and checksum != SONGDO_DIGEST):
        raise ValueError("GLO-30 원본 해시 확인 필요")
    return read_cog(data, x, y), etag, checksum


def supplement(grid, dem):
    if not (-4000 <= dem.min() <= dem.max() <= 4000):
        raise ValueError("GLO-30 표고 범위 확인 필요")
    # 동·남쪽 중복 경계가 없는 GLO-30 격자와 일치하는 부분만 보충한다.
    # 정수 미터 저장 시 작은 양수가 다시 바다로 분류되지 않도록 1m부터 쓴다.
    src = grid[:-1, :-1]
    mask = (src <= 0) & (src != -32768) & (dem > 0)
    src[mask] = np.maximum(1, np.rint(dem[mask]))
    return np.count_nonzero(mask)


def share_edges(row, south):
    # 남쪽 이웃의 첫 행, 동쪽 이웃의 첫 열에 공유점이 있다.
    # 남쪽 행을 먼저 채워 네 장의 공유점도 남동쪽 원본 값으로 맞춘다.
    for x, grid in row.items():
        if x in south:
            grid[-1] = south[x]
    for x, grid in row.items():
        if x+1 in row:
            grid[:, -1] = row[x+1][:, 0]
    return {x: grid[0].copy() for x, grid in row.items()}


def blocks(x, y):
    for row in range(4):
        for col in range(2 if x == 132 else 4):
            # 경위도 키는 남서쪽 기준, HGT의 첫 행은 북쪽이다.
            yield f"{x*4+col}-{y*4+3-row}", row * 900, col * 900


def pack(tile):
    # 첫 열은 절대 표고, 이후는 앞 열과의 차를 16비트로 순환 저장한다.
    # -32768(무자료)과 음의 해저 표고도 원형 그대로 복구된다.
    out = tile.astype("<i2")
    out[:, 1:] -= out[:, :-1]
    return gzip.compress(out.tobytes(), compresslevel=4, mtime=0)


def build(output):
    # 부분 생성물이 정상 캐시로 읽히지 않도록 새 폴더에 최종 색인을 마지막으로 기록한다.
    output.mkdir(parents=True)

    available = catalog()

    def convert(key):
        grid = fetch(*key)
        checksum = hashlib.sha256(grid).hexdigest()
        grid = grid.copy()
        etag = raw = ""
        count = 0
        if key in available:
            dem, etag, raw = copernicus(*key)
            count = supplement(grid, dem)
            if key == (126, 37) and grid[2187, 2297] != 11:
                raise ValueError("송도 표본 보충 확인 필요")
        return key[0], grid, checksum, etag, raw, count

    def write(item):
        x, grid = item
        files = {}
        for name, i, j in blocks(x, y):
            data = pack(grid[i:i+901, j:j+901])
            (output / f"{name}.bin").write_bytes(data)
            files[name] = hashlib.sha256(data).hexdigest()
        return files

    tiles, south = {}, {}
    digest, etags, raw_hash = hashlib.sha256(), hashlib.sha256(), hashlib.sha256()
    changed = 0
    with ThreadPoolExecutor(max_workers=4) as pool:
        # 위도 1도씩만 보관한다. 병렬 작업의 완료 순서와 관계없이 원본 순으로 검증한다.
        for y, keys in groupby(SOURCES, key=lambda k: k[1]):
            row = {}
            for x, grid, checksum, etag, raw, count in pool.map(convert, keys):
                digest.update(checksum.encode("ascii"))
                etags.update(etag.encode("ascii"))
                raw_hash.update(raw.encode("ascii"))
                row[x] = grid
                changed += count
            south = share_edges(row, south)
            for parts in pool.map(write, row.items()):
                tiles.update(parts)
    if digest.hexdigest() != SOURCE_DIGEST or etags.hexdigest() != ETAG_DIGEST or raw_hash.hexdigest() != RAW_DIGEST:
        raise ValueError("공개 지형 원본이 변경됐습니다. 출처와 경계 검증 후 갱신하세요.")
    print("GLO-30 원본 수·보충점 수·전체 SHA-256 목록의 SHA-256", len(available), changed, raw_hash.hexdigest())
    (output / "index.json").write_text(json.dumps({"version": 1, "tiles": tiles, "credit": (
        "Mapzen Terrain Tiles / USGS SRTM / GMTED2010 / NOAA ETOPO1. "
        "produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved."
    )}, sort_keys=True), encoding="utf8")


if __name__ == "__main__":
    build(Path(sys.argv[1]))
