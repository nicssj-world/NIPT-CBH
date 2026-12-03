// Run after dev:setup and a current Next build. This opt-in test uses only the clone's private PostgreSQL cluster.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { childEnvironment, DEV_HOME, DEV_PORTS } from '../../tools/dev/dev-env.mjs';
import { pgStatus, PG_DATA } from '../../tools/dev/pg.mjs';
import { repoRoot, TOOLS } from '../../tools/dev/lib.mjs';

const host = '127.0.0.1';
const tlsPort = 31443;
const origin = `https://${host}:${tlsPort}`;
const verifyPath = '/api/integrations/report-center/v1/verify';

async function requireFree(port) {
  const probe = net.createServer();
  await new Promise((resolve, reject) => probe.once('error', reject).listen(port, host, resolve));
  await new Promise(resolve => probe.close(resolve));
}

function launch(t, args, env, ready) {
  const child = spawn(process.execPath, args, { cwd: repoRoot, env, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const stopped = new Promise(resolve => child.once('exit', resolve));
    child.kill();
    await stopped;
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Isolated service startup timed out')), 30000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', () => { clearTimeout(timer); reject(new Error('Isolated service stopped')); });
    child.stdout.on('data', buffer => {
      if (ready.test(buffer.toString())) { clearTimeout(timer); resolve(); }
    });
  });
}

function call(route, { data, headers, ca, direct = false } = {}) {
  return new Promise((resolve, reject) => {
    const req = (direct ? http : https).request({
      hostname: host, port: direct ? DEV_PORTS.web : tlsPort, path: route, ca,
      method: data ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...headers },
      signal: AbortSignal.timeout(15000),
    }, res => {
      const parts = [];
      res.on('data', chunk => parts.push(chunk));
      res.once('error', reject);
      res.once('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(parts).toString()), headers: res.headers }); }
        catch { reject(new Error(`Expected JSON from isolated server (HTTP ${res.statusCode})`)); }
      });
    });
    req.once('error', reject);
    req.end(data ? JSON.stringify(data) : undefined);
  });
}

