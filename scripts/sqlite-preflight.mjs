import Database from 'better-sqlite3';
const db = new Database(':memory:');
try {
  db.exec('CREATE VIRTUAL TABLE probe USING fts5(content)');
  db.prepare('INSERT INTO probe(content) VALUES (?)').run('synthetic preflight');
  if (db.prepare("SELECT count(*) AS count FROM probe WHERE probe MATCH 'synthetic'").get().count !== 1) throw new Error('FTS5 failed');
  console.log(JSON.stringify({ nativeModule: 'PASS', fts5: 'PASS', node: process.version, platform: process.platform, architecture: process.arch }));
} finally { db.close(); }
