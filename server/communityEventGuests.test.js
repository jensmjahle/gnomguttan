// Boots the real server/index.js against an in-memory MongoDB and a fake VoceChat,
// and checks the login wiring that only exists in index.js: the middleware, token
// query parameters, legacy VoceChat tokens, rate limits and the cutoff.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { MongoMemoryServer } from 'mongodb-memory-server';

const VOCECHAT_USERS = [
  { uid: 1, name: 'Kari Nordmann', email: 'kari@test.no', password: 'karis-passord', is_admin: true },
  { uid: 2, name: 'Ola Hansen', email: 'ola@test.no', password: 'olas-passord', is_admin: false },
];

async function freePort() {
  const server = http.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function startVoceChat() {
  const server = http.createServer(async (req, res) => {
    const route = new URL(req.url, 'http://x').pathname;
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const json = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (route === '/api/token/login') {
      const { email, password } = JSON.parse(raw).credential;
      const user = VOCECHAT_USERS.find((u) => u.email === email);
      if (!user) return json(404, {});
      if (user.password !== password) return json(401, {});
      const { password: _password, ...info } = user;
      return json(200, { token: `vc-${user.uid}`, refresh_token: 'r', expired_in: 300, user: { ...info, avatar_updated_at: 1 } });
    }
    if (route === '/api/user/me') {
      const user = VOCECHAT_USERS.find((u) => req.headers['x-api-key'] === `vc-${u.uid}`);
      if (!user) return json(401, {});
      const { password: _password, ...info } = user;
      return json(200, { ...info, avatar_updated_at: 1 });
    }
    if (route.endsWith('/events')) { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(': ok\n\n'); return; }
    json(200, {});
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server;
}

async function startServer(t, memory, vocechat, extraEnv = {}) {
  const port = await freePort();
  let output = '';
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(port),
      MONGODB_URI: memory.getUri(),
      MONGODB_DB: `auth-routes-${port}`,
      VOCECHAT_HOST: `http://127.0.0.1:${vocechat.address().port}`,
      VOCECHAT_BOT_API_KEY: '',
      VOCECHAT_BOT_TARGET_GROUP_ID: '',
      VOCECHAT_CUTOFF: '',
      MATRIX_BOT_ENABLED: 'false',
      APP_PUBLIC_URL: 'https://gnom.test',
      GITHUB_TOKEN: '',
      GITHUB_WEBHOOK_SECRET: '',
      HOME_ASSISTANT_URL: '',
      HOME_ASSISTANT_TOKEN: '',
      JELLYFIN_HOST: '',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  t.after(() => { if (child.exitCode === null) child.kill('SIGTERM'); });

  const base = `http://127.0.0.1:${port}/app-api`;
  for (let i = 0; i < 300; i++) {
    if (await fetch(`${base}/health`).then((r) => r.ok).catch(() => false)) break;
    if (child.exitCode !== null) throw new Error(`server exited:\n${output}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  const call = async (path, { method = 'GET', body, token, headers = {} } = {}) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { 'X-API-Key': token } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
  };
  return { call, base };
}

test('all members can add guests to locked events without replacing RSVPs', { timeout: 120000 }, async (t) => {
  const memory = await MongoMemoryServer.create({ instance: { launchTimeout: 60000 } });
  const vocechat = await startVoceChat();
  t.after(async () => { vocechat.closeAllConnections(); vocechat.close(); await memory.stop(); });
  const { call } = await startServer(t, memory, vocechat);
  const owner = (await call('/auth/login', { method: 'POST', body: { email: 'kari@test.no', password: 'karis-passord' } })).body.token;
  const member = (await call('/auth/login', { method: 'POST', body: { email: 'ola@test.no', password: 'olas-passord' } })).body.token;
  const event = (await call('/community-events', { method: 'POST', token: owner, body: { title: 'Guest test', startsAt: '2099-12-10T18:00:00Z', editMode: 'locked' } })).body;
  const route = `/community-events/${event.id}/guests`;
  assert.equal((await call(`/community-events/${event.id}`, { method: 'PUT', token: member, body: { title: 'Forbidden' } })).status, 403);
  assert.equal((await call(route, { method: 'POST', body: { name: 'Guest' } })).status, 401);
  for (const name of ['', '   ', 'x'.repeat(101), 42]) {
    assert.equal((await call(route, { method: 'POST', token: member, body: { name } })).status, 400);
  }
  const added = await Promise.all([' Anne ', 'Bjørn', 'Anne'].map(name => call(route, { method: 'POST', token: member, body: { name } })));
  assert(added.every(result => result.status === 201));
  let saved = (await call(`/community-events/${event.id}`, { token: member })).body;
  assert.equal(saved.guests.length, 3);
  assert.equal(new Set(saved.guests.map(g => g.id)).size, 3);
  assert(saved.guests.every(g => g.addedBy === 2 && g.createdAt > 0 && g.name === g.name.trim()));
  await call(`/community-events/${event.id}/respond`, { method: 'POST', token: member, body: { status: 'coming' } });
  await call(`/community-events/${event.id}`, { method: 'PUT', token: owner, body: { location: 'Oslo' } });
  saved = (await call(`/community-events/${event.id}`)).body;
  assert.equal(saved.guests.length, 3);
  assert.equal(saved.responses.length, 1);
  assert.equal(saved.responses[0].uid, 2);
  const draft = (await call('/community-events', { method: 'POST', token: owner, body: { title: 'Draft', status: 'draft', startsAt: '2099-12-10T18:00:00Z' } })).body;
  assert.equal((await call(`/community-events/${draft.id}/guests`, { method: 'POST', token: member, body: { name: 'Guest' } })).status, 404);
  assert.equal((await call('/community-events/missing/guests', { method: 'POST', token: member, body: { name: 'Guest' } })).status, 404);
});
