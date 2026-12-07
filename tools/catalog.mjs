import { lstat, mkdir, readdir, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { languages } from '../src/locale.mjs';
import { deriveDetailPresentation } from '../src/detail-policy.mjs';
import { validIconRecipes, validIconFile } from '../src/icon-assets.mjs';
import { validHttpsUrl, validWikiFileTitle, validCategoryGroup, validEntryIconKind, validPlaceholderIcon, validTraitIconKind, validCatalogText, validEnchantmentDescriptionFormat, validFactLabelFormat } from './catalog-validation.mjs';

import { pinnedEnchantmentDescription, validEnchantmentDescriptionSource } from './enchantment-description-format.mjs';

export function deriveCatalogPresentation(entry, entries) {
  const original = entry.category === 'enchantments'
    ? Object.fromEntries(languages.map(language => [language,
      pinnedEnchantmentDescription(entry.id, language)]))
    : entry.description;
  return deriveDetailPresentation(entry, entries, original);
}

const databaseFile = fileURLToPath(new URL('../content/catalog.sqlite', import.meta.url));
const assetDirectory = new URL('../assets/', import.meta.url);
const supportedTones = new Set(['steel', 'gold', 'violet']);
const supportedRelationKinds = new Set(['base_variant', 'weapon_enchantment']);
const supportedGearCategories = new Set(['equipment', 'ranged', 'armor']);
const supportedIconKinds = new Set(['enchantment', 'equipment', 'artifact', 'consumable', 'built-in-property', 'placeholder', 'other']);
const isId = (value) => typeof value === 'string' && /^[a-z][a-z0-9-]*$/.test(value) && value !== 'all';
const isSemanticKey = (value) => typeof value === 'string' && /^[a-z][a-z0-9_]*$/.test(value);
const isLocalized = (value) => value && languages.every((language) => validCatalogText(value[language]));

function translationsById(rows, idKey, valueKeys) {
  const result = new Map();
  for (const row of rows) {
    if (!result.has(row[idKey])) result.set(row[idKey], {});
    const localized = result.get(row[idKey]);
    localized[row.language] = Object.fromEntries(valueKeys.map((key) => [key, row[key]]));
  }
  return result;
}

function localize(translations, id, key) {
  return Object.fromEntries(languages.map((language) => [language, translations.get(id)?.[language]?.[key]]));
}

function childRows(rows, parentKey, transform) {
  const result = new Map();
  for (const row of rows) {
    if (!result.has(row[parentKey])) result.set(row[parentKey], []);
    result.get(row[parentKey]).push(transform(row));
  }
  return result;
}

function readDatabase(database, { verifyIntegrity = true, derivePresentation = true } = {}) {
  const schemaVersion = database.prepare('PRAGMA user_version').get().user_version;
  if (schemaVersion !== 6) throw new Error(`不支援的 SQLite schema 版本：${schemaVersion}（需要 6）。`);

  if (verifyIntegrity) {
    const integrity = database.prepare('PRAGMA integrity_check').all();
    if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok') {
      throw new Error(`SQLite 完整性檢查失敗：${integrity.map((row) => row.integrity_check).join('; ')}`);
    }
    const foreignKeyErrors = database.prepare('PRAGMA foreign_key_check').all();
    if (foreignKeyErrors.length) throw new Error(`SQLite 有 ${foreignKeyErrors.length} 筆外鍵錯誤。`);
  }

  const categories = database.prepare('SELECT id, icon, group_key, position FROM categories ORDER BY position').all();
  const categoryTexts = translationsById(
    database.prepare('SELECT category_id, language, label FROM category_translations ORDER BY category_id, language').all(),
    'category_id', ['label'],
  );
  const entries = database.prepare(`SELECT id, category_id, icon, tone, implemented, seasonal, description_status, position
    FROM entries ORDER BY position`).all();
  const entryTexts = translationsById(
    database.prepare('SELECT entry_id, language, name, badge, description FROM entry_translations ORDER BY entry_id, language').all(),
    'entry_id', ['name', 'badge', 'description'],
  );
  const factTexts = translationsById(
    database.prepare('SELECT fact_id, language, label, value FROM fact_translations ORDER BY fact_id, language').all(),
    'fact_id', ['label', 'value'],
  );
  const evidence = childRows(
    database.prepare(`SELECT fact_evidence.fact_id, fact_evidence.relation,
        entry_sources.id AS source_id, entry_sources.label, entry_sources.url
      FROM fact_evidence JOIN entry_sources ON entry_sources.id = fact_evidence.source_id
      ORDER BY entry_sources.position, fact_evidence.relation`).all(),
    'fact_id', (row) => ({ id: row.source_id, label: row.label, url: row.url, relation: row.relation }),
  );
  const facts = childRows(
    database.prepare(`SELECT id, entry_id, semantic_key, claim_origin, wiki_status, position
      FROM facts ORDER BY entry_id, position`).all(),
    'entry_id', (row) => ({
      id: row.id,
      position: row.position,
      semanticKey: row.semantic_key,
      claimOrigin: row.claim_origin,
      wikiStatus: row.wiki_status,
      label: localize(factTexts, row.id, 'label'),
      value: localize(factTexts, row.id, 'value'),
      evidence: evidence.get(row.id) ?? [],
    }),
  );
  const traitTexts = translationsById(
    database.prepare('SELECT trait_id, language, label FROM trait_translations ORDER BY trait_id, language').all(),
    'trait_id', ['label'],
  );
  const traits = childRows(
    database.prepare('SELECT id, entry_id, icon, position FROM traits ORDER BY entry_id, position').all(),
    'entry_id', (row) => ({ id: row.id, icon: row.icon, position: row.position, label: localize(traitTexts, row.id, 'label') }),
  );
  const traitLocationsById = new Map([...traits.entries()].flatMap(([entryId, entryTraits]) =>
    entryTraits.map((trait, index) => [trait.id, { entryId, index }])));
  const relationTexts = new Map(database.prepare(`SELECT relation_kind, direction, language, label
    FROM relation_type_translations ORDER BY relation_kind, direction, language`).all()
    .map((row) => [`${row.relation_kind}|${row.direction}|${row.language}`, row.label]));
  const relationRows = database.prepare(`SELECT link.id, link.position, link.direction,
      relation.id AS relation_id, relation.relation_kind, relation.source_entry_id, relation.target_entry_id,
      built_in.property_icon, built_in.tier, built_in.property_trait_id
    FROM entry_links AS link
    JOIN entry_relations AS relation ON relation.id = link.relation_id
    LEFT JOIN entry_built_in_enchantments AS built_in ON built_in.link_id = link.id
    ORDER BY link.position, link.id`).all();
  const links = childRows(relationRows.map((row) => ({
    ...row,
    entry_id: row.direction === 'forward' ? row.source_entry_id : row.target_entry_id,
  })).sort((a, b) => a.entry_id.localeCompare(b.entry_id) || a.position - b.position), 'entry_id', (row) => {
    const label = Object.fromEntries(languages.map((language) => [
      language,
      relationTexts.get(`${row.relation_kind}|${row.direction}|${language}`),
    ]));
    return {
      id: row.direction === 'forward' ? row.target_entry_id : row.source_entry_id,
      linkId: row.id,
      kind: row.relation_kind,
      direction: row.direction,
      position: row.position,
      label,
      ...(row.property_icon ? { builtInEnchantment: {
        tier: row.tier,
        propertyIcon: row.property_icon,
        propertyTraitIndex: traitLocationsById.get(row.property_trait_id)?.entryId === row.source_entry_id
          ? traitLocationsById.get(row.property_trait_id).index
          : undefined,
      } } : {}),
    };
  });
  const effectProfiles = new Map(database.prepare(`SELECT entry_id, player_availability, mob_availability,
      effect_relation, player_fact_id, mob_fact_id
    FROM enchantment_effect_profiles`).all().map((row) => [row.entry_id, {
    playerAvailability: row.player_availability,
    mobAvailability: row.mob_availability,
    effectRelation: row.effect_relation,
    playerFactId: row.player_fact_id,
    mobFactId: row.mob_fact_id,
  }]));
  const sources = childRows(
    database.prepare('SELECT id, entry_id, label, url, position FROM entry_sources ORDER BY entry_id, position').all(),
    'entry_id', (row) => ({ id: row.id, label: row.label, url: row.url, position: row.position }),
  );
  const iconAssets = database.prepare(`SELECT id, file, kind, source_page AS sourcePage,
      wiki_file_title AS wikiFileTitle, provenance
    FROM icon_assets ORDER BY id`).all();
  const iconRecipes = database.prepare(`SELECT id, base_role AS baseRole, overlay_role AS overlayRole,
      overlay_percent AS overlayPercent, frame_style AS frameStyle
    FROM icon_recipes ORDER BY id`).all();

  const catalog = {
    schemaVersion,
    categories: categories.map((category) => ({
      id: category.id,
      label: localize(categoryTexts, category.id, 'label'),
      icon: category.icon,
      position: category.position,
      ...(category.group_key ? { group: category.group_key } : {}),
    })),
    entries: entries.map((entry) => ({
      id: entry.id,
      category: entry.category_id,
      position: entry.position,
      name: localize(entryTexts, entry.id, 'name'),
      icon: entry.icon,
      badge: localize(entryTexts, entry.id, 'badge'),
      tone: entry.tone,
      implemented: entry.implemented === 1,
      seasonal: entry.seasonal === 1,
      descriptionStatus: entry.description_status,
      description: localize(entryTexts, entry.id, 'description'),
      facts: facts.get(entry.id) ?? [],
      traits: traits.get(entry.id) ?? [],
      links: links.get(entry.id) ?? [],
      sources: sources.get(entry.id) ?? [],
      ...(effectProfiles.has(entry.id) ? { enchantmentEffectProfile: effectProfiles.get(entry.id) } : {}),
    })),
    iconAssets,
    iconRecipes,
  };
  if (derivePresentation) {
    const entriesById = new Map(catalog.entries.map((entry) => [entry.id, entry]));
    for (const entry of catalog.entries) entry.presentation = deriveCatalogPresentation(entry, entriesById);
  }
  return catalog;
}

