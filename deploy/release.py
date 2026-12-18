import fcntl
import gzip
import hashlib
import http.client
import io
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import stat
import subprocess
import sys
import tarfile
import tempfile
import time


LIVE = Path('/srv/pixel-pond')
ARCHIVE = Path('/var/lib/jenkins-deploy/pond.tar.gz')
BACKUPS = Path('/var/backups/pond')
DATABASE = Path('/var/lib/pixel-pond/pond.sqlite')
SERVICE = 'pixel-pond.service'
FILES = {'index.html', 'server.mjs'}
MARKER = '.release-sha256'


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def check_directory(directory):
    require(directory.is_dir() and not directory.is_symlink(), 'Invalid code directory')
    names = {entry.name for entry in directory.iterdir()}
    require(names - {MARKER} == FILES, 'Unexpected files in code directory')
    for name in names:
        entry = directory / name
        require(entry.is_file() and not entry.is_symlink() and entry.stat().st_size, 'Invalid code file')


def unpack(target, digest):
    require(re.fullmatch('[0-9a-f]{64}', digest), 'Invalid digest')
    with os.fdopen(os.open(ARCHIVE, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as source:
        require(stat.S_ISREG(os.fstat(source.fileno()).st_mode), 'Not a regular package')
        data = source.read(4 * 1024 * 1024 + 1)
    require(len(data) <= 4 * 1024 * 1024 and hashlib.sha256(data).hexdigest() == digest, 'Package mismatch')
    with gzip.GzipFile(fileobj=io.BytesIO(data)) as stream:
        content = stream.read(5 * 1024 * 1024 + 1)
    require(len(content) <= 5 * 1024 * 1024, 'Archive expands beyond limit')
    target.mkdir()
    remaining = FILES.copy()
    with tarfile.open(fileobj=io.BytesIO(content), mode='r:') as archive:
        for member in archive:
            require(member.type in (tarfile.REGTYPE, tarfile.AREGTYPE) and not member.issparse()
                    and member.name in remaining and 0 < member.size <= 2_000_000, 'Unexpected package entry')
            remaining.remove(member.name)
            (target / member.name).write_bytes(archive.extractfile(member).read())
    require(not remaining, 'Incomplete package')
    (target / MARKER).write_text(digest + '\n')
    for entry in target.iterdir():
        entry.chmod(0o644)
    target.chmod(0o755)


def probe():
    subprocess.run(['/usr/bin/systemctl', 'is-active', '--quiet', SERVICE], check=True, timeout=5)
    client = http.client.HTTPConnection('127.0.0.1', 3031, timeout=4)
    try:
        client.request('GET', '/')
        response = client.getresponse()
        page = (LIVE / 'index.html').read_bytes()
        require(response.status == 200 and response.read(len(page) + 1) == page, 'Homepage mismatch')
        client.close()
        client.request('GET', '/api/pond')
        response = client.getresponse()
        require(response.status == 200 and response.getheader('Content-Type', '').startswith('text/event-stream'),
                'Missing SSE stream')
        for _line in range(10):
            line = response.readline(1048576)
            if line.startswith(b'data:'):
                snapshot = json.loads(line[5:])
                require(isinstance(snapshot, dict) and isinstance(snapshot.get('fish'), list), 'Invalid snapshot')
                return
        raise RuntimeError('Missing snapshot')
    finally:
        client.close()


def restart():
    subprocess.run(['/usr/bin/systemctl', 'restart', SERVICE], check=True, timeout=120)
    deadline = time.monotonic() + 30
    while True:
        try:
            probe()
            return
        except (OSError, ValueError, RuntimeError, http.client.HTTPException, subprocess.SubprocessError):
            if time.monotonic() >= deadline:
                raise
            time.sleep(1)


def exchange(first, second):
    subprocess.run(['/usr/bin/mv', '--exchange', '--no-copy', '-T', first, second], check=True)


def backup():
    BACKUPS.mkdir(mode=0o700, exist_ok=True)
    snapshot = Path(tempfile.mkdtemp(prefix=time.strftime('%Y%m%d-%H%M%S-'), dir=BACKUPS))
    shutil.copytree(LIVE, snapshot / 'code')
    with sqlite3.connect(f'file:{DATABASE}?mode=ro', uri=True) as source, sqlite3.connect(snapshot / 'pond.sqlite') as saved:
        source.backup(saved)
        require(saved.execute('PRAGMA quick_check').fetchone() == ('ok',), 'Backup integrity check failed')
    print('Previous version:', snapshot.name, flush=True)


def publish(operation, value):
    check_directory(LIVE)
    require(DATABASE.is_file() and not DATABASE.is_symlink(), 'Missing game database')
    require(Path('/etc/pixel-pond.env').is_file(), 'Missing game environment')
    with tempfile.TemporaryDirectory(dir=LIVE.parent, prefix='.pond-') as directory:
        target = Path(directory) / 'code'
        if operation == 'restore':
            require(re.fullmatch(r'[0-9]{8}-[0-9]{6}-[a-zA-Z0-9_-]{8}', value), 'Invalid backup name')
            source = BACKUPS / value / 'code'
            check_directory(source)
            shutil.copytree(source, target)
        else:
            require(operation in ('release', 'preflight'), 'Unknown operation')
            unpack(target, value)
        check_directory(target)
        if operation == 'preflight':
            first, second = Path(directory) / 'first', Path(directory) / 'second'
            first.mkdir()
            second.mkdir()
            exchange(first, second)
            probe()
            print('Preflight OK; no production changes')
            return
        backup()
        exchange(target, LIVE)
        try:
            restart()
        except Exception:
            print('Release failed; restoring previous code only', file=sys.stderr, flush=True)
            exchange(target, LIVE)
            subprocess.run(['/usr/bin/systemctl', 'reset-failed', SERVICE], check=False)
            restart()
            raise
        print('Activated and verified:', value)


if __name__ == '__main__':
    require(os.geteuid() == 0 and len(sys.argv) == 3, 'Expected administrator, action and digest or backup name')
    os.umask(0o077)
    with Path('/run/pond-release.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        publish(sys.argv[1], sys.argv[2])
