// Isolated Windows smoke test. No registry entries, Chrome accounts or live credentials.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
if (process.platform !== 'win32') {
  console.log('Windows DPAPI required, skipping native test.');
  process.exit(0);
}
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'postage-login-'));
const csc = ['Framework64', 'Framework'].map(dir =>
  path.join(process.env.SystemRoot, 'Microsoft.NET', dir, 'v4.0.30319', 'csc.exe')).find(fs.existsSync);
try {
  const source = path.join(__dirname, 'PostageLogin.cs');
  const flags = ['/nologo', '/codepage:65001', '/target:exe', '/reference:System.Security.dll',
    '/reference:System.Web.Extensions.dll', '/reference:System.Drawing.dll', '/reference:System.Windows.Forms.dll'];
  const exe = path.join(root, 'PostageLogin.exe');
  const setup = path.join(root, 'Fixture.exe');
  const sample = path.join(root, 'Fixture.cs');
  const extensionId = 'abcdefghijklmnop'.repeat(2);
  const origin = 'chrome-extension://' + extensionId + '/';
  const email = 'fixture@example.invalid';
  fs.writeFileSync(sample, [
    'class Fixture { public static void Main() {',
    ' PostageLogin.SaveFiles(new PostageLogin.Login { extensionId = "' + extensionId + '",',
    ' email = "' + email + '", password = "Dummy&印#" });',
    '} }'
  ].join('\n'));
  const options = { cwd: root, windowsHide: true };
  execFileSync(csc, [...flags, '/out:' + exe, source], options);
  execFileSync(csc, [...flags, '/out:' + setup, '/main:Fixture', source, sample], options);
  execFileSync(setup, [], options);
  execFileSync(setup, [], options);
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'com.gdaipai.postage.json'), 'utf8'));
  assert.deepEqual(manifest.allowed_origins, [origin]);
  const encrypted = fs.readFileSync(path.join(root, 'login.dat'));
  assert(!encrypted.includes(email) && !encrypted.includes('Dummy'));
  function invoke(caller, message) {
    const body = Buffer.from(JSON.stringify({ action: message }));
    const len = Buffer.alloc(4);
    len.writeUInt32LE(body.length);
    const result = spawnSync(exe, [caller, '--parent-window=0'], {
      ...options, timeout: 20000, input: Buffer.concat([len, body])
    });
    if (result.error) throw result.error;
    return result;
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = invoke(origin, 'postage-login');
    assert.equal(reply.status, 0);
    assert.equal(reply.stderr.length, 0);
    assert.equal(reply.stdout.readUInt32LE(), reply.stdout.length - 4);
    assert.deepEqual(JSON.parse(reply.stdout.subarray(4).toString()), { email, password: 'Dummy&印#' });
  }
  function rejected(caller, message) {
    const reply = invoke(caller, message);
    assert.equal(reply.status, 1);
    assert.equal(reply.stdout.length + reply.stderr.length, 0);
  }
  rejected('chrome-extension://' + 'b'.repeat(32) + '/', 'postage-login');
  rejected(origin, 'other-command');
  fs.writeFileSync(path.join(root, 'login.dat'), 'bad fixture');
  rejected(origin, 'postage-login');
  console.log('DPAPI persistence, native framing, wrong extension, invalid command and damaged file passed.');
} finally {
  for (const name of ['Fixture.cs', 'Fixture.exe', 'PostageLogin.exe', 'com.gdaipai.postage.json', 'login.dat'])
    fs.rmSync(path.join(root, name), { force: true });
  fs.rmdirSync(root);
}