export function loadCatalog(path = databaseFile, options = {}) {
  let database;
  try {
    database = new DatabaseSync(path, { readOnly: true, enableForeignKeyConstraints: true });
    return readDatabase(database, options);
  } catch (error) {
    throw new Error(`讀取圖鑑資料庫失敗：${error.message}`, { cause: error });
  } finally {
    database?.close();
  }
}

export function readCatalogFromDatabase(database, options = {}) {
  if (!database || typeof database.prepare !== 'function') throw new TypeError('需要開啟中的 SQLite DatabaseSync 連線。');
  return readDatabase(database, options);
}

export function collectCatalogViolations(catalog, assets, { relationIdByLinkId = new Map() } = {}) {
  const violations = [];
  const seen = new Set();
  const categories = Array.isArray(catalog?.categories) ? catalog.categories : [];
  const entries = Array.isArray(catalog?.entries) ? catalog.entries : [];
  const iconAssets = Array.isArray(catalog?.iconAssets) ? catalog.iconAssets : [];
  const iconRecipes = Array.isArray(catalog?.iconRecipes) ? catalog.iconRecipes : [];
  const assetFiles = assets instanceof Set ? assets : new Set(Array.isArray(assets) ? assets : []);
  const categoryIds = new Set(categories.map((category) => category?.id));
  const entryIds = new Set(entries.map((entry) => entry?.id));
  const entriesById = new Map(entries.filter((entry) => entry && typeof entry === 'object').map((entry) => [entry.id, entry]));
  const iconById = new Map(iconAssets.filter((asset) => asset && typeof asset === 'object').map((asset) => [asset.id, asset]));
  const sourcesById = new Map(entries.flatMap((entry) => (Array.isArray(entry?.sources)
    ? entry.sources.filter((source) => source && typeof source === 'object').map((source) => [source.id, entry.id])
    : [])));

  const contextForEntry = (entry) => ({
    entryId: typeof entry?.id === 'string' ? entry.id : null,
    entryName: entry?.name && typeof entry.name === 'object' ? {
      'zh-Hant': typeof entry.name['zh-Hant'] === 'string' ? entry.name['zh-Hant'] : null,
      en: typeof entry.name.en === 'string' ? entry.name.en : null,
    } : null,
    category: typeof entry?.category === 'string' ? entry.category : null,
  });
  const add = (context, details) => {
    const record = {
      kind: 'violation',
      entryId: context?.entryId ?? null,
      entryName: context?.entryName ?? null,
      category: context?.category ?? null,
      table: details.table ?? null,
      rowKey: details.rowKey ?? null,
      fieldPath: details.fieldPath,
      rule: details.rule,
      reason: details.reason,
      message: details.message,
    };
    const key = JSON.stringify([record.entryId, record.table, record.rowKey, record.fieldPath, record.rule, record.reason],
      (_name, value) => typeof value === 'bigint' ? value.toString() : value);
    if (!seen.has(key)) {
      seen.add(key);
      violations.push(record);
    }
  };
  const addLocalized = (context, value, { fieldPath, table, parentKey, parentId, rowKey: localizedRowKey, rule, message }) => {
    const rowKey = localizedRowKey ?? { [parentKey]: parentId ?? null };
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      add(context, {
        table,
        rowKey,
        fieldPath,
        rule,
        reason: '雙語欄位必須是包含繁體中文與英文的物件。',
        message,
      });
      return;
    }
    for (const language of languages) {
      if (!validCatalogText(value[language])) {
        add(context, {
          table,
          rowKey: { ...rowKey, language },
          fieldPath: `${fieldPath}.${language}`,
          rule,
          reason: `${language} 翻譯必須為非空單行文字，無多餘空白或控制字元。`,
          message,
        });
      }
    }
  };
  const hasIcon = (id) => {
    const asset = iconById.get(id);
    return Boolean(asset && typeof asset.file === 'string' && assetFiles.has(asset.file));
  };

  if (!Array.isArray(catalog?.categories) || !Array.isArray(catalog?.entries)
    || !Array.isArray(catalog?.iconAssets) || !Array.isArray(catalog?.iconRecipes)) {
    add(null, {
      fieldPath: 'catalog',
      rule: 'catalog.shape',
      reason: 'catalog 必須包含 categories、entries、iconAssets 與 iconRecipes 陣列。',
      message: '圖鑑需有分類及條目，且識別碼不得重複。',
    });
  }
  if (!categories.length || !entries.length || categoryIds.size !== categories.length || entryIds.size !== entries.length
    || iconById.size !== iconAssets.length) {
    add(null, {
      fieldPath: 'catalog.identifiers',
      rule: 'catalog.identifiers.unique',
      reason: '圖鑑必須有分類與條目，且分類、條目及圖標識別碼不可重複。',
      message: '圖鑑需有分類及條目，且識別碼不得重複。',
    });
  }

  for (const category of categories) {
    const context = { entryId: null, entryName: null, category: category?.id ?? null };
    const message = `無效分類或圖標：${category?.id}`;
    if (!isId(category?.id)) add(context, {
      table: 'categories', rowKey: { id: category?.id ?? null }, fieldPath: 'id',
      rule: 'category.id', reason: '分類 ID 必須符合小寫連字號格式。', message,
    });
    if (category?.group && category.group !== 'equipment') add(context, {
      table: 'categories', rowKey: { id: category?.id ?? null }, fieldPath: 'group',
      rule: 'category.group', reason: '分類群組只能是 equipment 或空值。', message,
    });
    if (!validCategoryGroup(category?.id, category?.group)) add(context, {
      table: 'categories', rowKey: { id: category?.id ?? null }, fieldPath: 'group',
      rule: 'category.group_membership', reason: '只有近戰、遠程、盔甲與神器納入全部裝備。', message,
    });
    if (!isLocalized(category?.label)) addLocalized(context, category?.label, {
      fieldPath: 'label', table: 'category_translations', parentKey: 'category_id', parentId: category?.id,
      rule: 'category.label.translation', message,
    });
    if (!hasIcon(category?.icon)) add(context, {
      table: 'categories', rowKey: { id: category?.id ?? null }, fieldPath: 'icon',
      rule: 'category.icon', reason: '分類圖標必須指向已登錄且存在的素材。', message,
    });
  }

  for (const asset of iconAssets) {
    const message = `圖標登錄無效：${asset?.id}`;
    const rowKey = { id: asset?.id ?? null };
    if (!isId(asset?.id)) add(null, {
      table: 'icon_assets', rowKey, fieldPath: 'id', rule: 'icon.id', reason: '圖標 ID 必須符合小寫連字號格式。', message,
    });
    if (typeof asset?.file !== 'string' || !asset.file || !assetFiles.has(asset.file)) add(null, {
      table: 'icon_assets', rowKey, fieldPath: 'file', rule: 'icon.file.exists', reason: '圖標檔案必須已登錄且存在於 assets/。', message,
    });
    if (!validIconFile(asset)) add(null, {
      table: 'icon_assets', rowKey, fieldPath: 'file', rule: 'icon.file.png', reason: '圖標檔名必須安全且符合 PNG/WebP 用途規定。', message,
    });
    if (!supportedIconKinds.has(asset?.kind)) add(null, {
      table: 'icon_assets', rowKey, fieldPath: 'kind', rule: 'icon.kind', reason: '圖標種類不在允許清單中。', message,
    });
    if (!validPlaceholderIcon(asset?.id, asset?.kind, asset?.provenance, asset?.wikiFileTitle)) add(null, {
      table: 'icon_assets', rowKey, fieldPath: 'wikiFileTitle', rule: 'icon.placeholder',
      reason: 'placeholder 必須重用 Wiki 指定的未知物品圖標。', message,
    });
    if (!['wiki', 'game', 'unknown'].includes(asset?.provenance)) add(null, {
      table: 'icon_assets', rowKey, fieldPath: 'provenance', rule: 'icon.provenance', reason: '圖標來源性質不在允許清單中。', message,
    });
    if ((asset?.provenance === 'wiki' || asset?.sourcePage != null) && !validHttpsUrl(asset?.sourcePage)) add(null, {
      table: 'icon_assets', rowKey, fieldPath: 'sourcePage', rule: 'icon.wiki.source', reason: '來源頁面必須為有效 HTTPS URL。', message,
    });
    if ((asset?.provenance === 'wiki' || asset?.wikiFileTitle != null) && !validWikiFileTitle(asset?.wikiFileTitle)) add(null, {
      table: 'icon_assets', rowKey, fieldPath: 'wikiFileTitle', rule: 'icon.wiki.file_title', reason: '來源檔名必須為非空 File: 頁名。', message,
    });
  }
  if (!validIconRecipes(iconRecipes)) add(null, {
    table: 'icon_recipes', rowKey: null, fieldPath: 'iconRecipes', rule: 'icon.recipe',
    reason: '內建附魔圖標配方不符合必要 ID、角色或比例。', message: '內建附魔圖標配方無效。',
  });

  for (const entry of entries) {
    const context = contextForEntry(entry);
    const rowKey = { id: entry?.id ?? null };
    const message = `條目缺少必要欄位或圖標：${entry?.id}`;
    if (!isId(entry?.id)) add(context, {
      table: 'entries', rowKey, fieldPath: 'id', rule: 'entry.id', reason: '條目 ID 必須符合小寫連字號格式。', message,
    });
    if (!Number.isSafeInteger(entry?.position) || entry.position < 0) add(context, {
      table: 'entries', rowKey, fieldPath: 'position', rule: 'entry.position',
      reason: '條目 position 必須為非負整數。', message,
    });
    if (!categoryIds.has(entry?.category)) add(context, {
      table: 'entries', rowKey, fieldPath: 'category', rule: 'entry.category', reason: '條目分類必須存在。', message,
    });
    for (const field of ['name', 'description', 'badge']) {
      if (!isLocalized(entry?.[field])) addLocalized(context, entry?.[field], {
        fieldPath: field, table: 'entry_translations', parentKey: 'entry_id', parentId: entry?.id,
        rule: `entry.${field}.translation`, message,
      });
    }
    if (entry?.category === 'enchantments') for (const language of languages) {
      if (!validEnchantmentDescriptionFormat(language, entry?.description?.[language])) add(context, {
        table: 'entry_translations', rowKey: { entry_id: entry?.id, language }, fieldPath: 'description',
        rule: 'enchantment.description.format', reason: '附魔說明須符合該語言的標點與數量格式。',
        message: `附魔說明格式錯誤：${entry?.id} / ${language}`,
      });
      if (!validEnchantmentDescriptionSource(entry.id, language, entry.description?.[language])) add(context, {
        table: 'entry_translations', rowKey: { entry_id: entry.id, language }, fieldPath: 'description',
        rule: 'enchantment.description.source', reason: '附魔說明必須符合固定來源及已審定的格式修正。',
        message: `附魔說明與來源不符：${entry.id} / ${language}`,
      });
    }
    if (!hasIcon(entry?.icon)) add(context, {
      table: 'entries', rowKey, fieldPath: 'icon', rule: 'entry.icon', reason: '條目圖標必須指向已登錄且存在的素材。', message,
    });
    if (!validEntryIconKind(entry?.category, iconById.get(entry?.icon)?.kind)) add(context, {
      table: 'entries', rowKey, fieldPath: 'icon', rule: 'entry.icon.kind',
      reason: '條目圖標種類必須符合分類，或使用已登錄 placeholder。', message,
    });
    if (!supportedTones.has(entry?.tone)) add(context, {
      table: 'entries', rowKey, fieldPath: 'tone', rule: 'entry.tone', reason: '條目 tone 必須是 steel、gold 或 violet。', message,
    });
    if (typeof entry?.implemented !== 'boolean') add(context, {
      table: 'entries', rowKey, fieldPath: 'implemented', rule: 'entry.implemented', reason: 'implemented 必須是布林值。', message,
    });
    if (typeof entry?.seasonal !== 'boolean') add(context, {
      table: 'entries', rowKey, fieldPath: 'seasonal', rule: 'entry.seasonal', reason: 'seasonal 必須是布林值。', message,
    });
    if (!['source', 'placeholder', 'unknown'].includes(entry?.descriptionStatus)) add(context, {
      table: 'entries', rowKey, fieldPath: 'descriptionStatus', rule: 'entry.description_status', reason: '說明狀態不在允許清單中。', message,
    });

    const facts = Array.isArray(entry?.facts) ? entry.facts : [];
    const traits = Array.isArray(entry?.traits) ? entry.traits : [];
    const links = Array.isArray(entry?.links) ? entry.links : [];
    if (!Array.isArray(entry?.facts)) add(context, {
      table: 'facts', rowKey, fieldPath: 'facts', rule: 'entry.facts.array', reason: 'facts 必須是陣列。',
      message: `條目的固定特性、事實或關聯無效：${entry?.id}`,
    });
    if (!Array.isArray(entry?.traits)) add(context, {
      table: 'traits', rowKey, fieldPath: 'traits', rule: 'entry.traits.array', reason: 'traits 必須是陣列。',
      message: `條目的固定特性、事實或關聯無效：${entry?.id}`,
    });
    if (!Array.isArray(entry?.links)) add(context, {
      table: 'entry_links', rowKey, fieldPath: 'links', rule: 'entry.links.array', reason: 'links 必須是陣列。',
      message: `條目的固定特性、事實或關聯無效：${entry?.id}`,
    });

    facts.forEach((fact, factIndex) => {
      const factRowKey = { id: fact?.id ?? null };
      const factMessage = `條目的固定特性、事實或關聯無效：${entry?.id}`;
      if (!isSemanticKey(fact?.semanticKey)) add(context, {
        table: 'facts', rowKey: factRowKey, fieldPath: `facts[${factIndex}].semanticKey`, rule: 'fact.semantic_key',
        reason: 'fact semanticKey 格式無效。', message: factMessage,
      });
      if (!['source', 'inference', 'unknown'].includes(fact?.claimOrigin)) add(context, {
        table: 'facts', rowKey: factRowKey, fieldPath: `facts[${factIndex}].claimOrigin`, rule: 'fact.claim_origin',
        reason: 'fact claimOrigin 不在允許清單中。', message: factMessage,
      });
      if (!['unmarked', 'verify', 'unknown'].includes(fact?.wikiStatus)) add(context, {
        table: 'facts', rowKey: factRowKey, fieldPath: `facts[${factIndex}].wikiStatus`, rule: 'fact.wiki_status',
        reason: 'fact wikiStatus 不在允許清單中。', message: factMessage,
      });
      for (const field of ['label', 'value']) {
        if (!isLocalized(fact?.[field])) addLocalized(context, fact?.[field], {
          fieldPath: `facts[${factIndex}].${field}`, table: 'fact_translations', parentKey: 'fact_id', parentId: fact?.id,
          rule: `fact.${field}.translation`, message: factMessage,
        });
      }
      for (const language of languages) if (!validFactLabelFormat(fact?.semanticKey, language, fact?.label?.[language])) add(context, {
        table: 'fact_translations', rowKey: { fact_id: fact?.id ?? null, language }, fieldPath: 'label',
        rule: 'fact.label.format', reason: '已定義的 semantic key 必須使用一致的雙語標籤。', message: factMessage,
      });
      if (!Array.isArray(fact?.evidence)) add(context, {
        table: 'fact_evidence', rowKey: { fact_id: fact?.id ?? null }, fieldPath: `facts[${factIndex}].evidence`,
        rule: 'fact.evidence.array', reason: 'fact evidence 必須是陣列。', message: factMessage,
      });
      (Array.isArray(fact?.evidence) ? fact.evidence : []).forEach((item, evidenceIndex) => {
        if (sourcesById.get(item?.id) !== entry?.id || !['context', 'supports', 'conflicts'].includes(item?.relation)) add(context, {
          table: 'fact_evidence', rowKey: { fact_id: fact?.id ?? null, source_id: item?.id ?? null, relation: item?.relation ?? null },
          fieldPath: `facts[${factIndex}].evidence[${evidenceIndex}]`, rule: 'fact.evidence.reference',
          reason: 'fact evidence 必須指向同一條目的來源，且關係須為 context、supports 或 conflicts。', message: factMessage,
        });
      });
    });

    traits.forEach((trait, traitIndex) => {
      const traitMessage = `條目的固定特性、事實或關聯無效：${entry?.id}`;
      if (!isLocalized(trait?.label)) addLocalized(context, trait?.label, {
        fieldPath: `traits[${traitIndex}].label`, table: 'trait_translations', parentKey: 'trait_id', parentId: trait?.id,
        rule: 'trait.label.translation', message: traitMessage,
      });
      if (!hasIcon(trait?.icon)) add(context, {
        table: 'traits', rowKey: { id: trait?.id ?? null }, fieldPath: `traits[${traitIndex}].icon`,
        rule: 'trait.icon', reason: '固有效果圖標必須指向已登錄且存在的素材。', message: traitMessage,
      });
      if (!validTraitIconKind(iconById.get(trait?.icon)?.kind)) add(context, {
        table: 'traits', rowKey: { id: trait?.id ?? null }, fieldPath: `traits[${traitIndex}].icon`,
        rule: 'trait.icon.kind', reason: '固定特性圖標種類必須為 built-in-property。',
        message: `固定特性圖標種類必須為 built-in-property：${entry?.id} / trait ${trait?.id}`,
      });
    });

    links.forEach((relation, linkIndex) => {
      const linkMessage = `條目的固定特性、事實或關聯無效：${entry?.id}`;
      if (!isLocalized(relation?.label)) addLocalized(context, relation?.label, {
        fieldPath: `links[${linkIndex}].label`, table: 'relation_type_translations',
        parentKey: 'relation_kind', parentId: relation?.kind, rule: 'link.label.translation', message: linkMessage,
        rowKey: { relation_kind: relation?.kind ?? null, direction: relation?.direction ?? null },
      });
      const relationId = relationIdByLinkId.get(relation?.linkId);
      const relationRowKey = Number.isSafeInteger(relationId) ? { id: relationId } : null;
      const relationTable = relationRowKey ? 'entry_relations' : null;
      if (!entryIds.has(relation?.id)) add(context, {
        table: relationTable, rowKey: relationRowKey, fieldPath: `links[${linkIndex}].id`,
        rule: 'link.target', reason: '關聯目標條目必須存在。', message: linkMessage,
      });
      if (!supportedRelationKinds.has(relation?.kind)) add(context, {
        table: relationTable, rowKey: relationRowKey, fieldPath: `links[${linkIndex}].kind`,
        rule: 'link.kind', reason: '關聯種類不在允許清單中。', message: linkMessage,
      });
    });

    for (const fact of facts) {
      if (fact?.claimOrigin === 'source' && Array.isArray(fact.evidence)
        && !fact.evidence.some((item) => item?.relation === 'supports')) add(context, {
        table: 'facts', rowKey: { id: fact?.id ?? null }, fieldPath: `facts[id=${fact?.id ?? 'null'}].evidence`,
        rule: 'fact.source.supports', reason: 'source 主張至少需要一筆 supports 證據。',
        message: `來源主張缺少支持證據：${entry?.id} / fact ${fact?.id}`,
      });
    }

    const linkPositions = new Set();
    const builtInTraitIndexes = new Set();
    links.forEach((relation, linkIndex) => {
      const relationId = relationIdByLinkId.get(relation?.linkId);
      const relationRowKey = Number.isSafeInteger(relationId) ? { id: relationId } : null;
      const relationTable = relationRowKey ? 'entry_relations' : null;
      if (linkPositions.has(relation?.position)) add(context, {
        table: 'entry_links', rowKey: { id: relation?.linkId ?? null }, fieldPath: `links[${linkIndex}].position`,
        rule: 'link.position.unique', reason: '同一條目內的關聯排序不得重複。',
        message: `關聯排序重複：${entry?.id} @ ${relation?.position}`,
      });
      linkPositions.add(relation?.position);
      const target = entriesById.get(relation?.id);
      const endpointsValid = target && (relation?.kind === 'base_variant'
        ? supportedGearCategories.has(entry?.category) && supportedGearCategories.has(target.category)
        : (supportedGearCategories.has(entry?.category) && target.category === 'enchantments')
          || (entry?.category === 'enchantments' && supportedGearCategories.has(target.category)));
      if (!endpointsValid) add(context, {
        table: relationTable, rowKey: relationRowKey, fieldPath: `links[${linkIndex}]`,
        rule: 'link.endpoints', reason: '關聯種類與來源、目標分類不相容。',
        message: `關聯端點種類錯誤：${entry?.id} → ${relation?.id} (${relation?.kind})`,
      });
      const weaponEnchantmentLink = Boolean(target && ['equipment', 'ranged'].includes(entry?.category)
        && target.category === 'enchantments');
      const metadata = relation?.builtInEnchantment;
      const propertyTrait = metadata && Array.isArray(entry?.traits) ? entry.traits[metadata.propertyTraitIndex] : null;
      if (weaponEnchantmentLink !== Boolean(metadata)
        || (metadata && (!['regular-bullet', 'unique-bullet'].includes(metadata.propertyIcon)
          || !(metadata.tier === null || Number.isInteger(metadata.tier) && metadata.tier >= 1 && metadata.tier <= 3)
          || !Number.isInteger(metadata.propertyTraitIndex) || !propertyTrait
          || propertyTrait.icon !== metadata.propertyIcon || builtInTraitIndexes.has(metadata.propertyTraitIndex)))) add(context, {
        table: 'entry_built_in_enchantments', rowKey: { link_id: relation?.linkId ?? null },
        fieldPath: `links[${linkIndex}].builtInEnchantment`, rule: 'link.built_in_enchantment',
        reason: '武器內建附魔標記、階級、Bullet 圖標或特性索引無效。',
        message: `武器內建附魔標記無效：${entry?.id} → ${relation?.id}`,
      });
      if (metadata) builtInTraitIndexes.add(metadata.propertyTraitIndex);
    });

    const sources = Array.isArray(entry?.sources) ? entry.sources : [];
    if (!sources.length) add(context, {
      table: 'entry_sources', rowKey: { entry_id: entry?.id ?? null }, fieldPath: 'sources', rule: 'entry.sources.required',
      reason: '每筆條目至少需要一筆 HTTPS 來源。', message: `條目需提供 HTTPS 來源：${entry?.id}`,
    });
    sources.forEach((source, sourceIndex) => {
      const validHttps = validHttpsUrl(source?.url);
      if (!validCatalogText(source?.label) || !validHttps) add(context, {
        table: 'entry_sources', rowKey: { id: source?.id ?? null }, fieldPath: `sources[${sourceIndex}]`,
        rule: 'entry.source.https', reason: '來源需要非空標籤與 HTTPS URL。', message: `條目需提供 HTTPS 來源：${entry?.id}`,
      });
    });

    const profile = entry?.enchantmentEffectProfile;
    if (entry?.category === 'enchantments') {
      const factById = new Map(facts.map((fact) => [fact?.id, fact]));
      if (!profile || !['available', 'unavailable', 'unknown'].includes(profile.playerAvailability)
        || !['available', 'unavailable', 'unknown'].includes(profile.mobAvailability)
        || !['same', 'different', 'unknown'].includes(profile.effectRelation)
        || (profile.playerFactId !== null && factById.get(profile.playerFactId)?.semanticKey !== 'player_effect')
        || (profile.mobFactId !== null && factById.get(profile.mobFactId)?.semanticKey !== 'mob_effect')
        || (profile.effectRelation === 'same' && (!profile.playerFactId || !profile.mobFactId))) add(context, {
        table: 'enchantment_effect_profiles', rowKey: { entry_id: entry?.id ?? null }, fieldPath: 'enchantmentEffectProfile',
        rule: 'enchantment.profile', reason: '附魔效果可用性、關係或 fact 參照無效。',
        message: `附魔效果結構無效：${entry?.id}`,
      });
    } else if (profile) add(context, {
      table: 'enchantment_effect_profiles', rowKey: { entry_id: entry?.id ?? null }, fieldPath: 'enchantmentEffectProfile',
      rule: 'enchantment.profile.unexpected', reason: '非附魔條目不可有附魔效果 profile。',
      message: `非附魔條目不可有附魔效果 profile：${entry?.id}`,
    });
  }
  return violations;
}

