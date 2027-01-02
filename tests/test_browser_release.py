"""비공개 저장소를 공개하지 않고 실행 파일만 전달하는 경계를 검사한다."""
import hashlib
import json
import stat
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from scripts import browser_release as b

REV = "ad" * 20
SCRIPT = "assets/index-Vi1P5K_u.js"
FILES = {"_headers": b"X", "index.html": b"<html>", SCRIPT: b"const ready=true",
         "licenses/chat-model.txt": b"license", "assets/a-abcde_f0.wasm": b"\0asm1234",
         "assets/a-abcde_f0.woff2": b"wOF212", "assets/a-abcde_f0.css": b"main{}"}


class BrowserRelease(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.root = Path(root.name)
        self.source = self.root / "in.zip"
        self.dest = self.root / "dist"

    def pack(self, extra=None):
        with zipfile.ZipFile(self.source, "w") as z:
            z.comment = b"private metadata"
            for name, data in {**FILES, **(extra or {})}.items():
                z.writestr(name, data)
        return hashlib.sha256(self.source.read_bytes()).hexdigest()

    def test_clean(self):
        self.pack()
        bundle = self.root / "web.zip"
        digest = b.clean(self.source, bundle)
        with zipfile.ZipFile(bundle) as z:
            self.assertEqual(z.comment, b"")
            self.assertEqual(set(z.namelist()), set(FILES))
        b.restore(bundle, self.dest, digest)
        self.assertEqual((self.dest / SCRIPT).read_bytes(), FILES[SCRIPT])
        with self.assertRaises(FileExistsError):
            b.restore(bundle, self.dest, digest)

    def test_paths(self):
        for name in ["../outside.js", "assets/../index.html", "/abs", ".env", "foo.ts",
                     "assets/aa-12345678.js.map", "assets/aa-12345678.json", "assets/raw.js",
                     "src/a.vue", "_worker.js", "functions/a.js",
                     "assets/.a-12345678.js", "traffic-data/x.json", "revision.txt", "_routes.json",
                     "licenses/notes.txt", "assets/INDEX-Vi1P5K_u.js"]:
            with self.subTest(name=name), self.assertRaises(ValueError):
                b.restore(self.source, self.dest, self.pack({name: b"x"}))
            self.assertFalse(self.dest.exists())

    def test_backslash(self):
        # Windows의 writestr가 역슬래시를 슬래시로 바꾸므로 디렉터리와 본문 헤더를 함께 고친다.
        self.pack()
        blob = self.source.read_bytes().replace(b"assets/index-", b"assets\\index-")
        self.assertIn(b"assets\\index-", blob)
        self.source.write_bytes(blob)
        with self.assertRaises(ValueError):
            b.restore(self.source, self.dest, hashlib.sha256(blob).hexdigest())
        self.assertFalse(self.dest.exists())

    def test_contents(self):
        for content in [b"//# sourceMappingURL=data:application/json;xx", b'{"sourcesContent":[]}',
                        b"a"*32, b"-".join(b"f"*n for n in (8,4,4,4,12)), b"ghp_" + b"A" * 36, b"-----BEGIN " + b"PRIVATE KEY-----", b""]:
            with self.subTest(size=len(content)), self.assertRaises(ValueError):
                b.restore(self.source, self.dest, self.pack({SCRIPT: content}))
        with self.assertRaises(ValueError):
            b.restore(self.source, self.dest, self.pack({"assets/a-abcde_f0.wasm": b"text"}))

    def test_link_size_hash(self):
        with self.assertRaises(ValueError):
            self.pack()
            b.restore(self.source, self.dest, "0" * 64)
        with patch.object(b, "TOTAL_LIMIT", 20), self.assertRaises(ValueError):
            b.restore(self.source, self.dest, self.pack())
        link = zipfile.ZipInfo("assets/link-12345678.js")
        link.create_system = 3
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        with self.assertRaises(ValueError):
            b.restore(self.source, self.dest, self.pack({link: b"/etc"}))
        self.assertFalse(self.dest.exists())

    def test_pin(self):
        path = self.root / "release.json"
        for sha, digest in [(REV, "a"*63), (REV+"\n", "a"*64), ("x/main", "a"*64)]:
            path.write_text(json.dumps(dict(revision=sha, sha256=digest)))
            with self.assertRaises(ValueError):
                b.pin(path)

    def test_private_main_only(self):
        job = dict(name="verify", conclusion="success", steps=[
            dict(name=step, conclusion="success") for step in b.STEPS])
        run = dict(head_sha=REV, head_branch="main", conclusion="success",
                   event="push", path=".github/workflows/check-web.yml",
                   repository=dict(full_name=b.WEB, private=True))
        b.verify_run(run, [job], REV)
        for change in [dict(head_branch="dev"), dict(event="pull_request"), dict(head_sha="b"*40),
                       dict(conclusion="failure"), dict(path=".github/workflows/pages.yml"),
                       dict(repository=dict(full_name=b.WEB, private=False))]:
            with self.assertRaises(ValueError):
                b.verify_run({**run, **change}, [job], REV)
        job["steps"][2]["conclusion"] = "skipped"
        with self.assertRaises(ValueError):
            b.verify_run(run, [job], REV)

    def test_handoff(self):
        # 실제 인증 정보·서버 없이 중간 보관 파일, 검증 원본과 공개 파일의 경계를 확인한다.
        from io import BytesIO
        self.pack()
        blob = BytesIO()
        with zipfile.ZipFile(blob, "w") as artifact:
            artifact.writestr("web.zip", self.source.read_bytes())
        digest = hashlib.sha256(blob.getvalue()).hexdigest()
        run = dict(head_sha=REV, head_branch="main", conclusion="success", event="push",
                   path=".github/workflows/check-web.yml", run_attempt=1,
                   repository=dict(full_name=b.WEB, private=True))
        jobs = [dict(name="verify", conclusion="success",
                     steps=[dict(name=name, conclusion="success") for name in b.STEPS])]
        item = dict(id=3, expired=False, digest="sha256:" + digest, size_in_bytes=len(blob.getvalue()),
                    name=f"browser-{REV}-1")
        def api(path):
            if path == "actions/artifacts/3/zip":
                return blob.getvalue()
            return json.dumps({"actions/runs/1": run, "actions/runs/1/attempts/1/jobs": {"jobs": jobs},
                               "actions/runs/1/artifacts": {"artifacts": [item]},
                               "git/ref/heads/main": {"object": {"sha": REV}}}[path])
        target = self.root / "stage"
        with patch.object(b, "api", api), patch.object(b, "ALLOWED", b.ALLOWED.intersection(FILES)):
            item["digest"] = "sha256:" + "0"*64
            with self.assertRaises(ValueError):
                b.stage(1, target)
            self.assertFalse(target.exists())
            item["digest"] = "sha256:" + digest
            b.stage(1, target)
        self.assertEqual(b.pin(target / "web-release.json"), dict(
            revision=REV, sha256=hashlib.sha256((target / "web.zip").read_bytes()).hexdigest()))
        self.assertEqual((target / "review" / SCRIPT).read_bytes(), FILES[SCRIPT])
