import { readdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pinnedEnchantmentDescription, validEnchantmentDescriptionSource } from './enchantment-description-format.mjs';
import { validIconFile } from '../src/icon-assets.mjs';
import { validHttpsUrl, validWikiFileTitle, validCategoryGroup, validEntryIconKind, validPlaceholderIcon, validTraitIconKind, validCatalogText, validEnchantmentDescriptionFormat, validFactLabelFormat } from './catalog-validation.mjs';
import { expectedCatalogProjection, contentDifferences, serializationDifferences } from './catalog-projection.mjs';
import { collectCatalogViolations, readCatalogFromDatabase, deriveCatalogPresentation } from './catalog.mjs';

const defaultDatabasePath = fileURLToPath(new URL('../content/catalog.sqlite', import.meta.url));
const defaultAssetsPath = fileURLToPath(new URL('../assets/', import.meta.url));

// Column affinity and nullability are part of the supported schema contract.
const tableSpecs = {
  categories: { id: 'TEXT', icon: 'TEXT', group_key: 'TEXT?', position: 'INTEGER' },
  category_translations: { category_id: 'TEXT', language: 'TEXT', label: 'TEXT' },
  entries: { id: 'TEXT', category_id: 'TEXT', icon: 'TEXT', tone: 'TEXT', implemented: 'INTEGER', seasonal: 'INTEGER', description_status: 'TEXT', position: 'INTEGER' },
  entry_translations: { entry_id: 'TEXT', language: 'TEXT', name: 'TEXT', badge: 'TEXT', description: 'TEXT' },
  facts: { id: 'INTEGER', entry_id: 'TEXT', semantic_key: 'TEXT', claim_origin: 'TEXT', wiki_status: 'TEXT', position: 'INTEGER' },
  fact_translations: { fact_id: 'INTEGER', language: 'TEXT', label: 'TEXT', value: 'TEXT' },
  traits: { id: 'INTEGER', entry_id: 'TEXT', icon: 'TEXT', position: 'INTEGER' },
  trait_translations: { trait_id: 'INTEGER', language: 'TEXT', label: 'TEXT' },
  entry_sources: { id: 'INTEGER', entry_id: 'TEXT', label: 'TEXT', url: 'TEXT', position: 'INTEGER' },
  fact_evidence: { fact_id: 'INTEGER', source_id: 'INTEGER', relation: 'TEXT' },
  relation_kinds: { id: 'TEXT' },
  enchantment_effect_profiles: { entry_id: 'TEXT', player_availability: 'TEXT', mob_availability: 'TEXT', effect_relation: 'TEXT', player_fact_id: 'INTEGER?', mob_fact_id: 'INTEGER?' },
  entry_relations: { id: 'INTEGER', relation_kind: 'TEXT', source_entry_id: 'TEXT', target_entry_id: 'TEXT' },
  entry_links: { id: 'INTEGER', relation_id: 'INTEGER', direction: 'TEXT', position: 'INTEGER' },
  relation_type_translations: { relation_kind: 'TEXT', direction: 'TEXT', language: 'TEXT', label: 'TEXT' },
  entry_built_in_enchantments: { link_id: 'INTEGER', property_icon: 'TEXT', tier: 'INTEGER?', property_trait_id: 'INTEGER' },
  icon_assets: { id: 'TEXT', file: 'TEXT', kind: 'TEXT', source_page: 'TEXT?', wiki_file_title: 'TEXT?', provenance: 'TEXT' },
  icon_recipes: { id: 'TEXT', base_role: 'TEXT', overlay_role: 'TEXT', overlay_percent: 'INTEGER', frame_style: 'TEXT' },
};

const rowKeyColumns = {
  categories: ['id'], category_translations: ['category_id', 'language'], entries: ['id'],
  entry_translations: ['entry_id', 'language'], facts: ['id'], fact_translations: ['fact_id', 'language'],
  traits: ['id'], trait_translations: ['trait_id', 'language'], entry_sources: ['id'],
  fact_evidence: ['fact_id', 'source_id', 'relation'], relation_kinds: ['id'],
  enchantment_effect_profiles: ['entry_id'], entry_relations: ['id'], entry_links: ['id'],
  relation_type_translations: ['relation_kind', 'direction', 'language'],
  entry_built_in_enchantments: ['link_id'], icon_assets: ['id'], icon_recipes: ['id'],
};

const domainRulesByTable = {
  categories: ['category.id', 'category.group', 'category.group_membership', 'category.icon', 'position.nonnegative', 'position.contiguous', 'translation.required'],
  category_translations: ['translation.language', 'translation.text'],
  entries: ['entry.id', 'entry.category', 'entry.icon', 'entry.icon.kind', 'entry.tone', 'entry.implemented', 'entry.seasonal', 'entry.description_status', 'position.nonnegative', 'position.contiguous', 'entry.sources.required', 'entry.profile.required', 'translation.required'],
  entry_translations: ['translation.language', 'translation.text', 'enchantment.description.format', 'enchantment.description.source'],
  facts: ['fact.semantic_key', 'fact.claim_origin', 'fact.wiki_status', 'position.nonnegative', 'position.contiguous', 'translation.required', 'fact.source.supports'],
  fact_translations: ['translation.language', 'translation.text', 'fact.label.format'],
  traits: ['trait.icon', 'trait.icon.kind', 'position.nonnegative', 'position.contiguous', 'translation.required'],
  trait_translations: ['translation.language', 'translation.text'],
  entry_sources: ['source.label', 'source.https', 'position.nonnegative', 'position.contiguous'],
  fact_evidence: ['fact.evidence.relation', 'fact.evidence.owner'],
  relation_kinds: ['relation.kind', 'relation.translation.required'],
  enchantment_effect_profiles: ['profile.availability', 'profile.effect_relation', 'profile.fact_reference', 'profile.same_requires_both', 'profile.category'],
  entry_relations: ['relation.kind', 'relation.endpoints', 'relation.links.required', 'built_in.metadata.required'],
  entry_links: ['link.direction', 'link.category', 'position.nonnegative', 'position.contiguous'],
  relation_type_translations: ['translation.language', 'translation.direction', 'translation.text'],
  entry_built_in_enchantments: ['built_in.property_icon', 'built_in.tier', 'link.built_in_enchantment.trait_owner', 'built_in.trait_icon', 'built_in.link_direction'],
  icon_assets: ['icon.id', 'icon.kind', 'icon.placeholder', 'icon.provenance', 'icon.file.png', 'icon.file.exists', 'icon.wiki.source', 'icon.wiki.file_title'],
  icon_recipes: ['icon_recipe.id', 'icon_recipe.base_role', 'icon_recipe.overlay_role', 'icon_recipe.overlay_percent', 'icon_recipe.frame_style', 'icon_recipe.default'],
};

const idPattern = /^[a-z][a-z0-9-]*$/;
const semanticKeyPattern = /^[a-z][a-z0-9_]*$/;
const supportedIcons = new Set(['enchantment', 'equipment', 'artifact', 'consumable', 'built-in-property', 'placeholder', 'other']);
const supportedTones = new Set(['steel', 'gold', 'violet']);
const supportedRelationKinds = new Set(['base_variant', 'weapon_enchantment']);
const supportedGearCategories = new Set(['equipment', 'ranged', 'armor']);
const languages = ['zh-Hant', 'en'];

const ruleCoverageKey = (table, rule) => `${table}\u0000${rule}`;

export function ruleCoverageComplete(required, observed) {
  const observedByKey = new Map(observed.map((stats) => [ruleCoverageKey(stats.table, stats.rule), stats]));
  const requiredKeys = new Set(required.map(({ table, rule }) => ruleCoverageKey(table, rule)));
  if (requiredKeys.size !== required.length || observedByKey.size !== observed.length || requiredKeys.size !== observedByKey.size) return false;
  return required.every(({ table, rule, expected }) => {
    const stats = observedByKey.get(ruleCoverageKey(table, rule));
    return Boolean(stats && stats.expected === expected && stats.checked + stats.notApplicable === expected && stats.blocked === 0);
  }) && observed.every((stats) => stats.checked + stats.notApplicable === stats.expected && stats.blocked === 0);
}

// Each check has a stable row/column identity, independent of execution order.
const coverageSlot = (table, key, column) => JSON.stringify(jsonSafe([table, key, column]));
export function compareCoverageSlots(expected, actual) {
  const wanted = new Map(expected.map(({ slot, applicable }) => [slot, applicable]));
  const seen = new Map();
  const duplicates = [], unexpected = [], wrongApplicability = [];
  for (const { slot, applicable } of actual) {
    if (seen.has(slot)) duplicates.push(slot);
    seen.set(slot, applicable);
    if (!wanted.has(slot)) unexpected.push(slot);
    else if (wanted.get(slot) !== applicable) wrongApplicability.push(slot);
  }
  const missing = [...wanted.keys()].filter(slot => !seen.has(slot));
  const complete = wanted.size === expected.length && !duplicates.length && !unexpected.length && !missing.length && !wrongApplicability.length;
  return { complete, applicable: expected.filter(x => x.applicable).length,
    checkedUnique: [...seen.values()].filter(Boolean).length, duplicates, unexpected, missing, wrongApplicability };
}

