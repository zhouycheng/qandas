#!/usr/bin/env python3
"""Exercise project gateways and scoped host firewall rules with disposable containers."""
import importlib.util
import http.server
import ipaddress
import json
import os
from pathlib import Path
import ssl
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.request
import uuid

DEPLOY = Path(__file__).parents[1]
spec = importlib.util.spec_from_file_location('guard', DEPLOY / 'network-guard.py')
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)


def main():
    if os.geteuid() != 0:
        raise RuntimeError('Run in an isolated Linux Docker host as administrator')
    for binary in ('iptables', 'ip6tables'):
        for chain in guard.CHAINS:
            if subprocess.run([binary, '-S', chain], capture_output=True).returncode == 0:
                raise RuntimeError('Existing project firewall found; use an isolated test host')
    prefix = 'qanda-isolation-check-' + uuid.uuid4().hex[:8]
    names, networks, bridges = [], [], []
    event_server = None
    security_chain = None
    temporary = tempfile.TemporaryDirectory(prefix=prefix)
    image = 'nginx:1.28-alpine'

    def docker(*args, **kwargs):
        return subprocess.run(['docker', *args], check=True, capture_output=True, **kwargs).stdout.decode().strip()

    def network(suffix):
        name = prefix + '-' + suffix
        docker('network', 'create', name)
        networks.append(name)
        value = json.loads(docker('network', 'inspect', name))[0]
        return name, value

    def start(suffix, net, config=None, address=None, env=None, port=None, hardened=False, templates=None, files=None, alias=None):
        name = prefix + '-' + suffix
        args = ['create', '--name', name, '--network', net]
        if address:
            args += ['--ip', address]
        if alias:
            args += ['--network-alias', alias]
        if port:
            for mapping in ([port] if isinstance(port, str) else port):
                args += ['-p', mapping]
        if hardened:
            args += ['--user', '101:101', '--cap-drop', 'ALL', '--read-only', '--security-opt', 'no-new-privileges:true']
            for directory in ('/etc/nginx/conf.d', '/var/cache/nginx', '/var/run'):
                args += ['--tmpfs', directory + ':uid=101,gid=101,mode=0755']
        for key, value in (env or {}).items():
            args += ['-e', f'{key}={value}']
        if config:
            templates = {'default.conf': config, **(templates or {})}
        for target, content in (templates or {}).items():
            path = Path(temporary.name) / (suffix + '-' + target)
            path.write_text(content)
            path.chmod(0o644)
            args += ['-v', str(path) + f':/etc/nginx/templates/{target}.template:ro']
        for source, target in (files or {}).items():
            args += ['-v', str(source) + ':' + target + ':ro']
        docker(*args, image)
        names.append(name)
        docker('start', name)
        return name

    def get(source, url, headers=()):
        args = ['exec', source, 'wget', '-T', '2', '-q', '-O', '-']
        for header in headers:
            args += ['--header', header]
        return docker(*args, url)

    def blocked(source, url, headers=()):
        try:
            get(source, url, headers)
        except subprocess.CalledProcessError:
            return
        raise AssertionError('An isolated destination was reachable')

    try:
        docker('image', 'inspect', image)
        app, info = network('app')
        other, other_info = network('other')
        subnet = ipaddress.ip_network(info['IPAM']['Config'][0]['Subnet'])
        ip = lambda number: str(subnet.network_address + number)
        host_ip = info['IPAM']['Config'][0]['Gateway']
        bridge = info.get('Options', {}).get('com.docker.network.bridge.name') or 'br-' + info['Id'][:12]
        bridges.append(bridge)
        root = Path(temporary.name)
        root.chmod(0o755)
        certificate, key = root / 'certificate.pem', root / 'key.pem'
        subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
                        '-subj', '/CN=backend.test', '-addext', 'subjectAltName=DNS:backend.test',
                        '-keyout', str(key), '-out', str(certificate)], check=True, capture_output=True)
        certificate.chmod(0o644)
        key.chmod(0o644)  # Disposable fixture; the hardened gateway runs as UID 101.
        api_conf = '''server { listen 8083;
            location = /api/v1/health {
                if ($http_authorization != '') { return 409; }
                if ($http_cookie != '') { return 409; }
                if ($args != '') { return 409; }
                return 200 "API:$http_x_forwarded_for:$http_x_qanda_gateway_key";
            }
            location = /api/v1/me {
                if ($http_authorization != 'Bearer fixture') { return 401; }
                return 200 "USER:$http_x_forwarded_for:$http_x_qanda_gateway_key";
            }
            location = /api/v1/practice/writer-socket {
                return 200 "SOCKET:$http_upgrade:$http_connection:$http_authorization:$http_x_forwarded_for:$http_x_forwarded_proto:$http_x_qanda_gateway_key";
            }
            location / { return 200 "API:$http_x_forwarded_for:$http_x_qanda_gateway_key"; }
        }'''
        event_requests = []
        class Events(http.server.BaseHTTPRequestHandler):
            protocol_version = 'HTTP/1.1'

            def do_GET(self):
                event_requests.append({'path': self.path, 'authorization': self.headers.get('Authorization'),
                                       'cookie': self.headers.get('Cookie'), 'gateway_key': self.headers.get('X-Qanda-Gateway-Key')})
                self.send_response(200)
                if self.path == '/api/v1/health':
                    self.send_header('Content-Length', '15')
                    self.end_headers()
                    self.wfile.write(b'{"status":"UP"}')
                    return
                self.send_header('Content-Type', 'text/event-stream')
                self.send_header('Transfer-Encoding', 'chunked')
                self.end_headers()
                for index, event in enumerate((b'data: first\n\n', b'data: second\n\n')):
                    if index:
                        time.sleep(4)
                    self.wfile.write(f'{len(event):x}\r\n'.encode() + event + b'\r\n')
                    self.wfile.flush()
                self.wfile.write(b'0\r\n\r\n')

            def do_POST(self):
                event_requests.append({'path': self.path, 'unexpected_post': True})
                self.send_error(405)

            def log_message(self, *args):
                pass

        event_server = http.server.ThreadingHTTPServer((host_ip, 0), Events)
        threading.Thread(target=event_server.serve_forever, daemon=True).start()
        monitor_conf = f'''server {{ listen 8083;
            location = /api/v1/admin/monitoring/sync/stream {{
                proxy_pass http://{host_ip}:{event_server.server_port}; proxy_buffering off;
            }}
            location / {{ return 200 "MONITOR:$http_x_qanda_gateway_key"; }}
        }}'''
        start('api', app, api_conf, ip(40))
        start('monitor', app, monitor_conf, ip(41))
        discovery = '/.well-known/oauth-protected-resource/mcp'
        start('mcp', app, f'server {{ listen 8090; location = {discovery} {{ return 200 "MCP"; }} }}',
              alias='bank-mcp')
        gateway_key = 'a' * 64
        routes = (DEPLOY / 'public-gateway-routes.inc').read_text().replace('http://api:8083', f'http://{ip(40)}:8083').replace('http://monitor:8083', f'http://{ip(41)}:8083')
        backend = start('backend', app, (DEPLOY / 'public-gateway.conf').read_text(), ip(21), {
            'QANDA_GATEWAY_ALLOWED_CLIENT': ip(10), 'QANDA_GATEWAY_KEY': gateway_key,
        }, hardened=True, alias='backend.test', templates={
            'gateway-routes.inc': routes, 'https.conf': (DEPLOY / 'public-gateway-https.conf').read_text(),
        }, files={certificate: '/etc/qanda/tls/fullchain.pem', key: '/etc/qanda/tls/privkey.pem',
                  DEPLOY / 'public-gateway-nginx.conf': '/etc/nginx/nginx.conf'})
        web_conf = (DEPLOY / 'web.conf').read_text()
        https_upstream = 'https://backend.test:8443'
        split_env = {
            'QANDA_API_UPSTREAM': https_upstream, 'QANDA_MONITOR_UPSTREAM': https_upstream,
            'QANDA_MCP_UPSTREAM': https_upstream,
            'QANDA_GATEWAY_KEY': gateway_key,
        }
        web = start('web', app, web_conf.replace('/etc/ssl/cert.pem', '/fixture/ca.pem'), ip(10),
                    split_env, files={certificate: '/fixture/ca.pem'})
        client_conf = '''server { listen 8089;
            proxy_ssl_verify on; proxy_ssl_server_name on;
            proxy_ssl_trusted_certificate /fixture/ca.pem;
            location / { proxy_pass https://backend.test:8443;
                proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection $http_connection;
            }
        }'''
        start('direct-client', app, client_conf, ip(12), files={certificate: '/fixture/ca.pem'})
        trusted_client = start('trusted-client', 'container:' + web, client_conf, files={certificate: '/fixture/ca.pem'})
        edge_conf = f'''server {{ listen 8080; location / {{
            proxy_pass http://{ip(10)}:8080; proxy_set_header X-Forwarded-For $remote_addr;
            proxy_http_version 1.1; proxy_set_header Connection ''; proxy_buffering off;
        }} }}'''
        start('frontend', app, edge_conf, ip(20), port='127.0.0.1:38193:8080')
        member = start('member', app, address=ip(11))
        control = start('control', other)
        host = start('host-canary', 'host', 'server { listen 38191; location / { return 200 "HOST"; } }')
        start('other-project', other, 'server { listen 80; location / { return 200 "OTHER"; } }', port='38192:80')
        other_host = other_info['IPAM']['Config'][0]['Gateway']
        for _ in range(30):
            try:
                assert get(member, f'http://{ip(20)}:8080/api/v1/health', ['X-Forwarded-For: 203.0.113.99']) == 'API:' + ip(10) + ':'
                break
            except (subprocess.CalledProcessError, AssertionError):
                time.sleep(1)
        else:
            raise AssertionError('Gateway chain did not become ready')
        assert get(web, f'http://{ip(21)}:8080/api/v1/health') == 'API:' + ip(10) + ':'
        assert get(member, f'http://{ip(20)}:8080/api/v1/health?token=fixture',
                   ['Authorization: Bearer fixture', 'Cookie: session=fixture', 'X-Qanda-Gateway-Key: fixture']) == 'API:' + ip(10) + ':'
        assert get(member, f'http://{ip(20)}:8080/api/v1/catalog', ['X-Qanda-Gateway-Key: forged']) == 'API:' + ip(11) + ':'
        assert get(member, f'http://{ip(20)}:8080/api/v1/admin/statistics/activity') == 'MONITOR:'
        blocked(web, f'http://{ip(21)}:8080/api/v1/catalog')
        blocked(web, f'http://{ip(21)}:8080/api/v1/catalog', ['X-Qanda-Gateway-Key: ' + gateway_key])
        blocked(web, f'http://{ip(21)}:8080/api/v1/admin/statistics/activity', ['X-Qanda-Gateway-Key: wrong'])
        assert get(member, f'http://{ip(21)}:8080/api/v1/health') == 'API:' + ip(11) + ':'
        blocked(member, f'http://{ip(21)}:8080/api/v1/catalog', ['X-Qanda-Gateway-Key: ' + gateway_key])
        direct_url = f'http://{ip(12)}:8089'
        assert get(member, f'http://{ip(20)}:8080' + discovery) == 'MCP'
        blocked(member, direct_url + discovery)
        assert get(member, direct_url + '/api/v1/catalog') == 'API:' + ip(12) + ':'
        assert get(member, direct_url + '/api/v1/catalog', [
            'X-Forwarded-For: 203.0.113.99', 'X-Qanda-Gateway-Key: ' + gateway_key,
        ]) == 'API:' + ip(12) + ':', 'Direct clients supplied a trusted address or leaked the gateway key'
        blocked(member, direct_url + '/api/v1/me')
        assert get(member, direct_url + '/api/v1/me', ['Authorization: Bearer fixture']) == 'USER:' + ip(12) + ':'
        assert get(member, direct_url + '/api/v1/practice/writer-socket', [
            'Authorization: Bearer fixture', 'Upgrade: websocket', 'Connection: Upgrade',
            'X-Forwarded-For: 203.0.113.99', 'X-Qanda-Gateway-Key: forged',
        ]) == 'SOCKET:websocket:upgrade:Bearer fixture:' + ip(12) + ':https:', 'Socket forwarding lost trusted headers'
        blocked(member, f'http://{ip(21)}:8080/api/v1/practice/writer-socket', ['Authorization: Bearer fixture'])
        for path in ('/api/v1/admin', '/api/v1/admin/auth/me', '/api/v1/%61dmin/auth/me',
                     '/api/v1/admin/statistics/activity', '/api/v1/admin/monitoring/sync/stream'):
            for headers in ([], ['X-Qanda-Gateway-Key: wrong'], ['X-Qanda-Gateway-Key: ' + gateway_key]):
                blocked(member, direct_url + path, headers)
                if not headers or headers[0].endswith('wrong'):
                    blocked(trusted_client, 'http://127.0.0.1:8089' + path, headers)
        assert get(trusted_client, 'http://127.0.0.1:8089/api/v1/admin/auth/me', [
            'X-Qanda-Gateway-Key: ' + gateway_key, 'X-Forwarded-For: 203.0.113.99',
        ]) == 'API:203.0.113.99:'
        blocked(member, direct_url + '/actuator/health')
        docker('exec', web, 'test', '-s', '/etc/ssl/cert.pem')
        untrusted = start('untrusted-web', 'container:' + web, web_conf.replace('listen 8080;', 'listen 8086;'),
                          env=split_env)
        for _ in range(30):
            try:
                get(untrusted, 'http://127.0.0.1:8086/healthz')
                break
            except subprocess.CalledProcessError:
                time.sleep(1)
        blocked(untrusted, 'http://127.0.0.1:8086/api/v1/health')
        diagnostic = subprocess.run(['docker', 'logs', untrusted], check=True, capture_output=True)
        assert b'upstream SSL certificate verify error' in diagnostic.stdout + diagnostic.stderr
        staging = start('staging-web', 'container:' + web, web_conf.replace('listen 8080;', 'listen 8087;'), env={
            'QANDA_API_UPSTREAM': f'http://{host_ip}:{event_server.server_port}',
            'QANDA_MONITOR_UPSTREAM': f'http://{host_ip}:{event_server.server_port}',
            'QANDA_MCP_UPSTREAM': f'http://{host_ip}:{event_server.server_port}', 'QANDA_GATEWAY_KEY': gateway_key,
        })
        for _ in range(30):
            try:
                get(staging, 'http://127.0.0.1:8087/healthz')
                break
            except subprocess.CalledProcessError:
                time.sleep(1)
        assert get(staging, 'http://127.0.0.1:8087/api/v1/health?token=fixture',
                   ['Authorization: Bearer fixture', 'Cookie: session=fixture', 'X-Qanda-Gateway-Key: fixture']) == '{"status":"UP"}'
        assert event_requests[-1] == {'path': '/api/v1/health', 'authorization': None, 'cookie': None, 'gateway_key': None}
        count = len(event_requests)
        login = subprocess.run(['docker', 'exec', staging, 'wget', '-T', '2', '-q', '-O', '-',
                                '--post-data', '{"password":"fixture"}', '--header', 'Authorization: Bearer fixture',
                                'http://127.0.0.1:8087/api/v1/admin/login'], capture_output=True)
        assert login.returncode != 0 and len(event_requests) == count, 'Staging forwarded credentials over HTTP'
        blocked(staging, 'http://127.0.0.1:8087/api/v1/admin/monitoring/sync/stream')
        blocked(staging, 'http://127.0.0.1:8087' + discovery)
        assert len(event_requests) == count
        combined = start('combined-web', app, web_conf.replace('listen 8080;', 'listen 8088;'), env={
            'QANDA_API_UPSTREAM': f'http://{ip(40)}:8083', 'QANDA_MONITOR_UPSTREAM': f'http://{ip(41)}:8083',
            'QANDA_MCP_UPSTREAM': 'http://bank-mcp:8090', 'QANDA_GATEWAY_KEY': '',
        })
        for _ in range(30):
            try:
                assert get(combined, 'http://127.0.0.1:8088/api/v1/catalog') == 'API::'
                break
            except subprocess.CalledProcessError:
                time.sleep(1)
        else:
            raise AssertionError('Combined deployment internal HTTP route changed')
        assert get(combined, 'http://127.0.0.1:8088' + discovery) == 'MCP'
        started = time.monotonic()
        with urllib.request.urlopen('http://127.0.0.1:38193/api/v1/admin/monitoring/sync/stream', timeout=12) as stream:
            assert stream.headers['Content-Type'] == 'text/event-stream'
            assert stream.readline() == b'data: first\n'
            assert time.monotonic() - started < 3, 'SSE first event was buffered'
            assert b'data: second' in stream.read()
        assert get(member, f'http://{host_ip}:38191') == 'HOST'
        assert get(member, f'http://{host_ip}:38192') == 'OTHER'
        guard.enforce(bridges, [str(subnet)])
        guard.enforce(bridges, [str(subnet)], check=True)
        candidate_chain = 'QANDA-CHECK-DENY-' + uuid.uuid4().hex[:8]
        guard.run('iptables', '-w', '5', '-N', candidate_chain)
        security_chain = candidate_chain
        guard.run('iptables', '-w', '5', '-A', security_chain, '-p', 'tcp', '--dport', '65534', '-j', 'REJECT')
        guard.run('iptables', '-w', '5', '-I', 'INPUT', '1', '-j', security_chain)
        deny_rules = guard.run('iptables', '-w', '5', '-S', security_chain)
        guard.enforce(bridges, [str(subnet)], check=True)
        assert guard.run('iptables', '-w', '5', '-S', security_chain) == deny_rules
        unsafe = ['-s', str(subnet), '-p', 'tcp', '--dport', '38191', '-j', 'ACCEPT']
        guard.run('iptables', '-w', '5', '-A', security_chain, *unsafe)
        try:
            guard.enforce(bridges, [str(subnet)], check=True)
        except RuntimeError as error:
            assert 'precede' in str(error)
        else:
            raise AssertionError('A permissive security-agent chain bypassed validation')
        finally:
            guard.run('iptables', '-w', '5', '-D', security_chain, *unsafe)
        guard.enforce(bridges, [str(subnet)], check=True)
        blocked(member, f'http://{host_ip}:38191')
        blocked(member, f'http://{host_ip}:38192')
        assert get(control, f'http://{other_host}:38191') == 'HOST'
        assert get(control, f'http://{other_host}:38192') == 'OTHER'
        assert get(member, f'http://{ip(20)}:8080/api/v1/health') == 'API:' + ip(10) + ':'

        # Validate host HTTPS template syntax and verify /admin split and OAuth consent redirect.
        start('student-origin', app, 'server { listen 8080; location / { return 200 "STUDENT:$uri"; } }', ip(45))
        start('admin-origin', app, 'server { listen 8080; location / { return 200 "ADMIN:$uri"; } }', ip(46))
        site_conf = ((DEPLOY / 'nginx-site.conf').read_text()
                     .replace('http://127.0.0.1:18084/', f'http://{ip(46)}:8080/')
                     .replace('http://127.0.0.1:18083', f'http://{ip(45)}:8080')
                     .replace('/etc/letsencrypt/live/qanda.zhoust.cn/fullchain.pem', '/fixture/ca.pem')
                     .replace('/etc/letsencrypt/live/qanda.zhoust.cn/privkey.pem', '/fixture/key.pem'))
        start('edge-site', app, site_conf, ip(47), port=('127.0.0.1:38194:80', '127.0.0.1:38195:443'),
              files={certificate: '/fixture/ca.pem', key: '/fixture/key.pem'})
        docker('exec', names[-1], 'nginx', '-t')

        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, req, fp, code, msg, headers, newurl):
                return None

        tls_context = ssl._create_unverified_context()
        opener = urllib.request.build_opener(NoRedirect, urllib.request.HTTPSHandler(context=tls_context))
        def fetch(path, https=True):
            base = 'https://127.0.0.1:38195' if https else 'http://127.0.0.1:38194'
            try:
                with opener.open(base + path, timeout=5) as response:
                    return response.status, dict(response.headers), response.read().decode()
            except urllib.error.HTTPError as error:
                with error:
                    return error.code, dict(error.headers), error.read().decode()

        for _ in range(20):
            try:
                if fetch('/')[0] == 200:
                    break
            except Exception:
                pass
            time.sleep(0.5)
        else:
            raise AssertionError('Host nginx site did not start')

        code, headers, _ = fetch('/admin', https=False)
        assert code == 301 and headers.get('Location', '') == 'https://127.0.0.1/admin', (code, headers)
        code, headers, body = fetch('/admin')
        assert code == 301 and headers.get('Location', '').endswith('/admin/'), (code, headers)
        code, _, body = fetch('/admin/')
        assert code == 200 and body == 'ADMIN:/', (code, body)
        code, _, body = fetch('/admin/assets/app.js')
        assert code == 200 and body == 'ADMIN:/assets/app.js', (code, body)
        code, headers, _ = fetch('/agent-authorize?client_id=c1&state=s2')
        assert code == 302 and headers.get('Location', '').endswith(
            '/admin/agent-authorize?client_id=c1&state=s2'), (code, headers)
        code, _, body = fetch('/')
        assert code == 200 and body == 'STUDENT:/', (code, body)
        print('PASS: host nginx site config and /admin, /agent-authorize and student root routing')
        print('PASS: sanitized HTTP health staging; no HTTP credential forwarding; verified HTTPS; '
              'combined internal HTTP; gateway credential enforcement and stripping; API, monitoring and MCP routing; '
              'SSE streaming; deny-only security-agent coexistence; source and host isolation')
    except Exception:
        for name in names:
            result = subprocess.run(['docker', 'logs', '--tail', '5', name], capture_output=True)
            print(name + ': ' + (result.stdout + result.stderr).decode(errors='replace'), flush=True)
        raise
    finally:
        if event_server:
            event_server.shutdown()
            event_server.server_close()
        if security_chain:
            subprocess.run(['iptables', '-w', '5', '-D', 'INPUT', '-j', security_chain], capture_output=True)
            subprocess.run(['iptables', '-w', '5', '-F', security_chain], capture_output=True)
            subprocess.run(['iptables', '-w', '5', '-X', security_chain], capture_output=True)
        for binary, parent in (('iptables', 'DOCKER-USER'), ('ip6tables', 'FORWARD')):
            for bridge in bridges:
                for chain, destination in (('INPUT', 'QANDA-HOST'), (parent, 'QANDA-EGRESS')):
                    subprocess.run([binary, '-w', '5', '-D', chain, '-i', bridge, '-j', destination], capture_output=True)
            for chain in guard.CHAINS:
                subprocess.run([binary, '-w', '5', '-F', chain], capture_output=True)
                subprocess.run([binary, '-w', '5', '-X', chain], capture_output=True)
        for name in reversed(names):
            docker('rm', '-f', name)
        for name in reversed(networks):
            docker('network', 'rm', name)
        temporary.cleanup()


if __name__ == '__main__':
    main()
