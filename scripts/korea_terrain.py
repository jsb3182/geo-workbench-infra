"""Mapzen Terrain Tiles의 한반도 Skadi 격자를 0.25도 단위의 정적 파일로 만든다.

출처 https://registry.opendata.aws/terrain-tiles/
한국 육지 USGS SRTM·GMTED2010, 해저 NOAA ETOPO1. 브이월드 자료는 사용하지 않는다.
"""
from concurrent.futures import ThreadPoolExecutor
import gzip
import hashlib
import io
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
MAX_DOWNLOAD = 24 * 1024 * 1024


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


def fetch(x, y):
    url = f"https://s3.amazonaws.com/elevation-tiles-prod/skadi/N{y}/N{y}E{x}.hgt.gz"
    for attempt in range(4):
        try:
            with build_opener(NoRedirect).open(url, timeout=45) as response:
                payload = response.read(MAX_DOWNLOAD + 1)
            if len(payload) > MAX_DOWNLOAD:
                raise ValueError("지형 원본 크기 초과")
            return unpack(payload)
        except (OSError, EOFError):
            if attempt == 3:
                raise
            time.sleep(2 ** attempt)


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

    def convert(key):
        x, y = key
        grid = fetch(x, y)
        files = {}
        for name, i, j in blocks(x, y):
            data = pack(grid[i:i+901, j:j+901])
            (output / f"{name}.bin").write_bytes(data)
            files[name] = hashlib.sha256(data).hexdigest()
        return hashlib.sha256(grid).hexdigest(), files

    tiles = {}
    digest = hashlib.sha256()
    with ThreadPoolExecutor(max_workers=4) as pool:
        for checksum, parts in pool.map(convert, SOURCES):
            digest.update(checksum.encode("ascii"))
            tiles.update(parts)
    if digest.hexdigest() != SOURCE_DIGEST:
        raise ValueError("공개 지형 원본이 변경됐습니다. 출처와 경계 검증 후 갱신하세요.")
    (output / "index.json").write_text(json.dumps({"version": 1, "tiles": tiles}, sort_keys=True), encoding="utf8")


if __name__ == "__main__":
    build(Path(sys.argv[1]))
