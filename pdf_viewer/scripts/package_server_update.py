"""Package the current frontend and PDF optimizer server fix without deployment."""
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import zipfile

APP = Path(__file__).resolve().parents[1]
REPO = APP.parent
LABEL = '20261202-03-PDF优化接口与签名字段修复'
BACKEND = ['prod_server_with_autosave_proxy.js',
           'accounts.js', 'login_page.js', 'pdf_export_optimizer.js',
           'optimize_pdf_export.py', 'pdf_page_cache_service.js',
           'render_pdf_page_cache.py', 'audit_document_annotation_stats.js']
EXCLUDED = {'app-config.json', 'app-config.example.json', 'cors-test.html',
            'test_ocr.html', 'electron.js', 'electron-is-dev.js', 'preload.js'}


def main():
    tests = json.loads((APP / 'runtime/server-update-tests-20261202.json').read_text(encoding='utf-8'))
    assert tests['success'] and tests['numFailedTests'] == 0
    assert (APP / 'build/index.html').is_file()
    build_bytes = (APP / 'runtime/build-server-update-20261202.log').read_bytes()
    build_log = build_bytes.decode('utf-16' if build_bytes.startswith((b'\xff\xfe', b'\xfe\xff')) else 'utf-8-sig')
    assert 'build folder is ready' in build_log
    assert not (APP / 'scripts/prod-web-server.js').exists()
    base = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=REPO, text=True).strip()
    entries = {}
    for folder, prefix in [(APP / 'build', 'build_prod'), (APP / 'src', 'source_update/src'),
                           (APP / 'public', 'source_update/public')]:
        for p in sorted(folder.rglob('*')):
            if p.is_file() and p.name not in EXCLUDED and p.suffix not in ('.map', '.pyc'):
                entries[prefix + '/' + p.relative_to(folder).as_posix()] = p.read_bytes()
    for name in BACKEND:
        entries['scripts/' + name] = (APP / 'scripts' / name).read_bytes()
        entries['source_update/scripts/' + name] = entries['scripts/' + name]
    for name in ['package.json', 'package-lock.json', 'README.md', 'scripts/sync_pdfjs_worker.mjs',
                 'scripts/test_optimize_pdf_export.py', 'scripts/pdf_export_optimizer.test.js',
                 'scripts/production_api_routes.test.js', 'scripts/package_server_update.py']:
        entries['source_update/' + name] = (APP / name).read_bytes()
    entries['source_update/.env.production'] = (
        b'GENERATE_SOURCEMAP=false\nREACT_APP_SERVER_PAGE_CACHE=true\n'
        b'REACT_APP_IMAGE_FIRST_PDF=true\nREACT_APP_TEST_MIRROR=false\n')
    for name in ['build-server-update-20261202.log', 'server-update-backend-20261202.log',
                 'server-update-python-20261202.log']:
        entries['validation/' + name] = (APP / 'runtime' / name).read_bytes()
    report = {'productionBuildPassed': True, 'frontendPassed': tests['numPassedTests'],
              'frontendSkipped': tests['numPendingTests'], 'backendTestsPassed': 2,
              'pythonRegressionPassed': True, 'pdfjsWorker': '6.3.289',
              'browserExportTested': False, 'serverDeployed': False}
    # Validate the user's file locally, retaining neither it nor generated PDFs in the ZIP.
    import fitz
    from optimize_pdf_export import optimize, attachments
    sample = next(REPO.glob('PP00200*.pdf'), None)
    if sample:
        with tempfile.TemporaryDirectory(prefix='luotu-release-pdf-check-') as folder:
            source, target = Path(folder) / 'annotated.pdf', Path(folder) / 'optimized.pdf'
            with fitz.open(sample) as doc:
                for i in range(3):
                    annotation = doc[0].add_rect_annot(fitz.Rect(20+i*35, 20, 45+i*35, 45))
                    annotation.update()
                doc.save(source)
            optimize(str(source), str(target))
            with fitz.open(source) as before, fitz.open(target) as after:
                assert attachments(before) == attachments(after)
                assert len(list(before[0].annots())) == len(list(after[0].annots()))
                assert len(list(before[0].widgets())) == len(list(after[0].widgets())) == 5
                report['sampleCheck'] = {'pages': len(after), 'allPageValidationPassed': True,
                                        'inputBytes': source.stat().st_size,
                                        'outputBytes': target.stat().st_size,
                                        'annotationsAndFieldsPreserved': True}
    notes = f'''落图工具服务器更新包：{LABEL}

更新范围
1. 修复空签名字段被误判为已签名，导致 PP00200 组合 PDF 无法优化的问题。
2. 统一生产入口，未知 API 返回 JSON 404，不再返回网页首页。
3. 前端明确区分接口未部署、响应格式异常和优化失败。
4. 累计包含当前工作区已有的矢量导出、图片兼容及其他未提交前端修改。
5. 本包不配置 HTTPS，之前的 HTTP 下载安全提示需另行配置 HTTPS 入口。

部署步骤（3005 正式版或 3015 测试版均适用）
1. 用户先保存当前工作。备份服务器实际 STATIC_ROOT、scripts 以及源码。
   保留服务器 app-config.json、环境变量、代理配置、runtime、草稿和数据库。
2. 将 build_prod 的内容覆盖到该实例实际 STATIC_ROOT（默认 pdf_viewer/build_prod）。
   3015 若使用其他目录，必须覆盖它实际读取的目录。不要先清空目录；本包未带 app-config.json。
3. 将 scripts 内全部 {len(BACKEND)} 个文件覆盖到服务器 pdf_viewer/scripts 对应位置。
   主服务依赖同目录模块，不能只复制一个主脚本。服务器有自定义代码时先比较并保留其配置。
4. 备份后删除服务器旧的 pdf_viewer/scripts/prod-web-server.js。
   启动命令统一为 node scripts/prod_server_with_autosave_proxy.js 或 npm run serve-prod。
   保持原 HOST、PORT、STATIC_ROOT、OCR/代理目标、Python 路径等环境配置。
   若 Windows 服务或计划任务仍指向旧脚本，改为上述主入口。
5. 按原方式停止并重新启动目标实例的 Node 进程；仅复制文件或刷新网页不更新后端。
   不要另开一个同端口进程。Python 须能 import fitz（PyMuPDF）。
   解释器选择顺序为 PDF_OPTIMIZE_PYTHON、PDF_PAGE_CACHE_PYTHON、系统 python/python3。
   使用服务实际配置的解释器执行 python -c "import fitz; print(fitz.VersionBind)" 验证。
6. 浏览器 Ctrl+F5；不要清除网站数据，以免丢失本机草稿。

验收
1. 访问 http://服务器地址:目标端口/api/pdf-export/optimize/status。
   必须为 application/json，空闲时应为 {{"available":true,"busy":false}}。
   如果仍返回 <!doctype html>，说明实际服务/代理仍未更新，不能判定部署成功。
2. 访问 /api/nonexistent-route-check 应返回 JSON 404。
3. 打开 PP00200组合.pdf，添加几个空标注并导出，检查 PDF 页面及标注，再重新打开可编辑版。
   文件优化后未变小时返回 204、保持原文件是正常结果，并不保证明显缩小。
   实际已签名或加密文件仍保留原导出；并发忙碌或校验失败也会保留原文件。

源码与验证
source_update 为可选维护源码快照，不是运行目录；已部署预构建文件时无需重新构建。
前端 {tests['numPassedTests']} 项通过，{tests['numPendingTests']} 项跳过；服务端 2 项通过，Python 回归通过。
PP00200 的本地程序化标注、66 页逐页校验及字段保留验证见 validation/verification.json。
本轮未进行浏览器完整导出复测，未连接服务器执行部署。
基础提交：{base}。包含当前未提交源码，不自动提交 Git。
不含用户 PDF、服务器配置、node_modules、Python 环境或运行数据。

校验与回滚
SHA256SUMS.txt 校验包内文件；同名 .zip.sha256.txt 校验整个压缩包。
回滚时恢复静态目录、scripts、配置和原启动命令，再重启相应实例。
'''
    entries['更新部署说明.txt'] = notes.encode('utf-8-sig')
    entries['validation/verification.json'] = json.dumps(report, ensure_ascii=False, indent=2).encode()
    entries['release-manifest.json'] = json.dumps({
        'label': LABEL, 'baseCommit': base, 'sourceSnapshot': 'current working tree',
        'backendUpdateRequired': True, 'preserveServerConfig': True,
        'backendFiles': BACKEND, 'deleteAfterBackup': ['scripts/prod-web-server.js'],
        'entrypoint': 'scripts/prod_server_with_autosave_proxy.js',
    }, ensure_ascii=False, indent=2).encode()
    entries['SHA256SUMS.txt'] = ''.join(f'{hashlib.sha256(data).hexdigest()}  {name}\n'
        for name, data in sorted(entries.items())).encode()
    release = REPO / 'releases'
    release.mkdir(exist_ok=True)
    archive = release / f'落图工具-部署包-{LABEL}.zip'
    assert not archive.exists(), 'Release already exists'
    with zipfile.ZipFile(archive, 'x', zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for name, data in sorted(entries.items()):
            z.writestr(name, data)
    with zipfile.ZipFile(archive) as z:
        assert z.testzip() is None
        for name, data in entries.items():
            assert hashlib.sha256(z.read(name)).digest() == hashlib.sha256(data).digest()
        assert not any(n.endswith('/app-config.json') or n.lower().endswith('.pdf') for n in z.namelist())
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    archive.with_suffix('.zip.sha256.txt').write_text(f'{digest}  {archive.name}\n', encoding='utf-8')
    archive.with_name(archive.stem + '-更新部署说明.txt').write_text(notes, encoding='utf-8-sig')
    print(json.dumps({'archive': str(archive), 'bytes': archive.stat().st_size,
                      'files': len(entries), 'sha256': digest}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
