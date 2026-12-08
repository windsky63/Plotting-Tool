"""Package the verified current frontend snapshot without committing user changes."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import zipfile

ROOT = Path(__file__).resolve().parent.parent
REPO = ROOT.parent
EXCLUDED = {'app-config.json', 'app-config.example.json', 'cors-test.html', 'test_ocr.html',
            'electron.js', 'electron-is-dev.js', 'preload.js'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--label', required=True)
    parser.add_argument('--verification', required=True, type=Path)
    args = parser.parse_args()
    if not args.label or any(c in args.label for c in '/\\:'):
        raise ValueError('Invalid release label')
    verification = json.loads(args.verification.read_text(encoding='utf-8'))
    for key in ('productionBuildPassed', 'frontendTestsPassed', 'browserExportPassed'):
        if verification.get(key) is not True:
            raise ValueError(f'Missing passing verification: {key}')
    build = ROOT/'build'
    if not (build/'fonts/NotoSansSC-VF.ttf').is_file():
        raise ValueError('Bundled vector font missing')
    main_js = list((build/'static/js').glob('main.*.js'))
    if len(main_js)!=1 or 'both-image' not in main_js[0].read_text(encoding='utf-8'):
        raise ValueError('Build does not include both export renderers')
    base_commit = subprocess.check_output(['git','rev-parse','HEAD'],cwd=REPO,text=True).strip()
    entries = {}
    for directory,prefix in [(build,'build_prod'), (ROOT/'src','source_update/src'),
                             (ROOT/'public','source_update/public')]:
        for p in sorted(directory.rglob('*')):
            if p.is_file() and p.name not in EXCLUDED and p.suffix not in ('.map','.pyc'):
                entries[prefix+'/'+p.relative_to(directory).as_posix()]=p.read_bytes()
    for name in ('package.json','package-lock.json','scripts/sync_pdfjs_worker.mjs','scripts/package_vector_update.py'):
        entries['source_update/'+name]=(ROOT/name).read_bytes()
    entries['source_update/.env.production']=b'REACT_APP_SERVER_PAGE_CACHE=true\nREACT_APP_IMAGE_FIRST_PDF=true\nREACT_APP_TEST_MIRROR=false\n'
    verification['baseCommit']=base_commit
    verification['sourceSnapshot']='current working tree, including uncommitted frontend changes'
    entries['validation/verification.json']=json.dumps(verification,ensure_ascii=False,indent=2).encode('utf-8')
    notes=f'''落图工具服务器部署包：{args.label}

本次更新
1. 默认导出“可编辑版与矢量标注版”。焊口框、引线及文字均输出为矢量路径。
2. 保留“可编辑版与图片标注版”选项。图片版保留外围透明区域裁剪优化。
3. 保留“仅导出可编辑版”、保存、草稿与元数据流程。
4. 矢量文字使用包内 Noto Sans SC 开源字体并转为轮廓，不依赖阅读器字体。
   首次矢量导出会从本站加载约 17.8 MB 字体，后续复用并可使用浏览器 HTTP 缓存。
   矢量标注文字不提供文本检索；可编辑数据仍在单独的可编辑版 PDF 中。
   字体加载或字符支持失败时会提示改用图片版，不静默跳过文字。

部署步骤（服务器原有端口、代理与服务方式保持一致）
1. 使用者先保存或导出当前图纸，关闭旧网页。
2. 备份实际静态目录、app-config.json 和源码。不要删除 runtime、数据库或草稿。
3. 将包内 build_prod 的全部内容覆盖到实际 STATIC_ROOT；尤其同步 fonts 和 static 子目录。
   必须保留服务器原有 app-config.json。本包不包含该配置，不替换服务器连接信息。
   如果目录名不是 build_prod，仍应将其中的内容部署到服务实际使用的静态根目录。
4. 按原方式重启现有网页服务；反向代理/CDN 如有静态缓存，应刷新 index.html。
   浏览器 Ctrl+F5。不要清除网站数据，以免丢失本机草稿和用户键。
5. 打开图纸，验证导出菜单的三个入口，分别导出矢量版和图片版，核对第8-12页及打印预览。
   字体 URL 应可访问：<站点地址>/fonts/NotoSansSC-VF.ttf（子路径部署需加相应前缀）。

源码同步（仅维护服务器源码时需要）
将 source_update 内源码、public、包文件、scripts 同步到 pdf_viewer，保留服务器配置。
本包为当前工作区完整前端快照，包含本轮修改及原有未提交的前端修改。
未自动提交 Git；基础提交为 {base_commit}。具体文件由 SHA256SUMS.txt 校验。
需要重新构建时运行 npm ci --ignore-scripts，然后 npm run build；将 build 内容部署到实际静态目录。
仅部署预构建 build_prod 不需要在服务器安装新的 Python 包或 npm 依赖。

验证
前端测试：{verification.get('frontendPassedCount')} 项通过，{verification.get('frontendSkippedCount')} 项既有跳过。
生产构建、PDF.js 运行时与版本化 worker 校验通过。
浏览器导出验证详情见 validation/verification.json。
这是本地验证，不代表已复现或保证修复 WPS 偶发问题；尚未进行实体打印验收。
本包未连接或更新生产服务器。

校验与回滚
包内 SHA256SUMS.txt 校验载荷文件；包外 .sha256.txt 校验整个 ZIP。
需要回滚时恢复备份的静态目录、配置和源码，按原方式重启并 Ctrl+F5。
图片版入口可作为导出兼容性回退，不需要删除或改写原 PDF。
'''
    entries['更新说明.txt']=notes.encode('utf-8-sig')
    manifest={'label':args.label,'baseCommit':base_commit,'sourceSnapshot':'working-tree',
              'staticRoot':'build_prod','backendUpdateRequired':False,'preserveServerConfig':True,
              'defaultAnnotationRendering':'vector','retainedAnnotationRendering':'image'}
    entries['release-manifest.json']=json.dumps(manifest,ensure_ascii=False,indent=2).encode('utf-8')
    entries['SHA256SUMS.txt']=''.join(f'{hashlib.sha256(data).hexdigest()}  {name}\n'
        for name,data in sorted(entries.items())).encode('utf-8')
    release=REPO/'releases';release.mkdir(exist_ok=True)
    archive=release/f'落图工具-部署包-{args.label}.zip'
    checksum=archive.with_suffix('.zip.sha256.txt')
    note_path=archive.with_name(archive.stem+'-更新说明.txt')
    if any(p.exists() for p in (archive,checksum,note_path)):
        raise ValueError('Release already exists; choose a new label')
    with zipfile.ZipFile(archive,'x',compression=zipfile.ZIP_DEFLATED,compresslevel=6) as z:
        for name,data in sorted(entries.items()):z.writestr(name,data)
    with zipfile.ZipFile(archive) as z:
        assert z.testzip() is None
        for name,data in entries.items():assert hashlib.sha256(z.read(name)).digest()==hashlib.sha256(data).digest(),name
        assert not any(n.endswith('/app-config.json') or n.lower().endswith('.pdf') for n in z.namelist())
    digest=hashlib.sha256(archive.read_bytes()).hexdigest()
    checksum.write_text(f'{digest}  {archive.name}\n',encoding='utf-8')
    note_path.write_text(notes,encoding='utf-8-sig')
    print(json.dumps({'archive':str(archive),'bytes':archive.stat().st_size,'sha256':digest,'files':len(entries)},ensure_ascii=False,indent=2))


if __name__=='__main__':
    main()
