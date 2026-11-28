import { createPool, migrate } from './db.js';

const db = createPool();
migrate(db)
  .then((done) => {
    console.log(done.length ? `Migrations appliquées : ${done.join(', ')}` : 'Base déjà à jour');
    return db.end();
  })
  .catch(async (e) => {
    console.error(e);
    await db.end();
    process.exit(1);
  });
