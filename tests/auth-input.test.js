const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');

function createAuthApp() {
  let dbCalls = 0;
  const audits = [];
  const filePath = path.join(__dirname, '..', 'src', 'routes', 'auth.js');
  const source = fs.readFileSync(filePath, 'utf8');
  const mod = { exports: {} };
  const fakeRequire = (id) => {
    if (id === '../db/postgres') {
      return {
        async query() {
          dbCalls += 1;
          return { rows: [] };
        }
      };
    }
    if (id === '../config') {
      return {
        jwtSecret: 'test-secret-that-is-at-least-32-characters-long',
        cookieName: 'civicfix_session',
        nodeEnv: 'test'
      };
    }
    if (id === '../middleware/auth') {
      return { requireAuth: (_req, res) => res.status(401).json({ error: 'Sign in to continue.' }) };
    }
    if (id === '../services/audit') {
      return { async auditEvent(_req, action, fields) { audits.push({ action, fields }); } };
    }
    return require(id);
  };
  vm.runInThisContext(`(function(require, module, exports) { ${source}\n})`, { filename: filePath })(
    fakeRequire,
    mod,
    mod.exports
  );
  const app = express();
  app.use(express.json());
  app.use('/api/auth', mod.exports);
  return { app, getDbCalls: () => dbCalls, audits };
}

test('POST /api/auth/register rejects non-string fields and overlong emails', async () => {
  const { app, getDbCalls } = createAuthApp();
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;

  try {
    for (const body of [
      { name: { bad: 1 }, email: 'user@example.test', password: 'strong-password' },
      { name: 'Valid Name', email: ['user@example.test'], password: 'strong-password' },
      { name: 'Valid Name', email: 'a'.repeat(250) + '@x.io', password: 'strong-password' }
    ]) {
      const res = await fetch(`${base}/api/auth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
      });
      assert.equal(res.status, 400);
    }
    assert.equal(getDbCalls(), 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('POST /api/auth/login rejects non-string and >72-byte passwords before querying DB', async () => {
  const { app, getDbCalls, audits } = createAuthApp();
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;

  try {
    for (const body of [
      { email: { nested: true }, password: 'strong-password' },
      { email: 'user@example.test', password: ['strong-password'] },
      { email: 'user@example.test', password: 'x'.repeat(73) }
    ]) {
      const res = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
      });
      assert.equal(res.status, 401);
    }
    assert.equal(getDbCalls(), 0);
    assert.equal(audits.length, 3);
    assert.ok(audits.every((entry) => entry.action === 'auth.login.failure'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
