#!/usr/bin/env python3
"""Contrôles Compose sans démarrage et essai facultatif sur un serveur natif jetable."""

import argparse
import http.client
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time

import selfhost

ROOT = selfhost.ROOT


def test_config(tmp):
    for name in ['scripts/selfhost.py', 'docker/.env.example', 'docker-compose.yml']:
        (tmp / name).parent.mkdir(exist_ok=True)
        shutil.copyfile(ROOT / name, tmp / name)
    env = {'PATH': os.environ['PATH'], 'HOME': str(tmp)}
    secret = secrets.token_hex(16)

    def cli(action, expected, success=True):
        result = subprocess.run([sys.executable, 'scripts/selfhost.py', action], cwd=tmp,
                                env=env, text=True, capture_output=True, check=False)
        output = result.stdout + result.stderr
        assert secret not in output, 'secret divulgué'
        assert (result.returncode == 0) == success and expected in output, output

    path = tmp / '.env'
    cli('check', '.env absent', False)
    cli('init', '.env créé')
    assert path.stat().st_mode & 0o777 == 0o600
    original = path.read_text()
    cli('init', 'conservé', False)
    assert path.read_text() == original
    cli('check', 'http://localhost:8795')
    path.chmod(0o644)
    cli('check', 'chmod 600', False)
    path.chmod(0o600)
    env['LAVANDE_HOST_BIND'] = '0.0.0.0:8795'
    cli('check', 'Exposition refusée', False)
    del env['LAVANDE_HOST_BIND']
    env['LAVANDE_DOMAIN'] = 'mail.test'
    cli('check', 'Alignez', False)
    env['LAVANDE_MAIL_PUBLIC_URL'] = 'https://mail.test'
    path.write_text(original.replace('LAVANDE_OIDC_CLIENT_SECRET=', f'LAVANDE_OIDC_CLIENT_SECRET={secret}'))
    cli('check', 'OIDC', False)
    env.update(LAVANDE_OIDC_ISSUER='https://auth.test', LAVANDE_OIDC_CLIENT_ID='lavande', LAVANDE_OWNER_SUB='42')
    cli('check', 'https://mail.test')
    subprocess.run(['docker', 'compose', '--profile', '*', 'config', '-q'], cwd=tmp, env=env, check=True)
    print('OK : initialisation privée, refus des configurations dangereuses, HTTPS/OIDC, profils Compose.')


def test_server(tmp, binary, webmail):
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    data = tmp / 'data'
    public = f'https://{secrets.token_hex(12)}.test'
    env = dict(HOME=str(tmp), LAVANDE_SERVER_BIND=f'127.0.0.1:{port}',
               LAVANDE_SERVER_DATA_DIR=str(data), LAVANDE_SERVER_WEBMAIL_DIR=str(webmail.resolve()),
               LAVANDE_MAIL_PUBLIC_URL=public, LAVANDE_MAIL_SECRETS='file')
    password = secrets.token_urlsafe(24)
    for first in (True, False):
        with subprocess.Popen([binary.resolve()], env=env, cwd=tmp, stdout=subprocess.DEVNULL) as proc:
            try:
                for _ in range(100):
                    if proc.poll() is not None:
                        raise RuntimeError('arrêt prématuré de lavande-server')
                    try:
                        with socket.create_connection(('127.0.0.1', port), timeout=1):
                            break
                    except OSError:
                        time.sleep(0.1)
                ready = selfhost.diagnose(port, public, False)
                assert ready == (not first)
                conn = http.client.HTTPConnection('127.0.0.1', port, timeout=10)
                try:
                    body = json.dumps({'email': 'owner@example.test', 'password': password})
                    conn.request('POST', '/auth/setup', body, {'Content-Type': 'application/json'})
                    response = conn.getresponse()
                    assert response.status == (201 if first else 409), response.status
                    if first:
                        cookie = response.getheader('Set-Cookie', '')
                        assert 'Secure' in cookie and 'HttpOnly' in cookie
                finally:
                    conn.close()
                assert selfhost.diagnose(port, public, False)
            finally:
                proc.terminate()
                proc.wait(timeout=10)
    print('OK : webmail, API, propriétaire unique, cookie HTTPS, persistance après redémarrage.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--native', action='store_true')
    parser.add_argument('--binary', type=Path, default=ROOT / 'target/debug/lavande-server')
    parser.add_argument('--webmail', type=Path, default=ROOT / 'dist')
    args = parser.parse_args()
    (ROOT / 'target').mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=ROOT / 'target') as directory:
        test_config(Path(directory))
        if args.native:
            test_server(Path(directory), args.binary, args.webmail)
