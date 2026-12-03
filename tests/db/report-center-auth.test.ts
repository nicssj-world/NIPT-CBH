/// <reference types="vite/client" />
import { randomBytes, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { adminCommand, changePassword } from '../../packages/admin/service';
import { assertDatabaseMode, type Queryable } from '../../packages/db/connection';
import { authenticate, readSession, revokeSession } from '../../packages/security/session';
import { addUser, testDatabase, TEST_PASSWORD } from '../helpers/database';

let db: PGlite;
let connectionUnavailable = false;
const hop = randomBytes(32).toString('base64url');
const key = randomBytes(32).toString('base64url');
const instance = randomUUID();
const path = '/api/integrations/report-center/v1';
const routes = import.meta.glob<{ POST(request: NextRequest): Promise<Response> }>('/src/app/api/integrations/report-center/v1/*/route.ts');

// Replace the network connection only. The real database mode check, SQL, audit,
// credential verification and transaction rollback rules run on migrated PostgreSQL in memory.
vi.mock('../../packages/db/connection', async importOriginal => ({
  ...await importOriginal<typeof import('../../packages/db/connection')>(),
  withTransaction: async <T>(work: (client: Queryable) => Promise<T>) => {
    if (connectionUnavailable) throw new Error('synthetic provider database fault');
    return transaction(async () => {
      await assertDatabaseMode(db);
      return work(db);
    });
  },
}));

async function transaction<T>(work: () => Promise<T>): Promise<T> {
  await db.query('BEGIN');
  try {
    const result = await work();
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}

async function call(operation: 'lookup' | 'verify' | 'status', input: object | string, headers = {}, scheme = 'https') {
  const load = routes[`/src/app${path}/${operation}/route.ts`];
  expect(load, `POST ${path}/${operation} route`).toBeDefined();
  const response = await (await load()).POST(new NextRequest(`${scheme}://localhost${path}/${operation}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}`, 'x-nipt-report-center-hop': hop, ...headers },
    body: typeof input === 'string' ? input : JSON.stringify(input),
  }));
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('set-cookie')).toBeNull();
  expect(response.headers.get('access-control-allow-origin')).toBeNull();
  expect(response.headers.get('location')).toBeNull();
  return { status: response.status, body: await response.json() };
}

async function verify(username: string, password = TEST_PASSWORD) {
  const result = await call('verify', { username, password });
  expect(result.status).toBe(200);
  return result.body as { subject: string; username: string; generation: string };
}

async function status({ subject, generation }: { subject: string; generation: string }) {
  return call('status', { subject, generation });
}

beforeAll(async () => { db = await testDatabase(); });
afterAll(async () => { await db?.close(); });
beforeEach(async () => {
  vi.stubEnv('NIPT_MODE', 'synthetic');
  vi.stubEnv('APP_ORIGIN', 'https://localhost');
  vi.stubEnv('NIPT_REPORT_CENTER_PROXY_KEY', hop);
  vi.stubEnv('NIPT_REPORT_CENTER_AUTH_KEY', key);
  vi.stubEnv('NIPT_REPORT_CENTER_AUTH_INSTANCE', instance);
  await db.query('DELETE FROM login_throttle');
});
afterEach(() => {
  connectionUnavailable = false;
  vi.unstubAllEnvs();
});

it('requires scoped machine authorization and HTTPS without invoking the database on rejected requests', async () => {
  connectionUnavailable = true;
  const input = { username: 'synthetic.unused' };
  for (const headers of [{ Authorization: '' }, { Authorization: `Bearer ${randomBytes(32).toString('base64url')}` }, { Origin: 'https://localhost' }, { Cookie: 'a=b' }]) {
    expect(await call('lookup', input, headers)).toEqual({ status: 401, body: { error: 'UNAUTHORIZED_CLIENT' } });
  }
  expect(await call('lookup', input, { 'x-forwarded-proto': 'https' }, 'http')).toEqual({ status: 401, body: { error: 'UNAUTHORIZED_CLIENT' } });
  expect(await call('lookup', input)).toEqual({ status: 503, body: { error: 'AUTH_SERVICE_UNAVAILABLE' } });
  expect(await call('lookup', input, { 'x-nipt-report-center-hop': '' })).toEqual({ status: 401, body: { error: 'UNAUTHORIZED_CLIENT' } });
  for (const invalid of ['', key]) {
    vi.stubEnv('NIPT_REPORT_CENTER_PROXY_KEY', invalid);
    expect((await call('lookup', input)).status).toBe(503);
  }
  vi.stubEnv('NIPT_REPORT_CENTER_PROXY_KEY', hop);
  for (const name of ['NIPT_REPORT_CENTER_AUTH_KEY', 'NIPT_REPORT_CENTER_AUTH_INSTANCE']) {
    vi.stubEnv(name, '');
    expect(await call('lookup', input)).toEqual({ status: 503, body: { error: 'AUTH_SERVICE_UNAVAILABLE' } });
    vi.stubEnv(name, name.endsWith('KEY') ? key : instance);
  }
});

