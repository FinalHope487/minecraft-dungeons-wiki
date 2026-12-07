import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { auditCatalog, ruleCoverageComplete, validateCatalogProjection, validatePresentation } from '../tools/audit-catalog.mjs';
import { collectCatalogViolations } from '../tools/catalog.mjs';

const sourceDatabase = new URL('../content/catalog.sqlite', import.meta.url);
const auditScript = fileURLToPath(new URL('../tools/audit-catalog.mjs', import.meta.url));

async function copyCatalog() {
  const directory = await mkdtemp(join(tmpdir(), 'mcd-catalog-audit-'));
  const databasePath = join(directory, 'catalog.sqlite');
  await copyFile(sourceDatabase, databasePath);
  return { directory, databasePath };
}

async function sha256(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex');
}

test('唯讀 JSONL 盤點會列出同一條目的多項違規並核對全表覆蓋', async () => {
  const { directory, databasePath } = await copyCatalog();
  try {
    const database = new DatabaseSync(databasePath);
    const { id: entryId } = database.prepare(`SELECT entries.id AS id
      FROM entries JOIN facts ON facts.entry_id = entries.id
      LIMIT 1`).get();
    const { id: factId } = database.prepare('SELECT id FROM facts WHERE entry_id = ? LIMIT 1').get(entryId);
    database.exec('PRAGMA ignore_check_constraints = ON');
    database.prepare("UPDATE entries SET tone = 'invalid-tone' WHERE id = ?").run(entryId);
    database.prepare('UPDATE entries SET position = 1.5 WHERE id = ?').run(entryId);
    database.prepare('UPDATE entries SET implemented = 7 WHERE id = ?').run(entryId);
    database.prepare("DELETE FROM entry_translations WHERE entry_id = ? AND language = 'en'").run(entryId);
    database.prepare("DELETE FROM fact_translations WHERE fact_id = ? AND language = 'en'").run(factId);
    database.close();

    const before = await sha256(databasePath);
    const result = spawnSync(process.execPath, [auditScript, '--database', databasePath, '--format=jsonl'], {
      encoding: 'utf8',
    });
    const after = await sha256(databasePath);

    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(after, before, '盤點不得改寫 SQLite 資料庫');
    assert.ok(result.stdout.trim(), 'CLI 必須輸出 JSONL 違規與摘要');

    const records = result.stdout.trim().split(/\r?\n/).map((line) => JSON.parse(line));
    const summary = records.at(-1);
    const violations = records.slice(0, -1).filter(({ kind }) => kind === 'violation');
    const entryViolations = violations.filter(({ entryId: id }) => id === entryId);

    assert.equal(summary.kind, 'summary');
    assert.equal(summary.tablesDiscovered, 18);
    assert.equal(summary.tablesScanned, summary.tablesDiscovered);
    assert.equal(summary.rowsScanned, summary.rowsExpected);
    assert.equal(summary.entriesScanned, summary.entriesExpected);
    assert.equal(summary.coverageComplete, true);
    assert.equal(summary.totalViolations, violations.length);
    assert.equal(summary.needsReview, 0);
    assert.ok(records.some(({ rule, rowKey }) => rule === 'catalog.entry_position' && rowKey.id === entryId));
    assert.ok(entryViolations.some(({ fieldPath }) => fieldPath === 'tone'));
    assert.ok(entryViolations.some(({ fieldPath, rule, rowKey }) => fieldPath === 'position'
      && rule === 'column.type' && rowKey.id === entryId));
    assert.ok(entryViolations.some(({ fieldPath, rule, rowKey }) => fieldPath === 'implemented'
      && rule === 'entry.implemented' && rowKey.id === entryId));
    assert.ok(entryViolations.some(({ fieldPath }) => fieldPath === 'name.en'));
    assert.ok(entryViolations.some(({ fieldPath }) => fieldPath.startsWith('facts[') && fieldPath.endsWith('.value.en')));
    const missingFactTranslation = violations.find(({ rule, table, rowKey }) => rule === 'translation.required'
      && table === 'fact_translations' && rowKey.fact_id === factId && rowKey.language === 'en');
    assert.equal(missingFactTranslation.entryId, entryId);
    assert.ok(missingFactTranslation.entryName?.['zh-Hant']);
    assert.equal(missingFactTranslation.entryName?.en, null);
    assert.ok(missingFactTranslation.category);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('原始關聯掃描會找到未呈現的 relation 與跨條目 trait 歸屬錯誤', async () => {
  const { directory, databasePath } = await copyCatalog();
  try {
    const database = new DatabaseSync(databasePath);
    const misplacedTrait = database.prepare(`SELECT built_in.link_id, other_trait.id AS trait_id
      FROM entry_built_in_enchantments AS built_in
      JOIN entry_links AS link ON link.id = built_in.link_id AND link.direction = 'forward'
      JOIN entry_relations AS relation ON relation.id = link.relation_id
      JOIN traits AS other_trait ON other_trait.icon = built_in.property_icon
        AND other_trait.entry_id <> relation.source_entry_id
      LIMIT 1`).get();
    assert.ok(misplacedTrait, 'fixture 必須有不同條目的相同 Bullet 圖標 trait');
    const orphanRelation = database.prepare(`SELECT relation.id
      FROM entry_relations AS relation
      WHERE NOT EXISTS (SELECT 1 FROM entry_links AS link WHERE link.relation_id = relation.id)
      LIMIT 1`).get();
    const relationToOrphan = orphanRelation ?? database.prepare('SELECT id FROM entry_relations LIMIT 1').get();
    assert.ok(relationToOrphan);
    database.prepare('UPDATE entry_built_in_enchantments SET property_trait_id = ? WHERE link_id = ?')
      .run(misplacedTrait.trait_id, misplacedTrait.link_id);
    database.prepare('DELETE FROM entry_links WHERE relation_id = ?').run(relationToOrphan.id);
    database.close();

    const result = spawnSync(process.execPath, [auditScript, '--database', databasePath, '--format=jsonl'], {
      encoding: 'utf8',
    });
    assert.equal(result.status, 2, result.stderr);
    const records = result.stdout.trim().split(/\r?\n/).map((line) => JSON.parse(line));
    const violations = records.filter(({ kind }) => kind === 'violation');
    assert.ok(violations.some(({ rule, rowKey, reason }) => rule === 'link.built_in_enchantment.trait_owner'
      && rowKey.link_id === misplacedTrait.link_id && reason.includes(String(misplacedTrait.trait_id))));
    assert.ok(violations.some(({ rule, rowKey }) => rule === 'relation.links.required'
      && rowKey.relation_id === relationToOrphan.id));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('盤點器逐欄回報附魔 profile 與 evidence 的原始違規', async () => {
  const { directory, databasePath } = await copyCatalog();
  try {
    const database = new DatabaseSync(databasePath);
    const { entry_id: entryId } = database.prepare('SELECT entry_id FROM enchantment_effect_profiles LIMIT 1').get();
    const { fact_id: factId, source_id: sourceId } = database.prepare('SELECT fact_id, source_id FROM fact_evidence LIMIT 1').get();
    database.exec('PRAGMA ignore_check_constraints = ON');
    database.prepare(`UPDATE enchantment_effect_profiles
      SET player_availability = 'bad-player', mob_availability = 'bad-mob', effect_relation = 'bad-relation'
      WHERE entry_id = ?`).run(entryId);
    database.prepare("UPDATE fact_evidence SET relation = 'bad-evidence' WHERE fact_id = ? AND source_id = ?")
      .run(factId, sourceId);
    database.close();

    const result = spawnSync(process.execPath, [auditScript, '--database', databasePath, '--format=jsonl'], {
      encoding: 'utf8',
    });
    assert.equal(result.status, 1, result.stderr);
    const records = result.stdout.trim().split(/\r?\n/).map((line) => JSON.parse(line));
    const violations = records.filter(({ kind }) => kind === 'violation');
    for (const fieldPath of ['player_availability', 'mob_availability']) {
      assert.ok(violations.some(({ rule, fieldPath: path, rowKey }) => rule === 'profile.availability'
        && path === fieldPath && rowKey.entry_id === entryId));
    }
    assert.ok(violations.some(({ rule, fieldPath: path, rowKey }) => rule === 'profile.effect_relation'
      && path === 'effect_relation' && rowKey.entry_id === entryId));
    assert.ok(violations.some(({ rule, rowKey }) => rule === 'fact.evidence.relation'
      && rowKey.fact_id === factId && rowKey.source_id === sourceId && rowKey.relation === 'bad-evidence'));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('已存在的非 PNG 圖標素材仍違反登錄格式，且文字模式保留完整定位', async () => {
  const { directory, databasePath } = await copyCatalog();
  try {
    const database = new DatabaseSync(databasePath);
    const { id: assetId } = database.prepare('SELECT id FROM icon_assets LIMIT 1').get();
    database.prepare('UPDATE icon_assets SET file = ? WHERE id = ?').run('bow.webp', assetId);
    database.close();

    const result = spawnSync(process.execPath, [auditScript, '--database', databasePath], {
      encoding: 'utf8',
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /icon\.file\.png/);
    assert.match(result.stdout, /icon_assets/);
    assert.match(result.stdout, /bow\.webp/);
    assert.match(result.stdout, /"id":"accelerate"/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('entry_links 違規列使用資料表真正的主鍵 id 定位', async () => {
  const { directory, databasePath } = await copyCatalog();
  try {
    const database = new DatabaseSync(databasePath);
    const pair = database.prepare(`SELECT first_link.id AS first_id, second_link.id AS second_id, first_link.position
      FROM entry_links AS first_link
      JOIN entry_relations AS first_relation ON first_relation.id = first_link.relation_id
      JOIN entry_links AS second_link ON second_link.id > first_link.id
      JOIN entry_relations AS second_relation ON second_relation.id = second_link.relation_id
      WHERE first_link.relation_id <> second_link.relation_id
        AND (CASE WHEN first_link.direction = 'forward' THEN first_relation.source_entry_id ELSE first_relation.target_entry_id END)
          = (CASE WHEN second_link.direction = 'forward' THEN second_relation.source_entry_id ELSE second_relation.target_entry_id END)
      LIMIT 1`).get();
    assert.ok(pair);
    database.prepare('UPDATE entry_links SET position = ? WHERE id = ?').run(pair.position, pair.second_id);
    database.close();

    const result = spawnSync(process.execPath, [auditScript, '--database', databasePath, '--format=jsonl'], { encoding: 'utf8' });
    assert.equal(result.status, 1, result.stderr);
    const records = result.stdout.trim().split(/\r?\n/).map((line) => JSON.parse(line));
    assert.ok(records.some(({ kind, rule, table, rowKey }) => kind === 'violation' && rule === 'link.position.unique'
      && table === 'entry_links' && rowKey.id === pair.second_id));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('衍生 presentation 的檢查會識別缺欄位與錯誤區段順序', async () => {
  const { catalog } = await auditCatalog();
  const entry = catalog.entries.find(({ presentation }) => presentation.sections.length > 1);
  assert.ok(entry);
  const missingShape = {
    ...entry.presentation,
    primaryFacts: undefined,
  };
  assert.ok(validatePresentation(entry, missingShape).some(({ rule }) => rule === 'presentation.shape'));
  const reordered = { ...entry.presentation, sections: [...entry.presentation.sections].reverse() };
  assert.ok(validatePresentation(entry, reordered).some(({ rule }) => rule === 'presentation.section_order'));
});

test('presentation 逐項核對 Wiki 原文及 fact 內容，而非只比較識別碼', async () => {
  const { catalog } = await auditCatalog();
  const wikiEntry = catalog.entries.find(({ presentation }) => presentation.wikiOriginals.length > 0);
  const primaryEntry = catalog.entries.find(({ presentation }) => presentation.primaryFacts.length > 0);
  const moreInfoEntry = catalog.entries.find(({ presentation }) => presentation.moreInfoFacts.length > 0);
  const effectEntry = catalog.entries.find(({ presentation }) => presentation.effects.length > 0);
  assert.ok(wikiEntry && primaryEntry && moreInfoEntry && effectEntry, '正式 fixture 必須包含四種呈現資料');

  const missingWikiOriginals = structuredClone(wikiEntry.presentation);
  missingWikiOriginals.wikiOriginals = [];
  assert.ok(validatePresentation(wikiEntry, missingWikiOriginals).some(({ rule }) => rule === 'presentation.wiki_original_coverage'));

  const changedPrimaryFact = structuredClone(primaryEntry.presentation);
  changedPrimaryFact.primaryFacts[0].value.en = 'altered';
  assert.ok(validatePresentation(primaryEntry, changedPrimaryFact).some(({ rule }) => rule === 'presentation.primary_fact_content'));

  const changedMoreInfoFact = structuredClone(moreInfoEntry.presentation);
  changedMoreInfoFact.moreInfoFacts[0].value.en = 'altered';
  assert.ok(validatePresentation(moreInfoEntry, changedMoreInfoFact).some(({ rule }) => rule === 'presentation.more_info_content'));

  const changedEffectFact = structuredClone(effectEntry.presentation);
  changedEffectFact.effects[0].fact.value.en = 'altered';
  assert.ok(validatePresentation(effectEntry, changedEffectFact).some(({ rule }) => rule === 'presentation.effect_content'));
});

test('規則覆蓋以資料表與規則共同識別，不能由另一張表的同名檢查補足', () => {
  const required = [
    { table: 'entry_translations', rule: 'translation.text', expected: 6 },
    { table: 'fact_translations', rule: 'translation.text', expected: 4 },
  ];
  const observed = [
    { table: 'entry_translations', rule: 'translation.text', expected: 6, checked: 6, notApplicable: 0, blocked: 0 },
    { table: 'fact_translations', rule: 'translation.text', expected: 4, checked: 0, notApplicable: 0, blocked: 0 },
  ];
  assert.equal(ruleCoverageComplete(required, observed), false);
  observed[1].checked = 4;
  assert.equal(ruleCoverageComplete(required, observed), true);
  assert.equal(ruleCoverageComplete(required, [...observed].reverse()), true);
  assert.equal(ruleCoverageComplete(required, [...observed, observed[0]]), false, 'duplicate observed rule');
  assert.equal(ruleCoverageComplete([...required, required[0]], observed), false, 'duplicate required rule');
  const unexpected = { ...observed[0], rule: 'unexpected.rule' };
  assert.equal(ruleCoverageComplete(required, [...observed, unexpected]), false, 'unexpected observed rule');
  assert.equal(ruleCoverageComplete(required, [observed[0], unexpected]), false, 'equal-count replacement');
  assert.equal(ruleCoverageComplete(required, [observed[0]]), false, 'missing observed rule');
});

test('原始 fact 列未進入公開條目時會以原始 PK 和父條目回報', () => {
  const rawRows = {
    entries: [{ id: 'sample-entry', category_id: 'equipment', position: 0 }],
    entry_translations: [],
    facts: [{ id: 42, entry_id: 'sample-entry' }],
    fact_translations: [],
    fact_evidence: [],
    traits: [],
    trait_translations: [],
    entry_sources: [],
    entry_relations: [],
    entry_links: [],
  };
  const catalog = {
    entries: [{ id: 'sample-entry', category: 'equipment', position: 0, name: { en: 'Sample', 'zh-Hant': '範例' }, facts: [], traits: [], sources: [], links: [] }],
  };
  const violations = validateCatalogProjection(rawRows, catalog);
  const missingFact = violations.find(({ rule }) => rule === 'catalog.child_projection' && rule);
  assert.equal(missingFact.table, 'facts');
  assert.deepEqual(missingFact.rowKey, { id: 42 });
  assert.equal(missingFact.entryId, 'sample-entry');
  assert.equal(missingFact.fieldPath, 'facts[id=42]');
});

test('catalog 物件層的 relation 與翻譯違規使用真實主鍵', () => {
  const catalog = {
    categories: [], iconAssets: [], iconRecipes: [],
    entries: [{
      id: 'source-entry', category: 'equipment', position: 0, name: { en: 'Source', 'zh-Hant': '來源' },
      facts: [], traits: [], sources: [],
      links: [{ id: 'missing-target', linkId: 17, kind: 'invalid-kind', direction: 'forward', position: 0,
        label: { en: '', 'zh-Hant': '錯誤' } }],
    }],
  };
  const violations = collectCatalogViolations(catalog, new Set(), {
    relationIdByLinkId: new Map([[17, 901]]),
  });
  assert.ok(violations.some(({ rule, table, rowKey }) => rule === 'link.kind'
    && table === 'entry_relations' && rowKey.id === 901));
  assert.ok(violations.some(({ rule, table, rowKey }) => rule === 'link.label.translation'
    && table === 'relation_type_translations' && rowKey.relation_kind === 'invalid-kind'
    && rowKey.direction === 'forward' && rowKey.language === 'en'));
});

test('缺少 fact 或 trait 翻譯時保留父條目雙語名稱及分類', async () => {
  const { directory, databasePath } = await copyCatalog();
  try {
    const database = new DatabaseSync(databasePath);
    const targets = [];
    try {
      for (const [table, parentTable, key] of [
        ['fact_translations', 'facts', 'fact_id'],
        ['trait_translations', 'traits', 'trait_id'],
      ]) {
        const row = database.prepare(`SELECT p.id AS child_id, e.id AS entry_id, e.category_id,
          en.name AS en, zh.name AS zh
          FROM ${parentTable} p JOIN entries e ON e.id = p.entry_id
          JOIN entry_translations en ON en.entry_id = e.id AND en.language = 'en'
          JOIN entry_translations zh ON zh.entry_id = e.id AND zh.language = 'zh-Hant'
          JOIN ${table} t ON t.${key} = p.id AND t.language = 'en'
          ORDER BY p.id LIMIT 1`).get();
        assert.ok(row);
        database.prepare(`DELETE FROM ${table} WHERE ${key} = ? AND language = 'en'`).run(row.child_id);
        targets.push({ table, key, row });
      }
    } finally {
      database.close();
    }
    const report = await auditCatalog({ databasePath });
    assert.equal(report.summary.coverageComplete, true);
    for (const { table, key, row } of targets) {
      const violation = report.violations.find((item) => item.rule === 'translation.required'
        && item.table === table && item.rowKey[key] === row.child_id && item.rowKey.language === 'en');
      assert.ok(violation);
      assert.equal(violation.entryId, row.entry_id);
      assert.deepEqual(violation.entryName, { 'zh-Hant': row.zh, en: row.en });
      assert.equal(violation.category, row.category_id);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('完整條目 position 必須存在、為非負整數且與原始列一致', async () => {
  const report = await auditCatalog();
  assert.equal(report.summary.coverageComplete, true);
  assert.equal(report.summary.needsReview, 0);
  const database = new DatabaseSync(fileURLToPath(sourceDatabase), { readOnly: true });
  let rows;
  try {
    rows = database.prepare('SELECT id, category_id, position FROM entries').all();
  } finally {
    database.close();
  }
  const expected = new Map(rows.map(({ id, position }) => [id, position]));
  assert.equal(report.catalog.entries.length, expected.size);
  for (const entry of report.catalog.entries) {
    assert.ok(Number.isSafeInteger(entry.position) && entry.position >= 0);
    assert.equal(entry.position, expected.get(entry.id));
    assert.equal(JSON.parse(JSON.stringify(entry)).position, expected.get(entry.id));
  }

  const rawRows = { entries: [{ id: 'sample-entry', category_id: 'equipment', position: 3 }] };
  const entry = { id: 'sample-entry', category: 'equipment', position: 3, facts: [], traits: [], sources: [], links: [] };
  const projection = (value) => validateCatalogProjection(rawRows, { entries: [value] });
  assert.deepEqual(projection(entry), []);
  const { position: omitted, ...missing } = entry;
  for (const invalid of [missing, ...['3', null, -1, 1.5, 4].map((position) => ({ ...entry, position }))]) {
    assert.ok(projection(invalid).some(({ rule, rowKey, fieldPath }) => rule === 'catalog.entry_position'
      && rowKey.id === entry.id && fieldPath === 'position'));
    if (invalid.position !== 4) {
      assert.ok(collectCatalogViolations({ entries: [invalid], categories: [], iconAssets: [], iconRecipes: [] }, new Set())
        .some(({ rule, rowKey }) => rule === 'entry.position' && rowKey.id === entry.id));
    }
  }
});

test('遇到未登錄的新資料表時標示盤點不完整', async () => {
  const { directory, databasePath } = await copyCatalog();
  try {
    const database = new DatabaseSync(databasePath);
    database.exec('CREATE TABLE extension_rows (id TEXT PRIMARY KEY)');
    database.exec('ALTER TABLE entries ADD COLUMN extension TEXT');
    database.close();

    const result = spawnSync(process.execPath, [auditScript, '--database', databasePath, '--format=jsonl'], {
      encoding: 'utf8',
    });
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 2, result.stderr);

    const records = result.stdout.trim().split(/\r?\n/).map((line) => JSON.parse(line));
    const summary = records.at(-1);
    assert.equal(summary.tablesDiscovered, 19);
    assert.equal(summary.coverageComplete, false);
    assert.ok(records.some(({ kind, rule, table }) => kind === 'blocked' && rule === 'schema.table.unmapped' && table === 'extension_rows'));
    assert.ok(records.some(({ kind, rule, table }) => kind === 'blocked' && rule === 'schema.columns.unmapped' && table === 'entries'));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});


test('coverage slots reject missing, duplicate, unexpected and wrong applicability even at equal counts', async () => {
  const { compareCoverageSlots } = await import('../tools/audit-catalog.mjs');
  const a = { slot: JSON.stringify(['facts', { id: 1 }, 'id']), applicable: true };
  const b = { slot: JSON.stringify(['facts', { id: 2 }, 'id']), applicable: false };
  const c = { slot: JSON.stringify(['facts', { id: 3 }, 'id']), applicable: true };
  const expected = [a, b];
  assert.equal(compareCoverageSlots(expected, [b, a]).complete, true);
  for (const [actual, field] of [
    [[a], 'missing'],
    [[a, b, a], 'duplicates'],
    [[a, b, c], 'unexpected'],
    [[a, c], 'missing'],
    [[a, a], 'duplicates'],
    [[{ ...a, applicable: false }, { ...b, applicable: true }], 'wrongApplicability'],
  ]) {
    const result = compareCoverageSlots(expected, actual);
    assert.equal(result.complete, false, field);
    assert.ok(result[field].length > 0, field);
  }
  assert.equal(compareCoverageSlots([a, a], [a]).complete, false);
});

test('deep projection comparison ignores object key order but preserves nested values and array order', async () => {
  const { contentDifferences, serializationDifferences } = await import('../tools/catalog-projection.mjs');
  const expected = { facts: [{ id: 1, value: { en: 'Original', 'zh-Hant': '原文' } }, { id: 2 }] };
  const reordered = { facts: [{ value: { 'zh-Hant': '原文', en: 'Original' }, id: 1 }, { id: 2 }] };
  assert.deepEqual(contentDifferences(expected, reordered), []);
  const changed = structuredClone(reordered);
  changed.facts[0].value.en = 'Different';
  assert.deepEqual(contentDifferences(expected, changed), ['facts[0].value.en']);
  delete changed.facts[0].value.en;
  assert.deepEqual(contentDifferences(expected, changed), ['facts[0].value.en']);
  assert.ok(contentDifferences(expected, { facts: [...expected.facts].reverse() }).length);
  assert.deepEqual(serializationDifferences(expected), []);
  assert.deepEqual(serializationDifferences({ value: undefined }), ['value']);
  assert.deepEqual(serializationDifferences({ value: NaN }), ['value']);
  assert.deepEqual(serializationDifferences({ value: -0 }), ['value']);
});

test('HTTPS and Wiki file title validators reject nonempty malformed strings', async () => {
  const { validHttpsUrl, validWikiFileTitle } = await import('../tools/catalog-validation.mjs');
  assert.equal(validHttpsUrl('https://minecraft.wiki/w/Dungeons%3ASword?oldid=123'), true);
  for (const url of ['http://minecraft.wiki/w/Sword', 'https:///minecraft.wiki', 'https://user:pass@minecraft.wiki/', 'https://minecraft.wiki/a b', 'https://minecraft.wiki/%ZZ', 'https://minecraft.wiki\\foo', 'https://[invalid]/']) {
    assert.equal(validHttpsUrl(url), false, url);
  }
  assert.equal(validWikiFileTitle('File:Sword.png'), true);
  for (const title of ['Sword.png', 'File: Sword.png', 'File:Sword.png ', 'File:\nSword.png']) {
    assert.equal(validWikiFileTitle(title), false, title);
  }
});

test('serialization rejects nonfinite and unsupported nested values rather than silently normalizing them', async () => {
  const { serializationDifferences } = await import('../tools/catalog-projection.mjs');
  assert.deepEqual(serializationDifferences({ nested: [Infinity] }), ['nested[0]']);
  assert.deepEqual(serializationDifferences({ nested: { value: Symbol('value') } }), ['nested.value']);
  assert.ok(serializationDifferences({ nested: 1n }).length);
  assert.deepEqual(serializationDifferences({ nested: [null, false, 1, 'value'] }), []);
});

test('CLI entry returns 2 and emits the incomplete coverage report even with zero violations', async (t) => {
  const { runAuditCli, compareCoverageSlots } = await import('../tools/audit-catalog.mjs');
  const slot = { slot: 'facts:1:id', applicable: true };
  const coverage = compareCoverageSlots([slot], []);
  assert.equal(coverage.complete, false);
  const blocked = [{ kind: 'blocked', table: 'facts', rule: 'coverage.rule.fact.semantic_key', missing: coverage.missing }];
  const summary = { kind: 'summary', coverageComplete: coverage.complete, blockedChecks: blocked.length, totalViolations: 0 };
  const output = t.mock.method(console, 'log', () => {});
  const status = await runAuditCli(['--format=jsonl'], { audit: async () => ({ violations: [], needsReview: [], blocked, summary }) });
  assert.equal(status, 2);
  assert.deepEqual(output.mock.calls.map(call => JSON.parse(call.arguments[0])), [...blocked, summary]);
});


test('audit and build validation reject legal nonempty values that violate category and icon contracts', async () => {
  const { directory, databasePath } = await copyCatalog();
  try {
    const database = new DatabaseSync(databasePath);
    try {
      const group = database.prepare("UPDATE categories SET group_key = 'equipment' WHERE id = 'consumables' AND group_key IS NULL").run();
      const icon = database.prepare("UPDATE entries SET icon = 'sharpness' WHERE id = 'sword' AND icon <> 'sharpness'").run();
      const placeholder = database.prepare("UPDATE icon_assets SET wiki_file_title = 'File:Sword.png' WHERE id = 'wiki-placeholder' AND wiki_file_title <> 'File:Sword.png'").run();
      assert.equal(group.changes, 1);
      assert.equal(icon.changes, 1);
      assert.equal(placeholder.changes, 1);
      assert.equal(database.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.deepEqual(database.prepare('PRAGMA foreign_key_check').all(), []);
    } finally {
      database.close();
    }
    const before = await sha256(databasePath);
    const report = await auditCatalog({ databasePath });
    assert.equal(await sha256(databasePath), before);
    assert.equal(report.summary.coverageComplete, true);
    for (const [table, rule, id, field] of [
      ['categories', 'category.group_membership', 'consumables', 'group_key'],
      ['entries', 'entry.icon.kind', 'sword', 'icon'],
      ['icon_assets', 'icon.placeholder', 'wiki-placeholder', 'wiki_file_title'],
    ]) {
      assert.ok(report.violations.some(v => v.table === table && v.rule === rule
        && v.rowKey?.id === id && v.fieldPath === field), rule);
      const coverage = report.ruleCoverage.find(item => item.table === table && item.rule === rule);
      assert.ok(coverage?.rowCoverageComplete, rule);
      assert.equal(coverage.checkedUnique, coverage.expected, rule);
      assert.ok(coverage.violations > 0, rule);
    }
    const { readdir } = await import('node:fs/promises');
    const assets = new Set(await readdir(new URL('../assets/', import.meta.url)));
    const buildViolations = collectCatalogViolations(report.catalog, assets);
    for (const rule of ['category.group_membership', 'entry.icon.kind', 'icon.placeholder']) {
      assert.ok(buildViolations.some(v => v.rule === rule), rule);
    }
    const result = spawnSync(process.execPath, [auditScript, '--database', databasePath, '--format=jsonl'], { encoding: 'utf8' });
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(await sha256(databasePath), before);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('category and icon format predicates preserve valid registered roles and placeholder reuse', async () => {
  const { validCategoryGroup, validEntryIconKind, validPlaceholderIcon } = await import('../tools/catalog-validation.mjs');
  for (const id of ['equipment', 'ranged', 'armor', 'artifacts']) {
    assert.equal(validCategoryGroup(id, 'equipment'), true, id);
    assert.equal(validCategoryGroup(id, null), false, id);
  }
  for (const id of ['consumables', 'other-items', 'enchantments']) {
    assert.equal(validCategoryGroup(id, null), true, id);
    assert.equal(validCategoryGroup(id, undefined), true, id);
    assert.equal(validCategoryGroup(id, 'equipment'), false, id);
  }
  for (const [category, kind] of [
    ['equipment', 'equipment'], ['ranged', 'equipment'], ['armor', 'equipment'],
    ['artifacts', 'artifact'], ['enchantments', 'enchantment'],
    ['consumables', 'consumable'], ['other-items', 'consumable'],
  ]) {
    assert.equal(validEntryIconKind(category, kind), true, category);
    assert.equal(validEntryIconKind(category, 'placeholder'), true, category);
    assert.equal(validEntryIconKind(category, 'built-in-property'), false, category);
  }
  const title = 'File:DungeonsMiscellaneousSprite ?.png';
  assert.equal(validPlaceholderIcon('wiki-placeholder', 'placeholder', 'wiki', title), true);
  assert.equal(validPlaceholderIcon('wiki-placeholder', 'equipment', 'wiki', title), false);
  assert.equal(validPlaceholderIcon('wiki-placeholder', 'placeholder', 'game', title), false);
  assert.equal(validPlaceholderIcon('other-placeholder', 'placeholder', 'wiki', title), false);
  assert.equal(validPlaceholderIcon('sword', 'equipment', 'wiki', 'File:Sword.png'), true);
});


test('fixed trait icon kind rejects every affected reference despite valid SQLite constraints', async () => {
  const { directory, databasePath } = await copyCatalog();
  try {
    const database = new DatabaseSync(databasePath);
    let affected, traitCount;
    try {
      const asset = database.prepare(`SELECT a.id FROM icon_assets a
        JOIN traits t ON t.icon = a.id
        WHERE a.kind = 'built-in-property'
        AND NOT EXISTS (SELECT 1 FROM entries e WHERE e.icon = a.id)
        AND NOT EXISTS (SELECT 1 FROM categories c WHERE c.icon = a.id)
        GROUP BY a.id ORDER BY COUNT(*) DESC, a.id LIMIT 1`).get();
      assert.ok(asset, 'fixture must have a registered fixed trait icon');
      affected = database.prepare('SELECT id, entry_id FROM traits WHERE icon = ? ORDER BY id').all(asset.id);
      traitCount = database.prepare('SELECT COUNT(*) AS count FROM traits').get().count;
      assert.ok(affected.length > 0);
      assert.equal(database.prepare("UPDATE icon_assets SET kind = 'equipment' WHERE id = ?").run(asset.id).changes, 1);
      assert.equal(database.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.deepEqual(database.prepare('PRAGMA foreign_key_check').all(), []);
    } finally {
      database.close();
    }
    const before = await sha256(databasePath);
    const report = await auditCatalog({ databasePath });
    assert.equal(report.summary.coverageComplete, true);
    assert.equal(report.summary.ruleCoverageComplete, true);
    assert.equal(report.summary.blockedChecks, 0);
    const rawViolations = report.violations.filter(v => v.rule === 'trait.icon.kind'
      && v.table === 'traits' && v.fieldPath === 'icon');
    const identities = rows => rows.map(v => [v.rowKey.id, v.entryId]).sort((a, b) => a[0] - b[0]);
    const expected = affected.map(row => [row.id, row.entry_id]);
    assert.deepEqual(identities(rawViolations), expected);
    const coverage = report.ruleCoverage.find(v => v.table === 'traits' && v.rule === 'trait.icon.kind');
    assert.ok(coverage?.rowCoverageComplete);
    assert.equal(coverage.expected, traitCount);
    assert.equal(coverage.checkedUnique, traitCount);
    assert.equal(coverage.checked, traitCount);
    assert.equal(coverage.notApplicable, 0);
    assert.equal(coverage.blocked, 0);
    assert.equal(coverage.violations, affected.length);
    const { readdir } = await import('node:fs/promises');
    const { writeCatalogArtifacts, loadCatalog } = await import('../tools/catalog.mjs');
    const assets = new Set(await readdir(new URL('../assets/', import.meta.url)));
    const catalog = loadCatalog(databasePath);
    const buildViolations = collectCatalogViolations(catalog, assets).filter(v => v.rule === 'trait.icon.kind');
    assert.deepEqual(identities(buildViolations), expected);
    const output = join(directory, 'output');
    await assert.rejects(writeCatalogArtifacts(output, { catalog }), /固定特性圖標種類必須為 built-in-property/);
    const result = spawnSync(process.execPath, [auditScript, '--database', databasePath, '--format=jsonl'], { encoding: 'utf8' });
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(await sha256(databasePath), before);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('fixed trait icon kind accepts only built-in-property', async () => {
  const { validTraitIconKind } = await import('../tools/catalog-validation.mjs');
  assert.equal(validTraitIconKind('built-in-property'), true);
  for (const kind of ['equipment', 'artifact', 'consumable', 'enchantment', 'placeholder', 'other', '', null, undefined, 1]) {
    assert.equal(validTraitIconKind(kind), false, String(kind));
  }
});
