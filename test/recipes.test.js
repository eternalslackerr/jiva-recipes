import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { calculateBatch, formatNumber, parseDecimal } from '../public/calculator.js';
import { createApp } from '../server.js';

const peanut = [{ name: 'Соль', gramsPerKg: 4 }, { name: 'Топинамбур', gramsPerKg: 70 }];

test('расчёт партии, десятичные разделители и неверный ввод', () => {
  for (const [value, expected, total] of [
    ['0,5', [2, 35], '0,537'],
    ['1', [4, 70], '1,074'],
    ['2.5', [10, 175], '2,685'],
  ]) {
    const batch = calculateBatch(parseDecimal(value), peanut);
    assert.deepEqual(batch.amounts.map(({ grams }) => grams), expected);
    assert.equal(formatNumber(batch.totalKg), total);
  }
  for (const value of ['', '0', '-1', 'abc', '1кг', '1,2.3', 'Infinity']) {
    assert.equal(parseDecimal(value), null);
  }
});

test('API проверяет ввод и хранит общие рецептуры, версии и резервные копии', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'jiva-recipes-'));
  const database = join(directory, 'recipes.sqlite');
  const backup = join(directory, 'backup.sqlite');
  let server;
  let origin;
  let cookie;
  async function start(file = database) {
    server = createApp({ database: file, editorPassword: 'local-test-password' });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = `http://127.0.0.1:${server.address().port}`;
    cookie = undefined;
  }
  async function login(password) {
    const response = await fetch(origin + '/api/editor', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    if (response.ok) cookie = response.headers.get('set-cookie').split(';')[0];
    return response;
  }
  async function stop() {
    const closed = once(server, 'close');
    server.close();
    await closed;
    server = null;
  }
  t.after(async () => {
    if (server) await stop();
    rmSync(database, { force: true });
    rmSync(backup, { force: true });
    rmdirSync(directory);
  });
  function get() {
    return fetch(origin + '/api/recipes').then((response) => response.json());
  }
  function write(method, path, body) {
    return fetch(origin + '/api/recipes' + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) },
      body: JSON.stringify(body),
    });
  }

  await start();
  const [sample] = await get();
  assert.deepEqual(sample.ingredients, peanut);
  assert.equal((await write('POST', '', { name: 'Рецепт', ingredients: peanut })).status, 401);
  assert.equal((await write('PUT', '/' + sample.id, sample)).status, 401);
  assert.equal((await write('DELETE', '/' + sample.id, sample)).status, 401);
  assert.equal((await login('wrong-password')).status, 401);
  assert.equal((await login('local-test-password')).status, 200);
  assert.equal((await fetch(origin + '/peanut-paste.webp')).status, 200);
  for (const invalid of [
    { name: '', ingredients: peanut },
    { name: 'Рецепт', ingredients: [] },
    { name: 'Рецепт', ingredients: [{ name: 'Соль', gramsPerKg: 0 }] },
    { name: 'Рецепт', ingredients: [{ name: ' ', gramsPerKg: 2 }] },
  ]) assert.equal((await write('POST', '', invalid)).status, 400);

  const created = await write('POST', '', { name: 'Миндальная паста', ingredients: peanut });
  assert.equal(created.status, 201);
  const { id, version } = await created.json();
  const url = '/' + id;
  assert.equal((await get()).length, 2);
  const edits = await Promise.all(['Правка 1', 'Правка 2'].map((name) =>
    write('PUT', url, { version, name, ingredients: peanut })));
  assert.deepEqual(edits.map(({ status }) => status).sort(), [200, 409]);
  assert.equal((await write('DELETE', url, { version })).status, 409);

  execFileSync(process.execPath, ['backup.js', backup], {
    cwd: new URL('../', import.meta.url),
    env: { ...process.env, JIVA_DATABASE: database },
  });
  await stop();
  await start(backup);
  assert.equal((await get()).find((recipe) => recipe.id === id).version, 2);
  await stop();
  await start();
  assert.equal((await get()).find((recipe) => recipe.id === id).version, 2);
  await login('local-test-password');
  assert.equal((await write('DELETE', url, { version: 2 })).status, 204);
  assert.equal((await write('DELETE', '/' + sample.id, { version: sample.version })).status, 204);
  const logout = await fetch(origin + '/api/editor', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: '{}',
  });
  assert.deepEqual(await logout.json(), { configured: true, canEdit: false });
  assert.equal((await write('POST', '', { name: 'Рецепт', ingredients: peanut })).status, 401);
  await stop();
  await start();
  assert.deepEqual(await get(), []);
});