it('bounds and validates JSON before using the database', async () => {
  connectionUnavailable = true;
  const bad = { status: 400, body: { error: 'INVALID_REQUEST' } };
  expect(await call('lookup', 'not JSON')).toEqual(bad);
  expect(await call('lookup', { username: 'x'.repeat(2048) })).toEqual(bad);
  expect(await call('lookup', { username: 'synthetic.unused', page: 1 })).toEqual(bad);
  expect(await call('lookup', { username: 'synthetic.unused' }, { 'Content-Type': 'text/plain' })).toEqual(bad);
  expect(await call('status', { subject: 'not-a-uuid', generation: key })).toEqual(bad);
  expect(await call('status', { subject: randomUUID(), generation: key + '=' })).toEqual(bad);
});

it('looks up only exact enabled NIPT identities and returns the minimal identity fields', async () => {
  const user = await addUser(db, 'APP_ADMIN', 'synthetic.lookup');
  expect(await call('lookup', { username: ' Synthetic.Lookup ' })).toEqual({ status: 200, body: { subject: user.id, username: 'synthetic.lookup' } });
  const missing = { status: 404, body: { error: 'IDENTITY_NOT_FOUND' } };
  expect(await call('lookup', { username: 'synthetic.look' })).toEqual(missing);
  await db.query('UPDATE app_user SET enabled=false WHERE id=$1', [user.id]);
  expect(await call('lookup', { username: 'synthetic.lookup' })).toEqual(missing);
});

