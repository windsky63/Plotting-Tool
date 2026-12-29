const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PDFDocument } = require('pdf-lib');

for (const entry of ['prod_server_with_autosave_proxy.js']) {
  test(`${entry}: registration, login, ERP SSO and protected production routes`, { timeout: 20000 }, async () => {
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
    const secret = require('node:crypto').randomBytes(32).toString('hex');
    const authDir = path.join(temp, 'accounts');
    const child = spawn(process.execPath, ['-e', bootstrap, path.join(__dirname, entry)], {
      windowsHide: true,
      env: { ...process.env, HOST: '127.0.0.1', PORT: '0', ENABLE_PDF_PAGE_CACHE: '0',
        ERP_SSO_SECRET: secret, LUOTU_AUTH_DIR: authDir,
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
      const anonymous = globalThis.fetch;
      const loginPage = await (await anonymous(base + '/?project=12')).text();
      assert.match(loginPage, /type="password"/);
      new (require('node:vm').Script)(loginPage.match(/<script>([\s\S]*?)<\/script>/)[1]);
      for (const route of ['/api/admin/audit/list', '/api/pdf-export/optimize', '/api/recognize/test', '/app-config.json']) {
        assert.equal((await anonymous(base + route)).status, 401);
      }
      assert.equal((await anonymous(base + '/api/pdf-export/optimize/status')).status, 200);
      const register = (username, password, confirmPassword = password) => anonymous(base + '/api/sso/register', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, confirmPassword, reset: true })
      });
      assert.match(loginPage, /注册账号/);
      assert.equal((await register('名称 空格', 'valid-password')).status, 400);
      assert.equal((await register('Test', 'short')).status, 400);
      assert.equal((await register('Test', 'valid-password', 'another-password')).status, 400);
      const registered = await register(' Test ', 'valid-password');
      assert.equal(registered.status, 201);
      const registeredCookie = registered.headers.get('set-cookie').split(';')[0];
      const identity = await anonymous(base + '/api/sso/me', { headers: { cookie: registeredCookie } });
      assert.equal((await identity.json()).user.erpUser, 'test');
      const duplicate = await register('TEST', 'another-password');
      assert.equal(duplicate.status, 409);
      assert.equal(duplicate.headers.get('set-cookie'), null);
      const { execFileSync } = require('node:child_process');
      const save = reset => execFileSync(process.execPath, ['-e',
        "require('./accounts').saveAccount('张三', process.argv[1], process.argv[2] === 'true')",
        reset ? 'updated-password' : 'original-password', String(reset)
      ], { cwd: __dirname, env: { ...process.env, LUOTU_AUTH_DIR: authDir }, windowsHide: true });
      save(false);
      assert.equal((await register('张三', 'replacement-password')).status, 409);
      for (let i = 0; i < 4; i++) {
        assert.equal((await register('new' + i, 'short')).status, 400);
      }
      assert.equal((await register('other', 'new-password')).status, 429);
      const login = password => anonymous(base + '/api/sso/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: '张三', password })
      });
      assert.equal((await login('wrong')).status, 401);
      const local = await login('original-password');
      assert.equal(local.status, 200);
      assert.match(local.headers.get('set-cookie'), /HttpOnly/);
      let cookie = local.headers.get('set-cookie').split(';')[0];
      const fetch = (url, options = {}) => anonymous(url, {
        ...options, headers: { ...options.headers, cookie }
      });
      const me = async () => (await fetch(base + '/api/sso/me')).json();
      assert.equal((await me()).user.erpUser, '张三');
      save(true);
      assert.equal((await me()).authenticated, false);
      assert.equal((await login('original-password')).status, 401);
      cookie = (await login('updated-password')).headers.get('set-cookie').split(';')[0];
      assert.equal((await fetch(base + '/api/sso/logout', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }
      })).status, 200);
      assert.equal((await me()).authenticated, false);
      const sign = ts => {
        const payload = Buffer.from(JSON.stringify({ erpUser: 'ERP001', ts })).toString('base64url');
        return payload + '.' + require('node:crypto').createHmac('sha256', secret).update(payload).digest('hex');
      };
      const enter = token => anonymous(base + '/?project=12&access_token=' + token, { redirect: 'manual' });
      assert.equal((await enter(sign(1))).status, 401);
      assert.equal((await enter('invalid')).status, 401);
      const expiredLink = await anonymous(base + '/?project=12&access_token=' + sign(1), {
        redirect: 'manual', headers: { Accept: 'text/html' }
      });
      assert.equal(expiredLink.headers.get('location'), '/?project=12');
      assert.equal(expiredLink.headers.get('set-cookie'), null);
      const sso = await enter(sign(Date.now()));
      assert.equal(sso.status, 302);
      assert.equal(sso.headers.get('location'), '/?project=12');
      cookie = sso.headers.get('set-cookie').split(';')[0];
      assert.equal((await me()).user.erpUser, 'erp001');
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
