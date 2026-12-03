import { createHmac } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { appendAudit } from '../../packages/db/audit';
import { withTransaction, type Queryable } from '../../packages/db/connection';
import { assertRuntime, configuredOrigin } from '../../packages/security/runtime';
import { equalToken, throttleLogin, verifyLoginCredentials } from '../../packages/security/session';
import { readJson } from './http';

const normalizedUsername = z.string().max(64).trim().toLowerCase().regex(/^[a-z0-9._-]{3,64}$/);
const uuid = z.uuid().refine(value => value === value.toLowerCase());
const canonicalToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
  .refine(value => Buffer.from(value, 'base64url').toString('base64url') === value);
const lookupInput = z.object({ username: normalizedUsername }).strict();
const verifyInput = z.object({ username: normalizedUsername, password: z.string().min(1).max(128) }).strict();
const statusInput = z.object({ subject: uuid, generation: canonicalToken }).strict();

type Config = { key: string; instance: string };
type AccountVersion = { id: string; version: number };

function response(body: object, status = 200): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}

function unavailable(): Response {
  return response({ error: 'AUTH_SERVICE_UNAVAILABLE' }, 503);
}

function requestConfig(): Config | null {
  const key = canonicalToken.safeParse(process.env.NIPT_REPORT_CENTER_AUTH_KEY);
  const instance = uuid.safeParse(process.env.NIPT_REPORT_CENTER_AUTH_INSTANCE);
  return key.success && instance.success ? { key: key.data, instance: instance.data } : null;
}

function accountGeneration(config: Config, user: AccountVersion): string {
  return createHmac('sha256', Buffer.from(config.key, 'base64url'))
    .update(`report-center:v1:${config.instance}:${user.id}:${user.version}`).digest('base64url');
}

async function handle<T>(request: NextRequest, schema: z.ZodType<T>, execute: (db: Queryable, config: Config, input: T) => Promise<Response>): Promise<Response> {
  const config = requestConfig();
  if (!config) return unavailable();
  const supplied = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get('authorization') ?? '')?.[1];
  // The native HTTPS proxy overwrites the scheme used by Next on its loopback backend.
  // No forwarding header establishes the caller's identity.
  if (!supplied || !equalToken(supplied, config.key) || request.nextUrl.protocol !== 'https:' || request.headers.has('origin') || request.headers.has('cookie')) {
    return response({ error: 'UNAUTHORIZED_CLIENT' }, 401);
  }
  if (request.nextUrl.search || !/^application\/json(?:\s*;\s*charset=utf-8)?$/.test(request.headers.get('content-type') ?? '')) {
    return response({ error: 'INVALID_REQUEST' }, 400);
  }
  const parsed = schema.safeParse(await readJson(request, 1024).catch(() => null));
  if (!parsed.success) return response({ error: 'INVALID_REQUEST' }, 400);
  try {
    assertRuntime();
    if (configuredOrigin().protocol !== 'https:') return unavailable();
    return await withTransaction(db => execute(db, config, parsed.data));
  } catch {
    // Driver and runtime errors can expose configuration or identifiers.
    return unavailable();
  }
}

export function lookupReportCenter(request: NextRequest): Promise<Response> {
  return handle(request, lookupInput, async (db, _config, { username }) => {
    const account = (await db.query<{ id: string; username: string }>('SELECT id,username FROM app_user WHERE username=$1 AND enabled', [username])).rows[0];
    return account ? response({ subject: account.id, username: account.username }) : response({ error: 'IDENTITY_NOT_FOUND' }, 404);
  });
}

export function verifyReportCenter(request: NextRequest): Promise<Response> {
  return handle(request, verifyInput, async (db, config, { username, password }) => {
    if (!await throttleLogin(db, 'report-center:v1:verify')) return response({ error: 'RATE_LIMITED' }, 429);
    const account = await verifyLoginCredentials(db, username, password, 'report-center');
    await appendAudit(db, {
      actorId: account?.id,
      action: account ? 'REPORT_CENTER_AUTH_SUCCESS' : 'REPORT_CENTER_AUTH_DENIED',
      resourceType: 'REPORT_CENTER_AUTH',
      details: { outcome: account ? 'SUCCESS' : 'DENIED' },
    });
    if (!account) return response({ error: 'AUTHENTICATION_FAILED' }, 401);
    return response({ subject: account.id, username: account.username, generation: accountGeneration(config, account) });
  });
}

export function statusReportCenter(request: NextRequest): Promise<Response> {
  return handle(request, statusInput, async (db, config, { subject, generation }) => {
    const account = (await db.query<AccountVersion>('SELECT id,version FROM app_user WHERE id=$1 AND enabled AND NOT must_change_password', [subject])).rows[0];
    return response({ active: !!account && equalToken(generation, accountGeneration(config, account)) });
  });
}
