// @vitest-environment node
import { beforeEach, expect, test, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import { createPilotHandler, temporaryPassword } from '../supabase/functions/_shared/pilot-handler';
const actor = '00000000-0000-4000-8000-000000000001',
  target = '00000000-0000-4000-8000-000000000002',
  requestId = '00000000-0000-4000-8000-000000000003';
const token =
  'header.' +
  Buffer.from(JSON.stringify({ sub: actor, iat: 1770000000, role: 'authenticated' })).toString(
    'base64url',
  ) +
  '.signature';
const allowed = 'https://pilot.example.test';
const freshToken = 'fresh-reauthenticated-session-token';
let events: string[], service: any, user: any, handler: (r: Request) => Promise<Response>;
beforeEach(() => {
  events = [];
  user = {
    auth: {
      getUser: vi.fn(async () => ({
        data: { user: { id: actor, email: 'owner@example.test' } },
        error: null,
      })),
      signInWithPassword: vi.fn(async () => {
        events.push('verifyCurrentPassword');
        return {
          data: { user: { id: actor }, session: { access_token: freshToken } },
          error: null,
        };
      }),
    },
    rpc: vi.fn(async () => ({
      data: { must_change: true, expired: false, locked: false },
      error: null,
    })),
  };
  service = {
    rpc: vi.fn(async (name: string) => {
      events.push(name);
      return {
        data:
          name === 'pilot_prepare_provision'
            ? { stage: 'reserved', email: 'staff@example.test', target_user_id: null }
            : { stage: 'completed', user_id: target },
        error: null,
      };
    }),
    auth: {
      admin: {
        createUser: vi.fn(async () => {
          events.push('createUser');
          return { data: { user: { id: target } }, error: null };
        }),
        updateUserById: vi.fn(async () => {
          events.push('updateUser');
          return { data: { user: { id: target } }, error: null };
        }),
        signOut: vi.fn(async () => {
          events.push('revoke');
          return { error: null };
        }),
      },
    },
  };
  handler = createPilotHandler({
    service,
    createUserClient: () => user,
    allowedOrigins: [allowed],
  });
});
const request = (body: any, origin = allowed, bearer = token) =>
  new Request('https://backend.example.test/functions/v1/pilot-admin', {
    method: 'POST',
    headers: { origin, authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
const provision = () => ({
  action: 'staff',
  request_id: requestId,
  payload: {
    email: 'staff@example.test',
    display_name: 'New Staff',
    email_verified: true,
    duty: 'cashier',
  },
});
test('rejects unapproved origins and unverified sessions before any service-role write', async () => {
  expect((await handler(request(provision(), 'https://unapproved.test'))).status).toBe(403);
  user.auth.getUser.mockResolvedValue({ data: { user: null }, error: { message: 'forged' } });
  expect((await handler(request(provision()))).status).toBe(401);
  expect(service.rpc).not.toHaveBeenCalled();
});
test('checks authoritative authorization before Auth creation, never browser metadata', async () => {
  service.rpc.mockResolvedValueOnce({ data: null, error: { message: 'access denied' } });
  expect(
    (await handler(request({ ...provision(), role: 'owner', platform_admin: true }))).status,
  ).toBe(403);
  expect(service.auth.admin.createUser).not.toHaveBeenCalled();
  expect(service.rpc).toHaveBeenCalledWith(
    'pilot_prepare_provision',
    expect.objectContaining({ p_actor: actor, p_iat: 1770000000 }),
  );
});
test('returns a unique credential once and never stores it in SQL arguments', async () => {
  const result = await handler(request(provision()));
  const data = await result.json();
  expect(result.status).toBe(200);
  expect(data.temporary_password.length).toBeGreaterThanOrEqual(64);
  expect(data.delivery).toBe('manual_secure_channel');
  expect(result.headers.get('cache-control')).toBe('no-store');
  expect(events).toEqual(['pilot_prepare_provision', 'createUser', 'pilot_finish_provision']);
  expect(service.auth.admin.createUser).toHaveBeenCalledWith(
    expect.objectContaining({
      email_confirm: true,
      app_metadata: { pilot_provisioning_id: requestId },
    }),
  );
  expect(JSON.stringify(service.rpc.mock.calls)).not.toContain(data.temporary_password);
  expect(temporaryPassword()).not.toBe(temporaryPassword());
});
test('completed retries do not reset credentials or create another account', async () => {
  service.rpc.mockResolvedValueOnce({
    data: { stage: 'completed', target_user_id: target },
    error: null,
  });
  const data = await (await handler(request(provision()))).json();
  expect(data.credential_available).toBe(false);
  expect(data.temporary_password).toBeUndefined();
  expect(service.auth.admin.createUser).not.toHaveBeenCalled();
  expect(service.auth.admin.updateUserById).not.toHaveBeenCalled();
});
test('partial Auth/database failures remain unconfirmed with a recoverable request ID', async () => {
  service.rpc
    .mockResolvedValueOnce({
      data: { stage: 'reserved', email: 'staff@example.test', target_user_id: target },
      error: null,
    })
    .mockResolvedValueOnce({ data: null, error: { message: 'database unavailable' } });
  expect((await handler(request(provision()))).status).toBe(503);
  expect(service.auth.admin.updateUserById).toHaveBeenCalledWith(
    target,
    expect.objectContaining({ password: expect.any(String) }),
  );
  expect(service.auth.admin.createUser).not.toHaveBeenCalled();
  expect(service.rpc.mock.calls[1][1].p_request_id).toBe(requestId);
});
test('password activation requires current-password verification and successful global revocation', async () => {
  const body = {
    action: 'change_password',
    current_password: 'temporary-password',
    password: 'new-private-password',
  };
  expect((await handler(request(body))).status).toBe(200);
  expect(user.auth.signInWithPassword).toHaveBeenCalledWith({
    email: 'owner@example.test',
    password: body.current_password,
  });
  expect(events).toEqual([
    'verifyCurrentPassword',
    'revoke',
    'updateUser',
    'pilot_complete_password_change',
  ]);
  expect(service.auth.admin.updateUserById).toHaveBeenCalledWith(actor, {
    password: body.password,
  });
  expect(service.auth.admin.signOut).toHaveBeenCalledWith(freshToken, 'global');
});
test('failed reauthentication or session revocation cannot release the database password gate', async () => {
  const body = {
    action: 'change_password',
    current_password: 'temporary-password',
    password: 'new-private-password',
  };
  user.auth.signInWithPassword.mockResolvedValueOnce({
    data: { user: null },
    error: { message: 'invalid' },
  });
  expect((await handler(request(body))).status).toBe(403);
  expect(service.auth.admin.updateUserById).not.toHaveBeenCalled();
  service.auth.admin.signOut.mockResolvedValueOnce({ error: { message: 'offline' } });
  expect((await handler(request(body))).status).toBe(503);
  expect(service.auth.admin.updateUserById).not.toHaveBeenCalled();
  expect(service.rpc).not.toHaveBeenCalledWith('pilot_complete_password_change', expect.anything());
});

test.each([
  { user: { id: actor }, session: null },
  { user: { id: target }, session: { access_token: freshToken } },
])(
  'requires a verified session for the same user before revocation or activation (%j)',
  async (data) => {
    user.auth.signInWithPassword.mockResolvedValueOnce({ data, error: null });
    const result = await handler(
      request({
        action: 'change_password',
        current_password: 'temporary-password',
        password: 'new-private-password',
      }),
    );
    expect(result.status).toBe(403);
    expect(service.auth.admin.signOut).not.toHaveBeenCalled();
    expect(service.auth.admin.updateUserById).not.toHaveBeenCalled();
    expect(service.rpc).not.toHaveBeenCalled();
  },
);

test('recovers an already-changed password through verified reauthentication and SQL completion', async () => {
  const password = 'already-changed-private-password';
  const result = await handler(
    request({ action: 'change_password', current_password: password, password }),
  );
  expect(result.status).toBe(200);
  expect(await result.json()).toEqual({ stage: 'activated', sign_in_required: true });
  expect(user.auth.signInWithPassword).toHaveBeenCalledWith({
    email: 'owner@example.test',
    password,
  });
  expect(service.auth.admin.signOut).toHaveBeenCalledWith(freshToken, 'global');
  expect(service.auth.admin.updateUserById).not.toHaveBeenCalled();
  expect(service.rpc).toHaveBeenCalledWith('pilot_complete_password_change', { p_user_id: actor });
  expect(events).toEqual(['verifyCurrentPassword', 'revoke', 'pilot_complete_password_change']);
});

test('propagates SQL rejection of unchanged temporary credentials during recovery', async () => {
  service.rpc.mockResolvedValueOnce({
    data: null,
    error: { message: 'Password change has not been confirmed' },
  });
  const password = 'original-issued-temp-password';
  const result = await handler(
    request({ action: 'change_password', current_password: password, password }),
  );
  expect(result.status).toBe(503);
  expect((await result.json()).error).toMatch(/issued temporary password/);
  expect(service.auth.admin.updateUserById).not.toHaveBeenCalled();
  expect(service.auth.admin.signOut).toHaveBeenCalledWith(freshToken, 'global');
});

test('a failed Auth password update after revocation leaves the activation gate closed', async () => {
  service.auth.admin.updateUserById.mockResolvedValueOnce({
    data: { user: null },
    error: { message: 'Auth unavailable' },
  });
  const result = await handler(
    request({
      action: 'change_password',
      current_password: 'temporary-password',
      password: 'new-private-password',
    }),
  );
  expect(result.status).toBe(400);
  expect((await result.json()).error).toMatch(/sessions were revoked/);
  expect(service.auth.admin.signOut).toHaveBeenCalledWith(freshToken, 'global');
  expect(service.rpc).not.toHaveBeenCalled();
});

test('a failed SQL completion after Auth accepts the password can be retried as recovery', async () => {
  service.rpc.mockResolvedValueOnce({ data: null, error: { message: 'Database unavailable' } });
  const password = 'new-private-password';
  const first = await handler(
    request({ action: 'change_password', current_password: 'temporary-password', password }),
  );
  expect(first.status).toBe(503);
  expect((await first.json()).error).toMatch(/Sign in with the new password/);
  const recovered = await handler(
    request({ action: 'change_password', current_password: password, password }),
  );
  expect(recovered.status).toBe(200);
  expect(service.auth.admin.updateUserById).toHaveBeenCalledTimes(1);
  expect(service.auth.admin.signOut).toHaveBeenCalledTimes(2);
  expect(service.rpc).toHaveBeenCalledTimes(2);
});

test.each([
  { must_change: false, expired: false, locked: false },
  { must_change: true, expired: true, locked: false },
  { must_change: true, expired: false, locked: true },
])('activation and recovery preserve server gate restrictions (%j)', async (gate) => {
  user.rpc.mockResolvedValueOnce({ data: gate, error: null });
  const password = 'already-changed-private-password';
  expect(
    (await handler(request({ action: 'change_password', current_password: password, password })))
      .status,
  ).toBe(403);
  expect(user.auth.signInWithPassword).not.toHaveBeenCalled();
  expect(service.auth.admin.signOut).not.toHaveBeenCalled();
  expect(service.auth.admin.updateUserById).not.toHaveBeenCalled();
  expect(service.rpc).not.toHaveBeenCalled();
});

test.each([
  '',
  ' https://production.example.test, http://localhost:3000, ,https://staging.example.test ',
])('entry point retains exact localhost and configured origins (%s)', async (configuredOrigins) => {
  const entry = readFileSync('supabase/functions/pilot-admin/index.ts', 'utf8');
  const compiled = transpileModule(entry, {
    compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 },
  });
  let served: ((request: Request) => Promise<Response>) | undefined;
  const createClient = vi.fn(() => user);
  const environment: Record<string, string> = {
    SUPABASE_URL: 'https://backend.example.test',
    SUPABASE_ANON_KEY: 'synthetic-public-key',
    SUPABASE_SERVICE_ROLE_KEY: 'synthetic-server-key',
    PILOT_ALLOWED_ORIGINS: configuredOrigins,
  };
  runInNewContext(compiled.outputText, {
    exports: {},
    require: (name: string) => {
      if (name === '@supabase/supabase-js') return { createClient };
      if (name === '../_shared/pilot-handler.ts') return { createPilotHandler };
      throw new Error(`Unexpected entry dependency ${name}`);
    },
    Deno: {
      env: { get: (name: string) => environment[name] },
      serve: (handler: typeof served) => {
        served = handler;
      },
    },
  });
  expect(served).toBeDefined();
  const approved = [
    'http://localhost:3000',
    ...configuredOrigins
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean),
  ];
  for (const origin of approved) {
    const preflight = await served!(
      new Request('https://backend.example.test', { method: 'OPTIONS', headers: { origin } }),
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe(origin);
    expect(
      (
        await served!(
          new Request('https://backend.example.test', { method: 'POST', headers: { origin } }),
        )
      ).status,
    ).toBe(401);
  }
  for (const origin of [
    'http://localhost:3001',
    'http://127.0.0.1:3000',
    'https://localhost:3000',
    'http://localhost:3000.attacker.test',
    '',
  ]) {
    expect(
      (
        await served!(
          new Request('https://backend.example.test', { method: 'OPTIONS', headers: { origin } }),
        )
      ).status,
    ).toBe(403);
  }
});
