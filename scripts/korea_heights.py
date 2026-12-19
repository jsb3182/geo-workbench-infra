"""공개 GBHM 10m 높이 자료의 국내 범위만 임시 해제하고 건물 내부 대표점에서 표본화한다.

Chen 외, https://doi.org/10.5281/zenodo.13285155 (CC BY 4.0).
위성 기반 높이 추정값이다. 원본 정수 단위를 m로 바꾸고 0.1m로 반올림한다.
"""
from functools import lru_cache
import hashlib
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
from urllib.request import HTTPRedirectHandler, Request, build_opener

import numpy as np

# Zenodo가 제공한 파일별 바이트 수와 오류 검사용 체크섬이다. 다운로드는 고정 HTTPS 주소만 허용한다.
ARCHIVES = {
    126: (381464116, "316d830baf3e2e56" "358e3b5e48dcd0f7"),
    130: (192424174, "711b66c539006644" "c4589a71755d13b7"),
}
KEYS = [(x, y) for x in ARCHIVES for y in (32, 36, 40)]
BLOCK = 1024


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise ValueError("높이 자료 원본 주소 변경 확인 필요")


def check_file(x, length, digest):
    if ARCHIVES[x] != (length, digest):
        raise ValueError("높이 자료 원본 크기 또는 체크섬 오류")


def download(x, path):
    name = f"GBH_lonA{x}.rar"
    url = "https://zenodo.org/records/13285155/files/" + name
    expected = ARCHIVES[x][0]
    for attempt in range(4):
        try:
            request = Request(url, headers={"Accept-Encoding": "identity"})
            with build_opener(NoRedirect).open(request, timeout=90) as reply, path.open("wb") as f:
                if reply.status != 200 or int(reply.headers.get("Content-Length", expected)) != expected:
                    raise ValueError("높이 원본 응답 크기 오류")
                digest = hashlib.md5(usedforsecurity=False)
                while chunk := reply.read(1 << 20):
                    if f.tell()+len(chunk) > expected:
                        raise ValueError("높이 원본 크기 초과")
                    digest.update(chunk)
                    f.write(chunk)
                check_file(x, f.tell(), digest.hexdigest())
            return
        except (OSError, ValueError):
            if attempt == 3:
                raise
            time.sleep(5 * 2**attempt)


def filename(x, y):
    return f"GBH_lonA{x}_latA{y:03}.tif"


def extract(archive, folder, x, y):
    # 압축 안의 경로를 사용하지 않는다. 지정한 파일만 stdout으로 받고 크기를 제한한다.
    name = filename(x, y)
    with (folder / name).open("xb") as out, subprocess.Popen(
        ["bsdtar", "-xOf", str(archive), name], stdout=subprocess.PIPE
    ) as p:
        while chunk := p.stdout.read(1 << 20):
            if out.tell()+len(chunk) > 256 * 1024**2:
                p.kill()
                raise ValueError("표고 격자 크기 초과")
            out.write(chunk)
        if p.wait() or not out.tell():
            raise ValueError("높이 자료 압축 해제 실패")


def estimate(data):
    # 건물 사이의 잘못된 높이 전이를 줄이기 위해 주변 화소는 사용하지 않는다.
    valid = (data >= 200) & (data <= 30000)
    return np.where(valid, np.rint(data.astype(np.float64)/10)/10, 0.)


class HeightGrid:
    def __init__(self, folder):
        self.folder = Path(folder)
        self.layers = {}
        self._window = lru_cache(maxsize=96)(self._read)

    def __enter__(self):
        import rasterio
        try:
            for x, y in KEYS:
                path = self.folder / filename(x, y)
                if not path.is_file() or path.is_symlink() or path.stat().st_size > 256 * 1024**2:
                    raise ValueError("높이 파일 오류")
                src = rasterio.open(path, driver="GTiff")
                self.layers[x, y] = src
                a, b, west, d, e, north = src.transform[:6]
                # 원본 파일의 경위도 표기는 실제 GeoTIFF 중심이다. 타일 위치와 해상도를 대조한다.
                if (src.dtypes != ("uint16",) or src.nodata != 0 or not src.crs or
                        src.crs.to_epsg() != 4326 or not 44527 <= src.width <= 44531 or
                        not 44527 <= src.height <= 44531 or b or d or
                        not np.allclose([a,e],[8.98315284e-5,-8.98315284e-5],rtol=0,atol=1e-10) or
                        abs(west-(x-2)) > .0002 or abs(north-(y+2)) > .0002):
                    raise ValueError("높이 격자의 좌표·단위 또는 범위 오류")
        except Exception:
            self.__exit__()
            raise
        return self

    def __exit__(self, *args):
        self._window.cache_clear()
        for src in self.layers.values():
            src.close()
        self.layers.clear()

    def _read(self, key, bx, by):
        src = self.layers[key]
        col, row = bx * BLOCK, by * BLOCK
        return src.read(1, window=((row,min(src.height,row+BLOCK)),(col,min(src.width,col+BLOCK))))

    def sample(self, lons, lats):
        xs, ys = np.asarray(lons, dtype=float), np.asarray(lats, dtype=float)
        if xs.ndim != 1 or xs.shape != ys.shape:
            raise ValueError("경도와 위도 배열 확인 필요")
        result = np.zeros(xs.size, dtype=np.float64)
        for (x,y), src in self.layers.items():
            idx = np.flatnonzero((xs >= x-2) & (xs < x+2) & (ys >= y-2) & (ys < y+2))
            if not idx.size:
                continue
            a, _, west, _, e, north = src.transform[:6]
            col = np.floor((xs[idx]-west)/a).astype(np.int32)
            row = np.floor((ys[idx]-north)/e).astype(np.int32)
            ok = (col >= 0) & (row >= 0) & (col < src.width) & (row < src.height)
            idx, col, row = idx[ok], col[ok], row[ok]
            if not idx.size:
                continue
            # 대표점을 파일 창 순으로 모아서 읽어 요청마다 거대한 GeoTIFF를 다시 풀지 않는다.
            code = row//BLOCK * 64 + col//BLOCK
            order = np.argsort(code, kind="stable")
            for items in np.split(order, np.flatnonzero(np.diff(code[order]))+1):
                by, bx = divmod(int(code[items[0]]),64)
                data = self._window((x,y), bx, by)
                result[idx[items]] = estimate(data[row[items] % BLOCK, col[items] % BLOCK])
        return result


def build(folder):
    temp = Path(os.environ["RUNNER_TEMP"]).resolve(strict=True)
    if folder.parent.resolve(strict=True) != temp or folder.name != "heights":
        raise ValueError("실행기 임시 폴더에서만 생성 가능")
    folder.mkdir()
    with TemporaryDirectory(dir=temp) as scratch:
        archive = Path(scratch) / "height.rar"
        for x in ARCHIVES:
            download(x, archive)
            for lon, lat in KEYS:
                if lon == x:
                    extract(archive, folder, lon, lat)
    with HeightGrid(folder) as grid:
        if grid.sample([129.36],[36.02])[0] != 18:
            raise ValueError("포항 대표 지점의 높이 자료 확인 필요")
        print("높이 격자 6장과 포항 대표 지점 검증 완료")


if __name__ == "__main__":
    build(Path(sys.argv[1]))