function makeCertificate(t) {
  const dir = mkdtempSync(path.join(DEV_HOME, 'report-center-tls-'));
  const openssl = process.env.OPENSSL_BIN || 'openssl';
  const run = args => execFileSync(openssl, args, { cwd: dir, windowsHide: true, stdio: 'ignore' });
  t.after(() => {
    for (const file of ['ca.key', 'ca.pem', 'server.key', 'server.csr', 'extensions', 'server.pem', 'password', 'server.pfx']) {
      try { unlinkSync(path.join(dir, file)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
    rmdirSync(dir);
  });
  run(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=Synthetic Test CA', '-days', '1', '-keyout', 'ca.key', '-out', 'ca.pem']);
  run(['req', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=localhost', '-keyout', 'server.key', '-out', 'server.csr']);
  writeFileSync(path.join(dir, 'extensions'), 'basicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1\n');
  run(['x509', '-req', '-in', 'server.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-set_serial', '2', '-days', '1', '-extfile', 'extensions', '-out', 'server.pem']);
  writeFileSync(path.join(dir, 'password'), randomBytes(32).toString('hex'));
  run(['pkcs12', '-export', '-inkey', 'server.key', '-in', 'server.pem', '-out', 'server.pfx', '-passout', 'file:password']);
  return { ca: readFileSync(path.join(dir, 'ca.pem')), pfx: path.join(dir, 'server.pfx'), pass: path.join(dir, 'password') };
}

test('private TLS front, Next routes and native PostgreSQL on reserved synthetic dev targets', async t => {
  const env = childEnvironment({ APP_ORIGIN: origin });
  assert.equal(pgStatus(), 'running', 'Run dev:setup in this clone first');
  const pidFile = readFileSync(path.join(PG_DATA, 'postmaster.pid'), 'utf8').split(/\r?\n/);
  assert.equal(path.resolve(pidFile[1]), PG_DATA);
  assert.equal(Number(pidFile[3]), DEV_PORTS.postgres);
  await requireFree(DEV_PORTS.web);
  await requireFree(tlsPort);
  const db = new pg.Client({ connectionString: env.DATABASE_URL });
  await db.connect();
  t.after(() => db.end());
  assert.equal(path.resolve((await db.query('SHOW data_directory')).rows[0].data_directory), PG_DATA);
  const password = readFileSync(env.SYNTHETIC_SEED_PASSWORD_FILE, 'utf8').trim();
  const webUrl = new URL(env.DATABASE_URL);
  webUrl.username = 'nipt_web';
  webUrl.password = readFileSync(env.WEB_DB_PASSWORD_FILE, 'utf8').trim();
  const key = randomBytes(32).toString('base64url');
  const proxyKey = randomBytes(32).toString('base64url');
  const { ca, pfx, pass } = makeCertificate(t);
  await launch(t, [TOOLS.next, 'start', '--hostname', host, '--port', String(DEV_PORTS.web)], childEnvironment({
    APP_ORIGIN: origin, NODE_ENV: 'production', DATABASE_URL: webUrl.toString(), NIPT_REPORT_CENTER_AUTH_KEY: key,
    NIPT_REPORT_CENTER_AUTH_INSTANCE: randomUUID(), NIPT_REPORT_CENTER_PROXY_KEY: proxyKey,
  }), /ready/i);
  await launch(t, ['tools/win-installer/https-proxy.mjs'], { ...env, NIPT_HTTPS_HOST: host, NIPT_HTTPS_PORT: String(tlsPort),
    NIPT_UPSTREAM_PORT: String(DEV_PORTS.web), NIPT_TLS_PFX: pfx, NIPT_TLS_PASSPHRASE_FILE: pass, NIPT_REPORT_CENTER_PROXY_KEY: proxyKey,
  }, /HTTPS_PROXY_LISTENING/);
  const headers = { Authorization: `Bearer ${key}` };
  const verify = username => call(verifyPath, { data: { username, password }, headers, ca });

  await t.test('verifies through the trusted front and rejects an untrusted certificate', async () => {
    assert.equal((await verify('synthetic.lab')).status, 200);
    await assert.rejects(call('/api/auth/csrf'), { code: /UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT_LOCALLY|SELF_SIGNED_CERT_IN_CHAIN/ });
  });
  await t.test('direct backend access requires the private hop', async () => {
    const result = await call(verifyPath, { direct: true, data: { username: 'synthetic.lab', password }, headers });
    assert.equal(result.status, 401);
    assert.equal(result.body.error, 'UNAUTHORIZED_CLIENT');
  });
  await t.test('two verifications wait on separate account locks while browser login completes', async () => {
    await db.query('BEGIN');
    const names = ['synthetic.lab', 'synthetic.anc'];
    const pending = [];
    let settled;
    try {
      const locked = await db.query('SELECT id FROM app_user WHERE username = ANY($1) FOR UPDATE', [names]);
      assert.equal(locked.rowCount, 2);
      pending.push(...names.map(verify));
      // Observe both independent PostgreSQL sessions at the row locks before checking admission.
      const deadline = Date.now() + 8000;
      let waiting = 0;
      while (waiting < 2 && Date.now() < deadline) {
        await db.query('SELECT pg_stat_clear_snapshot()');
        waiting = (await db.query('SELECT pid FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))')).rowCount;
        if (waiting < 2) await delay(30);
      }
      assert.equal(waiting, 2, 'Expected two API sessions waiting on the owned account locks');
      assert.equal((await verify('synthetic.approver')).status, 429);
      const prelogin = await call('/api/auth/csrf', { ca });
      assert.equal(prelogin.status, 200);
      const cookie = prelogin.headers['set-cookie'][0].split(';')[0];
      const browser = await call('/api/auth/login', { ca, headers: { origin, cookie },
        data: { username: 'synthetic.admin', password, csrf: prelogin.body.csrf } });
      assert.equal(browser.status, 200);
      assert.ok(browser.headers['set-cookie']?.length);
    } finally {
      await db.query('ROLLBACK');
      settled = await Promise.allSettled(pending);
    }
    // A cleanup assertion must not replace the original admission/browser failure.
    assert.ok(settled.every(result => result.status === 'fulfilled' && result.value.status === 200),
      'Both admitted API verifications must succeed after the owned locks are released');
    assert.equal((await verify('synthetic.approver')).status, 200);
  });
});

