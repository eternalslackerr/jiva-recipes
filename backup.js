import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const output = process.argv[2];
if (!output) {
  console.error('Укажите путь к новому файлу резервной копии.');
  process.exitCode = 1;
} else {
  const database = process.env.JIVA_DATABASE ?? new URL('./data/recipes.sqlite', import.meta.url);
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.prepare('VACUUM INTO ?').run(resolve(output));
    console.log('Резервная копия сохранена в ' + resolve(output));
  } finally {
    db.close();
  }
}
