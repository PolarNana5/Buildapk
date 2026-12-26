// delete-account: removes an account and everything it owns.
//
// Deleting the auth.users row needs the service role key, which must never ship
// in a client, so this is the one operation that has to run server side. The
// database side is covered by on delete cascade (projects, revisions, assets,
// presets, profile); storage objects are not, and those are removed here.
//
// The caller's own JWT is verified first. No user id is ever read from the body.
//
// Deliberately dependency free: every call goes through fetch against the
// project's own REST endpoints, so the function boots without resolving a
// remote module.
//
// Two details that cost time to find, kept here so they are not rediscovered:
//   * there is no batch-delete route on the storage API, so objects are removed
//     one DELETE at a time;
//   * the storage DELETE must not send Content-Type: application/json. Fastify
//     rejects a bodyless request that declares a JSON body with a 400.

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function reply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (request.method !== 'POST') return reply({ error: 'method not allowed' }, 405);

  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !serviceKey) return reply({ error: 'server is not configured' }, 500);

  const authHeader = request.headers.get('Authorization') || '';
  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  if (!token) return reply({ error: 'missing authorization header' }, 401);

  // JSON calls (list, admin delete) declare a body, so they carry the header.
  const jsonHeaders = {
    apikey: serviceKey,
    Authorization: 'Bearer ' + serviceKey,
    'Content-Type': 'application/json',
  };
  // Bodyless calls must not, or Fastify answers 400.
  const plainHeaders = {
    apikey: serviceKey,
    Authorization: 'Bearer ' + serviceKey,
  };

  // 1. Resolve the user from the caller's own token. A forged or expired token
  //    gets a 401 from GoTrue and we stop here.
  const userResponse = await fetch(url + '/auth/v1/user', {
    headers: { apikey: serviceKey, Authorization: 'Bearer ' + token },
  });
  if (!userResponse.ok) return reply({ error: 'invalid or expired session' }, 401);
  const user = await userResponse.json();
  const userId = user && user.id;
  if (!userId) return reply({ error: 'invalid or expired session' }, 401);

  try {
    // 2. Storage objects live under `<uid>/<folder>/<file>`. List the folders,
    //    then the files in each one.
    async function list(prefix: string): Promise<Array<{ name: string }>> {
      const response = await fetch(url + '/storage/v1/object/list/assets', {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ prefix, limit: 100 }),
      });
      if (!response.ok) return [];
      const parsed = await response.json();
      return Array.isArray(parsed) ? parsed : [];
    }

    const folders = await list(userId);
    const paths: string[] = [];
    for (const folder of folders) {
      const files = await list(`${userId}/${folder.name}`);
      for (const file of files) {
        paths.push(`${userId}/${folder.name}/${file.name}`);
      }
    }

    // 3. Delete each object. A single failure must not block the account
    //    removal, so failures are counted and reported rather than thrown.
    let removed = 0;
    let failed = 0;
    for (const path of paths) {
      const response = await fetch(url + '/storage/v1/object/assets/' + path, {
        method: 'DELETE',
        headers: plainHeaders,
      });
      if (response.ok) removed += 1;
      else failed += 1;
    }

    // 4. The auth row cascades to projects, revisions, assets, presets and the
    //    profile through their foreign keys.
    const deleteUserResponse = await fetch(url + '/auth/v1/admin/users/' + userId, {
      method: 'DELETE',
      headers: plainHeaders,
    });
    if (!deleteUserResponse.ok) {
      const detail = await deleteUserResponse.text();
      return reply({ error: 'could not delete the user: ' + detail.slice(0, 200) }, 500);
    }

    return reply({ deleted: true, objectsRemoved: removed, objectsFailed: failed });
  } catch (error) {
    const message = error && (error as Error).message ? (error as Error).message : 'unexpected failure';
    return reply({ error: message }, 500);
  }
});
