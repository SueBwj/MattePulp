import io
import json
import math
import os
from pathlib import Path
import signal
import subprocess
import tarfile
import tempfile
import urllib.request

TOP = {'classification', 'generic_control', 'bundle_valid', 'raster_pixels',
       'source_full_available', 'source_crop_available', 'source_device_available',
       'file_logical_size', 'generic_logical_size', 'file_representations', 'generic_representations',
       'file_representations_truncated', 'generic_representations_truncated',
       'baseline_device_rgb', 'generic_device_rgb', 'tiff', 'proposed',
       'file_path_difference_crop', 'generic_path_difference_crop',
       'file_path_difference_full', 'generic_path_difference_full'}
FLAGS = {'bundle_valid', 'source_full_available', 'source_crop_available', 'source_device_available',
         'generic_representations_truncated'}
DIFFERENCES = {'baseline_device_rgb', 'generic_device_rgb', 'file_path_difference_crop',
               'generic_path_difference_crop', 'file_path_difference_full', 'generic_path_difference_full'}
NESTED_FLAGS = {'file_available', 'generic_available', 'file_full_available', 'file_crop_available',
                'generic_full_available', 'generic_crop_available'}
NESTED_DIFFERENCES = {'file_generic_full', 'file_generic_crop', 'file_source_full', 'file_source_crop',
                      'generic_source_full', 'generic_source_crop', 'file_source_paired_crop',
                      'generic_source_paired_crop'}
NESTED = NESTED_FLAGS | NESTED_DIFFERENCES | {'file_pixels', 'generic_pixels'}
CLASSES = {'undetermined', 'likely-generic-fallback', 'comparison-path-difference'}


def scalar(value, maximum, nullable=True):
    return (nullable and value is None) or (type(value) in (int, float) and math.isfinite(value)
                                             and 0 <= value <= maximum)


def dimensions(value, nullable=True, integral=True):
    return (nullable and value is None) or (isinstance(value, list) and len(value) == 2
        and all(scalar(item, 100000, False) and (not integral or type(item) is int) for item in value))


def representations(value, nullable=True):
    return (nullable and value is None) or (isinstance(value, list) and len(value) <= 32
        and all(dimensions(item, nullable=False) for item in value))


def validate(data):
    if not isinstance(data, dict) or set(data) != TOP:
        return False
    if any(type(data[key]) is not str or data[key] not in CLASSES for key in ('classification', 'generic_control')):
        return False
    if any(type(data[key]) is not bool for key in FLAGS):
        return False
    if data['file_representations_truncated'] is not None and type(data['file_representations_truncated']) is not bool:
        return False
    if not dimensions(data['raster_pixels'], nullable=False):
        return False
    if not dimensions(data['file_logical_size'], integral=False) or not dimensions(data['generic_logical_size'], nullable=False, integral=False):
        return False
    if not representations(data['file_representations']) or not representations(data['generic_representations'], nullable=False):
        return False
    if any(not scalar(data[key], 255) for key in DIFFERENCES):
        return False
    for key in ('tiff', 'proposed'):
        value = data[key]
        if not isinstance(value, dict) or set(value) != NESTED:
            return False
        if any(type(value[field]) is not bool for field in NESTED_FLAGS):
            return False
        if any(not dimensions(value[field]) for field in ('file_pixels', 'generic_pixels')):
            return False
        if any(not scalar(value[field], 255) for field in NESTED_DIFFERENCES):
            return False
    return True


def run_command(arguments, cwd, timeout, stdout, stderr):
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


def generic_rejected(code, errors):
    return code == 1 and errors.splitlines() == [b'The system icon does not match the product source']


def main():
    stage = 'source'
    try:
        url = 'https://api.github.com/repos/' + os.environ['GITHUB_REPOSITORY'] + '/tarball/' + os.environ['GITHUB_SHA']
        req = urllib.request.Request(url, headers={'Accept': 'application/vnd.github+json', 'User-Agent': 'icon-diagnostic'})
        with urllib.request.urlopen(req, timeout=60) as response:
            payload = response.read(64 * 1024 * 1024 + 1)
        if len(payload) > 64 * 1024 * 1024:
            raise ValueError()
        with tempfile.TemporaryDirectory() as temp:
            rootdir = Path(temp)
            with tarfile.open(fileobj=io.BytesIO(payload), mode='r:gz') as archive:
                members = archive.getmembers()
                if (not members or sum(m.size for m in members) > 512 * 1024 * 1024
                        or any(m.issym() or m.islnk() or not (m.isfile() or m.isdir())
                               or m.name.startswith('/') or '..' in Path(m.name).parts for m in members)):
                    raise ValueError()
                archive.extractall(rootdir, members=members)
            roots = [p for p in rootdir.iterdir() if p.is_dir()]
            if len(roots) != 1:
                raise ValueError()
            root = roots[0]
            output = rootdir.joinpath('build')
            stage = 'build'
            code, _, _ = run_command(['bash', str(root.joinpath('build-macos.sh')), str(output)],
                                     root, 480, subprocess.DEVNULL, subprocess.DEVNULL)
            if code != 0:
                raise ValueError()
            bundle = output.joinpath('Sue-Paper.app')
            source = root.joinpath('assets', 'app-icon.png')
            package = root.joinpath('tests', 'package')
            stage = 'diagnostic'
            code, raw, _ = run_command(['swift', str(package.joinpath('macos-icon-diagnostic.swift')),
                                        str(bundle), str(source)], root, 60,
                                       subprocess.PIPE, subprocess.DEVNULL)
            if code != 0 or len(raw) > 32768:
                raise ValueError()
            diagnostic = json.loads(raw)
            if not validate(diagnostic):
                raise ValueError()
            stage = 'negative-control'
            code, _, errors = run_command(['swift', str(package.joinpath('macos-icon.swift')),
                                           str(bundle), str(source), '--generic-icon'], root, 60,
                                          subprocess.DEVNULL, subprocess.PIPE)
            if not generic_rejected(code, errors):
                raise ValueError()
            result = {'status': 'ok', 'generic_rejected': True, 'diagnostic': diagnostic}
            stage = 'cleanup'
        print(json.dumps(result, sort_keys=True))
        return 0
    except Exception:
        print(json.dumps({'status': 'error', 'stage': stage}, sort_keys=True))
        return 1


raise SystemExit(main())
