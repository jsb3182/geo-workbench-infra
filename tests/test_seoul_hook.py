"""서버·컨테이너 실행 없이 배포 수신과 실패 복구 경계를 검증한다."""
import http.client
import json
import threading
import unittest
from unittest.mock import patch
from http.server import HTTPServer

from scripts import seoul_hook as hook

REV = "ac31" * 10
KEY = "test_value_" * 5


class SeoulTest(unittest.TestCase):
    def test_accept(self):
        calls = []
        with HTTPServer(('127.0.0.1', 0), hook.Handler) as service:
            service.key = KEY
            service.submit = lambda sha: calls.append(sha) or len(calls) == 1

            def post(path='/ops/release', value=REV, auth=KEY, more=None):
                client = http.client.HTTPConnection(*service.server_address, timeout=3)
                body = json.dumps(dict(revision=value, **(more or {})))
                client.request('POST', path, body, {'Content-Type': 'application/json',
                               'Authorization': 'Bearer ' + auth, 'Host': '127.0.0.1:18081'})
                service.handle_request()
                response = client.getresponse()
                self.assertEqual(response.read(), b'')
                client.close()
                return response.status

            self.assertEqual(post(auth='invalid'), 403)
            self.assertEqual(post(path='/ops/release?token=foo'), 404)
            self.assertEqual(post(value='latest'), 400)
            self.assertEqual(post(more={'cmd': 'noop'}), 400)
            self.assertEqual(calls, [])
            self.assertEqual(post(), 202)
            self.assertEqual(post(), 409)
            self.assertEqual(calls, [REV, REV])

    def test_github_and_service(self):
        run={'head_sha':REV,'event':'push','head_branch':'main','conclusion':'success'}
        for bad in ({},{'event':'pull_request'},{'head_branch':'dev'},{'conclusion':'cancelled'},{'head_sha':'0'*40}):
            data=[{'object':{'sha':REV}},{'workflow_runs':[{**run,**bad}]}]
            with patch.object(hook,'request',side_effect=data):
                self.assertEqual(hook.published(REV), not bad)
        with patch.object(hook,'request',return_value={'object':{'sha':'0'*40}}):
            self.assertFalse(hook.published(REV))
        data={'profile':'web','database':True,'sidecar':False,'revision':REV}
        for bad in ({},{'profile':'local'},{'sidecar':True},{'database':False},{'revision':'0'*40}):
            with patch.object(hook,'request',return_value={**data,**bad}), patch.object(hook.time,'sleep'):
                self.assertEqual(hook.ready(REV), not bad)

    def test_same_release(self):
        with (patch.object(hook,'published',return_value=True), patch.object(hook,'current',return_value=REV),
              patch.object(hook,'podman') as runner):
            self.assertTrue(hook.rollout(REV))
            runner.assert_not_called()

    def test_local_status(self):
        for bad in ({},{'profile':'local'},{'database':False},{'sidecar':True}):
            fields={'profile':'web','database':True,'sidecar':False,'revision':REV}
            with patch.object(hook,'request',return_value={**fields,**bad}):
                self.assertEqual(hook.current(), None if bad else REV)

    @patch.object(hook,'current',return_value=None)
    def test_update(self,_):
        for initial, healthy in [(True,True),(True,False),(False,False),(False,True)]:
            events = []
            def runner(*args, **kw):
                events.append(args)
                if args[0]=='ps':
                    return hook.NAME if initial else ''
                if args[0]=='inspect':
                    return REV
                return ''
            with (patch.object(hook, 'podman', runner), patch.object(hook, 'published',return_value=True),
                  patch.object(hook, 'ready',return_value=healthy)):
                self.assertEqual(hook.rollout(REV), healthy)
            run = next(e for e in events if e[0]=='run')
            self.assertIn('127.0.0.1:18080:8080', run)
            self.assertIn('--read-only', run)
            self.assertIn('--cap-drop=all', run)
            self.assertEqual(run[-1], hook.IMAGE+REV)
            if initial and not healthy:
                self.assertEqual(events[-1], ('start', hook.NAME))
            if initial:
                steps=[e[0] for e in events]
                self.assertLess(steps.index('inspect'),steps.index('stop'))
                self.assertLess(steps.index('stop'),steps.index('run'))
            self.assertNotIn('prune', [e[0] for e in events])

    @patch.object(hook,'current',return_value=None)
    def test_refuse(self,_):
        with patch.object(hook, 'podman') as runner, patch.object(hook, 'published',return_value=False):
            self.assertFalse(hook.rollout(REV))
            self.assertFalse(hook.rollout('latest'))
            runner.assert_not_called()
        with patch.object(hook, 'podman',return_value='wrong') as runner, patch.object(hook, 'published',return_value=True):
            self.assertFalse(hook.rollout(REV))
            self.assertNotIn('stop',[args.args[0] for args in runner.call_args_list])

    @patch.object(hook,'current',return_value=None)
    def test_process_error_restores_previous(self,_):
        calls = []
        def runner(*args, **kw):
            calls.append(args)
            if args[0]=='ps':
                return hook.NAME
            if args[0]=='inspect':
                return REV
            if args[0]=='run':
                raise RuntimeError('start error')
            return ''
        with patch.object(hook,'published',return_value=True), patch.object(hook,'podman',runner):
            self.assertFalse(hook.rollout(REV))
        self.assertEqual(calls[-2:], [('rename',hook.PREVIOUS,hook.NAME),('start',hook.NAME)])

    def test_parallel(self):
        gate=threading.Lock()
        gate.acquire()
        self.assertFalse(hook.submit(REV,gate))
