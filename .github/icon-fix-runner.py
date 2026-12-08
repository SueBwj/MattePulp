import io
import json
import math
import os
from pathlib import Path
import re
import signal
import subprocess
import tarfile
import tempfile
import urllib.request


def run(arguments, cwd, timeout, stdout, stderr):
    process = subprocess.Popen(arguments, cwd=cwd, stdout=stdout, stderr=stderr, start_new_session=True)
    try:
        output, errors = process.communicate(timeout=timeout)
        return process.returncode, output, errors
    except subprocess.TimeoutExpired:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        process.communicate(timeout=10)
        raise


def measures(output):
    text = output.decode('utf-8')
    crop = re.findall(r'^Icon reference: [^\n]+; source-to-system mean channel difference: ([0-9.]+)$', text, re.MULTILINE)
    full = re.findall(r'^Source-to-system full image mean channel difference: ([0-9.]+)$', text, re.MULTILINE)
    if len(crop) != 1 or len(full) != 1:
        raise ValueError()
    values = [float(crop[0]), float(full[0])]
    if any(not math.isfinite(v) or v < 0 or v > 255 for v in values):
        raise ValueError()
    return values


def main():
    stage = 'source'
    try:
        url = 'https://api.github.com/repos/' + os.environ['GITHUB_REPOSITORY'] + '/tarball/' + os.environ['GITHUB_SHA']
        request = urllib.request.Request(url, headers={'Accept': 'application/vnd.github+json', 'User-Agent': 'icon-fix-check'})
        with urllib.request.urlopen(request, timeout=60) as response:
            payload = response.read(64 * 1024 * 1024 + 1)
        if len(payload) > 64 * 1024 * 1024:
            raise ValueError()
        with tempfile.TemporaryDirectory() as temp:
            tmp = Path(temp)
            with tarfile.open(fileobj=io.BytesIO(payload), mode='r:gz') as archive:
                members = archive.getmembers()
                if (not members or sum(m.size for m in members) > 512 * 1024 * 1024
                        or any(m.issym() or m.islnk() or not (m.isfile() or m.isdir())
                               or m.name.startswith('/') or '..' in Path(m.name).parts for m in members)):
                    raise ValueError()
                archive.extractall(tmp, members=members)
            roots = [p for p in tmp.iterdir() if p.is_dir()]
            if len(roots) != 1:
                raise ValueError()
            root = roots[0]
            build = tmp / 'build'
            stage = 'build'
            code, _, _ = run(['bash', str(root / 'build-macos.sh'), str(build)], root, 480,
                              subprocess.DEVNULL, subprocess.DEVNULL)
            if code != 0:
                raise ValueError()
            bundle, source = build / 'Sue-Paper.app', root / 'assets/app-icon.png'
            script = root / 'tests/package/macos-icon.swift'
            stage = 'valid-bundle'
            code, out, _ = run(['swift', str(script), str(bundle), str(source)], root, 60,
                                subprocess.PIPE, subprocess.DEVNULL)
            good = measures(out)
            if code != 0 or not (good[0] >= 12 and good[1] < 12):
                raise ValueError()
            stage = 'wrong-icon-preparation'
            text = script.read_text()
            old = 'let system = CommandLine.arguments.count == 4\n    ? NSWorkspace.shared.icon(for: .application)\n    : NSWorkspace.shared.icon(forFile: bundle.path)'
            if text.count(old) != 1:
                raise ValueError()
            wrong = tmp / 'wrong.swift'
            wrong.write_text(text.replace(old, 'let system = NSWorkspace.shared.icon(for: .folder)'))
            results = {}
            for kind, path, extra in [('generic', script, ['--generic-icon']), ('wrong', wrong, [])]:
                stage = kind + '-control'
                code, out, err = run(['swift', str(path), str(bundle), str(source)] + extra,
                                     root, 60, subprocess.PIPE, subprocess.PIPE)
                diffs = measures(out)
                if code != 1 or err.splitlines() != [b'The system icon does not match the product source'] or any(x < 12 for x in diffs):
                    raise ValueError()
                results[kind] = {'cropped': diffs[0], 'full': diffs[1], 'rejected': True}
            result = {'status': 'ok', 'valid': {'cropped': good[0], 'full': good[1]}, 'controls': results}
            stage = 'cleanup'
        print(json.dumps(result, sort_keys=True))
        return 0
    except Exception:
        print(json.dumps({'status': 'error', 'stage': stage}, sort_keys=True))
        return 1


raise SystemExit(main())
