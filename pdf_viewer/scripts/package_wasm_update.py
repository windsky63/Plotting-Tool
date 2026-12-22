"""Package the page rotation and WASM decoder frontend update."""
import hashlib
import json
import re
from pathlib import Path
import subprocess
import zipfile

APP = Path(__file__).resolve().parents[1]
REPO = APP.parent
LABEL = '20261214-04-顶部旋转工具栏与快捷键'
EXCLUDED = {'app-config.json', 'app-config.example.json', 'cors-test.html',
            'test_ocr.html', 'electron.js', 'electron-is-dev.js', 'preload.js'}


def main():
    subprocess.run(['node', 'scripts/verify_pdfjs6_build.mjs'], cwd=APP, check=True)
    main_js = list((APP / 'build/static/js').glob('main.*.js'))
    assert len(main_js) == 1
    bundle = main_js[0].read_text(encoding='utf-8')
    bundle = re.sub(r'\\u([0-9a-fA-F]{4})', lambda match: chr(int(match[1], 16)), bundle)
    bundle = re.sub(r'\\x([0-9a-fA-F]{2})', lambda match: chr(int(match[1], 16)), bundle)
    for marker in ['页面旋转角度', '向左旋转90°', '向右旋转90°', 'Alt+Q', 'Alt+E', 'data-view-rotation']:
        assert marker in bundle, f'Rotation build marker missing: {marker}'
    base = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=REPO, text=True).strip()
    entries = {}
    for folder, prefix in [('build', 'build_prod'), ('src', 'source_update/src'),
                           ('public', 'source_update/public')]:
        root = APP / folder
        for path in sorted(root.rglob('*')):
            if path.is_file() and path.name not in EXCLUDED and path.suffix not in ('.map', '.pyc'):
                entries[prefix + '/' + path.relative_to(root).as_posix()] = path.read_bytes()
    for name in ['package.json', 'package-lock.json', 'scripts/sync_pdfjs_worker.mjs',
                 'scripts/verify_pdfjs6_build.mjs', 'scripts/package_wasm_update.py']:
        entries['source_update/' + name] = (APP / name).read_bytes()
    entries['source_update/.env.production'] = (
        b'GENERATE_SOURCEMAP=false\nREACT_APP_SERVER_PAGE_CACHE=true\n'
        b'REACT_APP_IMAGE_FIRST_PDF=true\nREACT_APP_TEST_MIRROR=false\n')
    notes = '''落图工具服务器更新包：20261214-04-顶部旋转工具栏与快捷键

修复内容
旋转控件移到顶部工具栏的缩放控件旁，移除图纸区域内原来的浮动旋转条。
快捷键：Alt+Q 当前页向左旋转90°；Alt+E 当前页向右旋转90°。
在输入框中输入、绘制或拖动标注时不会触发旋转快捷键。
按钮悬停提示与快捷键帮助同步更新。包内 preview 提供本地组件渲染截图。
修复旋转控件引用未定义 draggingAnnotation 变量导致打开 PDF 后白屏的问题。
改为使用 usePDFAnnotations 返回的 hookDraggingAnnotation 状态。
新增整个 PDFViewer 的未定义变量回归检查，覆盖控件渲染中的状态引用。
页面旋转：顶部工具栏可左转/右转90°、输入任意角度或复位。
图纸与标注一起旋转，新增标注、拖动、框选删除及 OCR 坐标同步转换。
每页分别记住本次打开期间的角度；重新打开文件恢复原方向。
本功能调整查看方向，保存和导出的 PDF 保持原方向。
PDF.js 所有 PDF 加载入口配置 wasmUrl，并随网页携带同版本解码资源。
解决 JPEG 首页可见而 CCITT 黑白扫描后续页空白的问题。
本包是当前工作区的前端构建及源码快照，包含已有未提交前端改动。
仅更新前端；不包含后端服务脚本、用户 PDF、服务器配置、依赖或运行数据。

部署步骤
1. 使用者先保存当前工作。备份服务器实际静态目录和 app-config.json。
2. 将 build_prod 文件夹内的全部内容覆盖到该实例实际 STATIC_ROOT。
   默认目录为 pdf_viewer/build_prod；若实际使用其他目录，以服务配置为准。
   必须同时上传 index.html、static、pdf.worker-6.3.289.min.mjs、
   pdfjs-6.3.289 文件夹和 fonts 等资源，不能只替换 JS。
   保留服务器现有 app-config.json，不要先清空目录。
3. 保持原有端口、代理、环境变量、服务启动方式、runtime、数据库和草稿。
   按原方式重启现有网页服务；如有代理/CDN 缓存，刷新首页和静态资源缓存。
4. 浏览器 Ctrl+F5 后重新打开原 PDF，检查第 2、3、44 页。
   检查顶部缩放旁的旋转控件，试用 Alt+Q / Alt+E 及小角度旋转；添加、拖动和框选删除标注，
   检查 OCR 选区、缩放、翻页后返回，再导出并重开确认标注位置正确。
   不要清除浏览器网站数据，以免删除本机草稿。
5. 浏览器网络面板应看到同站点 pdfjs-6.3.289/wasm/jbig2.wasm 请求成功。
   可直接访问 <站点地址>/pdfjs-6.3.289/wasm/jbig2.wasm 检查资源是否可达；
   子路径部署需包含站点前缀。若服务器禁止 .wasm，允许该扩展名，
   建议 MIME 类型 application/wasm；该地址必须返回二进制资源而不是 HTML 首页。

源码维护
source_update 为可选源码快照；使用预构建 build_prod 部署无需 npm install 或重新构建。
仅在需要维护源码时同步 source_update 到 pdf_viewer，保留服务器配置。
source_update/.env.production 只含前端构建开关，不替换服务器进程环境变量。

本地验证
页面旋转及未定义变量回归测试43项通过；WASM配置相关测试15项通过。
本次工具栏、快捷键及未定义变量检查3组19项通过。
生产构建及解码资源完整性检查通过。
原始样本 44 页图片均通过本地 PDF.js 解码验证。
未进行浏览器逐页视觉验收，未连接服务器或执行部署。

校验与回滚
SHA256SUMS.txt 校验包内文件；包外 .sha256.txt 校验整个 ZIP。
回滚时恢复备份的静态目录及配置，重启原服务并 Ctrl+F5。
'''
    entries['更新部署说明.txt'] = notes.encode('utf-8-sig')
    for name in ['rotation-toolbar.png', 'rotation-toolbar-detail.png']:
        entries['preview/' + name] = (REPO / 'preview-artifacts' / name).read_bytes()
    entries['release-manifest.json'] = json.dumps({
        'label': LABEL, 'baseCommit': base, 'sourceSnapshot': 'current working tree',
        'backendUpdateRequired': False, 'preserveServerConfig': True,
        'staticRoot': 'build_prod', 'pdfjsVersion': '6.3.289',
        'wasmDirectory': 'pdfjs-6.3.289/wasm/', 'serverDeployed': False,
        'features': ['page-view-rotation', 'ccitt-wasm-decoding', 'toolbar-rotation-controls', 'alt-q-alt-e-shortcuts'],
    }, ensure_ascii=False, indent=2).encode('utf-8')
    entries['SHA256SUMS.txt'] = ''.join(
        f'{hashlib.sha256(data).hexdigest()}  {name}\n'
        for name, data in sorted(entries.items())).encode('utf-8')
    release = REPO / 'releases'
    release.mkdir(exist_ok=True)
    archive = release / f'落图工具-部署包-{LABEL}.zip'
    with zipfile.ZipFile(archive, 'x', zipfile.ZIP_DEFLATED, compresslevel=6) as package:
        for name, data in sorted(entries.items()):
            package.writestr(name, data)
    with zipfile.ZipFile(archive) as package:
        assert package.testzip() is None
        for name, data in entries.items():
            assert hashlib.sha256(package.read(name)).digest() == hashlib.sha256(data).digest()
        assert not any(name.endswith('/app-config.json') or name.lower().endswith('.pdf')
                       for name in package.namelist())
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    archive.with_suffix('.zip.sha256.txt').write_text(f'{digest}  {archive.name}\n', encoding='utf-8')
    archive.with_name(archive.stem + '-更新部署说明.txt').write_text(notes, encoding='utf-8-sig')
    print(json.dumps({'archive': str(archive), 'bytes': archive.stat().st_size,
                      'files': len(entries), 'sha256': digest}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
