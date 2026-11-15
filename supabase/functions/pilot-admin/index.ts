import { createClient } from '@supabase/supabase-js';
import { createPilotHandler } from '../_shared/pilot-handler.ts';

const url = Deno.env.get('SUPABASE_URL')!;
const anon = Deno.env.get('SUPABASE_ANON_KEY')!;
const secret = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const options = { auth: { persistSession: false, autoRefreshToken: false } };
const handler = createPilotHandler({
  service: createClient(url, secret, options),
  createUserClient: (token) =>
    createClient(url, anon, {
      ...options,
      global: { headers: { Authorization: `Bearer ${token}` } },
    }),
  // Exact local development origin. Production origins remain supplied by secret.
  // JWT validation and SQL platform-admin authorization still apply to every action.
  allowedOrigins: [
    ...new Set([
      ...(Deno.env.get('PILOT_ALLOWED_ORIGINS') || '')
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean),
      'http://localhost:3000',
    ]),
  ],
});
Deno.serve(handler);
