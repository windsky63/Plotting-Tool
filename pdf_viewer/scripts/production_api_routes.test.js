const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PDFDocument } = require('pdf-lib');

for (const entry of ['prod_server_with_autosave_proxy.js']) {
  test(`${entry}: real startup routes optimization before SPA fallback`, { timeout: 20000 }, async () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'luotu-api-routes-'));
    // Let the OS allocate a port and announce the actual address from the child.
    const bootstrap = `
      const http = require('http');
      const listen = http.Server.prototype.listen;
      http.Server.prototype.listen = function(...args) {
        this.once('listening', () => console.log('TEST_PORT=' + this.address().port));
        return listen.apply(this, args);
      };
      require(process.argv[1]);
    `;
    const child = spawn(process.execPath, ['-e', bootstrap, path.join(__dirname, entry)], {
      windowsHide: true,
      env: { ...process.env, HOST: '127.0.0.1', PORT: '0', ENABLE_PDF_PAGE_CACHE: '0',
        AUDIT_DIR: path.join(temp, 'audit'), PROCESSING_LOG_DIR: path.join(temp, 'processing') },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const exited = once(child, 'exit');
    let logs = '';
    try {
      const port = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('Startup timeout: ' + logs)), 8000);
        child.stdout.on('data', data => {
          logs += data;
          const match = logs.match(/TEST_PORT=(\d+)/);
          if (match) { clearTimeout(timer); resolve(match[1]); }
        });
        child.stderr.on('data', data => { logs += data; });
        child.once('error', error => { clearTimeout(timer); reject(error); });
        child.once('exit', () => { clearTimeout(timer); reject(Error(logs)); });
      });
      const base = `http://127.0.0.1:${port}`;
      const html = await (await fetch(base + '/admin')).text();
      const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
      const vm = require('node:vm');
      new vm.Script(script);
      const pager = { querySelectorAll: () => [], querySelector: () => ({}) };
      const context = vm.createContext({ el: () => pager });
      vm.runInContext(script.slice(script.indexOf('const pageStates'), script.indexOf('const resetPages')), context);
      assert.equal(vm.runInContext("paginate('test', Array.from({length:25}, (_, i) => i)).length", context), 10);
      assert.equal(vm.runInContext("pageStates.test.page = 3; paginate('test', Array.from({length:25}, (_, i) => i))[0]", context), 20);
      assert.equal(vm.runInContext("paginate('test', [1,2]).length", context), 2);
      assert.equal(vm.runInContext('pageStates.test.page', context), 1);
      assert.equal(vm.runInContext("paginate('test', []).length", context), 0);
      const token = html.match(/'X-Update-Token': '([^']+)'/)[1];
      const noticeUrl = base + '/api/admin/update-notice';
      assert.equal((await fetch(noticeUrl, { method: 'POST' })).status, 403);
      const controller = new AbortController();
      const stream = await fetch(base + '/api/update-notices/stream', { signal: controller.signal });
      const reader = stream.body.getReader();
      await reader.read();
      const sent = await fetch(noticeUrl, { method: 'POST', headers: {
        'Content-Type': 'application/json', 'X-Update-Token': token
      }, body: JSON.stringify({ message: 'Update soon' }) });
      assert.equal((await sent.json()).connections, 1);
      assert.match(new TextDecoder().decode((await reader.read()).value), /Update soon/);
      controller.abort();
      const status = await fetch(base + '/api/pdf-export/optimize/status');
      assert.equal(status.status, 200);
      assert.match(status.headers.get('content-type'), /application\/json/);
      assert.equal((await status.json()).available, true);
      const missing = await fetch(base + '/api/nonexistent-route-check');
      assert.equal(missing.status, 404);
      assert.deepEqual(await missing.json(), { error: 'api_not_found' });
      const doc = await PDFDocument.create();
      doc.addPage();
      doc.context.register(doc.context.stream(Buffer.alloc(100000, 65)));
      const bytes = await doc.save({ useObjectStreams: false });
      const result = await fetch(base + '/api/pdf-export/optimize', { method: 'POST', body: bytes });
      assert.equal(result.status, 200);
      assert.match(result.headers.get('content-type'), /application\/pdf/);
      assert.ok((await result.arrayBuffer()).byteLength < bytes.length);
    } finally {
      child.kill();
      await exited;
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
}
