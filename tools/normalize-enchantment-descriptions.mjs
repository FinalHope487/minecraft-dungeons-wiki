import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { descriptionFormatChanges, expectedEnchantmentDescription } from './enchantment-description-format.mjs';
import { validEnchantmentDescriptionFormat } from './catalog-validation.mjs';

const defaultPath = fileURLToPath(new URL('../content/catalog.sqlite', import.meta.url));
const roster = JSON.parse(readFileSync(new URL('../tests/fixtures/wiki-enchantment-roster.json', import.meta.url), 'utf8'));
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const key = row => JSON.stringify([row.entry_id, row.language]);

function snapshot(db) {
  const schema = db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name").all().map(row => ({ ...row }));
  const tables = schema.filter(row => row.type === 'table' && !row.name.startsWith('sqlite_'));
  if (tables.length !== 18) throw new Error('Expected exactly 18 catalog tables');
  return { schema, version: db.prepare('PRAGMA user_version').get().user_version,
    rows: Object.fromEntries(tables.map(({ name }) => {
      const quoted = '"' + name.replaceAll('"', '""') + '"';
      const info = db.prepare('PRAGMA table_info(' + quoted + ')').all();
      const pk = info.filter(c => c.pk).sort((a,b) => a.pk-b.pk).map(c => '"' + c.name.replaceAll('"','""') + '"');
      if (!pk.length) throw new Error('No primary key: ' + name);
      return [name, db.prepare('SELECT * FROM ' + quoted + ' ORDER BY ' + pk.join(',')).all().map(row => ({ ...row }))];
    })) };
}
function integrity(db) {
  const rows = db.prepare('PRAGMA integrity_check').all();
  if (rows.length !== 1 || rows[0].integrity_check !== 'ok' || db.prepare('PRAGMA foreign_key_check').all().length)
    throw new Error('SQLite integrity or foreign key failure');
}
export function normalizeDescriptions(databasePath = defaultPath, { apply = false } = {}) {
  const beforeHash = hash(databasePath);
  const db = new DatabaseSync(databasePath, { readOnly: !apply, enableForeignKeyConstraints: true });
  let transaction = false;
  try {
    db.exec(apply ? 'BEGIN IMMEDIATE' : 'BEGIN');
    transaction = true;
    integrity(db);
    const before = snapshot(db);
    if (before.version !== 6) throw new Error('Expected schema v6');
    const expected = structuredClone(before);
    const expectedRows = new Map(expected.rows.entry_translations.map(row => [key(row), row]));
    const source = new Map(roster.entries.map(row => [row.id,row]));
    const reviewed = new Map(descriptionFormatChanges.map(row => [key(row),row]));
    if (source.size !== 124 || roster.entries.length !== 124 || reviewed.size !== 33 || descriptionFormatChanges.length !== 33) throw new Error('Unexpected reviewed roster size');
    const enchantments = new Set(before.rows.entries.filter(row => row.category_id === 'enchantments').map(row => row.id));
    if (enchantments.size !== source.size || [...source.keys()].some(id => !enchantments.has(id))) throw new Error('Roster mismatch');
    const changes = [];
    for (const id of enchantments) for (const language of ['zh-Hant','en']) {
      const identity = key({entry_id:id,language});
      const row = expectedRows.get(identity);
      const original = source.get(id).description[language];
      const patch = reviewed.get(identity);
      const target = expectedEnchantmentDescription(id,language,original);
      if (!row || (patch && (patch.before !== original || target !== patch.after))
        || !validEnchantmentDescriptionFormat(language,target)
        || (row.description !== original && row.description !== target))
        throw new Error('Unexpected description: ' + identity);
      if (row.description !== target) {
        changes.push({table:'entry_translations',entry_id:id,language,field:'description',before:row.description,after:target});
        row.description = target;
      }
    }
    if (descriptionFormatChanges.some(row => !enchantments.has(row.entry_id) || !['zh-Hant','en'].includes(row.language) || !expectedRows.has(key(row)))) throw new Error('Unknown patch identity');
    if (apply) {
      const update = db.prepare('UPDATE entry_translations SET description=? WHERE entry_id=? AND language=? AND description=?');
      for (const row of changes) if (update.run(row.after,row.entry_id,row.language,row.before).changes !== 1)
        throw new Error('Compare-and-swap failed: ' + key(row));
      if (!isDeepStrictEqual(snapshot(db),expected)) throw new Error('Unexpected database delta');
      integrity(db);
      db.exec('COMMIT');
    } else db.exec('ROLLBACK');
    transaction = false;
    return {apply,changes,changedCells:changes.length,tables:18,integrity:'ok',beforeHash,afterHash:hash(databasePath)};

  } catch (error) {
    if (transaction) db.exec('ROLLBACK');
    throw error;
  } finally { db.close(); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  if (args.length !== 1 || !['--check','--apply'].includes(args[0])) throw new Error('Usage: node tools/normalize-enchantment-descriptions.mjs --check|--apply');
  console.log(JSON.stringify(normalizeDescriptions(defaultPath,{apply:args[0]==='--apply'}),null,2));
}