function expectedSlots(table, rule, rawRows) {
  const rows = rawRows[table];
  const slot = (targetTable, key, column, applicable = true) => ({ slot: coverageSlot(targetTable, key, column), applicable });
  const columns = {
    'profile.availability': ['player_availability', 'mob_availability'],
    'profile.fact_reference': ['player_fact_id', 'mob_fact_id'],
    'translation.text': table === 'entry_translations' ? ['name','badge','description']
      : table === 'fact_translations' ? ['label','value'] : ['label'],
  };
  if (rule === 'column.type' || rule === 'column.required') {
    return rows.flatMap(row => Object.keys(tableSpecs[table]).map(column => slot(table, rowKeyFor(table,row), column)));
  }
  if (rule === 'icon_recipe.default') return [slot(table, { id: 'built_in_enchantment' }, 'id')];
  if (rule === 'translation.required') {
    const child = {categories:'category',entries:'entry',facts:'fact',traits:'trait'}[table];
    return rows.flatMap(row => languages.map(language => slot(child + '_translations',
      { [child + '_id']: row.id, language }, 'translations.' + language)));
  }
  if (rule === 'relation.translation.required') return rows.flatMap(row => ['forward','reverse'].flatMap(direction =>
    languages.map(language => slot('relation_type_translations', {relation_kind:row.id,direction,language}, 'label'))));
  if (rule === 'relation.links.required') return rows.flatMap(row => ['forward','reverse'].map(direction =>
    slot('entry_links', {relation_id:row.id,direction}, 'links.' + direction)));
  if (rule === 'built_in.metadata.required') return rows.flatMap(row => ['forward','reverse'].map(direction => {
    const link = rawRows.entry_links.find(l => l.relation_id === row.id && l.direction === direction);
    return slot('entry_built_in_enchantments', {relation_id:row.id,direction}, 'builtInEnchantment', Boolean(link));
  }));
  if (rule === 'entry.sources.required' || rule === 'entry.profile.required') return rows.map(row =>
    slot(rule === 'entry.sources.required' ? 'entry_sources' : 'enchantment_effect_profiles',
      {entry_id:row.id}, rule === 'entry.sources.required' ? 'sources' : 'enchantmentEffectProfile'));
  const fields = {
    'category.id':'id','category.group':'group_key','category.group_membership':'group_key','category.icon':'icon',
    'entry.id':'id','entry.category':'category_id','entry.icon':'icon','entry.icon.kind':'icon','entry.tone':'tone',
    'entry.implemented':'implemented','entry.seasonal':'seasonal','entry.description_status':'description_status',
    'position.nonnegative':'position','position.contiguous':'position','translation.language':'language',
    'enchantment.description.format':'description','enchantment.description.source':'description','fact.label.format':'label',
    'translation.direction':'direction','fact.source.supports':'id','fact.semantic_key':'semantic_key',
    'fact.claim_origin':'claim_origin','fact.wiki_status':'wiki_status','trait.icon':'icon','trait.icon.kind':'icon',
    'source.label':'label','source.https':'url','fact.evidence.relation':'relation','fact.evidence.owner':'source_id',
    'relation.kind':table === 'relation_kinds' ? 'id' : 'relation_kind','relation.endpoints':'target_entry_id',
    'link.direction':'direction','link.category':'relation_id','profile.effect_relation':'effect_relation',
    'profile.same_requires_both':'effect_relation','profile.category':'entry_id',
    'built_in.property_icon':'property_icon','built_in.tier':'tier','link.built_in_enchantment.trait_owner':'property_trait_id',
    'built_in.trait_icon':'property_trait_id','built_in.link_direction':'link_id','icon.id':'id','icon.kind':'kind',
    'icon.provenance':'provenance','icon.placeholder':'wiki_file_title','icon.file.png':'file','icon.file.exists':'file','icon.wiki.source':'source_page',
    'icon.wiki.file_title':'wiki_file_title','icon_recipe.id':'id','icon_recipe.base_role':'base_role',
    'icon_recipe.overlay_role':'overlay_role','icon_recipe.overlay_percent':'overlay_percent','icon_recipe.frame_style':'frame_style',
  };
  const targetFields = columns[rule] ?? [fields[rule]];
  if (targetFields.some(field => !field)) throw new Error('未登錄規則覆蓋欄位：' + table + '/' + rule);
  return rows.flatMap(row => targetFields.map(column => slot(table,rowKeyFor(table,row),column,
    ['enchantment.description.format', 'enchantment.description.source'].includes(rule) ? rawRows.entries.some(e => e.id === row.entry_id && e.category_id === 'enchantments')
      : rule === 'fact.source.supports' ? row.claim_origin === 'source'
      : rule === 'profile.same_requires_both' ? row.effect_relation === 'same'
      : rule === 'icon.wiki.source' ? row.provenance === 'wiki' || row.source_page !== null
      : rule === 'icon.wiki.file_title' ? row.provenance === 'wiki' || row.wiki_file_title !== null : true)));
}

function makeRecord(kind, details = {}) {
  return {
    kind,
    entryId: details.entryId ?? null,
    entryName: details.entryName ?? null,
    category: details.category ?? null,
    table: details.table ?? null,
    rowKey: jsonSafe(details.rowKey ?? null),
    fieldPath: details.fieldPath ?? null,
    rule: details.rule,
    reason: details.reason,
    ...(details.affectedEntryCount === undefined ? {} : { affectedEntryCount: details.affectedEntryCount }),
  };
}

function jsonSafe(value) {
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return value.map(jsonSafe);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, jsonSafe(item)]));
  return value;
}

function rowKeyFor(table, row) {
  const columns = rowKeyColumns[table];
  if (!columns || !row) return row?.__audit_rowid__ === undefined ? null : { rowid: row.__audit_rowid__ };
  return Object.fromEntries(columns.map((column) => [column, row[column] ?? null]));
}

function quoteIdentifier(value) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

function sqliteAffinity(type) {
  const upper = String(type).toUpperCase();
  if (upper.includes('INT')) return 'INTEGER';
  if (upper.includes('CHAR') || upper.includes('CLOB') || upper.includes('TEXT')) return 'TEXT';
  if (upper.includes('BLOB') || !upper.trim()) return 'BLOB';
  if (upper.includes('REAL') || upper.includes('FLOA') || upper.includes('DOUB')) return 'REAL';
  return 'NUMERIC';
}

function valueMatchesAffinity(value, affinity) {
  if (value === null) return true;
  if (affinity === 'TEXT') return typeof value === 'string';
  if (affinity === 'INTEGER') return typeof value === 'bigint' || (typeof value === 'number' && Number.isSafeInteger(value));
  if (affinity === 'REAL' || affinity === 'NUMERIC') return typeof value === 'number' || typeof value === 'bigint';
  if (affinity === 'BLOB') return Buffer.isBuffer(value);
  return false;
}

function summarizeReport(report) {
  const entryIds = new Set(report.violations.map(({ entryId }) => entryId).filter(Boolean));
  const tablesScanned = report.tableCoverage.filter(({ scanned }) => scanned).length;
  const rowsExpected = report.tableCoverage.reduce((sum, table) => sum + (table.expectedRows ?? 0), 0);
  const rowsRead = report.tableCoverage.reduce((sum, table) => sum + (table.rowsRead ?? 0), 0);
  const rowsValidated = report.tableCoverage.reduce((sum, table) => sum + (table.rowsValidated ?? 0), 0);
  const entriesExpected = report.tableCoverage.find(({ table }) => table === 'entries')?.expectedRows ?? 0;
  const entriesScanned = report.catalog?.entries.length ?? 0;
  const rulesBlocked = report.ruleCoverage.reduce((sum, rule) => sum + rule.blocked, 0);
  const blockedChecks = report.blocked.length;
  const coverageComplete = blockedChecks === 0
    && report.tablesDiscovered === Object.keys(tableSpecs).length
    && tablesScanned === Object.keys(tableSpecs).length
    && report.tableCoverage.every(({ columnsComplete, rowsRead: read, rowsValidated: validated, expectedRows, primaryKeysValidated, primaryKeysComplete }) =>
      columnsComplete && read === expectedRows && validated === expectedRows && primaryKeysComplete && primaryKeysValidated === expectedRows)
    && entriesScanned === entriesExpected
    && report.ruleCoverageComplete === true;

  return {
    kind: 'summary',
    tablesDiscovered: report.tablesDiscovered,
    tablesScanned,
    rowsExpected,
    rowsRead,
    rowsValidated,
    rowsScanned: rowsRead,
    entriesExpected,
    entriesScanned,
    entriesWithViolations: entryIds.size,
    totalViolations: report.violations.length,
    needsReview: report.needsReview.length,
    blockedChecks,
    rulesChecked: report.ruleCoverage.reduce((sum, rule) => sum + rule.checked, 0),
    rulesBlocked,
    ruleCoverageComplete: report.ruleCoverageComplete === true,
    coverageComplete,
    tableCoverage: report.tableCoverage,
    ruleCoverage: report.ruleCoverage,
  };
}

function addContext(row, table, indexes) {
  let entryId = null;
  if (table === 'entries') entryId = row.id;
  else if (table === 'entry_translations' || table === 'entry_sources' || table === 'enchantment_effect_profiles') entryId = row.entry_id;
  else if (table === 'facts') entryId = row.entry_id;
  else if (table === 'fact_translations' || table === 'fact_evidence') entryId = indexes.facts.get(row.fact_id)?.entry_id ?? null;
  else if (table === 'traits') entryId = row.entry_id;
  else if (table === 'trait_translations') entryId = indexes.traits.get(row.trait_id)?.entry_id ?? null;
  else if (table === 'entry_relations') entryId = row.source_entry_id;
  else if (table === 'entry_links') {
    const relation = indexes.relations.get(row.relation_id);
    if (relation) entryId = row.direction === 'forward' ? relation.source_entry_id : relation.target_entry_id;
  } else if (table === 'entry_built_in_enchantments') {
    const link = indexes.links.get(row.link_id);
    const relation = link && indexes.relations.get(link.relation_id);
    if (relation) entryId = relation.source_entry_id;
  }

  const entry = indexes.entries.get(entryId);
  return {
    entryId: entryId ?? null,
    entryName: indexes.names.get(entryId) ?? null,
    category: entry?.category_id ?? null,
  };
}

