const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');
const scrypt = promisify(crypto.scrypt);
const directory = path.resolve(__dirname, '..', process.env.LUOTU_AUTH_DIR || 'runtime/auth');
const normalize = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
const accountFile = name => path.join(directory, crypto.createHash('sha256').update(name).digest('hex') + '.json');

function readAccount(name) {
  try {
    return JSON.parse(fs.readFileSync(accountFile(name), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

class AccountValidationError extends Error {}

function createSession(name, salt) {
  return { erpUser: name, accountVersion: salt, loginAt: new Date().toISOString() };
}

async function saveAccount(username, password, reset = false) {
  const name = normalize(username);
  if (!/^[\p{L}\p{N}_.@-]{1,64}$/u.test(name)) throw new AccountValidationError('账号限 1–64 个字母、汉字、数字或 _ . @ -');
  if (typeof password !== 'string' || password.trim().length < 10 || password.length > 256) {
    throw new AccountValidationError('密码至少 10 位（不计首尾空格），总长度不超过 256 位');
  }
  if (reset && !readAccount(name)) throw Error('账号不存在');
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = (await scrypt(password, salt, 64)).toString('hex');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = accountFile(name);
  const target = reset ? file + '.' + salt : file;
  fs.writeFileSync(target, JSON.stringify({ name, salt, hash }), { mode: 0o600, flag: 'wx' });
  if (reset) fs.renameSync(target, file);
  return createSession(name, salt);
}

async function authenticate(username, password) {
  const name = normalize(username);
  if (!name || name.length > 64 || typeof password !== 'string' || password.length > 256) return null;
  const account = readAccount(name);
  const actual = await scrypt(password, account?.salt || '0'.repeat(32), 64);
  if (!account || !crypto.timingSafeEqual(actual, Buffer.from(account.hash, 'hex'))) return null;
  return createSession(name, account.salt);
}

function isCurrent(session) {
  return !session.accountVersion || readAccount(session.erpUser)?.salt === session.accountVersion;
}

async function main() {
  const [action, name] = process.argv.slice(2);
  if (!name || !['create', 'reset'].includes(action)) throw Error('用法：node scripts/accounts.js create|reset 账号');
  if (!process.stdin.isTTY) throw Error('请在交互式终端输入密码');
  const { Writable } = require('node:stream');
  const input = require('node:readline/promises').createInterface({
    input: process.stdin, terminal: true,
    output: new Writable({ write(chunk, encoding, done) { done(); } })
  });
  try {
    process.stdout.write('新密码（输入不显示）：');
    const password = await input.question('');
    process.stdout.write('\n再次输入：');
    if (password !== await input.question('')) throw Error('密码不一致');
    await saveAccount(name, password, action === 'reset');
    console.log('\n账号已保存');
  } finally {
    input.close();
  }
}

if (require.main === module) main().catch(error => {
  console.error(error.code === 'EEXIST' ? '账号已存在，请使用 reset' : error.message);
  process.exitCode = 1;
});

module.exports = { AccountValidationError, saveAccount, authenticate, isCurrent };
