"""운영자가 검증한 비공개 웹의 정적 파일만 공개 배포에 넘긴다. Python 표준 라이브러리 전용."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import re
import stat
import subprocess
import zipfile

WEB = "jsb3182/geo-workbench-web"
PIN = Path(__file__).with_name("web-release.json")
STEPS = ("업로드 검사 회귀 시험", "고정 의존성 설치", "합성 자료로 공개판 빌드",
         "공개판 Chrome 회귀 시험", "통과한 메인의 브라우저 파일만 분리", "비공개 검수 대기 파일 보관")
TOTAL_LIMIT = 96 * 1024 * 1024
ROOT = {"_headers", "index.html", "404.html", "vworld.html", "favicon.svg", "robots.txt", "sitemap.xml"}
GUIDES = {"about", "chat", "coordinates", "creator", "distance-review", "excel-geocoding",
          "geocoding", "gis-data", "spatial-analysis"}
LICENSES = {"but-unzip", "chat-model", "fastpriorityqueue", "fflate", "JetBrains-Mono", "jsts-EDL",
            "parsedbf", "Pretendard-GOV", "shpjs", "three", "turf-helpers"}
ALLOWED = ROOT | {"guides/" + g + "/index.html" for g in GUIDES} | {"licenses/" + k + ".txt" for k in LICENSES}
ASSET = re.compile(r"assets/[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,180}-[a-zA-Z0-9_-]{8}\.(js|css|wasm|woff2)")
BLOCKED = re.compile(
    rb"sourceMappingURL|sourcesContent|-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|"
    rb"(?:gh[pousr]_|github_pat_|sb_secret_|sk-proj-)[\w-]{16,}|"
    rb"\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b|\b[0-9a-f]{32}\b|"
    rb"eyJ[\w-]{12,}\.[\w-]{8,}\.[\w-]{12,}|postgres(?:ql)?://[^/\s:@]+:[^/\s@]+@|"
    rb"(?:api[_-]?key|secret[_-]?key|password)[\"']?\s*[:=]\s*[\"'][a-z0-9=_./+-]{16,}[\"']|"
    rb"[A-Z]:[\\/]+Users[\\/]|/home/runner/work/|/src/features/chat/[^ \n]{1,80}\.(?:ts|vue)\b", re.I)


def require(ok, message):
    if not ok:
        raise ValueError(message)


def pin(path=PIN):
    fields = json.loads(path.read_text(encoding="utf-8"))
    require(set(fields) == {"revision", "sha256"} and
            re.fullmatch("[0-9a-f]{40}", fields["revision"]) and
            re.fullmatch("[0-9a-f]{64}", fields["sha256"]), "배포 버전 형식 오류")
    return fields


def binaries(blob):
    # 원래 경로를 출력하지 않고 전부 검사한 뒤에만 쓰기를 시작한다.
    require(0 < len(blob) <= TOTAL_LIMIT, "압축 크기 초과")
    files, seen, total = {}, set(), 0
    with zipfile.ZipFile(io.BytesIO(blob)) as archive:
        require(1 <= len(archive.filelist) <= 1024, "정적 파일 수 오류")
        for entry in archive.filelist:
            name = entry.filename
            total += entry.file_size
            require(0 < entry.file_size <= 25 * 1024 * 1024 and total <= TOTAL_LIMIT, "파일 크기 오류")
            require(name == entry.orig_filename and name.casefold() not in seen and
                    stat.S_IFMT(entry.external_attr >> 16) in (0, stat.S_IFREG) and
                    not (entry.flag_bits & 1) and not entry.is_dir() and
                    entry.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED) and
                    (name in ALLOWED or ASSET.fullmatch(name)), "허용하지 않은 정적 항목")
            data = archive.read(entry)
            seen.add(name.casefold())
            if name.endswith((".woff2", ".wasm")):
                require(data.startswith(b"wOF2" if name.endswith(".woff2") else b"\x00asm"), "바이너리 형식 오류")
            else:
                data.decode("utf-8")
                require(not BLOCKED.search(data), "소스맵·내부 경로 또는 인증 정보 의심")
            files[name] = data
    require({"index.html", "_headers", "licenses/chat-model.txt"} <= files.keys() and
            any(ASSET.fullmatch(n) and n.endswith(".js") for n in files), "필수 파일 누락")
    return files


def clean(source, dest):
    # 압축 헤더·주석·미사용 바이트·원본 파일 시각을 외부에 전달하지 않는다.
    files = binaries(source.read_bytes())
    with zipfile.ZipFile(dest, "x") as archive:
        for name, body in sorted(files.items()):
            archive.writestr(zipfile.ZipInfo(name), body, compress_type=zipfile.ZIP_DEFLATED)
    return hashlib.sha256(dest.read_bytes()).hexdigest()


def restore(source, dest, digest):
    require(source.stat().st_size <= TOTAL_LIMIT, "압축 크기 초과")
    blob = source.read_bytes()
    require(hashlib.sha256(blob).hexdigest() == digest, "배포판 해시 불일치")
    files = binaries(blob)
    dest.mkdir(parents=True, exist_ok=False)
    for name, data in files.items():
        path = dest / name
        path.parent.mkdir(exist_ok=True, parents=True)
        with path.open("xb") as output:
            output.write(data)
    print(f"정적 파일 {len(files)}개 검증 및 복원")


def verify_run(run, jobs, revision):
    require(run["repository"]["full_name"] == WEB and run["repository"]["private"] is True and
            run["head_branch"] == "main" and run["head_sha"] == revision and
            run["event"] in ("push", "workflow_dispatch") and run["conclusion"] == "success" and
            run["path"] == ".github/workflows/check-web.yml", "비공개 웹 main의 성공한 시험 필요")
    require(len(jobs) == 1 and jobs[0]["name"] == "verify" and jobs[0]["conclusion"] == "success",
            "웹 검증 작업 실패")
    success = [s["name"] for s in jobs[0]["steps"] if s["conclusion"] == "success" and s["name"] in STEPS]
    require(tuple(success) == STEPS, "빌드·전체 회귀·파일 분리 단계 미통과")


def api(path):
    return subprocess.check_output(["gh", "api", "--hostname", "github.com", "repos/" + WEB + "/" + path])


def main_revision():
    return json.loads(api("git/ref/heads/main"))["object"]["sha"]


def stage(run_id, folder):
    # 비공개 웹 읽기가 가능한 운영자 PC에서만 실행한다. 업로드·토큰 발급은 하지 않는다.
    base = f"actions/runs/{run_id}"
    run = json.loads(api(base))
    revision = main_revision()
    attempt = run["run_attempt"]
    jobs = json.loads(api(f"{base}/attempts/{attempt}/jobs"))["jobs"]
    verify_run(run, jobs, revision)
    artifacts = json.loads(api(base + "/artifacts"))["artifacts"]
    matches = [a for a in artifacts if not a["expired"] and a["name"] == f"browser-{revision}-{attempt}"]
    require(len(matches) == 1 and matches[0]["size_in_bytes"] <= TOTAL_LIMIT, "고유 실행 파일 없음")
    item = matches[0]
    raw = api(f"actions/artifacts/{int(item['id'])}/zip")
    require("sha256:" + hashlib.sha256(raw).hexdigest() == item["digest"], "GitHub 실행 파일 무결성 오류")
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        require(archive.namelist() == ["web.zip"] and archive.getinfo("web.zip").file_size <= TOTAL_LIMIT,
                "비공개 검수 파일 구성 오류")
        blob = archive.read("web.zip")
    require(ALLOWED <= binaries(blob).keys(), "공개 안내·출처 누락")
    folder.mkdir(parents=True, exist_ok=False)
    source = folder / "original.zip"
    source.write_bytes(blob)
    digest = clean(source, folder / "web.zip")
    restore(folder / "web.zip", folder / "review", digest)
    require(revision == main_revision(), "검사 중 main 변경")
    info = dict(revision=revision, sha256=digest)
    (folder / "web-release.json").write_text(json.dumps(info, indent=2) + "\n", encoding="utf-8")
    print(revision, digest)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    cmds = parser.add_subparsers(dest="cmd", required=True)
    local = cmds.add_parser("stage")
    local.add_argument("run_id", type=int)
    local.add_argument("folder", type=Path)
    cmds.add_parser("revision")
    unpack = cmds.add_parser("restore")
    unpack.add_argument("source", type=Path)
    unpack.add_argument("dest", type=Path)
    args = parser.parse_args()
    if args.cmd == "stage":
        stage(args.run_id, args.folder)
    elif args.cmd == "revision":
        print(pin()["revision"])
    else:
        restore(args.source, args.dest, pin()["sha256"])