function validateRawRows(database, rawRows, report, assets) {
  const rules = new Map();
  const actualSlots = new Map();
  const recordCheck = (rule, table, row, column, valid, reason, extra = {}) => {
    const coverageTable = extra.coverageTable ?? table;
    const key = ruleCoverageKey(coverageTable, rule);
    const stats = rules.get(key) ?? { table: coverageTable, rule, expected: null, checked: 0, violations: 0, notApplicable: 0, blocked: 0 };
    rules.set(key, stats);
    const recorded = actualSlots.get(key) ?? [];
    recorded.push({ slot: coverageSlot(table, extra.coverageRowKey ?? extra.rowKey ?? (row ? rowKeyFor(table, row) : null), column), applicable: !extra.notApplicable });
    actualSlots.set(key, recorded);
    if (extra.notApplicable) {
      stats.notApplicable += 1;
      return;
    }
    stats.checked += 1;
    if (valid) return;
    stats.violations += 1;
    const context = extra.context ?? (row && table ? addContext(row, table, indexes) : {
      entryId: extra.entryId ?? null,
      entryName: extra.entryName ?? null,
      category: extra.category ?? null,
    });
    report.violations.push(makeRecord('violation', {
      ...context,
      table: table ?? null,
      rowKey: extra.rowKey ?? (row ? rowKeyFor(table, row) : null),
      fieldPath: column ?? null,
      rule,
      reason,
    }));
  };

  const indexes = buildIndexes(rawRows);

  for (const [table, rows] of Object.entries(rawRows)) {
    const declared = database.prepare(`PRAGMA table_info("${table}")`).all();
    const expected = tableSpecs[table];
    const columns = Object.keys(expected);
    const coverage = report.tableCoverage.find((item) => item.table === table);
    const keySet = new Set();
    for (const row of rows) {
      const rowKey = rowKeyFor(table, row);
      const keyString = JSON.stringify(jsonSafe(rowKey));
      keySet.add(keyString);
      let rowHadRule = false;
      for (const info of declared) {
        const value = row[info.name];
        const expectedType = expected[info.name]?.replace('?', '');
        const expectedNullable = expected[info.name]?.endsWith('?') ?? false;
        const typeValid = expectedType && sqliteAffinity(info.type) === expectedType && valueMatchesAffinity(value, expectedType);
        recordCheck('column.type', table, row, info.name, Boolean(typeValid), `欄位型別須為 ${expectedType ?? '已登錄型別'}。`);
        const required = !expectedNullable;
        const requiredValid = !required || value !== null;
        recordCheck('column.required', table, row, info.name, requiredValid, '必要欄位不可為 NULL。');
        rowHadRule = true;
      }
      if (rowHadRule) coverage.rowsValidated += 1;
    }
    coverage.primaryKeysValidated = keySet.size;
    if (keySet.size !== rows.length) coverage.primaryKeysComplete = false;
    const expectedColumnChecks = rows.length * columns.length;
    for (const rule of ['column.type', 'column.required']) {
      const stats = rules.get(ruleCoverageKey(table, rule)) ?? {
        table, rule, expected: null, checked: 0, violations: 0, notApplicable: 0, blocked: 0,
      };
      stats.expected = expectedColumnChecks;
      rules.set(ruleCoverageKey(table, rule), stats);
    }
  }

  const check = (rule, table, row, column, predicate, reason, extra = {}) =>
    recordCheck(rule, table, row, column, Boolean(predicate), reason, extra);
  const missing = (rule, table, rowKey, column, entryId, valid, reason, coverageTable = table, coverageRowKey = rowKey) => {
    const entry = entryId ? indexes.entries.get(entryId) : null;
    recordCheck(rule, table, null, column, valid, reason, {
      rowKey,
      coverageRowKey,
      entryId,
      entryName: entryId ? indexes.names.get(entryId) : null,
      category: entry?.category_id ?? null,
      coverageTable,
    });
  };
  const supportedRelation = (row) => {
    const relation = indexes.relations.get(row.relation_id);
    const source = relation && indexes.entries.get(relation.source_entry_id);
    const target = relation && indexes.entries.get(relation.target_entry_id);
    if (!source || !target) return false;
    return relation.relation_kind === 'base_variant'
      ? ['equipment', 'ranged', 'armor'].includes(source.category_id) && ['equipment', 'ranged', 'armor'].includes(target.category_id)
      : (supportedGearCategories.has(source.category_id) && target.category_id === 'enchantments')
        || (source.category_id === 'enchantments' && supportedGearCategories.has(target.category_id));
  };
  const relationEndpointsValid = (relation) => {
    const source = indexes.entries.get(relation.source_entry_id);
    const target = indexes.entries.get(relation.target_entry_id);
    if (!source || !target || relation.source_entry_id === relation.target_entry_id) return false;
    return relation.relation_kind === 'base_variant'
      ? supportedGearCategories.has(source.category_id) && supportedGearCategories.has(target.category_id)
      : relation.relation_kind === 'weapon_enchantment'
        && ((supportedGearCategories.has(source.category_id) && target.category_id === 'enchantments')
          || (source.category_id === 'enchantments' && supportedGearCategories.has(target.category_id)));
  };

  const positionColumns = [
    ['categories', rawRows.categories, (row) => 'all'],
    ['entries', rawRows.entries, (row) => 'all'],
    ['facts', rawRows.facts, (row) => row.entry_id],
    ['traits', rawRows.traits, (row) => row.entry_id],
    ['entry_sources', rawRows.entry_sources, (row) => row.entry_id],
    ['entry_links', rawRows.entry_links, (row) => {
      const relation = indexes.relations.get(row.relation_id);
      return relation ? (row.direction === 'forward' ? relation.source_entry_id : relation.target_entry_id) : `missing:${row.relation_id}`;
    }],
  ];
  for (const [table, rows] of positionColumns) for (const row of rows) {
    check('position.nonnegative', table, row, 'position', Number.isSafeInteger(row.position) && row.position >= 0, 'position 必須是從 0 起算的非負整數。');
  }
  for (const [table, rows, groupFor] of positionColumns) {
    const groups = new Map();
    for (const row of rows) {
      const group = groupFor(row);
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push(row);
    }
    for (const groupRows of groups.values()) {
      groupRows.sort((left, right) => Number(left.position) - Number(right.position));
      groupRows.forEach((row, expectedPosition) => check('position.contiguous', table, row, 'position',
        row.position === expectedPosition, `排序位置應為 ${expectedPosition}，實際為 ${String(row.position)}。`));
    }

  }

  for (const row of rawRows.categories) {
    check('category.id', 'categories', row, 'id', idPattern.test(row.id ?? '') && row.id !== 'all', '分類 ID 必須符合小寫連字號格式，且不可使用 all。');
    check('category.group', 'categories', row, 'group_key', row.group_key === null || row.group_key === 'equipment', 'group_key 只能是 equipment 或 NULL。');
    check('category.group_membership', 'categories', row, 'group_key', validCategoryGroup(row.id, row.group_key), '只有近戰、遠程、盔甲與神器納入全部裝備。');
    check('category.icon', 'categories', row, 'icon', indexes.icons.has(row.icon), '分類圖標必須指向已登錄素材。');
  }
  for (const row of rawRows.category_translations) {
    check('translation.language', 'category_translations', row, 'language', languages.includes(row.language), '翻譯語言必須是 zh-Hant 或 en。');
    check('translation.text', 'category_translations', row, 'label', validCatalogText(row.label), '翻譯文字不可空白。');
  }
  for (const row of rawRows.entries) {
    check('entry.id', 'entries', row, 'id', idPattern.test(row.id ?? '') && row.id !== 'all', '條目 ID 必須符合小寫連字號格式，且不可使用 all。');
    check('entry.category', 'entries', row, 'category_id', indexes.categories.has(row.category_id), '條目分類必須存在。');
    check('entry.icon', 'entries', row, 'icon', indexes.icons.has(row.icon), '條目圖標必須指向已登錄素材。');
    check('entry.icon.kind', 'entries', row, 'icon', validEntryIconKind(row.category_id, indexes.icons.get(row.icon)?.kind), '條目圖標種類必須符合分類，或使用已登錄 placeholder。');
    check('entry.tone', 'entries', row, 'tone', supportedTones.has(row.tone), 'tone 必須是 steel、gold 或 violet。');
    check('entry.implemented', 'entries', row, 'implemented', row.implemented === 0 || row.implemented === 1, 'implemented 必須是 SQLite 整數 0 或 1。');
    check('entry.seasonal', 'entries', row, 'seasonal', row.seasonal === 0 || row.seasonal === 1, 'seasonal 必須是 SQLite 整數 0 或 1。');
    check('entry.description_status', 'entries', row, 'description_status', ['source', 'placeholder', 'unknown'].includes(row.description_status), 'description_status 不在允許清單中。');
  }
  for (const fact of rawRows.facts) {
      const entryId = fact.entry_id;
      {
      if (fact.claim_origin === 'source') check('fact.source.supports', 'facts', fact, 'id', rawRows.fact_evidence.some((evidence) =>
        evidence.fact_id === fact.id && evidence.relation === 'supports'
        && indexes.sources.get(evidence.source_id)?.entry_id === entryId), 'source 主張至少需要一筆指向同條目來源的 supports 證據。');
      else recordCheck('fact.source.supports', 'facts', fact, 'id', true, '', { notApplicable: true });
    }
  }
  for (const row of rawRows.entry_translations) {
    check('translation.language', 'entry_translations', row, 'language', languages.includes(row.language), '翻譯語言必須是 zh-Hant 或 en。');
    for (const field of ['name', 'badge', 'description']) check('translation.text', 'entry_translations', row, field,
      validCatalogText(row[field]), `${field} 必須為非空單行文字。`);
    if (indexes.entries.get(row.entry_id)?.category_id === 'enchantments') {
      check('enchantment.description.format', 'entry_translations', row, 'description',
        validEnchantmentDescriptionFormat(row.language, row.description), '附魔說明須符合該語言的標點與數量格式。');
      check('enchantment.description.source', 'entry_translations', row, 'description',
        validEnchantmentDescriptionSource(row.entry_id, row.language, row.description), '附魔說明必須符合固定來源及已審定的格式修正。');
    } else for (const rule of ['enchantment.description.format', 'enchantment.description.source']) {
      recordCheck(rule, 'entry_translations', row, 'description', true, '', { notApplicable: true });
    }
  }
  for (const row of rawRows.facts) {
    check('fact.semantic_key', 'facts', row, 'semantic_key', semanticKeyPattern.test(row.semantic_key ?? ''), 'semantic_key 必須符合小寫 snake_case 格式。');
    check('fact.claim_origin', 'facts', row, 'claim_origin', ['source', 'inference', 'unknown'].includes(row.claim_origin), 'claim_origin 不在允許清單中。');
    check('fact.wiki_status', 'facts', row, 'wiki_status', ['unmarked', 'verify', 'unknown'].includes(row.wiki_status), 'wiki_status 不在允許清單中。');
  }
  for (const row of rawRows.fact_translations) {
    check('translation.language', 'fact_translations', row, 'language', languages.includes(row.language), '翻譯語言必須是 zh-Hant 或 en。');
    for (const field of ['label', 'value']) check('translation.text', 'fact_translations', row, field,
      validCatalogText(row[field]), `${field} 必須為非空單行文字。`);
    check('fact.label.format', 'fact_translations', row, 'label',
      validFactLabelFormat(indexes.facts.get(row.fact_id)?.semantic_key, row.language, row.label),
      '已定義的 semantic key 必須使用一致的雙語標籤。');
  }
  for (const row of rawRows.traits) {
    check('trait.icon', 'traits', row, 'icon', indexes.icons.has(row.icon), 'trait 圖標必須指向已登錄素材。');
    check('trait.icon.kind', 'traits', row, 'icon', validTraitIconKind(indexes.icons.get(row.icon)?.kind), '固定特性圖標種類必須為 built-in-property。');
  }
  for (const row of rawRows.trait_translations) {
    check('translation.language', 'trait_translations', row, 'language', languages.includes(row.language), '翻譯語言必須是 zh-Hant 或 en。');
    check('translation.text', 'trait_translations', row, 'label', validCatalogText(row.label), '翻譯文字不可空白。');
  }
  for (const row of rawRows.entry_sources) {
    check('source.label', 'entry_sources', row, 'label', validCatalogText(row.label), '來源標籤不可空白。');
    const secureUrl = validHttpsUrl(row.url);
    check('source.https', 'entry_sources', row, 'url', secureUrl, '來源 URL 必須是有效的 HTTPS URL。');
  }
  for (const row of rawRows.fact_evidence) {
    check('fact.evidence.relation', 'fact_evidence', row, 'relation', ['context', 'supports', 'conflicts'].includes(row.relation), '證據關係不在允許清單中。');
    const fact = indexes.facts.get(row.fact_id);
    const source = indexes.sources.get(row.source_id);
    check('fact.evidence.owner', 'fact_evidence', row, 'source_id', Boolean(fact && source && fact.entry_id === source.entry_id), 'fact evidence 必須連到同一條目的來源。');
  }
  for (const row of rawRows.relation_kinds) check('relation.kind', 'relation_kinds', row, 'id', supportedRelationKinds.has(row.id), 'relation kind 不在允許清單中。');
  for (const row of rawRows.entry_relations) {
    check('relation.kind', 'entry_relations', row, 'relation_kind', supportedRelationKinds.has(row.relation_kind), 'relation kind 不在允許清單中。');
    check('relation.endpoints', 'entry_relations', row, 'target_entry_id', relationEndpointsValid(row), '關聯端點與種類必須符合圖鑑契約。');
    const links = rawRows.entry_links.filter((link) => link.relation_id === row.id);
    for (const direction of ['forward', 'reverse']) missing('relation.links.required', 'entry_links', { relation_id: row.id, direction }, `links.${direction}`,
      row.source_entry_id, links.some((link) => link.direction === direction), `關聯 ${row.id} 必須有一筆 ${direction} 顯示資料。`, 'entry_relations');
  }
  for (const row of rawRows.entry_links) {
    check('link.direction', 'entry_links', row, 'direction', ['forward', 'reverse'].includes(row.direction), 'link direction 必須是 forward 或 reverse。');
    check('link.category', 'entry_links', row, 'relation_id', supportedRelation(row), 'link 對應關聯端點與種類不相容。');
  }
  for (const row of rawRows.relation_type_translations) {
    check('translation.language', 'relation_type_translations', row, 'language', languages.includes(row.language), '翻譯語言必須是 zh-Hant 或 en。');
    check('translation.direction', 'relation_type_translations', row, 'direction', ['forward', 'reverse'].includes(row.direction), '關聯方向必須是 forward 或 reverse。');
    check('translation.text', 'relation_type_translations', row, 'label', validCatalogText(row.label), '關聯標籤不可空白。');
  }
  for (const row of rawRows.enchantment_effect_profiles) {
    for (const field of ['player_availability', 'mob_availability']) check('profile.availability', 'enchantment_effect_profiles', row, field,
      ['available', 'unavailable', 'unknown'].includes(row[field]), `${field} 不在允許清單中。`);
    check('profile.effect_relation', 'enchantment_effect_profiles', row, 'effect_relation', ['same', 'different', 'unknown'].includes(row.effect_relation), 'effect_relation 不在允許清單中。');
    for (const [field, semanticKey] of [['player_fact_id', 'player_effect'], ['mob_fact_id', 'mob_effect']]) {
      const fact = row[field] === null ? null : indexes.facts.get(row[field]);
      const valid = row[field] === null || Boolean(fact && fact.entry_id === row.entry_id && fact.semantic_key === semanticKey);
      check('profile.fact_reference', 'enchantment_effect_profiles', row, field, valid, `${field} 必須指向同一附魔的 ${semanticKey} fact。`);
    }
    if (row.effect_relation === 'same') check('profile.same_requires_both', 'enchantment_effect_profiles', row, 'effect_relation',
      row.player_fact_id !== null && row.mob_fact_id !== null, 'same 效果關係必須同時指定兩側 fact。');
    else recordCheck('profile.same_requires_both', 'enchantment_effect_profiles', row, 'effect_relation', true, '', { notApplicable: true });
  }
  for (const row of rawRows.entry_built_in_enchantments) {
    check('built_in.property_icon', 'entry_built_in_enchantments', row, 'property_icon', ['regular-bullet', 'unique-bullet'].includes(row.property_icon), 'property_icon 不在允許清單中。');
    check('built_in.tier', 'entry_built_in_enchantments', row, 'tier', row.tier === null || (Number.isInteger(row.tier) && row.tier >= 1 && row.tier <= 3), 'tier 必須是 NULL 或 1 到 3 的整數。');
    const link = indexes.links.get(row.link_id);
    const relation = link && indexes.relations.get(link.relation_id);
    const trait = indexes.traits.get(row.property_trait_id);
    check('link.built_in_enchantment.trait_owner', 'entry_built_in_enchantments', row, 'property_trait_id', Boolean(relation && trait && trait.entry_id === relation.source_entry_id),
      `property_trait_id ${row.property_trait_id} 必須屬於來源武器 ${relation?.source_entry_id ?? 'unknown'}；實際 trait.entry_id 為 ${trait?.entry_id ?? 'missing'}。`);
    check('built_in.trait_icon', 'entry_built_in_enchantments', row, 'property_trait_id', Boolean(trait && trait.icon === row.property_icon), 'property trait 圖標必須與 property_icon 相符。');
    check('built_in.link_direction', 'entry_built_in_enchantments', row, 'link_id', Boolean(link && link.direction === 'forward'), '內建附魔中繼資料必須掛在 forward link。');
  }
  for (const row of rawRows.icon_assets) {
    check('icon.id', 'icon_assets', row, 'id', idPattern.test(row.id ?? '') && row.id !== 'all', '圖標 ID 必須符合小寫連字號格式。');
    check('icon.kind', 'icon_assets', row, 'kind', supportedIcons.has(row.kind), '圖標種類不在允許清單中。');
    check('icon.placeholder', 'icon_assets', row, 'wiki_file_title', validPlaceholderIcon(row.id, row.kind, row.provenance, row.wiki_file_title), 'placeholder 必須重用 Wiki 指定的未知物品圖標。');
    check('icon.provenance', 'icon_assets', row, 'provenance', ['wiki', 'game', 'unknown'].includes(row.provenance), '圖標來源性質不在允許清單中。');
    check('icon.file.png', 'icon_assets', row, 'file', validIconFile(row), `圖標檔名 ${String(row.file)} 必須安全且符合 PNG/WebP 用途規定。`);
    check('icon.file.exists', 'icon_assets', row, 'file', typeof row.file === 'string' && assets.has(row.file), `圖標素材 ${String(row.file)} 必須是 assets/ 中存在的一般檔案。`);
    if (row.provenance === 'wiki' || row.source_page !== null) {
      check('icon.wiki.source', 'icon_assets', row, 'source_page', validHttpsUrl(row.source_page), '來源頁面必須為有效 HTTPS URL。');
    } else recordCheck('icon.wiki.source', 'icon_assets', row, 'source_page', true, '', { notApplicable: true });
    if (row.provenance === 'wiki' || row.wiki_file_title !== null) {
      check('icon.wiki.file_title', 'icon_assets', row, 'wiki_file_title', validWikiFileTitle(row.wiki_file_title), '來源檔名必須為非空 File: 頁名。');
    } else recordCheck('icon.wiki.file_title', 'icon_assets', row, 'wiki_file_title', true, '', { notApplicable: true });
  }
  const recipeIds = new Set();
  for (const row of rawRows.icon_recipes) {
    check('icon_recipe.id', 'icon_recipes', row, 'id', ['built_in_enchantment', 'built_in_enchantment_unique'].includes(row.id) && !recipeIds.has(row.id), '配方 ID 必須唯一且在允許清單中。');
    recipeIds.add(row.id);
    check('icon_recipe.base_role', 'icon_recipes', row, 'base_role', row.base_role === 'property_icon', 'base_role 必須是 property_icon。');
    check('icon_recipe.overlay_role', 'icon_recipes', row, 'overlay_role', row.overlay_role === 'target_entry_icon', 'overlay_role 必須是 target_entry_icon。');
    check('icon_recipe.overlay_percent', 'icon_recipes', row, 'overlay_percent', Number.isInteger(row.overlay_percent) && row.overlay_percent >= 1 && row.overlay_percent <= 100, 'overlay_percent 必須是 1 到 100 的整數。');
    check('icon_recipe.frame_style', 'icon_recipes', row, 'frame_style', ['none', 'orange'].includes(row.frame_style), 'frame_style 不在允許清單中。');
  }
  missing('icon_recipe.default', 'icon_recipes', { id: 'built_in_enchantment' }, 'id', null,
    recipeIds.has('built_in_enchantment'), '必須登錄 built_in_enchantment 預設配方。');

  const requiredTranslations = [
    ['categories', 'category_translations', 'id', 'category_id'],
    ['entries', 'entry_translations', 'id', 'entry_id'],
    ['facts', 'fact_translations', 'id', 'fact_id'],
    ['traits', 'trait_translations', 'id', 'trait_id'],
  ];
  for (const [parentTable, childTable, parentKey, childKey] of requiredTranslations) {
    const parents = rawRows[parentTable];
    const translations = rawRows[childTable];
    for (const parent of parents) for (const language of languages) {
      const exists = translations.some((row) => row[childKey] === parent[parentKey] && row.language === language);
      const entryId = parentTable === 'entries' ? parent[parentKey]
        : parentTable === 'facts' ? indexes.facts.get(parent[parentKey])?.entry_id
          : parentTable === 'traits' ? indexes.traits.get(parent[parentKey])?.entry_id
            : null;
      missing('translation.required', childTable, { [childKey]: parent[parentKey], language }, `translations.${language}`,
        entryId, exists, `缺少必要的 ${language} 翻譯。`, parentTable);
    }
  }
  for (const entry of rawRows.entries) {
    const sources = rawRows.entry_sources.filter((row) => row.entry_id === entry.id);
    missing('entry.sources.required', 'entry_sources', { entry_id: entry.id }, 'sources', entry.id, sources.length > 0,
      '條目至少需要一筆 HTTPS 來源。', 'entries');
    const category = indexes.categories.get(entry.category_id);
    const isEnchantment = category?.id === 'enchantments';
    const profile = rawRows.enchantment_effect_profiles.find((row) => row.entry_id === entry.id);
    missing('entry.profile.required', 'enchantment_effect_profiles', { entry_id: entry.id }, 'enchantmentEffectProfile', entry.id,
      !isEnchantment || Boolean(profile), '每筆附魔條目都必須有 enchantment_effect_profiles 列。', 'entries');
  }
  for (const row of rawRows.enchantment_effect_profiles) {
    const category = indexes.categories.get(indexes.entries.get(row.entry_id)?.category_id);
    check('profile.category', 'enchantment_effect_profiles', row, 'entry_id', category?.id === 'enchantments', '非附魔條目不可有附魔效果 profile。');
  }
  for (const kind of rawRows.relation_kinds) for (const direction of ['forward', 'reverse']) for (const language of languages) {
    const exists = rawRows.relation_type_translations.some((row) => row.relation_kind === kind.id && row.direction === direction && row.language === language);
    missing('relation.translation.required', 'relation_type_translations', { relation_kind: kind.id, direction, language }, 'label', null, exists,
      `缺少 ${kind.id}/${direction} 的 ${language} 關聯標籤。`, 'relation_kinds');
  }
  for (const row of rawRows.entry_relations) {
    const forward = rawRows.entry_links.find((link) => link.relation_id === row.id && link.direction === 'forward');
    const reverse = rawRows.entry_links.find((link) => link.relation_id === row.id && link.direction === 'reverse');
    for (const [direction, link] of [['forward', forward], ['reverse', reverse]]) {
      const entryId = direction === 'forward' ? row.source_entry_id : row.target_entry_id;
      const targetId = direction === 'forward' ? row.target_entry_id : row.source_entry_id;
      const expectedHasMetadata = direction === 'forward'
        && ['equipment', 'ranged'].includes(indexes.entries.get(entryId)?.category_id)
        && indexes.entries.get(targetId)?.category_id === 'enchantments';
      if (!link) {
        recordCheck('built_in.metadata.required', 'entry_built_in_enchantments', null, 'builtInEnchantment', true, '', {
          notApplicable: true, coverageTable: 'entry_relations', coverageRowKey: { relation_id: row.id, direction },
        });
        continue;
      }
      const metadata = rawRows.entry_built_in_enchantments.find((item) => item.link_id === link.id);
      missing('built_in.metadata.required', 'entry_built_in_enchantments', { link_id: link.id }, 'builtInEnchantment', entryId,
        expectedHasMetadata ? Boolean(metadata) : !metadata, expectedHasMetadata
          ? '武器到附魔的 forward link 必須有內建附魔中繼資料。'
          : '此 link 不應有內建附魔中繼資料。', 'entry_relations', { relation_id: row.id, direction });
    }
  }

  const requiredCoverage = [];
  for (const [table, requiredRules] of Object.entries(domainRulesByTable)) for (const rule of [...requiredRules, 'column.type', 'column.required']) {
    const key = ruleCoverageKey(table, rule);
    const slots = expectedSlots(table, rule, rawRows);
    const expected = slots.length;
    const slotResult = compareCoverageSlots(slots, actualSlots.get(key) ?? []);
    const stats = rules.get(key) ?? { table, rule, expected, checked: 0, violations: 0, notApplicable: 0, blocked: 0 };
    stats.expected = expected;
    stats.applicable = slotResult.applicable;
    stats.checkedUnique = slotResult.checkedUnique;
    stats.rowCoverageComplete = slotResult.complete;
    if (!slotResult.complete || stats.checked + stats.notApplicable !== expected) {
      stats.blocked = Math.max(stats.blocked, 1);
      report.blocked.push(makeRecord('blocked', {
        table, fieldPath: '*', rule: `coverage.rule.${rule}`,
        reason: `必要規則檢查集合不符：預期 ${expected}，實際 ${stats.checked + stats.notApplicable}；漏列 ${JSON.stringify(slotResult.missing)}；重複 ${JSON.stringify(slotResult.duplicates)}；多餘 ${JSON.stringify(slotResult.unexpected)}；適用性錯誤 ${JSON.stringify(slotResult.wrongApplicability)}。`,
      }));
    }
    rules.set(key, stats);
    requiredCoverage.push({ table, rule, expected });
  }
  report.ruleCoverage = [...rules.values()].sort((left, right) =>
    left.table.localeCompare(right.table) || left.rule.localeCompare(right.rule));
  report.ruleCoverageComplete = ruleCoverageComplete(requiredCoverage, report.ruleCoverage);
}

