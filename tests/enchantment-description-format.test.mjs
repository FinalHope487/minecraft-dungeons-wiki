import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { descriptionFormatChanges, expectedEnchantmentDescription, deriveEnchantmentDescription } from '../tools/enchantment-description-format.mjs';
import { validCatalogText, validEnchantmentDescriptionFormat } from '../tools/catalog-validation.mjs';
import { normalizeDescriptions } from '../tools/normalize-enchantment-descriptions.mjs';
import { auditCatalog, validatePresentation } from '../tools/audit-catalog.mjs';
import { loadCatalog, collectCatalogViolations, writeCatalogArtifacts } from '../tools/catalog.mjs';

async function withCopy(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'description-format-'));
  const path = join(dir, 'catalog.sqlite');
  const source = new URL('../content/catalog.sqlite', import.meta.url);
  const original = await readFile(source);
  try {
    await copyFile(source, path);
    normalizeDescriptions(path, {apply:true});
    await fn(path, dir);
  } finally {
    await rm(dir, {recursive:true, force:true});
    assert.deepEqual(await readFile(source), original, 'production database must remain unchanged');
  }
}
function modify(path, fn) {
  const db = new DatabaseSync(path);
  try { fn(db); } finally { db.close(); }
}
function restoreOriginals(path) {
  modify(path, db => {
    const update = db.prepare('UPDATE entry_translations SET description=? WHERE entry_id=? AND language=? AND description=?');
    for (const row of descriptionFormatChanges) assert.equal(update.run(row.before,row.entry_id,row.language,row.after).changes,1);
  });
}
const identities = rows => rows.map(row => row.entry_id + ':' + row.language).sort();

test('all 248 descriptions retain pinned sources; manifest contains only the reviewed formatting delta', async () => withCopy(async (path) => {
  const roster = JSON.parse(await readFile(new URL('./fixtures/wiki-enchantment-roster.json', import.meta.url),'utf8'));
  const catalog = loadCatalog(path);
  const entries = catalog.entries.filter(e => e.category === 'enchantments');
  assert.equal(entries.length,124);
  assert.equal(roster.entries.length,124);
  assert.equal(descriptionFormatChanges.length,33);
  assert.equal(new Set(identities(descriptionFormatChanges)).size,33);
  const changes = [];
  for (const record of roster.entries) {
    const entry = entries.find(e => e.id === record.id);
    assert.ok(entry);
    for (const language of ['zh-Hant','en']) {
      const original = record.description[language];
      const formatted = deriveEnchantmentDescription(language,original);
      assert.equal(expectedEnchantmentDescription(record.id,language,original),formatted);
      assert.equal(entry.description[language],formatted);
      assert.ok(validEnchantmentDescriptionFormat(language,formatted),record.id + ':' + language);
      if (formatted !== original) changes.push({entry_id:record.id,language,before:original,after:formatted});
    }
    assert.equal(entry.presentation.wikiOriginals.find(o => o.key === 'description').value,record.description.en);
    assert.deepEqual(entry.presentation.formattedDescription,entry.description);
  }
  assert.deepEqual(changes.sort((a,b)=>identities([a])[0].localeCompare(identities([b])[0])), [...descriptionFormatChanges].sort((a,b)=>identities([a])[0].localeCompare(identities([b])[0])));
  assert.equal(changes.filter(r => r.language === 'zh-Hant').length,9);
  assert.deepEqual(changes.filter(r => r.language === 'en' && !r.before.endsWith('.')).map(r=>r.entry_id).sort(),
    ['void-strike','shadow-surge','jungle-poison','reliable-ricochet','shadow-shot','emerald-shield'].sort());
}));

test('normalizer diagnoses all 33 old cells, changes only those cells and is idempotent', async () => withCopy(async (path) => {
  restoreOriginals(path);
  const bytes = await readFile(path);
  const preview = normalizeDescriptions(path);
  assert.equal(preview.changedCells,33);
  assert.deepEqual(identities(preview.changes),identities(descriptionFormatChanges));
  assert.deepEqual(await readFile(path),bytes);
  const old = await auditCatalog({databasePath:path});
  for (const rule of ['enchantment.description.format','enchantment.description.source']) {
    const violations = old.violations.filter(v=>v.rule===rule);
    assert.deepEqual(identities(violations.map(v=>v.rowKey)),identities(descriptionFormatChanges));
  }
  const applied = normalizeDescriptions(path,{apply:true});
  assert.equal(applied.changedCells,33);
  assert.deepEqual(applied.changes,preview.changes);
  assert.equal(normalizeDescriptions(path).changedCells,0);
  const normalized = await readFile(path);
  assert.equal(normalizeDescriptions(path,{apply:true}).changedCells,0);
  assert.deepEqual(await readFile(path),normalized);
  const report = await auditCatalog({databasePath:path});
  assert.equal(report.summary.totalViolations,0);
  assert.equal(report.summary.coverageComplete,true);
}));

