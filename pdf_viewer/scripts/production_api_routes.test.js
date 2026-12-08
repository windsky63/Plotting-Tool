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