export function validatePresentation(entry, presentation, entriesById) {
  const violations = [];
  const add = (fieldPath, rule, reason) => violations.push(makeRecord('violation', {
    entryId: entry?.id ?? null,
    entryName: entry?.name ?? null,
    category: entry?.category ?? null,
    rowKey: { id: entry?.id ?? null },
    fieldPath,
    rule,
    reason,
  }));
  const arrayFields = ['effects', 'primaryFacts', 'traits', 'related', 'moreInfoFacts', 'unresolvedRelations', 'wikiOriginals', 'sections'];
  if (!presentation || typeof presentation !== 'object' || Array.isArray(presentation)
    || arrayFields.some((field) => !Array.isArray(presentation[field]))
    || !Object.hasOwn(presentation, 'relationAssessment') || !Object.hasOwn(presentation, 'description')) {
    add('presentation', 'presentation.shape', 'presentation 必須包含契約要求的陣列及可空欄位。');
    return violations;
  }

  const order = ['effects', 'facts', 'traits', 'description', 'related', 'more_info', 'sources'];
  const sectionTypes = presentation.sections.map((section) => section?.type);
  const orderIndexes = sectionTypes.map((type) => order.indexOf(type));
  if (orderIndexes.some((index) => index < 0) || new Set(sectionTypes).size !== sectionTypes.length
    || orderIndexes.some((index, position) => position > 0 && index < orderIndexes[position - 1])) {
    add('presentation.sections', 'presentation.section_order', 'presentation 區段必須唯一且依契約順序排列。');
  }
  const factIds = new Set((Array.isArray(entry?.facts) ? entry.facts : []).map(({ id }) => id));
  const factsById = new Map((Array.isArray(entry?.facts) ? entry.facts : []).map((fact) => [fact.id, fact]));
  const effectKeys = new Set(['player_effect', 'mob_effect']);
  const supported = (fact) => fact?.claimOrigin === 'source'
    && Array.isArray(fact.evidence) && fact.evidence.some(({ relation }) => relation === 'supports');
  const equalJson = (left, right) => contentDifferences(left, right).length === 0;
  const expectedPrimaryFacts = (entry?.facts ?? []).filter((fact) => supported(fact) && !effectKeys.has(fact.semanticKey))
    .sort((left, right) => Number(left.position) - Number(right.position));
  const primaryIds = presentation.primaryFacts.map(({ id }) => id);
  const expectedPrimaryIds = expectedPrimaryFacts.map(({ id }) => id);
  if (!equalJson(primaryIds, expectedPrimaryIds)) {
    add('presentation.primaryFacts', 'presentation.primary_fact_coverage', '所有符合來源支持條件的一般 fact 都必須按 position 出現在主欄。');
  }
  if (!equalJson(presentation.primaryFacts, expectedPrimaryFacts)) {
    add('presentation.primaryFacts', 'presentation.primary_fact_content', '主欄 fact 必須完整保留原始 fact 欄位與翻譯。');
  }

  const profile = entry?.enchantmentEffectProfile;
  const visibleEffects = [];
  if (profile) for (const [side, factId] of [['player', profile.playerFactId], ['mob', profile.mobFactId]]) {
    const fact = factsById.get(factId);
    const availability = profile[`${side}Availability`];
    if (fact && supported(fact) && availability !== 'unavailable') visibleEffects.push({ side, fact, availability });
  }
  const expectedEffectIds = visibleEffects.map(({ fact }) => fact.id);
  const actualEffectIds = presentation.effects.map(({ fact }) => fact?.id);
  if (!equalJson(actualEffectIds, expectedEffectIds)) {
    add('presentation.effects', 'presentation.effect_coverage', 'presentation effects 必須完整列出符合 profile 與 supports 規則的效果 fact。');
  }
  for (const effect of presentation.effects) {
    const expected = visibleEffects.find(({ fact }) => fact.id === effect?.fact?.id);
    if (!expected || effect.availabilityUnconfirmed !== (expected.availability === 'unknown')) {
      add('presentation.effects', 'presentation.effect_availability', '效果項目的未確認標記必須符合 profile 可用性。');
    }
  }
  const bothVisible = visibleEffects.some(({ side }) => side === 'player') && visibleEffects.some(({ side }) => side === 'mob');
  const originalDescription = Object.fromEntries(languages.map(language => [language,
    entry?.category === 'enchantments'
      ? pinnedEnchantmentDescription(entry.id, language)
      : entry?.description?.[language]]));
  const expectedFormatted = entry?.category === 'enchantments' && entry?.descriptionStatus === 'source' ? entry.description : null;
  if (!equalJson(presentation.formattedDescription, expectedFormatted)) {
    add('presentation.formattedDescription', 'presentation.formatted_description', '格式化附魔說明必須與資料庫說明一致。');
  }
  const expectedEffects = visibleEffects.map(({ side, fact, availability }) => {
    const displayValue = Object.fromEntries(languages.map(language => [language,
      expectedFormatted && fact.value[language] === originalDescription[language]
        ? expectedFormatted[language] : fact.value[language]]));
    return ({
    ...(equalJson(displayValue, fact.value) ? {} : { displayValue }),
    side,
    fact,
    wikiStatus: fact.wikiStatus,
    availabilityUnconfirmed: availability === 'unknown',
    ...(profile?.effectRelation === 'same' && bothVisible && side === 'mob' ? { sameAsPlayer: true } : {}),
  }); });
  if (!equalJson(presentation.effects, expectedEffects)) {
    add('presentation.effects', 'presentation.effect_content', '效果項目必須完整保留來源 fact、Wiki 狀態及可用性欄位。');
  }
  const expectedSameMarker = profile?.effectRelation === 'same' && bothVisible;
  if (presentation.effects.some((effect, index) => Boolean(effect.sameAsPlayer) !== (expectedSameMarker && index === 1))) {
    add('presentation.effects', 'presentation.same_marker', '只有 same 關係的怪物效果可標記為 sameAsPlayer。');
  }
  const expectedUnresolved = profile?.effectRelation === 'unknown' && bothVisible ? [{ reason: 'relation' }] : [];
  const expectedAssessment = bothVisible && ['same', 'different'].includes(profile?.effectRelation)
    ? { relation: profile.effectRelation } : null;
  if (!equalJson(presentation.unresolvedRelations, expectedUnresolved)
    || !equalJson(presentation.relationAssessment, expectedAssessment)) {
    add('presentation.relation', 'presentation.effect_relation', '效果關係的未確認狀態與 assessment 必須符合結構化 profile。');
  }

  const visibleEffectIds = new Set(expectedEffectIds);
  const expectedMoreInfoIds = (entry?.facts ?? []).filter((fact) => fact.claimOrigin !== 'source'
    || (effectKeys.has(fact.semanticKey) && supported(fact)
      && profile?.[`${fact.semanticKey === 'player_effect' ? 'player' : 'mob'}Availability`] !== 'unavailable'
      && !visibleEffectIds.has(fact.id)))
    .sort((left, right) => Number(left.position) - Number(right.position)).map(({ id }) => id);
  const expectedMoreInfoFacts = (entry?.facts ?? []).filter((fact) => fact.claimOrigin !== 'source'
    || (effectKeys.has(fact.semanticKey) && supported(fact)
      && profile?.[`${fact.semanticKey === 'player_effect' ? 'player' : 'mob'}Availability`] !== 'unavailable'
      && !visibleEffectIds.has(fact.id)))
    .sort((left, right) => Number(left.position) - Number(right.position));
  if (!equalJson(presentation.moreInfoFacts.map(({ id }) => id), expectedMoreInfoIds)) {
    add('presentation.moreInfoFacts', 'presentation.more_info_coverage', '推論、未知及未能呈現的效果 fact 必須完整保留在更多資訊。');
  }
  if (!equalJson(presentation.moreInfoFacts, expectedMoreInfoFacts)) {
    add('presentation.moreInfoFacts', 'presentation.more_info_content', '更多資訊 fact 必須完整保留原始 fact 欄位與翻譯。');
  }

  for (const fact of presentation.primaryFacts) {
    if (!factIds.has(fact?.id) || !supported(fact) || effectKeys.has(fact.semanticKey)) {
      add('presentation.primaryFacts', 'presentation.primary_fact', '主欄 facts 必須是條目內具 supports 證據且非附魔效果的 source fact。');
    }
  }
  for (const fact of presentation.moreInfoFacts) {
    if (!factIds.has(fact?.id)) add('presentation.moreInfoFacts', 'presentation.fact_reference', '更多資訊 fact 必須屬於目前條目。');
  }
  for (const effect of presentation.effects) {
    const fact = factsById.get(effect?.fact?.id);
    if (!fact || !supported(fact) || effect.side !== (fact.semanticKey === 'player_effect' ? 'player' : 'mob')
      || !effectKeys.has(fact.semanticKey)) {
      add('presentation.effects', 'presentation.effect_reference', '效果項目必須引用符合語意且由來源支持的 fact。');
    }
  }
  if (presentation.related.length !== (entry?.links?.length ?? 0)
    || presentation.related.some((related, index) => related?.target?.id !== entry.links[index]?.id
      || !equalJson(related.label, entry.links[index]?.label)
      || !equalJson(related.builtInEnchantment, entry.links[index]?.builtInEnchantment ?? null))) {
    add('presentation.related', 'presentation.related_reference', 'related 必須依序對應目前條目的 links 與內建附魔標記。');
  }
  if (presentation.traits.length !== (entry?.traits?.length ?? 0)
    || presentation.traits.some((trait, index) => trait?.id !== entry.traits[index]?.id
      || trait.icon !== entry.traits[index]?.icon || !equalJson(trait.label, entry.traits[index]?.label))) {
    add('presentation.traits', 'presentation.trait_reference', '呈現 traits 必須保留原始特性識別、圖標與翻譯。');
  }
  if (entriesById) {
    const overlays = new Map();
    const expectedRelated = entry.links.map(link => {
      const target = entriesById.get(link.id);
      if (link.builtInEnchantment && target) overlays.set(link.builtInEnchantment.propertyTraitIndex,
        { id: target.id, icon: target.icon, propertyIcon: link.builtInEnchantment.propertyIcon });
      return { target: target && { id: target.id, category: target.category, name: target.name, icon: target.icon },
        label: link.label, builtInEnchantment: link.builtInEnchantment ?? null };
    });
    const expectedTraits = entry.traits.map((trait, index) => ({ ...trait, builtInEnchantmentIcon: overlays.get(index) ?? null }));
    for (const path of contentDifferences(expectedRelated, presentation.related, 'presentation.related'))
      add(path, 'presentation.related_content', '關聯目標及中繼資料必須完整一致。');
    for (const path of contentDifferences(expectedTraits, presentation.traits, 'presentation.traits'))
      add(path, 'presentation.trait_content', '特性及附魔疊圖必須完整一致。');
  }
  for (const path of serializationDifferences(presentation))
    add('presentation.' + path, 'presentation.serialization', 'JSON round-trip 不得遺失欄位或改變值。');
  const expectedDescription = entry?.category !== 'enchantments' && entry?.descriptionStatus === 'source' ? entry.description : null;
  if (!equalJson(presentation.description, expectedDescription)) {
    add('presentation.description', 'presentation.description_policy', '只有 source 狀態的非附魔說明能呈現在主欄。');
  }
  const expectedWikiOriginals = [];
  if (entry?.descriptionStatus === 'source') expectedWikiOriginals.push({ key: 'description', value: originalDescription.en });
  for (const fact of entry?.facts ?? []) {
    const side = fact.semanticKey === 'player_effect' ? 'player' : 'mob';
    const availability = profile?.[`${side}Availability`];
    if (effectKeys.has(fact.semanticKey) && supported(fact) && availability !== 'unavailable'
      && fact.value?.en !== originalDescription.en) {
      expectedWikiOriginals.push({ key: fact.semanticKey, value: fact.value?.en, wikiStatus: fact.wikiStatus });
    }
  }
  if (!equalJson(presentation.wikiOriginals, expectedWikiOriginals)) {
    add('presentation.wikiOriginals', 'presentation.wiki_original_coverage', 'wikiOriginals 必須完整且依序保留來源說明與符合條件的效果原文。');
  }
  for (const original of presentation.wikiOriginals) {
    const valid = original?.key === 'description'
      ? entry?.descriptionStatus === 'source' && original.value === originalDescription.en
      : (entry?.facts ?? []).some((fact) => fact.semanticKey === original?.key && effectKeys.has(fact.semanticKey)
        && supported(fact) && original.value === fact.value?.en);
    if (!valid) add('presentation.wikiOriginals', 'presentation.wiki_original', 'Wiki 原文必須引用相符的 source 說明或有支持證據的效果 fact。');
  }

  const expectedSections = [
    ...(presentation.effects.length ? ['effects'] : []),
    ...(presentation.primaryFacts.length ? ['facts'] : []),
    ...(presentation.traits.length ? ['traits'] : []),
    ...(presentation.description ? ['description'] : []),
    ...(presentation.related.length ? ['related'] : []),
    ...(presentation.moreInfoFacts.length || presentation.unresolvedRelations.length || presentation.relationAssessment !== null || presentation.wikiOriginals.length ? ['more_info'] : []),
    ...(entry?.sources?.length ? ['sources'] : []),
  ];
  if (!equalJson(sectionTypes, expectedSections)) {
    add('presentation.sections', 'presentation.section_coverage', '呈現區段必須完整對應非空資料並依契約順序排列。');
  }
  for (const section of presentation.sections) {
    if (!section || typeof section !== 'object' || typeof section.type !== 'string') {
      add('presentation.sections', 'presentation.section.shape', '每個呈現區段都必須有 type。');
      continue;
    }
    const expected = section.type === 'effects' ? presentation.effects
      : section.type === 'facts' ? presentation.primaryFacts
        : section.type === 'traits' ? presentation.traits
          : section.type === 'related' ? presentation.related
            : section.type === 'more_info' ? presentation.moreInfoFacts
              : section.type === 'sources' ? (entry.sources ?? []) : null;
    if (Array.isArray(expected)) {
      const items = section.type === 'more_info' ? section.facts : section.items;
      if (!Array.isArray(items) || !equalJson(items, expected)) {
        add(`presentation.sections.${section.type}`, 'presentation.section.items', '區段內容必須與 presentation 對應欄位一致。');
      }
    }
    if (section.type === 'description' && !equalJson(section.item, presentation.description)) {
      add('presentation.sections.description', 'presentation.section.items', 'description 區段需與 presentation.description 一致。');
    }
    if (section.type === 'more_info' && (!equalJson(section.unresolvedRelations, presentation.unresolvedRelations)
      || !equalJson(section.relationAssessment, presentation.relationAssessment)
      || !equalJson(section.wikiOriginals, presentation.wikiOriginals)
      || !equalJson(section.formattedDescription, expectedFormatted))) {
      add('presentation.sections.more_info', 'presentation.section.items', 'more_info 區段需保留關係判讀與 Wiki 原文資料。');
    }
  }
  try {
    const serialized = JSON.stringify(presentation);
    const parsed = JSON.parse(serialized);
    for (const field of arrayFields) {
      if (!Array.isArray(parsed[field])) add(`presentation.${field}`, 'presentation.serialization', 'JSON 序列化後必要陣列不可遺失。');
    }
    if (!Object.hasOwn(parsed, 'relationAssessment') || !Object.hasOwn(parsed, 'description')) {
      add('presentation', 'presentation.serialization', 'JSON 序列化後必要的可空欄位不可遺失。');
    }
  } catch (error) {
    add('presentation', 'presentation.serialization', `presentation 必須可轉成 JSON：${error.message}`);
  }
  return violations;
}