test('normalizer rejects unexpected old values and rolls back writes on unexpected trigger delta', async () => withCopy(async path => {
  restoreOriginals(path);
  modify(path,db => db.prepare("UPDATE entry_translations SET description='Unexpected.' WHERE entry_id='void-strike' AND language='en'").run());
  const unexpected = await readFile(path);
  assert.throws(()=>normalizeDescriptions(path,{apply:true}),/Unexpected description/);
  assert.deepEqual(await readFile(path),unexpected);
  modify(path,db => {
    const row=descriptionFormatChanges.find(r=>r.entry_id==='void-strike'&&r.language==='en');
    db.prepare("UPDATE entry_translations SET description=? WHERE entry_id='void-strike' AND language='en'").run(row.before);
    db.exec("CREATE TRIGGER test_unexpected_delta AFTER UPDATE OF description ON entry_translations BEGIN UPDATE entry_translations SET badge='Unexpected' WHERE entry_id='ambush' AND language='en'; END");
  });
  const triggered=await readFile(path);
  assert.throws(()=>normalizeDescriptions(path,{apply:true}),/Unexpected database delta/);
  assert.deepEqual(await readFile(path),triggered);
}));

test('single-cell format and source mutations are rejected by audit and build with exact keys', async () => withCopy(async (path,dir) => {
  const assets = new Set(await readdir(new URL('../assets/',import.meta.url)));
  const cases = [
    ['ambush','zh-Hant','攻擊時造成額外傷害','enchantment.description.format'],
    ['ambush','en','Attacks deal increased damage','enchantment.description.format'],
    ['freezing','en','Slows mobs after hit for three seconds.','enchantment.description.format'],
    ['critical-hit','zh-Hant','有機率造成三倍傷害的暴擊。','enchantment.description.format'],
    ['critical-hit','zh-Hant','有機率造成3倍傷害的暴擊。','enchantment.description.format'],
    ['ambush','en','Attacks deal increased damage.','enchantment.description.source'],
  ];
  for (const [id,language,value,rule] of cases) {
    let original;
    modify(path,db=>{
      original=db.prepare('SELECT description FROM entry_translations WHERE entry_id=? AND language=?').get(id,language).description;
      assert.equal(db.prepare('UPDATE entry_translations SET description=? WHERE entry_id=? AND language=?').run(value,id,language).changes,1);
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
    });
    const report=await auditCatalog({databasePath:path});
    const matches=report.violations.filter(v=>v.rule===rule);
    assert.equal(matches.length,1);
    assert.deepEqual(matches[0].rowKey,{entry_id:id,language});
    assert.equal(matches[0].fieldPath,'description');
    const coverage=report.ruleCoverage.find(v=>v.table==='entry_translations'&&v.rule===rule);
    assert.equal(coverage.checkedUnique,248);
    assert.equal(coverage.rowCoverageComplete,true);
    const catalog=loadCatalog(path);
    assert.ok(collectCatalogViolations(catalog,assets).some(v=>v.rule===rule&&v.rowKey.entry_id===id&&v.rowKey.language===language));
    await assert.rejects(writeCatalogArtifacts(join(dir,'output'),{catalog}),/附魔說明/);
    modify(path,db=>db.prepare('UPDATE entry_translations SET description=? WHERE entry_id=? AND language=?').run(original,id,language));
  }
}));

test('source and formatted presentation cannot be substituted for each other', async () => withCopy(async (path) => {
  const catalog=loadCatalog(path);
  for(const id of ['void-strike','shadow-surge','jungle-poison','reliable-ricochet','shadow-shot','emerald-shield']){
    const entry=catalog.entries.find(e=>e.id===id);
    const patch=descriptionFormatChanges.find(r=>r.entry_id===id&&r.language==='en');
    assert.equal(entry.presentation.formattedDescription.en,patch.after);
    assert.equal(entry.presentation.wikiOriginals.find(r=>r.key==='description').value,patch.before);
    const wrong=structuredClone(entry.presentation);
    wrong.wikiOriginals.find(r=>r.key==='description').value=patch.after;
    assert.ok(validatePresentation(entry,wrong).some(v=>v.rule==='presentation.wiki_original_coverage'));
  }
  for (const value of [' a','a ','a  b','a\nb','a\u200bb','a\u00a0b']) assert.equal(validCatalogText(value),false);
}));

