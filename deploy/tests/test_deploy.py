import importlib.util
from pathlib import Path
import tempfile
import unittest
import sys
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('deployctl', Path(__file__).parents[1] / 'deployctl.py')
deploy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(deploy)
sys.path.insert(0, str(Path(__file__).parents[1]))
import targets


def release(character='a'):
    return {'revision': character * 40,
            **{k: 'sha256:' + character * 64 for k in ('backend', 'web')}}


class ReleaseTests(unittest.TestCase):

    def test_node_roles_select_only_the_owned_services(self):
        for role, expected in [('frontend', ('web', 'admin')), ('backend', ('api', 'worker', 'monitor', 'bank-mcp')), ('combined', deploy.SERVICES)]:
            with self.subTest(role=role), patch.object(deploy, 'node_role', return_value=role):
                self.assertEqual(deploy.services(), expected)
        with patch.object(deploy, 'node_role', return_value='frontend'):
            self.assertEqual(deploy.services(component='web'), ('web',))
            self.assertEqual(deploy.services(component='admin'), ('admin',))

    def test_mcp_image_is_scoped_to_backend_releases(self):
        images = dict(release(), mcp='sha256:' + 'c' * 64)
        with patch.object(deploy, 'node_role', return_value='backend'):
            backend = {k: v for k, v in images.items() if k != 'web'}
            self.assertEqual(deploy.validate_release(backend), backend)
            self.assertIn('bank-mcp', deploy.services(backend))
            self.assertNotIn('bank-mcp', deploy.services({'backend': backend['backend']}))
            with self.assertRaises(ValueError):
                deploy.validate_release({**backend, 'mcp': 'latest'})
        with patch.object(deploy, 'node_role', return_value='frontend'), self.assertRaises(ValueError):
            deploy.validate_release({k: v for k, v in images.items() if k != 'backend'}, component='web')

    def test_topology_rejects_shell_syntax_and_arbitrary_users(self):
        good = {k: {'server': 'server-a', 'admin_user': 'ubuntu'} for k in ('frontend', 'backend')}
        self.assertEqual(targets.validate(good), good)
        for field, value in [('server', 'host;whoami'), ('server', '-oProxyCommand=bad'), ('admin_user', 'root@other')]:
            bad = {**good, 'backend': {**good['backend'], field: value}}
            with self.subTest(value=value), self.assertRaises(ValueError):
                targets.validate(bad)


    def test_only_qanda_immutable_images_are_accepted(self):
        self.assertEqual(deploy.validate_release(release()), release())
        for field, value in [('revision', 'main'), ('backend', 'nginx:latest'), ('web', 'ghcr.io/other/web@sha256:' + 'a'*64)]:
            with self.subTest(field=field), self.assertRaises(ValueError):
                deploy.validate_release({**release(), field: value})
        with self.assertRaises(ValueError):
            deploy.validate_release({**release(), 'command': 'arbitrary'})


    def test_frontend_components_have_separate_image_keys_state_and_units(self):
        with patch.object(deploy, 'node_role', return_value='frontend'):
            for comp in ('web', 'admin'):
                value = {'revision': 'a' * 40, comp: 'sha256:' + 'b' * 64}
                self.assertEqual(deploy.validate_release(value, component=comp), value)
                with self.assertRaises(ValueError):
                    deploy.validate_release(value, component='admin' if comp == 'web' else 'web')
            with self.assertRaises(ValueError):
                deploy.validate_release({'revision': 'a' * 40, 'web': 'sha256:' + 'b' * 64})
            with self.assertRaises(ValueError):
                deploy.resolve_component('other')
            self.assertEqual(deploy.unit_name('web'), 'qanda-release-web')
            self.assertEqual(deploy.unit_name('admin'), 'qanda-release-admin')
            self.assertEqual(deploy.state_dir('web'), deploy.STATE / 'components' / 'web')
            self.assertEqual(deploy.state_dir('admin'), deploy.STATE / 'components' / 'admin')
            self.assertNotEqual(deploy.request_path('web'), deploy.request_path('admin'))

    def test_frontend_component_image_labels_are_verified(self):
        labels = {'org.opencontainers.image.source': 'https://github.com/zhouycheng/qandas',
                  'org.opencontainers.image.revision': 'a' * 40, 'qanda.role': 'frontend', 'qanda.component': 'admin'}
        with patch.object(deploy, 'node_role', return_value='frontend'), \
                patch.object(deploy, 'image_labels', return_value=labels):
            deploy.require_image_labels('sha256:' + 'b' * 64, 'a' * 40, component='admin')
            with self.assertRaisesRegex(RuntimeError, 'component'):
                deploy.require_image_labels('sha256:' + 'b' * 64, 'a' * 40, component='web')

    def test_frontend_components_deploy_and_roll_back_independently(self):
        for component, image_key in (('web', 'web'), ('admin', 'admin')):
            for fail in (False, True):
                with self.subTest(component=component, fail=fail), tempfile.TemporaryDirectory() as directory:
                    root = Path(directory)
                    current_value = {'revision': 'a' * 40, image_key: 'sha256:' + 'a' * 64}
                    next_value = {'revision': 'b' * 40, image_key: 'sha256:' + 'b' * 64}
                    (root / 'components' / component).mkdir(parents=True)
                    deploy.atomic(root / 'components' / component / 'current.json', current_value)
                    compose_calls = []
                    def compose(release, *args):
                        compose_calls.append(args)
                        return ''
                    effects = [RuntimeError('health failed'), None] if fail else [None] * 6
                    with patch.object(deploy, 'STATE', root), patch.object(deploy, 'node_role', return_value='frontend'), \
                            patch.object(deploy, 'tailnet_image', return_value='project-network-image'), \
                            patch.object(deploy, 'preflight'), patch.object(deploy, 'run'), patch.object(deploy, 'assets'), \
                            patch.object(deploy, 'activate'), patch.object(deploy, 'health', side_effect=effects), \
                            patch.object(deploy, 'compose', side_effect=compose), \
                            patch.object(deploy, 'ensure_local_images'), patch.object(deploy.time, 'sleep'):
                        if fail:
                            with self.assertRaisesRegex(RuntimeError, 'health failed'):
                                deploy.apply({'release': next_value, 'action': 'deploy', 'component': component})
                        else:
                            deploy.apply({'release': next_value, 'action': 'deploy', 'component': component})
                    other = 'admin' if component == 'web' else 'web'
                    self.assertFalse((root / 'components' / other / 'current.json').exists())
                    self.assertTrue(all(args[0] != 'stop' or args == ('stop', '--timeout', '120', image_key)
                                        for args in compose_calls), compose_calls)
                    stored = deploy.read(root / 'components' / component / 'current.json')
                    self.assertEqual(stored, current_value if fail else next_value)

    def test_web_and_admin_routing_ports_assets_and_images_match(self):
        root = Path(__file__).parents[1]
        compose_text = (root / 'compose.application.yml').read_text()
        admin_block = compose_text.split('\n  admin:\n', 1)[1].split('\nnetworks:', 1)[0]
        web_block = compose_text.split('\n  web:\n', 1)[1].split('\n  admin:\n', 1)[0]
        self.assertIn('127.0.0.1:18083:8080', web_block)
        self.assertIn('/srv/qanda/web-assets:/srv/qanda-assets:ro', web_block)
        self.assertIn('${ADMIN_IMAGE:?digest required}', admin_block)
        self.assertIn('127.0.0.1:18084:8080', admin_block)
        self.assertIn('/srv/qanda/admin-web-assets:/srv/qanda-assets:ro', admin_block)

        site = (root / 'nginx-site.conf').read_text()
        self.assertIn('location ^~ /admin/', site)
        self.assertIn('proxy_pass http://127.0.0.1:18084/;', site)
        self.assertIn('location = /agent-authorize { return 302 /admin/agent-authorize$is_args$args; }', site)
        self.assertIn('proxy_pass http://127.0.0.1:18083;', site)

        web_dockerfile = (root / 'web.Dockerfile').read_text()
        admin_dockerfile = (root / 'admin-web.Dockerfile').read_text()
        self.assertIn('COPY apps/web/dist/ /usr/share/nginx/html/', web_dockerfile)
        self.assertIn('LABEL qanda.mcp.gateway="true"', web_dockerfile)
        self.assertIn('COPY apps/admin/dist/ /usr/share/nginx/html/', admin_dockerfile)
        self.assertIn('COPY deploy/admin-web.conf /etc/nginx/templates/default.conf.template', admin_dockerfile)
        self.assertNotIn('qanda.mcp.gateway="true"', admin_dockerfile)

    def test_dockerignore_includes_frontend_dockerfile_inputs(self):
        import fnmatch
        rules = (Path(__file__).parents[2] / '.dockerignore').read_text().splitlines()

        def included(path):
            keep = False
            for rule in rules:
                if not rule.strip() or rule.startswith('#'):
                    continue
                pattern = rule[1:] if rule.startswith('!') else rule
                pattern = pattern.rstrip('/')
                if fnmatch.fnmatchcase(path, pattern) or path.startswith(pattern + '/'):
                    keep = rule.startswith('!')
            return keep

        for needed in ('deploy/web.conf', 'deploy/web.Dockerfile', 'deploy/admin-web.conf', 'deploy/admin-web.Dockerfile',
                       'apps/web/dist/index.html', 'apps/admin/dist/index.html'):
            with self.subTest(path=needed):
                self.assertTrue(included(needed), needed)
        self.assertFalse(included('deploy/deployctl.py'))
        self.assertFalse(included('apps/api/src/Main.java'))

    def test_reconcile_accepts_optional_component_argument(self):
        with tempfile.TemporaryDirectory() as directory, \
             patch.object(sys, 'argv', ['qanda-deployctl', 'reconcile', 'admin']), \
             patch.object(deploy, 'STATE', Path(directory)), patch.object(deploy, 'protected'), \
             patch.object(deploy, 'node_role', return_value='frontend'), patch('os.geteuid', return_value=0), \
             patch.object(deploy, 'reconcile') as reconcile:
            deploy.main()
            self.assertEqual(reconcile.call_count, 1)

    def test_initialization_failure_leaves_current_app_running(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(deploy, 'STATE', Path(directory)), \
             patch.object(deploy, 'preflight'), patch.object(deploy, 'run'), patch.object(deploy, 'assets'), \
             patch.object(deploy, 'health'), patch.object(deploy, 'activate') as activate, \
             patch.object(deploy, 'ensure_local_images'):
            deploy.atomic(deploy.STATE / 'current.json', release())
            def compose(version, *args):
                if args[0] == 'run':
                    raise RuntimeError('initialization failed')
            with patch.object(deploy, 'compose', side_effect=compose) as calls, self.assertRaises(RuntimeError):
                deploy.apply({'release': release('b'), 'action': 'deploy'})
            activate.assert_not_called()
            self.assertEqual(deploy.read(deploy.STATE / 'current.json'), release())
            self.assertEqual(deploy.read(deploy.STATE / 'operation.json')['phase'], 'failed')
            self.assertTrue(all(call.args[1] != 'stop' for call in calls.call_args_list))

    def test_backup_failure_does_not_stop_running_app(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(deploy, 'STATE', Path(directory)), \
             patch.object(deploy, 'preflight'), patch.object(deploy, 'compose') as compose, \
             patch.object(deploy, 'ensure_local_images'):
            deploy.atomic(deploy.STATE / 'current.json', release())
            def command(*args):
                if args[0] == '/usr/local/sbin/qanda-backup':
                    raise RuntimeError('backup failed')
            with patch.object(deploy, 'run', side_effect=command), self.assertRaises(RuntimeError):
                deploy.apply({'release': release('b'), 'action': 'deploy'})
            compose.assert_not_called()

    def test_failed_first_release_preserves_the_operations_entry(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(deploy, 'STATE', Path(directory)), \
             patch.object(deploy, 'node_role', return_value='backend'), patch.object(deploy, 'preflight'), \
             patch.object(deploy, 'tailnet_image', return_value='project-network-image'), \
             patch.object(deploy, 'compose') as compose, patch.object(deploy, 'run') as run, \
             patch.object(deploy, 'ensure_local_images'), \
             patch.object(deploy, 'activate', side_effect=RuntimeError('first startup failed')):
            with self.assertRaisesRegex(RuntimeError, 'first startup'):
                deploy.apply({'release': release(), 'action': 'deploy'})
            self.assertEqual(deploy.read(deploy.STATE / 'operation.json')['phase'], 'failed')
            self.assertFalse(any(call.args[:2] == ('systemctl', 'stop') for call in run.call_args_list))
            self.assertEqual(compose.call_args.args[1:], ('stop', '--timeout', '120', 'api', 'worker', 'monitor'))

    def test_first_mcp_release_failure_restores_legacy_group(self):
        old = release()
        new = dict(release('b'), mcp='sha256:' + 'c' * 64)
        with tempfile.TemporaryDirectory() as directory, patch.object(deploy, 'STATE', Path(directory)), \
             patch.object(deploy, 'preflight'), patch.object(deploy, 'run'), patch.object(deploy, 'assets'), \
             patch.object(deploy, 'ensure_local_images'), patch.object(deploy, 'compose') as compose, \
             patch.object(deploy, 'health', side_effect=[RuntimeError('MCP unhealthy'), None]):
            deploy.atomic(deploy.STATE / 'current.json', old)
            with self.assertRaisesRegex(RuntimeError, 'MCP unhealthy'):
                deploy.apply({'release': new, 'action': 'deploy'})
            compose.assert_any_call(new, 'rm', '--stop', '--force', 'bank-mcp')
            self.assertEqual(deploy.read(deploy.STATE / 'desired.json'), old)
            self.assertEqual(deploy.read(deploy.STATE / 'operation.json')['phase'], 'rolled-back')

    def test_success_records_both_releases_and_preserves_volumes(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(deploy, 'STATE', Path(directory)), \
             patch.object(deploy, 'preflight'), patch.object(deploy, 'run'), patch.object(deploy, 'assets'), \
             patch.object(deploy, 'activate'), patch.object(deploy, 'health'), patch.object(deploy.time, 'sleep'), \
             patch.object(deploy, 'compose') as compose, patch.object(deploy, 'ensure_local_images'):
            deploy.atomic(deploy.STATE / 'current.json', release())
            deploy.apply({'release': release('b'), 'action': 'deploy'})
            self.assertEqual(deploy.read(deploy.STATE / 'previous.json'), release())
            self.assertEqual(deploy.read(deploy.STATE / 'current.json'), release('b'))
            self.assertEqual(deploy.read(deploy.STATE / 'operation.json')['phase'], 'complete')
            self.assertTrue(all('down' not in call.args and '-v' not in call.args for call in compose.call_args_list))


if __name__ == '__main__':
    unittest.main()