export function validateCatalogProjection(rawRows, catalog) {
  const indexes = buildIndexes(Object.fromEntries(Object.keys(tableSpecs).map((table) => [table, rawRows[table] ?? []])));
  const violations = [];
  const entries = catalog.entries ?? [];
  const projected = new Map();
  const add = (table, row, entry, fieldPath, rule, reason) => {
    const context = row ? addContext(row, table, indexes) : {};
    violations.push(makeRecord('violation', {
      entryId: entry?.id ?? context.entryId,
      entryName: entry?.name ?? context.entryName,
      category: entry?.category ?? context.category,
      table: row ? table : null, rowKey: row ? rowKeyFor(table, row) : null,
      fieldPath, rule, reason,
    }));
  };
  const key = (table, row) => JSON.stringify(jsonSafe(rowKeyFor(table, row)));
  const raw = new Map(['entries', 'facts', 'traits', 'entry_sources', 'entry_links', 'fact_evidence'].map(
    (table) => [table, new Map((rawRows[table] ?? []).map((row) => [key(table, row), row]))]));
  const visit = (table, identity, entry, path, owner, item) => {
    const k = key(table, identity);
    const seen = projected.get(table) ?? new Set();
    projected.set(table, seen);
    const row = raw.get(table).get(k);
    if (!row || seen.has(k)) add(table, row, entry, path, 'catalog.child_projection', '公開資料識別碼不存在於原始列或重複出現。');
    seen.add(k);
    if (row && owner !== undefined && addContext(row, table, indexes).entryId !== owner)
      add(table, row, entry, path, 'catalog.child_projection', '公開子項目歸屬與原始列不一致。');
    if (table !== 'entries' && table !== 'fact_evidence' && (!Number.isSafeInteger(identity.id) || !Number.isSafeInteger(item.position) || item.position < 0 || (row && item.position !== row.position)))
      add(table, row, entry, path, 'catalog.child_fields', '公開 ID 與 position 必須為有效整數且符合原始列。');
    return row;
  };
  for (const entry of entries) {
    const rawEntry = visit('entries', { id: entry.id }, entry, 'id');
    if (!Number.isSafeInteger(entry.position) || entry.position < 0 || (rawEntry && entry.position !== rawEntry.position)) {
      add('entries', rawEntry, entry, 'position', 'catalog.entry_position', '公開條目 position 必須為非負整數且與原始列一致。');
    }
    for (const [field, table] of [['facts', 'facts'], ['traits', 'traits'], ['sources', 'entry_sources'], ['links', 'entry_links']]) {
      if (!Array.isArray(entry[field])) {
        add('entries', indexes.entries.get(entry.id), entry, field, 'catalog.child_fields', '必要子項目必須為陣列。');
        continue;
      }
      for (const [index, item] of entry[field].entries()) {
        const path = field + '[' + index + ']';
        const row = visit(table, { id: field === 'links' ? item.linkId : item.id }, entry, path, entry.id, item);
        if (field === 'links' && (!['forward', 'reverse'].includes(item.direction) || (row && row.direction !== item.direction)))
          add(table, row, entry, path + '.direction', 'catalog.child_fields', '關聯方向必須與原始列一致。');
        if (field === 'facts') {
          if (!Array.isArray(item.evidence)) {
            add(table, row, entry, path + '.evidence', 'catalog.child_fields', '證據必須為陣列。');
            continue;
          }
          for (const [i, evidence] of item.evidence.entries()) {
            const p = path + '.evidence[' + i + ']';
            const er = visit('fact_evidence', { fact_id: item.id, source_id: evidence.id, relation: evidence.relation }, entry, p, entry.id, evidence);
            const source = indexes.sources.get(evidence.id);
            if (!source || evidence.label !== source.label || evidence.url !== source.url)
              add('fact_evidence', er, entry, p, 'catalog.evidence_content', '公開證據標籤與 URL 必須符合原始來源。');
          }
        }
      }
    }
  }
  for (const [table, rows] of raw) for (const [k, row] of rows) {
    if (projected.get(table)?.has(k)) continue;
    const field = { entries: 'entries', facts: 'facts', traits: 'traits', entry_sources: 'sources', entry_links: 'links', fact_evidence: 'evidence' }[table];
    add(table, row, null, field + '[' + Object.entries(rowKeyFor(table, row)).map(([k, v]) => k + '=' + v).join(',') + ']', 'catalog.child_projection', '原始列未出現在公開資料。');
  }
  return violations;
}