test('independent formatting preserves ordinals, idioms and non-quantity wording', () => {
  for (const [language, before, after] of [
    ['zh-Hant','下一次攻擊。','下一次攻擊。'],
    ['zh-Hant','第二支箭。','第二支箭。'],
    ['zh-Hant','向四面八方射出五支箭。','向四面八方射出 5 支箭。'],
    ['zh-Hant','蓄力至雙倍、三倍或四倍。','蓄力至 2 倍、3 倍或 4 倍。'],
    ['zh-Hant','造成 30% 傷害。','造成 30% 傷害。'],
    ['en','The second arrow deals triple damage.','The second arrow deals triple damage.'],
    ['en','Fire five arrows at once.','Fire 5 arrows at once.'],
    ['en','Choose one of two options.','Choose one of two options.'],
    ['en','Deals 40% damage for three seconds.','Deals 40% damage for 3 seconds.'],
  ]) assert.equal(deriveEnchantmentDescription(language,before),after);
});

test('populated non-enchantment text mutations fail audit and artifact build across six tables', async () => withCopy(async (path,dir) => {
  const cases = [
    ['category_translations','label',['category_id','language'],"category_id <> 'enchantments' AND language='en'",'translation.text'],
    ['entry_translations','name',['entry_id','language'],"entry_id IN (SELECT id FROM entries WHERE category_id <> 'enchantments') AND language='en'",'translation.text'],
    ['fact_translations','value',['fact_id','language'],"fact_id IN (SELECT f.id FROM facts f JOIN entries e ON e.id=f.entry_id WHERE e.category_id <> 'enchantments') AND language='en'",'translation.text'],
    ['trait_translations','label',['trait_id','language'],"trait_id IN (SELECT t.id FROM traits t JOIN entries e ON e.id=t.entry_id WHERE e.category_id <> 'enchantments') AND language='en'",'translation.text'],
    ['entry_sources','label',['id'],"entry_id IN (SELECT id FROM entries WHERE category_id <> 'enchantments')",'source.label'],
    ['relation_type_translations','label',['relation_kind','direction','language'],"language='en' AND EXISTS (SELECT 1 FROM entry_relations r JOIN entry_links l ON l.relation_id=r.id WHERE r.relation_kind=relation_type_translations.relation_kind AND l.direction=relation_type_translations.direction)",'translation.text'],
  ];
  const assets = new Set(await readdir(new URL('../assets/',import.meta.url)));
  assert.equal((await auditCatalog({databasePath:path})).summary.totalViolations,0);
  assert.deepEqual(collectCatalogViolations(loadCatalog(path),assets),[]);
  for (const [table,field,keys,where,rule] of cases) {
    let row;
    modify(path,db=>{
      row=db.prepare(`SELECT ${keys.join(',')},${field} FROM ${table} WHERE ${where} AND length(${field})>0 ORDER BY ${keys.join(',')} LIMIT 1`).get();
    });
    assert.ok(row,table);
    const rowKey=Object.fromEntries(keys.map(k=>[k,row[k]]));
    const update=(value)=>modify(path,db=>{
      assert.equal(db.prepare(`UPDATE ${table} SET ${field}=? WHERE ${keys.map(k=>k+'=?').join(' AND ')}`).run(value,...keys.map(k=>row[k])).changes,1);
    });
    for (const value of [' '+row[field],row[field]+' ',row[field]+'  extra',row[field]+'\u200b']) {
      update(value);
      const report=await auditCatalog({databasePath:path});
      assert.equal(report.summary.coverageComplete,true);
      assert.ok(report.violations.some(v=>v.table===table&&v.rule===rule&&v.fieldPath===field&&keys.every(k=>v.rowKey[k]===rowKey[k])),table+': '+JSON.stringify(value));
      const catalog=loadCatalog(path);
      assert.ok(collectCatalogViolations(catalog,assets).some(v=>v.table===table&&keys.every(k=>v.rowKey[k]===rowKey[k])),table+' build validation');
      await assert.rejects(writeCatalogArtifacts(join(dir,'output'),{catalog}));
      update(row[field]);
    }
  }
  assert.equal((await auditCatalog({databasePath:path})).summary.totalViolations,0);
}));
