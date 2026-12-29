"""Create a source-only Docker deployment zip from the current working tree."""
from pathlib import Path
from datetime import datetime
import hashlib
import zipfile
import json


def main():
    root = Path(__file__).resolve().parents[1]
    name = 'luotu-docker-web-external8766-' + datetime.now().strftime('%Y%m%d-%H%M%S')
    files = [root / p for p in (
        'Dockerfile', '.dockerignore', 'compose.yaml', 'docker.env.example',
        'DOCKER.md', 'docker/app-config.json', 'docker/SERVER_DEPLOY.md',
        'root_scripts/package_docker.py',
        'pdf_viewer/package.json', 'pdf_viewer/package-lock.json',
        'pdf_viewer/scripts/prod_server_with_autosave_proxy.js',
        'pdf_viewer/scripts/accounts.js', 'pdf_viewer/scripts/login_page.js',
        'pdf_viewer/scripts/pdf_page_cache_service.js',
        'pdf_viewer/scripts/pdf_export_optimizer.js',
        'pdf_viewer/scripts/audit_document_annotation_stats.js',
        'pdf_viewer/scripts/render_pdf_page_cache.py',
        'pdf_viewer/scripts/optimize_pdf_export.py',
        'pdf_viewer/scripts/sync_pdfjs_worker.mjs',
    )]
    for directory in ('pdf_viewer/src', 'pdf_viewer/public'):
        for p in (root / directory).rglob('*'):
            if not p.is_file():
                continue
            relative = p.relative_to(root).as_posix()
            if relative in {
                'pdf_viewer/public/app-config.json',
                'pdf_viewer/public/electron.js',
                'pdf_viewer/public/electron-is-dev.js',
                'pdf_viewer/public/preload.js',
            }:
                continue
            if p.name.startswith('.env') or any(part in (
                'node_modules', 'runtime', '__pycache__', '.git'
            ) for part in p.parts):
                continue
            files.append(p)
    output = root / 'releases'
    output.mkdir(exist_ok=True)
    archive = output / (name + '.zip')
    manifest = []
    with zipfile.ZipFile(archive, 'x', zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for p in sorted(set(files)):
            relative = p.relative_to(root).as_posix()
            data = p.read_bytes()
            z.writestr(name + '/' + relative, data)
            manifest.append(hashlib.sha256(data).hexdigest() + '  ' + relative)
        scope = (json.dumps({
            'packageType': 'Docker source build: web with external original 8766 backend',
            'includedServices': ['web'],
            'annotationDraftBackend': 'external original 8766 backend; existing interfaces unchanged',
            'externalServices': ['original-8766', 'MinerU', 'weld-ai', 'support-chat'],
            'legacy8789Removed': True,
            'includesModels': False,
            'includesOfflineImages': False,
            'requiresInternetToBuild': True,
            'serverDeployed': False,
        }, ensure_ascii=False, indent=2) + '\n').encode('utf-8')
        z.writestr(name + '/deployment-scope.json', scope)
        manifest.append(hashlib.sha256(scope).hexdigest() + '  deployment-scope.json')
        z.writestr(name + '/MANIFEST.sha256', '\n'.join(manifest) + '\n')
    with zipfile.ZipFile(archive) as z:
        assert z.testzip() is None, 'Archive CRC validation failed'
        assert not any(n.endswith('/autosave_server.py') for n in z.namelist())
        assert name + '/pdf_viewer/public/app-config.json' not in z.namelist()
        assert name + '/pdf_viewer/public/electron.js' not in z.namelist()
        for line in manifest:
            expected, relative = line.split('  ', 1)
            assert hashlib.sha256(z.read(name + '/' + relative)).hexdigest() == expected
    checksum = hashlib.sha256(archive.read_bytes()).hexdigest()
    archive.with_suffix('.zip.sha256').write_text(
        checksum + '  ' + archive.name + '\n', encoding='utf-8'
    )
    print(f'Archive: {archive}')
    print(f'Files: {len(manifest)}; bytes: {archive.stat().st_size}')
    print(f'SHA256: {checksum}')


if __name__ == '__main__':
    main()
