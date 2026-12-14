import { createServer } from 'node:http';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createEditorAccess } from './editor-access.js';

const defaultDatabase = fileURLToPath(new URL('./data/recipes.sqlite', import.meta.url));
const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/site.css', ['site.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/calculator.js', ['calculator.js', 'text/javascript; charset=utf-8']],
  ['/jiva-logo.png', ['jiva-logo.png', 'image/png']],
  ['/peanut-paste.webp', ['peanut-paste.webp', 'image/webp']],
]);
const sample = [
  { name: 'Соль', gramsPerKg: 4 },
  { name: 'Топинамбур', gramsPerKg: 70 },
];

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function openDatabase(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE;');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS recipes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        ingredients TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1
      ) STRICT;
      CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY) STRICT;
    `);
    const initialized = db.prepare("INSERT OR IGNORE INTO metadata VALUES ('initial_recipe')");
    if (initialized.run().changes) {
      db.prepare('INSERT INTO recipes (name, ingredients) VALUES (?, ?)')
        .run('Арахисовая паста', JSON.stringify(sample));
    }
    db.exec('COMMIT;');
    return db;
  } catch (error) {
    db.exec('ROLLBACK;');
    db.close();
    throw error;
  }
}

function sendJson(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

async function readJson(req) {
  if (req.headers['sec-fetch-site'] === 'cross-site' || req.headers['sec-fetch-site'] === 'same-site') {
    throw new RequestError(403, 'Откройте калькулятор и повторите действие.');
  }
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new RequestError(415, 'Ожидается запрос в формате JSON.');
  }
  const limit = 128 * 1024;
  if (Number(req.headers['content-length']) > limit) {
    req.resume();
    throw new RequestError(413, 'Рецептура слишком большая.');
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > limit) {
      req.resume();
      throw new RequestError(413, 'Рецептура слишком большая.');
    }
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // Both an invalid JSON document and a non-object body produce the same response.
  }
  throw new RequestError(400, 'Не удалось прочитать данные рецептуры.');
}

function validateName(value, message) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (name.length === 0 || name.length > 120) throw new RequestError(400, message);
  return name;
}

function validateRecipe(body) {
  const name = validateName(body.name, 'Введите название рецептуры (до 120 символов).');
  if (!Array.isArray(body.ingredients) || !body.ingredients.length || body.ingredients.length > 100) {
    throw new RequestError(400, 'Добавьте от 1 до 100 добавок.');
  }
  const ingredients = body.ingredients.map((item, index) => {
    const label = validateName(item?.name, `Введите название добавки в строке ${index + 1}.`);
    const amount = item.gramsPerKg;
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new RequestError(400, `Введите положительную норму в строке ${index + 1}.`);
    }
    return { name: label, gramsPerKg: amount };
  });
  return { name, ingredients };
}

function readVersion(body) {
  if (!Number.isSafeInteger(body.version) || body.version < 1) {
    throw new RequestError(400, 'Обновите список рецептур и повторите действие.');
  }
  return body.version;
}

function toRecipe(row) {
  return { ...row, ingredients: JSON.parse(row.ingredients) };
}

function recipeRoutes(db) {
  const list = db.prepare('SELECT * FROM recipes ORDER BY id');
  const add = db.prepare('INSERT INTO recipes (name, ingredients) VALUES (?, ?) RETURNING *');
  const update = db.prepare(`
    UPDATE recipes SET name = ?, ingredients = ?, version = version + 1
    WHERE id = ? AND version = ? RETURNING *
  `);
  const remove = db.prepare('DELETE FROM recipes WHERE id = ? AND version = ? RETURNING id');

  return async (req, res, pathname) => {
    if (pathname === '/api/recipes') {
      if (req.method === 'GET') return sendJson(res, 200, list.all().map(toRecipe));
      if (req.method === 'POST') {
        const { name, ingredients } = validateRecipe(await readJson(req));
        return sendJson(res, 201, toRecipe(add.get(name, JSON.stringify(ingredients))));
      }
      res.setHeader('Allow', 'GET, POST');
      throw new RequestError(405, 'Метод не поддерживается.');
    }

    const id = Number(pathname.match(/^\/api\/recipes\/([1-9]\d*)$/)?.[1]);
    if (!Number.isSafeInteger(id)) throw new RequestError(404, 'Страница не найдена.');
    if (req.method !== 'PUT' && req.method !== 'DELETE') {
      res.setHeader('Allow', 'PUT, DELETE');
      throw new RequestError(405, 'Метод не поддерживается.');
    }
    const body = await readJson(req);
    const version = readVersion(body);
    if (req.method === 'PUT') {
      const { name, ingredients } = validateRecipe(body);
      const recipe = update.get(name, JSON.stringify(ingredients), id, version);
      if (recipe) return sendJson(res, 200, toRecipe(recipe));
    } else if (remove.get(id, version)) {
      res.writeHead(204).end();
      return;
    }
    throw new RequestError(409, 'Рецептура изменена или удалена на другом устройстве.');
  };
}

export function createApp({
  database = process.env.JIVA_DATABASE ?? defaultDatabase,
  editorPassword = process.env.JIVA_EDITOR_PASSWORD,
  secureCookies = process.env.JIVA_SECURE_COOKIES === '1',
} = {}) {
  const db = openDatabase(database);
  const handleRecipes = recipeRoutes(db);
  const access = createEditorAccess(editorPassword, secureCookies);
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    try {
      const { pathname } = new URL(req.url, 'http://localhost');
      if (pathname === '/api/editor') {
        if (req.method === 'POST') {
          const { password } = await readJson(req);
          const status = access.login(res, password);
          if (status === 503) throw new RequestError(status, 'Пароль редактора ещё не настроен.');
          if (status === 429) throw new RequestError(status, 'Слишком много попыток. Повторите через минуту.');
          if (status === 401) throw new RequestError(status, 'Неверный пароль редактора.');
        } else if (req.method === 'DELETE') {
          await readJson(req);
          access.logout(req, res);
        } else if (req.method !== 'GET') {
          throw new RequestError(405, 'Метод не поддерживается.');
        }
        return sendJson(res, 200, {
          configured: access.configured,
          canEdit: req.method === 'POST' || (req.method === 'GET' && access.allowed(req)),
        });
      }
      if (pathname.startsWith('/api/recipes') && ['POST', 'PUT', 'DELETE'].includes(req.method) && !access.allowed(req)) {
        throw new RequestError(401, 'Войдите как редактор, чтобы изменить рецептуру.');
      }
      if (pathname.startsWith('/api/')) return await handleRecipes(req, res, pathname);
      const asset = assets.get(pathname);
      if (!asset || !['GET', 'HEAD'].includes(req.method)) {
        throw new RequestError(404, 'Страница не найдена.');
      }
      const [file, type] = asset;
      const data = readFileSync(new URL(`./public/${file}`, import.meta.url));
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': data.length });
      res.end(req.method === 'HEAD' ? undefined : data);
    } catch (error) {
      if (error instanceof RequestError) return sendJson(res, error.status, { error: error.message });
      console.error(error);
      sendJson(res, 500, { error: 'Ошибка сервера. Попробуйте ещё раз.' });
    }
  });
  server.once('close', () => db.close());
  return server;
}

if (import.meta.main) {
  const port = Number(process.env.PORT ?? 3000);
  const host = process.env.HOST ?? '127.0.0.1';
  const server = createApp();
  server.listen(port, host, () => {
    console.log(`Jiva Lab · http://${host}:${server.address().port}`);
  });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => server.close());
  }
}