export async function auditCatalog({ databasePath = defaultDatabasePath, assetsPath = defaultAssetsPath } = {}) {
  const report = { violations: [], needsReview: [], blocked: [], tableCoverage: [], ruleCoverage: [], tablesDiscovered: 0, catalog: null };
  let database;
  let transactionOpen = false;
  let integrityCheckStats = null;
  let foreignKeyCheckStats = null;
  const addBlocked = (details) => report.blocked.push(makeRecord('blocked', details));

  try {
    database = new DatabaseSync(databasePath, { readOnly: true, enableForeignKeyConstraints: true });
    database.exec('PRAGMA query_only = ON');
    database.exec('BEGIN DEFERRED TRANSACTION');
    transactionOpen = true;
  } catch (error) {
    addBlocked({ rule: 'database.open', fieldPath: 'database', reason: `無法以唯讀模式開啟資料庫快照：${error.message}` });
    try { database?.close(); } catch (closeError) {
      addBlocked({ table: 'database', fieldPath: 'close', rule: 'database.close', reason: closeError.message });
    }
    return { ...report, summary: summarizeReport(report) };
  }

  try {
    const schemaVersion = database.prepare('PRAGMA user_version').get()?.user_version ?? null;
    if (schemaVersion !== 6) addBlocked({ table: 'schema', fieldPath: 'PRAGMA user_version', rule: 'schema.version', reason: `只支援 schema v6，目前是 ${schemaVersion ?? 'unknown'}。` });

    const actualTables = database.prepare(`SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all().map(({ name }) => name);
    report.tablesDiscovered = actualTables.length;
    const expectedTables = Object.keys(tableSpecs);
    for (const table of actualTables) if (!Object.hasOwn(tableSpecs, table)) addBlocked({ table, fieldPath: '*', rule: 'schema.table.unmapped', reason: '資料表沒有盤點規則，無法確認完整覆蓋。' });
    for (const table of expectedTables) if (!actualTables.includes(table)) addBlocked({ table, fieldPath: '*', rule: 'schema.table.missing', reason: '必要資料表不存在。' });

    const rawRows = Object.fromEntries(expectedTables.map((table) => [table, []]));
    for (const [table, expectedColumns] of Object.entries(tableSpecs)) {
      if (!actualTables.includes(table)) continue;
      const columnInfo = database.prepare(`PRAGMA table_info("${table}")`).all();
      const actualColumns = columnInfo.map(({ name }) => name);
      const expectedNames = Object.keys(expectedColumns);
      const missingColumns = expectedNames.filter((column) => !actualColumns.includes(column));
      const extraColumns = actualColumns.filter((column) => !expectedNames.includes(column));
      const typesMatch = columnInfo.every((info) => {
        const expected = expectedColumns[info.name];
        if (!expected) return false;
        const expectedType = expected.replace('?', '');
        const expectedNullable = expected.endsWith('?');
        const actualRequired = info.notnull === 1 || info.pk > 0;
        return sqliteAffinity(info.type) === expectedType && actualRequired === !expectedNullable;
      });
      const coverage = {
        table, expectedColumns: expectedNames, actualColumns, expectedRows: null,
        rowsRead: null, rowsValidated: 0, scannedRows: null, primaryKeysValidated: 0,
        primaryKeysComplete: true,
        scanned: false,
        columnsComplete: missingColumns.length === 0 && extraColumns.length === 0 && typesMatch,
      };
      report.tableCoverage.push(coverage);
      if (!coverage.columnsComplete) addBlocked({ table, fieldPath: 'columns', rule: 'schema.columns.unmapped', reason: `欄位、型別或必要性不符；缺少：${missingColumns.join(', ') || '無'}；新增：${extraColumns.join(', ') || '無'}。` });
      try {
        coverage.expectedRows = Number(database.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get().count);
        const rows = database.prepare(`SELECT rowid AS __audit_rowid__, * FROM "${table}"`).all();
        rawRows[table] = rows;
        coverage.rowsRead = rows.length;
        coverage.scannedRows = rows.length;
        coverage.scanned = true;
        if (coverage.rowsRead !== coverage.expectedRows) addBlocked({ table, fieldPath: 'rows', rule: 'coverage.row_count', reason: `預期 ${coverage.expectedRows} 列，實際讀取 ${coverage.rowsRead} 列。` });
      } catch (error) {
        addBlocked({ table, fieldPath: '*', rule: 'coverage.table.scan', reason: `無法讀取資料列：${error.message}` });
      }
    }

    const integrityResults = database.prepare('PRAGMA integrity_check').all();
    integrityCheckStats = { table: 'schema', rule: 'sqlite.integrity_check', expected: integrityResults.length || 1,
      checked: integrityResults.length, violations: 0, notApplicable: 0, blocked: 0 };
    if (!integrityResults.length) {
      integrityCheckStats.blocked = 1;
      addBlocked({ table: 'schema', fieldPath: 'PRAGMA integrity_check', rule: 'sqlite.integrity_check.empty', reason: '完整性檢查沒有回傳結果。' });
    }
    for (const { integrity_check: result } of integrityResults) {
      if (result === 'ok') continue;
      integrityCheckStats.violations += 1;
      const table = Object.keys(tableSpecs).find((name) => result.includes(`in ${name}`)) ?? null;
      const rowMatch = result.match(/(?:row|entry) (\d+)/i);
      const row = table && rowMatch ? rawRows[table].find(({ __audit_rowid__: rowid }) => String(rowid) === rowMatch[1]) : null;
      report.violations.push(makeRecord('violation', {
        table, rowKey: row ? rowKeyFor(table, row) : rowMatch ? { rowid: Number(rowMatch[1]) } : null,
        fieldPath: 'PRAGMA integrity_check', rule: 'sqlite.integrity_check', reason: result,
        ...(row && table ? addContext(row, table, buildIndexes(rawRows)) : {}),
      }));
    }

    const foreignKeyErrors = database.prepare('PRAGMA foreign_key_check').all();
    foreignKeyCheckStats = { table: 'schema', rule: 'sqlite.foreign_key_check', expected: 1,
      checked: 1, violations: foreignKeyErrors.length, notApplicable: 0, blocked: 0 };
    for (const error of foreignKeyErrors) {
      const sourceRow = error.rowid === null ? null : database.prepare(`SELECT rowid AS __audit_rowid__, * FROM ${quoteIdentifier(error.table)} WHERE rowid = ?`).get(error.rowid);
      report.violations.push(makeRecord('violation', {
        ...(sourceRow ? addContext(sourceRow, error.table, buildIndexes(rawRows)) : {}),
        table: error.table,
        rowKey: rowKeyFor(error.table, sourceRow) ?? (error.rowid === null ? null : { rowid: error.rowid }),
        fieldPath: 'foreign_key', rule: 'sqlite.foreign_key', reason: `外鍵指向不存在的 ${error.parent} 列（fkid ${error.fkid}）。`,
      }));
    }

    if (report.tableCoverage.length === expectedTables.length && report.tableCoverage.every(({ scanned, columnsComplete }) => scanned && columnsComplete)) {
      let assets;
      try {
        const assetEntries = await readdir(assetsPath, { withFileTypes: true });
        assets = new Set(assetEntries.filter((entry) => entry.isFile()).map((entry) => entry.name));
      } catch (error) {
        addBlocked({ table: 'icon_assets', fieldPath: 'assets', rule: 'assets.read', reason: `無法讀取素材目錄：${error.message}` });
        assets = new Set();
      }
      validateRawRows(database, rawRows, report, assets);
      if (integrityCheckStats) report.ruleCoverage.push(integrityCheckStats);
      if (foreignKeyCheckStats) report.ruleCoverage.push(foreignKeyCheckStats);
      try {
        report.catalog = readCatalogFromDatabase(database, { verifyIntegrity: false, derivePresentation: false });
        const assetNames = new Set(assets);
        const existingRawLocations = new Set(report.violations.map(({ table, rowKey, fieldPath }) => JSON.stringify(jsonSafe([table, rowKey, fieldPath]))));
        const objectViolations = collectCatalogViolations(report.catalog, assetNames, {
          relationIdByLinkId: new Map(rawRows.entry_links.map((row) => [row.id, row.relation_id])),
        });
        const projectionViolations = validateCatalogProjection(rawRows, report.catalog);
        const expectedProjection = expectedCatalogProjection(rawRows);
        for (const fieldPath of contentDifferences(expectedProjection, report.catalog)) {
          const match = /^entries\[(\d+)\]/.exec(fieldPath);
          const entry = match ? expectedProjection.entries[Number(match[1])] : null;
          projectionViolations.push(makeRecord('violation', { entryId: entry?.id, entryName: entry?.name,
            category: entry?.category, fieldPath, rule: 'catalog.projection.content',
            reason: '公開欄位與原始 SQLite 快照不一致。' }));
        }
        report.violations.push(...projectionViolations);
        report.ruleCoverage.push({ table: 'catalog', rule: 'catalog.projection', expected: 1,
          checked: 1, violations: projectionViolations.length, notApplicable: 0, blocked: 0 });
        let objectViolationsAdded = 0;
        for (const violation of objectViolations) {
          const location = JSON.stringify(jsonSafe([violation.table, violation.rowKey, violation.fieldPath]));
          if (!existingRawLocations.has(location)) {
            report.violations.push(makeRecord('violation', violation));
            objectViolationsAdded += 1;
          }
        }
        report.ruleCoverage.push({ table: 'catalog', rule: 'catalog.public_structure', expected: 1,
          checked: 1, violations: objectViolationsAdded, notApplicable: 0, blocked: 0 });
        const entriesById = new Map(report.catalog.entries.map((entry) => [entry.id, entry]));
        let presentationsChecked = 0;
        let presentationViolations = 0;
        let presentationBlocked = 0;
        for (const entry of report.catalog.entries) {
          try {
            const presentation = deriveCatalogPresentation(entry, entriesById);
            entry.presentation = presentation;
            const found = validatePresentation(entry, presentation, entriesById);
            for (const fieldPath of serializationDifferences(entry)) found.push(makeRecord('violation', {
              entryId: entry.id, entryName: entry.name, category: entry.category, fieldPath,
              rule: 'catalog.serialization', reason: '完整條目 JSON round-trip 遺失欄位或改變值。',
            }));
            presentationsChecked += 1;
            presentationViolations += found.length;
            report.violations.push(...found);
          } catch (error) {
            presentationBlocked += 1;
            addBlocked({ table: 'entries', rowKey: { id: entry.id }, entryId: entry.id, entryName: entry.name, category: entry.category,
              fieldPath: 'presentation', rule: 'presentation.derive.blocked', reason: `呈現衍生失敗，後續政策檢查未執行：${error.message}` });
            report.violations.push(makeRecord('violation', {
              entryId: entry.id, entryName: entry.name, category: entry.category,
              table: null, rowKey: { id: entry.id }, fieldPath: 'presentation', rule: 'presentation.derive',
              reason: `無法衍生條目呈現資料：${error.message}`,
            }));
          }
        }
        const presentationExpected = rawRows.entries.length || 1;
        report.ruleCoverage.push({ table: 'entries', rule: 'presentation.contract', expected: presentationExpected,
          checked: presentationsChecked, violations: presentationViolations,
          notApplicable: presentationExpected === 1 && presentationsChecked === 0 && presentationBlocked === 0 ? 1 : 0,
          blocked: presentationBlocked });
      } catch (error) {
        report.ruleCoverage.push({ table: 'catalog', rule: 'catalog.public_structure', expected: 1, checked: 0, violations: 0, notApplicable: 0, blocked: 1 });
        report.ruleCoverage.push({ table: 'entries', rule: 'presentation.contract', expected: 1, checked: 0, violations: 0, notApplicable: 0, blocked: 1 });
        addBlocked({ table: null, fieldPath: 'catalog', rule: 'catalog.read', reason: `無法在同一唯讀快照組裝 catalog：${error.message}` });
      }
    }

  } catch (error) {
    addBlocked({ table: null, fieldPath: 'audit', rule: 'audit.unexpected', reason: `盤點遇到未處理錯誤：${error.message}` });
  } finally {
    if (transactionOpen) {
      try { database.exec('ROLLBACK'); } catch (error) { addBlocked({ table: 'database', fieldPath: 'rollback', rule: 'database.rollback', reason: error.message }); }
    }
    try { database.close(); } catch (error) { addBlocked({ table: 'database', fieldPath: 'close', rule: 'database.close', reason: error.message }); }
  }

  for (const stats of [integrityCheckStats, foreignKeyCheckStats]) {
    if (stats && !report.ruleCoverage.some(({ rule }) => rule === stats.rule)) report.ruleCoverage.push(stats);
  }
  for (const rule of ['catalog.public_structure', 'catalog.projection', 'presentation.contract']) {
    if (report.ruleCoverage.some((item) => item.rule === rule)) continue;
    report.ruleCoverage.push({ table: 'catalog', rule, expected: 1, checked: 0, violations: 0, notApplicable: 0, blocked: 1 });
    addBlocked({ table: 'catalog', fieldPath: '*', rule: `coverage.rule.${rule}`, reason: '資料列盤點未到達 catalog 或 presentation 規則驗證階段。' });
  }

  report.ruleCoverageComplete = report.ruleCoverageComplete === true
    && ruleCoverageComplete(report.ruleCoverage.map(({ table, rule, expected }) => ({ table, rule, expected })), report.ruleCoverage);
  return { ...report, summary: summarizeReport(report) };
}

function buildIndexes(rawRows) {
  const indexes = {
    entries: new Map(rawRows.entries.map((row) => [row.id, row])),
    names: new Map(rawRows.entries.map((row) => [row.id, { 'zh-Hant': null, en: null }])),
    facts: new Map(rawRows.facts.map((row) => [row.id, row])),
    traits: new Map(rawRows.traits.map((row) => [row.id, row])),
    sources: new Map(rawRows.entry_sources.map((row) => [row.id, row])),
    relations: new Map(rawRows.entry_relations.map((row) => [row.id, row])),
    links: new Map(rawRows.entry_links.map((row) => [row.id, row])),
    categories: new Map(rawRows.categories.map((row) => [row.id, row])),
    icons: new Map(rawRows.icon_assets.map((row) => [row.id, row])),
  };
  for (const row of rawRows.entry_translations) {
    const name = indexes.names.get(row.entry_id);
    if (name && languages.includes(row.language)) name[row.language] = row.name;
  }
  return indexes;
}

function parseArguments(args) {
  const options = { format: 'text', databasePath: defaultDatabasePath, assetsPath: defaultAssetsPath, help: false };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    const [flag, inlineValue] = argument.split(/=(.*)/s, 2);
    if (flag === '--help' || flag === '-h') options.help = true;
    else if (flag === '--format' || flag === '--database' || flag === '--assets') {
      const value = inlineValue ?? args[++index];
      if (!value || value.startsWith('--')) throw new Error(`${flag} 需要提供值。`);
      if (flag === '--format') options.format = value;
      else if (flag === '--database') options.databasePath = resolve(value);
      else options.assetsPath = resolve(value);
    } else throw new Error(`不支援的參數：${argument}`);
  }
  if (!['text', 'jsonl'].includes(options.format)) throw new Error('--format 只接受 text 或 jsonl。');
  return options;
}

function printReport(report, format) {
  if (format === 'jsonl') {
    for (const record of report.violations) console.log(JSON.stringify(record));
    for (const record of report.needsReview) console.log(JSON.stringify(record));
    for (const record of report.blocked) console.log(JSON.stringify(record));
    console.log(JSON.stringify(report.summary));
    return;
  }
  const { summary } = report;
  console.log(`資料表 ${summary.tablesScanned}/${summary.tablesDiscovered}；資料列 ${summary.rowsValidated}/${summary.rowsExpected}；條目 ${summary.entriesScanned}/${summary.entriesExpected}`);
  console.log(`覆蓋完整：${summary.coverageComplete ? '是' : '否'}；格式違規：${summary.totalViolations}；待人工判讀：${summary.needsReview}；未完成檢查：${summary.blockedChecks}；已檢查規則數：${summary.rulesChecked}`);
  for (const record of report.violations) {
    const entryName = record.entryName ? `${record.entryName['zh-Hant'] ?? '無繁中名稱'} / ${record.entryName.en ?? '無英文名稱'}` : '全域資料';
    console.log(`- ${record.entryId ?? '無條目'} (${entryName}; 類型 ${record.category ?? '無'}) / ${record.table ?? '無資料表'} ${JSON.stringify(record.rowKey)} / ${record.fieldPath ?? '未知欄位'} / ${record.rule}: ${record.reason}`);
  }
  for (const record of report.needsReview) console.log(`? ${record.table} / ${record.fieldPath} / ${record.rule}: ${record.reason}`);
  for (const record of report.blocked) console.log(`! ${record.table ?? '全域'} / ${record.fieldPath ?? '未知欄位'} / ${record.rule}: ${record.reason}`);
}

export async function runAuditCli(args = process.argv.slice(2), { audit = auditCatalog } = {}) {
  let options;
  try { options = parseArguments(args); }
  catch (error) {
    console.error(`${error.message}\n用法：node tools/audit-catalog.mjs [--format text|jsonl] [--database <path>] [--assets <path>]`);
    return 2;
  }
  if (options.help) {
    console.log('用法：node tools/audit-catalog.mjs [--format text|jsonl] [--database <path>] [--assets <path>]');
    return 0;
  }
  const report = await audit(options);
  printReport(report, options.format);
  if (report.summary.blockedChecks || !report.summary.coverageComplete) return 2;
  return report.summary.totalViolations ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await runAuditCli();