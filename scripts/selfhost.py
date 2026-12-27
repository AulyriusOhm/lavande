#!/usr/bin/env python3
"""Installation Compose de lavande-server, en deux temps : privé puis HTTPS."""

import argparse
import http.client
import json
import os
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
ENV = ROOT / '.env'
COMPOSE = ['docker', 'compose', '-f', 'docker-compose.yml', '--env-file', '.env']


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def run(args, failure, *, capture=True):
    result = subprocess.run(args, cwd=ROOT, capture_output=capture, text=True, check=False)
    require(result.returncode == 0, failure)
    return result.stdout


def init():
    template = (ROOT / 'docker/.env.example').read_bytes()
    try:
        fd = os.open(ENV, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        sys.exit('.env existe déjà : fichier conservé. Lancez check.')
    with os.fdopen(fd, 'wb') as out:
        out.write(template)
    print('.env créé en privé. Lancez python3 scripts/selfhost.py up.')


def check():
    require(ENV.is_file() and not ENV.is_symlink(), '.env absent ou lien : utilisez init ou un fichier ordinaire.')
    require(not ENV.stat().st_mode & 0o077, 'Accès trop large : chmod 600 .env')
    version = run(['docker', 'compose', 'version', '--short'], 'Installez le plugin Docker Compose ≥ 2.24.')
    match = re.match(r'v?(\d+)\.(\d+)', version)
    require(match and tuple(map(int, match.groups())) >= (2, 24), 'Docker Compose ≥ 2.24 requis (env_file.required).')
    # Compose résout lui-même les substitutions. Ne jamais journaliser ce JSON (secrets).
    config = run(COMPOSE + ['--profile', 'caddy', 'config', '--format', 'json'],
                 'Configuration Compose invalide : vérifiez .env et docker-compose.yml (docker compose config -q).')
    services = json.loads(config)['services']
    env = services['lavande']['environment']
    ports = services['lavande'].get('ports', [])
    require(len(ports) == 1 and ports[0].get('host_ip') == '127.0.0.1',
            'Exposition refusée : utilisez LAVANDE_HOST_BIND=127.0.0.1:8795.')
    port = ports[0].get('published', '')
    require(str(port).isdigit() and 0 < int(port) <= 65535, 'Port hôte fixe requis (1–65535).')
    domain = services['caddy']['environment']['LAVANDE_DOMAIN']
    public = env['LAVANDE_MAIL_PUBLIC_URL']
    local = domain == 'localhost' and public == f'http://localhost:{port}'
    dns = re.fullmatch(r'(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}', domain)
    require(local or (dns and len(domain) <= 253 and public == f'https://{domain}'),
            'Alignez LAVANDE_DOMAIN et LAVANDE_MAIL_PUBLIC_URL : localhost + http://localhost:PORT ou domaine + https://domaine sans chemin.')
    issuer = env['LAVANDE_OIDC_ISSUER'].strip()
    client = env['LAVANDE_OIDC_CLIENT_ID'].strip()
    secret = env['LAVANDE_OIDC_CLIENT_SECRET'].strip()
    owner = env['LAVANDE_OWNER_EMAIL'].strip() or env['LAVANDE_OWNER_SUB'].strip()
    if issuer or client or secret or owner:
        require(not local and issuer.startswith('https://') and client and secret and owner,
                'OIDC : URL publique et issuer HTTPS, ID, secret et OWNER_EMAIL ou OWNER_SUB requis.')
    print(f'Configuration valide : 127.0.0.1:{port} → {public}.', flush=True)
    return int(port), public, bool(issuer)


def get(port, path):
    conn = http.client.HTTPConnection('127.0.0.1', port, timeout=5)
    try:
        conn.request('GET', path)
        response = conn.getresponse()
        require(response.status == 200, f'{path} : HTTP {response.status}. Vérifiez les journaux de lavande.')
        data = response.read(1024 * 1024)
        if path == '/':
            require(b'id="root"' in data, 'Webmail absent : reconstruisez l’image.')
            return
        payload = json.loads(data)
        require(isinstance(payload, dict), f'{path} : objet JSON attendu.')
        return payload
    except (OSError, http.client.HTTPException, ValueError):
        sys.exit(f'{path} inaccessible ou réponse invalide. Vérifiez docker compose ps et docker compose logs --tail=50 lavande.')
    finally:
        conn.close()


def diagnose(port, public, oidc):
    health = get(port, '/api/health')
    capabilities = health.get('capabilities')
    require(health.get('status') == 'ok' and health.get('mode') == 'server'
            and isinstance(capabilities, dict) and capabilities.get('webmail') is True,
            'Serveur ou webmail indisponible.')
    require(health.get('public_url') == public, 'URL effective différente : relancez up après modification de .env.')
    get(port, '/')
    auth = get(port, '/auth/status')
    require(auth.get('oidc_enabled') is oidc, 'OIDC différent de .env : relancez up.')
    if auth.get('setup_required') is True:
        print(f'Initialisation requise : créez le propriétaire en privé sur http://localhost:{port} puis relancez doctor.')
        return False
    require(auth.get('setup_required') is False and (oidc or auth.get('local_enabled') is True),
            'Aucun mode de connexion confirmé. Ne publiez pas le serveur.')
    print('API, webmail et authentification configurés. DNS, certificat et connexion non testés.')
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['init', 'check', 'up', 'doctor', 'caddy'])
    action = parser.parse_args().action
    if action == 'init':
        return init()
    port, public, oidc = check()
    if action == 'check':
        return
    endpoint = os.environ.get('DOCKER_HOST') or run(
        ['docker', 'context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'],
        'Contexte Docker introuvable.')
    require(endpoint.startswith('unix://') and not (os.environ.get('DOCKER_HOST') and os.environ.get('DOCKER_CONTEXT')),
            'Utilisez un seul contexte Docker local (socket Unix) pour tester la boucle locale.')
    engine = run(['docker', 'info', '--format', '{{.ServerVersion}}'],
                 'Docker inaccessible : vérifiez le service, le contexte local et vos droits.')
    major = engine.partition('.')[0]
    require(major.isdigit() and int(major) >= 28, 'Docker Engine ≥ 28 requis pour isoler les ports locaux du LAN.')
    if action == 'up':
        run(COMPOSE + ['up', '-d', '--build', '--wait', 'lavande'],
            'Démarrage impossible : vérifiez Buildx, le port hôte, l’espace disque et docker compose logs lavande.', capture=False)
    bound = run(COMPOSE + ['port', 'lavande', '8795'], 'Service arrêté ou absent : lancez up.')
    require(bound.strip() == f'127.0.0.1:{port}', 'Port effectif différent : relancez up.')
    ready = diagnose(port, public, oidc)
    require(ready or action == 'up', 'Publication refusée sans propriétaire.')
    if action == 'caddy':
        require(public.startswith('https://'), 'Configurez votre domaine HTTPS et relancez up avant caddy.')
        run(COMPOSE + ['--profile', 'caddy', 'up', '-d', '--no-deps', 'caddy'],
            'Échec de Caddy : vérifiez les ports 80/443.', capture=False)
        print(f'Vérifiez le certificat : curl -fsS {public}/api/health')


if __name__ == '__main__':
    try:
        main()
    except OSError as error:
        sys.exit(f'Accès impossible : {error}')