export function validateCatalog(catalog, assets) {
  const [violation] = collectCatalogViolations(catalog, assets);
  if (violation) throw new Error(violation.message);
}

export async function writeCatalogArtifacts(outputRoot, { assetsDirectory = assetDirectory, catalog = loadCatalog() } = {}) {
  const assets = new Set(await readdir(assetsDirectory));
  validateCatalog(catalog, assets);

  const rootPath = resolve(outputRoot instanceof URL ? fileURLToPath(outputRoot) : outputRoot);
  const dataPath = resolve(rootPath, 'data');
  if (!dataPath.startsWith(`${rootPath}${sep}`)) throw new Error('資料 JSON 輸出路徑超出指定目錄。');
  await ensureDirectory(dataPath);
  const detailsPath = join(dataPath, 'entries');
  await ensureDirectory(detailsPath);

  const index = {
    schemaVersion: 6,
    categories: catalog.categories,
    entries: catalog.entries.map(({ id, category, name, icon, badge, tone, implemented, seasonal }) => ({
      id, category, name, icon, badge, tone, implemented, seasonal,
    })),
    iconAssets: catalog.iconAssets,
    iconRecipes: catalog.iconRecipes,
  };
  await writeFile(join(dataPath, 'catalog-index.json'), `${JSON.stringify(index)}\n`, 'utf8');
  for (const entry of catalog.entries) {
    await writeFile(join(detailsPath, `${entry.id}.json`), `${JSON.stringify({ schemaVersion: 6, entry })}\n`, 'utf8');
  }
  return { categories: catalog.categories, entries: catalog.entries, iconAssets: catalog.iconAssets, iconRecipes: catalog.iconRecipes };
}

async function ensureDirectory(path) {
  try {
    const stats = await lstat(path);
    if (stats.isSymbolicLink() || !stats.isDirectory()) throw new Error(`輸出路徑必須是一般目錄：${path}`);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await mkdir(path, { recursive: true });
  }
}