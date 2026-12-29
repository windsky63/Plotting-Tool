module.exports = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>登录 · 落图工具</title>
<style>
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#edf4fa;color:#162f49;font:15px/1.5 system-ui,"Microsoft YaHei",sans-serif}
main{width:min(400px,92vw);padding:36px;background:white;border:1px solid #dce6ef;border-radius:16px;box-shadow:0 14px 45px #18396012}
h1{font-size:24px;margin:0 0 24px;border-left:5px solid #176adc;padding-left:12px}
label{display:block;margin:16px 0 6px;font-weight:600}
input,button{width:100%;padding:11px 12px;border:1px solid #c4d1df;border-radius:7px;font:inherit}
input:focus{outline:2px solid #176adc}
button{background:#176adc;color:white;border:none;cursor:pointer;font-weight:600}
button:disabled{opacity:.65;cursor:wait}
#switchMode{background:transparent;color:#176adc;margin-top:6px;font-size:14px}
#switchMode:hover{text-decoration:underline}
small{display:block;margin-top:6px;color:#586b80}
[hidden]{display:none}
#feedback{color:#b32424;min-height:24px;margin:8px 0;font-size:14px}
p{color:#586b80;font-size:13px;text-align:center;margin:20px 0 0}
</style>
</head>
<body>
<main>
<h1>落图工具</h1>
<form>
<label for="username">账号</label>
<input id="username" name="username" autocomplete="username" maxlength="64" required autofocus>
<label for="password">密码</label>
<input id="password" name="password" type="password" autocomplete="current-password" maxlength="256" required>
<fieldset id="registration" hidden disabled style="border:0;margin:0;padding:0;min-width:0">
<small>密码至少 10 位，不计首尾空格。</small>
<label for="confirmPassword">确认密码</label>
<input id="confirmPassword" name="confirmPassword" type="password" autocomplete="new-password" maxlength="256" required>
</fieldset>
<div role="alert" id="feedback"></div>
<button type="submit">登录</button>
</form>
<button id="switchMode" type="button">没有账号？注册账号</button>
<p id="hint">从 ERP 进入可自动登录。忘记密码请联系管理员。</p>
</main>
<script>
const form = document.querySelector('form');
const button = form.querySelector('button');
const feedback = document.getElementById('feedback');
const switchMode = document.getElementById('switchMode');
const registration = document.getElementById('registration');
const hint = document.getElementById('hint');
const loginHint = hint.textContent;
let registering = false;

switchMode.onclick = () => {
  registering = !registering;
  registration.hidden = registration.disabled = !registering;
  form.elements.password.autocomplete = registering ? 'new-password' : 'current-password';
  form.elements.password.value = form.elements.confirmPassword.value = '';
  feedback.textContent = '';
  button.textContent = registering ? '注册并登录' : '登录';
  switchMode.textContent = registering ? '已有账号？返回登录' : '没有账号？注册账号';
  document.title = registering ? '注册账号 · 落图工具' : '登录 · 落图工具';
  hint.textContent = registering ? '账号可用汉字、字母、数字及 _ . @ -，不区分大小写。' : loginHint;
  form.elements.username.focus();
};

form.onsubmit = async event => {
  event.preventDefault();
  if (registering && form.elements.password.value !== form.elements.confirmPassword.value) {
    feedback.textContent = '两次输入的密码不一致';
    form.elements.confirmPassword.select();
    return;
  }
  button.disabled = switchMode.disabled = true;
  feedback.textContent = '';
  try {
    const response = await fetch(registering ? '/api/sso/register' : '/api/sso/login', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify(Object.fromEntries(new FormData(form)))
    });
    if (response.ok) return location.reload();
    feedback.textContent = (await response.json()).error;
    if (response.status === 409) form.elements.username.select();
    else form.elements.password.select();
  } catch {
    feedback.textContent = '无法连接服务器，请稍后重试';
  } finally {
    button.disabled = switchMode.disabled = false;
  }
};
</script>
</body></html>`;