it('verifies a current credential without minting a browser session or exposing secrets in the audit', async () => {
  const user = await addUser(db, 'LAB_STAFF', 'synthetic.verify');
  const identity = await verify(' Synthetic.Verify ');
  expect(identity).toEqual({ subject: user.id, username: 'synthetic.verify', generation: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
  expect(await status(identity)).toEqual({ status: 200, body: { active: true } });
  expect(await status({ subject: randomUUID(), generation: identity.generation })).toEqual({ status: 200, body: { active: false } });
  expect(await status({ ...identity, generation: randomBytes(32).toString('base64url') })).toEqual({ status: 200, body: { active: false } });
  expect((await db.query('SELECT id FROM app_session WHERE user_id=$1', [user.id])).rows).toEqual([]);
  const audit = (await db.query('SELECT action,actor_id,details FROM audit_chain WHERE actor_id=$1 ORDER BY sequence', [user.id])).rows;
  expect(audit).toEqual([{ action: 'REPORT_CENTER_AUTH_SUCCESS', actor_id: user.id, details: { outcome: 'SUCCESS' } }]);
});

it('commits failed password attempts and denies unknown, locked, disabled or rotation-required identities uniformly', async () => {
  const user = await addUser(db, 'LAB_STAFF', 'synthetic.shared-lock');
  const denied = { status: 401, body: { error: 'AUTHENTICATION_FAILED' } };
  expect(await call('verify', { username: 'synthetic.missing', password: TEST_PASSWORD })).toEqual(denied);
  for (let attempt = 0; attempt < 5; attempt++) {
    expect(await call('verify', { username: 'synthetic.shared-lock', password: 'synthetic-invalid' })).toEqual(denied);
  }
  expect((await db.query('SELECT failed_count FROM app_user WHERE id=$1', [user.id])).rows).toEqual([{ failed_count: 5 }]);
  expect(await call('verify', { username: 'synthetic.shared-lock', password: TEST_PASSWORD })).toEqual(denied);
  expect(await transaction(() => authenticate(db, 'synthetic.shared-lock', TEST_PASSWORD))).toBeNull();
  await db.query('UPDATE app_user SET locked_until=NULL,must_change_password=true WHERE id=$1', [user.id]);
  expect(await call('verify', { username: 'synthetic.shared-lock', password: TEST_PASSWORD })).toEqual(denied);
  const browser = await transaction(() => authenticate(db, 'synthetic.shared-lock', TEST_PASSWORD));
  expect((await readSession(db, browser!.token))?.mustChangePassword).toBe(true);
  await db.query('UPDATE app_user SET enabled=false WHERE id=$1', [user.id]);
  expect(await call('verify', { username: 'synthetic.shared-lock', password: TEST_PASSWORD })).toEqual(denied);
});

it('limits unknown-name work without charging a registered account', async () => {
  await addUser(db, 'LAB_STAFF', 'synthetic.throttle');
  for (let attempt = 0; attempt < 20; attempt++) {
    expect((await call('verify', { username: `synthetic.missing.${attempt}`, password: TEST_PASSWORD })).status).toBe(401);
  }
  expect((await call('verify', { username: 'synthetic.missing.next', password: TEST_PASSWORD })).status).toBe(429);
  await verify('synthetic.throttle');
});

it('allows successful shift logins across the original twenty-request window', async () => {
  for (let i = 0; i < 21; i++) {
    const username = `synthetic.shift.${i}`;
    await addUser(db, 'LAB_STAFF', username);
    await verify(username);
  }
});

it('invalidates old generations after password change, disable/re-enable and provider instance rotation', async () => {
  const admin = await addUser(db, 'APP_ADMIN', 'synthetic.provider-admin');
  const user = await addUser(db, 'LAB_STAFF', 'synthetic.changed');
  const active = { status: 200, body: { active: true } };
  const inactive = { status: 200, body: { active: false } };
  const before = await verify('synthetic.changed');
  const browser = await transaction(() => authenticate(db, 'synthetic.changed', TEST_PASSWORD));
  expect(await transaction(() => changePassword(db, user, TEST_PASSWORD, 'New-t-1234'))).toBe(true);
  expect(await readSession(db, browser!.token)).toBeNull();
  expect(await status(before)).toEqual(inactive);
  const changed = await verify('synthetic.changed', 'New-t-1234');
  await transaction(() => adminCommand(db, admin, { operation: 'updateUser', id: user.id, version: 2, username: changed.username, displayName: 'Synthetic', unitId: null, enabled: false }));
  expect(await status(changed)).toEqual(inactive);
  await transaction(() => adminCommand(db, admin, { operation: 'updateUser', id: user.id, version: 3, username: changed.username, displayName: 'Synthetic', unitId: null, enabled: true }));
  expect(await status(changed)).toEqual(inactive);
  const reenabled = await verify('synthetic.changed', 'New-t-1234');
  const current = await transaction(() => authenticate(db, 'synthetic.changed', 'New-t-1234'));
  await transaction(() => revokeSession(db, current!.token));
  expect(await status(reenabled)).toEqual(active);
  vi.stubEnv('NIPT_REPORT_CENTER_AUTH_INSTANCE', randomUUID());
  expect(await status(reenabled)).toEqual(inactive);
  expect(await status(await verify('synthetic.changed', 'New-t-1234'))).toEqual(active);
});

it('invalidates federation when failed current-password checks revoke all browser sessions', async () => {
  const user = await addUser(db, 'LAB_STAFF', 'synthetic.revoked');
  const before = await verify('synthetic.revoked');
  const login = await transaction(() => authenticate(db, 'synthetic.revoked', TEST_PASSWORD));
  const browser = await readSession(db, login!.token);
  for (let attempt = 0; attempt < 5; attempt++) {
    expect(await transaction(() => changePassword(db, browser!, 'synthetic-invalid', 'New-t-1234'))).toBe(false);
  }
  expect(await readSession(db, login!.token)).toBeNull();
  expect(await status(before)).toEqual({ status: 200, body: { active: false } });
  expect((await db.query('SELECT version FROM app_user WHERE id=$1', [user.id])).rows).toEqual([{ version: 2 }]);
});
