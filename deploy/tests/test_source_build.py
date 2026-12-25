import contextlib
import io
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import tarfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).parents[1]))
import source_build as build
import deployctl as deploy
import dispatch


def compiler_script(calls):
    compiler = next(call for call in calls if call[:2] == ('docker', 'run'))
    return compiler[-1]


class SourceBuildTests(unittest.TestCase):
    def test_deploy_error_output_shows_validation_reason_but_hides_subprocess_details(self):
        self.assertEqual(deploy.error_message(ValueError('Invalid operation identity')), 'Invalid operation identity')
        self.assertEqual(deploy.error_message(subprocess.CalledProcessError(1, ['sudo'], stderr='private output')),
                         'CalledProcessError')

    def request(self, role='backend', component=None):
        value = dict(operation_id='123-2-' + role, role=role, revision='a' * 40, token='ghs_testsecret')
        if role == 'frontend':
            value['component'] = component or 'web'
        return value

    def test_missing_build_images_are_pulled_with_bounded_retries(self):
        with patch.object(build, 'command', side_effect=[RuntimeError()] * 4) as command, \
                patch.object(build.time, 'sleep') as sleep:
            with self.assertRaises(RuntimeError):
                build.ensure_image(build.RUNTIME_IMAGE)
        self.assertEqual([call.args for call in command.call_args_list], [
            ('docker', 'image', 'inspect', build.RUNTIME_IMAGE),
            ('docker', 'pull', build.RUNTIME_IMAGE),
            ('docker', 'pull', build.RUNTIME_IMAGE),
            ('docker', 'pull', build.RUNTIME_IMAGE),
        ])
        self.assertEqual([x.args for x in sleep.call_args_list], [(5,), (10,)])

    def test_request_cannot_select_repository_paths_or_commands(self):
        with patch.object(deploy, 'node_role', return_value='backend'):
            deploy.validate_source_request(self.request(), 'deploy')
            deploy.validate_source_request({**self.request(), 'token': 'ghs_test.secret+token/='}, 'deploy')
            for update in ({'revision': 'main'}, {'role': 'frontend'}, {'operation_id': '../x'}, {'operation_id': '123-2-frontend'},
                           {'repository': 'https://other'}, {'command': 'whoami'}, {'token': ''},
                           {'token': 'bad token'}, {'token': 'bad\ncredential'}):
                with self.subTest(update=update), self.assertRaises(ValueError):
                    deploy.validate_source_request({**self.request(), **update}, 'deploy')


    def test_builds_both_roles_with_limits_and_cleans_up_on_oom(self):
        targets = [('backend', None), ('frontend', 'web'), ('frontend', 'admin')]
        for role, component in targets:
            for failure in (False, True):
                with self.subTest(role=role, component=component, failure=failure), tempfile.TemporaryDirectory() as directory:
                    root = Path(directory)
                    calls, phases = [], []
                    def fetch(source, revision, token):
                        source.mkdir()
                    def command(*args, **kwargs):
                        calls.append(args)
                        if args[:2] == ('docker', 'run') and failure:
                            raise RuntimeError('OOM')
                        if '{{.Id}}' in args:
                            return 'sha256:' + 'b' * 64
                        return ''
                    with patch.object(build, 'BUILD_ROOT', root), patch.object(build, 'CACHE_ROOT', root / 'cache'), \
                            patch.object(build, 'fetch', side_effect=fetch), patch.object(build, 'resources'), \
                            patch.object(build.os, 'chown'), patch.object(build, 'command', side_effect=command), \
                            patch.object(build.subprocess, 'run') as cleanup:
                        request = self.request(role, component)
                        image_key = 'backend' if role == 'backend' else component
                        if failure:
                            with self.assertRaises(RuntimeError):
                                build.build(request, phases.append)
                        else:
                            result = build.build(request, phases.append)
                            self.assertEqual('mcp' in result, role == 'backend')
                            if role == 'backend':
                                self.assertTrue(any(str(arg).endswith('apps/mcp/Dockerfile') for call in calls for arg in call))
                            else:
                                dockerfile = 'deploy/web.Dockerfile' if component == 'web' else 'deploy/admin-web.Dockerfile'
                                self.assertTrue(any(str(arg).endswith(dockerfile) for call in calls for arg in call))
                                expected_app = f'apps/{component}'
                                self.assertIn(f'--dir {expected_app} build', compiler_script(calls))
                            self.assertEqual(result[image_key], 'sha256:' + 'b' * 64)
                        self.assertNotIn('token', request)
                        compiler = next(call for call in calls if call[:2] == ('docker', 'run'))
                        expected_name = f'qanda-release-build-{component}' if component else build.BUILD_NAME
                        self.assertEqual(compiler[compiler.index('--name') + 1], expected_name)
                        for flag in ('--cpus=1', '--memory=1g', '--memory-swap=1g', '--cap-drop=ALL'):
                            self.assertIn(flag, compiler)
                        self.assertNotIn('ghs_testsecret', str(calls))
                        self.assertNotIn('production.env', str(calls))
                        self.assertIn('building-application', phases)
                        self.assertEqual('building-image' in phases, not failure)
                        runtime = build.RUNTIME_IMAGE if role == 'backend' else build.WEB_RUNTIME_IMAGE
                        self.assertIn(('docker', 'image', 'inspect', runtime), calls)
                        if not failure:
                            image_build = next(call for call in calls if call[:3] == ('docker', 'buildx', 'build'))
                            self.assertIn('--builder', image_build)
                            self.assertIn('default', image_build)
                            self.assertEqual(image_build.count('--resource'), 4)
                            if component:
                                self.assertIn(f'qanda.component={component}', image_build)
                            self.assertFalse(any(call[:3] == ('docker', 'buildx', 'create') for call in calls))
                        cleanup.assert_called()
                    self.assertFalse(list(root.glob('qanda-source-*')))

    def test_frontend_build_requires_explicit_component_and_validates_json_fields(self):
        with patch.object(deploy, 'node_role', return_value='frontend'):
            body = {'operation_id': '123-2-frontend', 'role': 'frontend', 'revision': 'a' * 40, 'token': 'ghs_test'}
            deploy.validate_source_request(body, 'deploy')
            with self.assertRaises(ValueError):
                deploy.validate_source_request({**body, 'component': 'web'}, 'deploy')
        with tempfile.TemporaryDirectory() as root, patch.object(build, 'resources') as resources:
            with self.assertRaises(ValueError):
                build.build(self.request('frontend', None) | {'component': 'bogus'}, lambda _: None)
        resources.assert_not_called()

    def archive(self, entries, revision='a' * 40):
        output = io.BytesIO()
        with tarfile.open(fileobj=output, mode='w:gz', format=tarfile.PAX_FORMAT,
                          pax_headers={'comment': revision}) as archive:
            root = tarfile.TarInfo('qandas-' + revision)
            root.type = tarfile.DIRTYPE
            archive.addfile(root)
            for member, content in entries:
                member.size = len(content)
                archive.addfile(member, io.BytesIO(content))
        response = io.BytesIO(output.getvalue())
        response.status = 200
        return response

    def test_fetch_checks_commit_and_preserves_content_and_executable_mode(self):
        script = tarfile.TarInfo('qandas-' + 'a' * 40 + '/apps/api/mvnw')
        script.mode = 0o755
        content = tarfile.TarInfo('qandas-' + 'a' * 40 + '/deploy/web.conf')
        content.mode = 0o666
        with tempfile.TemporaryDirectory() as directory, patch.object(build.http.client, 'HTTPSConnection') as connect:
            connect.return_value.getresponse.return_value = self.archive([(script, b'#!/bin/sh\n'), (content, b'web configuration')])
            source = Path(directory) / 'source'
            build.fetch(source, 'a' * 40, 'ghs_testsecret')
            connect.assert_called_once_with('codeload.github.com', timeout=120)
            connect.return_value.request.assert_called_once_with('GET', '/zhouycheng/qandas/tar.gz/' + 'a' * 40,
                                                               headers={'Authorization': 'Bearer ghs_testsecret'})
            connect.return_value.close.assert_called_once()
            self.assertEqual((source / 'apps/api/mvnw').stat().st_mode & 0o777, 0o755)
            self.assertEqual((source / 'deploy/web.conf').read_bytes(), b'web configuration')
            self.assertEqual((source / 'deploy/web.conf').stat().st_mode & 0o777, 0o644)
            self.assertFalse((source / '.git').exists())
            for path in source.rglob('*'):
                if path.is_file():
                    self.assertNotIn(b'ghs_testsecret', path.read_bytes())

    def test_fetch_rejects_other_commits_and_unsafe_archive_entries(self):
        root = 'qandas-' + 'a' * 40
        link = tarfile.TarInfo(root + '/link')
        link.type, link.linkname = tarfile.SYMTYPE, '../outside'
        hardlink = tarfile.TarInfo(root + '/hardlink')
        hardlink.type, hardlink.linkname = tarfile.LNKTYPE, '../outside'
        entries = [tarfile.TarInfo(root + '/../outside'), tarfile.TarInfo('/outside'),
                   tarfile.TarInfo('other-root/file'), tarfile.TarInfo('qandas-' + 'b' * 40 + '/file'),
                   tarfile.TarInfo(root + '/.git/config'), link, hardlink]
        for member in entries:
            with self.subTest(name=member.name), tempfile.TemporaryDirectory() as directory, \
                    patch.object(build.http.client, 'HTTPSConnection') as connect:
                outside = Path(directory) / 'outside'
                outside.write_text('unchanged')
                connect.return_value.getresponse.return_value = self.archive([(member, b'')])
                with self.assertRaises(ValueError):
                    build.fetch(Path(directory) / 'source', 'a' * 40, 'ghs_testsecret')
                self.assertEqual(outside.read_text(), 'unchanged')
                connect.return_value.close.assert_called_once()
        with tempfile.TemporaryDirectory() as directory, patch.object(build.http.client, 'HTTPSConnection') as connect:
            connect.return_value.getresponse.return_value = self.archive([], revision='b' * 40)
            with self.assertRaisesRegex(RuntimeError, 'revision'):
                build.fetch(Path(directory) / 'source', 'a' * 40, 'ghs_testsecret')
            self.assertEqual(list(Path(directory).iterdir()), [])

    def test_fetch_rejects_redirects_without_forwarding_credentials(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(build.http.client, 'HTTPSConnection') as connect:
            connect.return_value.getresponse.return_value.status = 302
            with self.assertRaisesRegex(RuntimeError, 'HTTP 302'):
                build.fetch(Path(directory) / 'source', 'a' * 40, 'ghs_testsecret')
            self.assertEqual(connect.return_value.request.call_count, 1)
            connect.return_value.close.assert_called_once()
            self.assertEqual(list(Path(directory).iterdir()), [])

    def test_actions_rejects_old_success_and_recovers_disconnect(self):
        env = {'DEPLOY_NODE': 'backend', 'OPERATION_ID': '123-2-backend',
               'GITHUB_SHA': 'a' * 40, 'SOURCE_TOKEN': 'test'}
        state = {'operation': {'operation_id': '123-2-backend', 'revision': 'a' * 40, 'phase': 'complete'},
                 'current': {'revision': 'a' * 40}}
        with patch.dict(os.environ, env):
            with patch.object(dispatch, 'remote', side_effect=[None, {**state, 'operation': {**state['operation'], 'operation_id': 'old'}}]):
                with self.assertRaisesRegex(RuntimeError, 'identity'):
                    dispatch.execute('server', 'deploy')
            with patch.object(dispatch, 'remote', side_effect=[subprocess.CalledProcessError(255, 'ssh'),
                    subprocess.CalledProcessError(255, 'ssh'), state, {'offset': 12, 'text': 'done'}]) as remote, \
                    patch.object(dispatch.time, 'sleep'), contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(dispatch.execute('server', 'deploy'), state)
                self.assertEqual([x.args[1] for x in remote.call_args_list].count('deploy'), 1)
            with patch.object(dispatch, 'remote', side_effect=[None, {**state, 'current': {'revision': 'b'*40}},
                                                             {'offset': 0, 'text': ''}]), contextlib.redirect_stdout(io.StringIO()):
                with self.assertRaisesRegex(RuntimeError, 'Running revision'):
                    dispatch.execute('server', 'deploy')

    def test_reconcile_interrupted_build_preserves_running_release(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            deploy.atomic(root / 'operation.json', {'operation_id': '123-2-backend', 'phase': 'building-application',
                                                   'boot_id': 'old'})
            with patch.object(deploy, 'STATE', root), patch.object(deploy, 'boot_id', return_value='new'), \
                    patch.object(deploy.subprocess, 'run') as run, patch.object(deploy, 'activate') as activate:
                deploy.reconcile(locked=True)
                self.assertEqual(deploy.read(root / 'operation.json')['phase'], 'failed')
                activate.assert_not_called()
                run.assert_any_call(['docker', 'rm', '-f', build.BUILD_NAME], capture_output=True, timeout=30)

    def test_reconcile_retries_old_release_after_interrupted_rollback(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            current = {'revision': 'b' * 40, 'backend': 'sha256:' + 'c' * 64}
            deploy.atomic(root / 'operation.json', {'operation_id': '123-2-backend', 'phase': 'starting', 'boot_id': 'old'})
            deploy.atomic(root / 'current.json', current)
            def systemctl(args, **kwargs):
                return subprocess.CompletedProcess(args, 0, stdout='inactive' if args[:3] == ['systemctl', 'is-active', 'qanda-release.service'] else '')
            with patch.object(deploy, 'STATE', root), patch.object(deploy, 'REQUEST', root / 'release-request.json'), \
                    patch.object(deploy, 'boot_id', return_value='new'), patch.object(deploy.subprocess, 'run', side_effect=systemctl), \
                    patch.object(deploy, 'activate', side_effect=[RuntimeError('temporary recovery failure'), None]) as activate, \
                    patch.object(deploy, 'health') as health:
                with self.assertRaisesRegex(RuntimeError, 'temporary recovery'):
                    deploy.reconcile(locked=True)
                self.assertEqual(deploy.read(root / 'operation.json')['phase'], 'rolling-back')
                deploy.reconcile(locked=True)
                self.assertEqual(deploy.read(root / 'operation.json')['phase'], 'rolled-back')
                self.assertEqual(activate.call_args_list, [((current,),), ((current,),)])
                health.assert_called_once_with(current)

    def test_stalled_source_request_releases_the_lock_without_queuing(self):
        import fcntl
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            code = f"""
import sys
from pathlib import Path
sys.path.insert(0, {str(Path(deploy.__file__).resolve().parent)!r})
import deployctl as d
d.STATE=Path({str(root)!r});d.INPUT_TIMEOUT_SECONDS=1
d.os.geteuid=lambda:0;d.protected=lambda path:None
sys.argv=['deployctl','deploy']
try: d.main()
except TimeoutError: sys.exit(7)
"""
            process = subprocess.Popen([sys.executable, '-c', code], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            try:
                process.stdin.write(b'{'); process.stdin.flush()
                self.assertEqual(process.wait(timeout=8), 7)
                self.assertFalse((root / 'operation.json').exists())
                with (root / 'lock').open('w') as lock: fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            finally:
                if process.poll() is None: process.kill()
                process.communicate()

    def test_log_redaction(self):
        self.assertEqual(build.redact('ghs_private ghp_private github_pat_private'), '[REDACTED] [REDACTED] [REDACTED]')

    def test_source_queue_has_private_credentials_and_operation_identity(self):
        import json
        from types import SimpleNamespace
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            request_file = root / 'private-request.json'
            stdin = SimpleNamespace(buffer=io.BytesIO((json.dumps(self.request()) + '\n').encode()))
            with patch.object(deploy, 'STATE', root), patch.object(deploy, 'REQUEST', request_file), \
                    patch.object(deploy, 'protected'), patch.object(deploy, 'preflight'), \
                    patch.object(deploy, 'node_role', return_value='backend'), \
                    patch.object(deploy, 'boot_id', return_value='boot'), patch.object(deploy.os, 'geteuid', return_value=0), \
                    patch.object(deploy.sys, 'argv', ['deployctl', 'deploy']), patch.object(deploy.sys, 'stdin', stdin), \
                    patch.object(deploy, 'run') as run, contextlib.redirect_stdout(io.StringIO()):
                deploy.main()
                operation = deploy.read(root / 'operation.json')
                self.assertEqual(operation['operation_id'], self.request()['operation_id'])
                self.assertNotIn('token', operation)
                self.assertEqual(request_file.stat().st_mode & 0o777, 0o600)
                self.assertIn('--property=RuntimeMaxSec=3600', run.call_args.args)
                self.assertFalse((root / 'request.json').exists())

    def test_resource_budget_accepts_boundary_and_rejects_one_kib_below(self):
        with patch.object(build.shutil, 'disk_usage') as disk:
            disk.return_value.free = 5 * 1024**3
            for available_kib in (1280 * 1024, 1471008):
                with self.subTest(available_kib=available_kib), \
                        patch.object(build.Path, 'read_text', return_value=f'MemAvailable: {available_kib} kB\n'):
                    build.resources()
            with patch.object(build.Path, 'read_text', return_value=f'MemAvailable: {1280 * 1024 - 1} kB\n'):
                with self.assertRaisesRegex(RuntimeError, r'1024 MiB build \+ 256 MiB headroom.*available: 1279 MiB'):
                    build.resources()

    def test_resource_budget_still_requires_free_disk(self):
        with patch.object(build.Path, 'read_text', return_value=f'MemAvailable: {1280 * 1024} kB\n'), \
                patch.object(build.shutil, 'disk_usage') as disk:
            disk.return_value.free = 5 * 1024**3 - 1
            with self.assertRaisesRegex(RuntimeError, '5 GiB free disk'):
                build.resources()

    def test_resource_failure_stops_before_fetch(self):
        with patch.object(build.Path, 'read_text', return_value='MemAvailable: 100 kB\n'):
            with self.assertRaisesRegex(RuntimeError, 'RAM'):
                build.resources()
        with patch.object(build, 'resources', side_effect=RuntimeError('Insufficient memory')), \
                patch.object(build, 'fetch') as fetch:
            with self.assertRaises(RuntimeError):
                build.build(self.request(), lambda phase: None)
            fetch.assert_not_called()

    def test_release_logs_keep_ci_and_debug_permissions_separate(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location('source_test_entry', Path(__file__).parents[1] / 'remote-entry.py')
        entry = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(entry)
        self.assertEqual(entry.command('qanda-deploy', 'release-logs')[-1], 'release-logs')
        self.assertEqual(entry.command('qanda-deploy', 'deploy admin')[-2:], ['deploy', 'admin'])
        self.assertEqual(entry.command('qanda-deploy', 'status web')[-2:], ['status', 'web'])
        with self.assertRaises(ValueError):
            entry.command('qanda-debug', 'release-logs')
        with self.assertRaises(ValueError):
            entry.command('qanda-deploy', 'deploy web --extra')

    def test_frontend_queue_writes_component_state_and_isolated_systemd_unit(self):
        from types import SimpleNamespace
        import json
        for comp in ('web', 'admin'):
            with self.subTest(comp=comp), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                body = {'operation_id': '123-2-frontend', 'role': 'frontend', 'revision': 'a' * 40, 'token': 'ghs_test'}
                stdin = SimpleNamespace(buffer=io.BytesIO((json.dumps(body) + '\n').encode()))
                request_file = root / 'release-request.json'
                with patch.object(deploy, 'STATE', root), patch.object(deploy, 'REQUEST', request_file), \
                        patch.object(deploy, 'protected'), patch.object(deploy, 'preflight'), \
                        patch.object(deploy, 'node_role', return_value='frontend'), \
                        patch.object(deploy, 'boot_id', return_value='boot'), patch.object(deploy.os, 'geteuid', return_value=0), \
                        patch.object(deploy.sys, 'argv', ['deployctl', 'deploy', comp]), patch.object(deploy.sys, 'stdin', stdin), \
                        patch.object(deploy, 'run') as run, contextlib.redirect_stdout(io.StringIO()):
                    deploy.main()
                queued = deploy.read(root / 'components' / comp / 'operation.json')
                self.assertEqual(queued['operation_id'], '123-2-frontend')
                self.assertFalse((root / 'components' / ('admin' if comp == 'web' else 'web')).exists())
                saved_request = deploy.read(root / f'release-request-{comp}.json')
                self.assertEqual(saved_request['component'], comp)
                self.assertNotIn('token', str(queued))
                self.assertIn('--unit=qanda-release-' + comp, run.call_args.args)
                self.assertIn(f'reconcile {comp}', str(run.call_args.args))
                self.assertEqual(run.call_args.args[-2:], ('apply', comp))

        with tempfile.TemporaryDirectory() as directory, patch.object(deploy, 'STATE', Path(directory)), \
                patch.object(deploy, 'protected'), patch.object(deploy, 'node_role', return_value='frontend'), \
                patch.object(deploy.os, 'geteuid', return_value=0), patch.object(deploy.sys, 'argv', ['deployctl', 'deploy']):
            with self.assertRaises(ValueError):
                deploy.main()
