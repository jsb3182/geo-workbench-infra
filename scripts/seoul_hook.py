"""서울 VM 전용 배포 수신기. 승인된 HTTPS 프록시 뒤에서 일반 계정으로만 실행한다."""
import hmac
import http.client
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import re
import subprocess
import threading
import time

REPO = 'jsb3182/geo-workbench-backend'
IMAGE = 'ghcr.io/' + REPO + ':'
NAME = 'geo-workbench-api'
PREVIOUS = NAME + '-previous'
CONFIG = Path.home() / '.config' / 'geo-workbench'
GATE = threading.Lock()


def request(connection, path):
    try:
        connection.request('GET', path, headers={'User-Agent':'geo-workbench-release'})
        response = connection.getresponse()
        if response.status != 200:
            raise ValueError('서버 응답 확인')
        return json.loads(response.read(262144))
    finally:
        connection.close()


def published(revision):
    # 요청 본문에서 저장소나 이미지 이름, 명령을 받지 않는다.
    def github(path):
        return request(http.client.HTTPSConnection('api.github.com',timeout=8), '/repos/'+REPO+path)
    if github('/git/ref/heads/main')['object']['sha'] != revision:
        return False
    runs = github('/actions/workflows/container.yml/runs?branch=main&event=push&per_page=3&head_sha='+revision)
    return any(item['head_sha']==revision and item['head_branch']=='main' and item['event']=='push'
               and item['conclusion']=='success' for item in runs['workflow_runs'])


def current():
    try:
        health = request(http.client.HTTPConnection('127.0.0.1',18080,timeout=3),'/api/health')
        if (health.get('profile') == 'web' and health.get('database') is True
                and health.get('sidecar') is False):
            return health.get('revision')
    except (OSError, ValueError, AttributeError, http.client.HTTPException):
        pass
    return None


def ready(revision):
    for _ in range(25):
        if current() == revision:
            return True
        time.sleep(2)
    return False


def podman(*args, optional=False):
    result = subprocess.run(['/usr/bin/podman',*args], check=False, timeout=90, text=True,
                            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    if result.returncode and not optional:
        raise RuntimeError('컨테이너 명령 확인')
    return result.stdout.strip()


def rollout(revision):
    if not isinstance(revision,str) or not re.fullmatch('[a-f0-9]{40}',revision) or not published(revision):
        return False
    if current() == revision:
        return True
    image = IMAGE + revision
    podman('pull', image)
    if podman('inspect','--type=image','--format','{{index .Labels "org.opencontainers.image.revision"}}',image) != revision:
        return False
    names = podman('ps','-a','--format','{{.Names}}').splitlines()
    if PREVIOUS in names:
        # 예전 복구가 중단된 경우 이전 컨테이너를 자동 삭제하지 않는다.
        return False
    old = NAME in names
    if old:
        podman('stop','-t','10', NAME)
        try:
            podman('rename', NAME, PREVIOUS)
        except Exception:
            podman('start', NAME)
            raise
    try:
        podman('run','-d','--pull=never','--name',NAME,'--read-only','--cap-drop=all',
               '--security-opt=no-new-privileges','--pids-limit=160','--memory=650m','--restart=on-failure:3',
               '--tmpfs','/tmp:rw,nosuid,nodev,size=80m','-p','127.0.0.1:18080:8080',
               '--env-file',str(CONFIG/'web.env'),'-e','SPRING_PROFILES_ACTIVE=web',
               '-e','WEB_ORIGIN=https://geo-workbench-33r.pages.dev',
               '-e','JAVA_TOOL_OPTIONS=-Xmx352m -XX:ActiveProcessorCount=1 -XX:+ExitOnOutOfMemoryError',image)
        ok = ready(revision)
    except (RuntimeError, subprocess.SubprocessError, OSError):
        ok = False
    if not ok:
        podman('rm','-f',NAME,optional=True)
        if old:
            podman('rename',PREVIOUS,NAME)
            podman('start',NAME)
    elif old:
        podman('rm',PREVIOUS)
    return ok


def submit(revision,gate=GATE):
    if not gate.acquire(blocking=False):
        return False

    def execute():
        try:
            result = rollout(revision)
        except Exception:
            result = False
        finally:
            gate.release()
        print('서울 Java 배포 확인' if result else '서울 Java 배포와 복구 상태 확인 필요',flush=True)

    try:
        threading.Thread(target=execute).start()
    except RuntimeError:
        gate.release()
        return False
    return True


class Handler(BaseHTTPRequestHandler):
    server_version = 'deploy'
    sys_version = ''

    def log_message(self,*args):
        pass

    def reply(self,code):
        self.send_response(code)
        self.send_header('Content-Length','0')
        self.send_header('Cache-Control','no-store')
        self.end_headers()

    def do_POST(self):
        self.connection.settimeout(3)
        if self.path != '/ops/release':
            return self.reply(404)
        auth = self.headers.get_all('Authorization',[])
        if len(auth)!=1 or not hmac.compare_digest(auth[0].encode(),'Bearer '.encode()+self.server.key.encode()):
            return self.reply(403)
        lengths = self.headers.get_all('Content-Length',[])
        if (self.headers.get('Content-Type')!='application/json' or 'Transfer-Encoding' in self.headers
                or len(lengths)!=1 or not re.fullmatch('[1-9][0-9]{0,2}',lengths[0]) or int(lengths[0])>128):
            return self.reply(400)
        raw = self.rfile.read(int(lengths[0]))
        match = re.fullmatch(rb'\s*\{\s*"revision"\s*:\s*"([a-f0-9]{40})"\s*\}\s*',raw)
        if not match:
            return self.reply(400)
        return self.reply(202 if self.server.submit(match[1].decode('ascii')) else 409)


def private(path):
    return (path.resolve()==path and path.is_file() and path.stat().st_uid==os.getuid()
            and not path.stat().st_mode & 0o077)


if __name__=='__main__':
    if os.getuid()==0 or os.getenv('JAVA_REGION')!='ap-seoul-1':
        raise SystemExit('서울 리전과 일반 계정을 확인하세요.')
    if not all(private(CONFIG/file) for file in ('hook-token','web.env')):
        raise SystemExit('서비스 파일 권한을 확인하세요.')
    token = (CONFIG/'hook-token').read_text(encoding='ascii').strip()
    if not re.fullmatch('[a-zA-Z0-9_-]{43,96}',token):
        raise SystemExit('배포 인증 정보 확인 필요')
    with HTTPServer(('127.0.0.1',18081),Handler) as service:
        service.key = token
        service.submit = submit
        service.serve_forever()
