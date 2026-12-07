import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Script, runInNewContext } from 'node:vm';
import { createFileAppSource } from '../tools/file-app.mjs';
import { expectedEnchantmentDescription } from '../tools/enchantment-description-format.mjs';

const projectRoot = new URL('../', import.meta.url);
const readProjectFile = (path) => readFile(new URL(path, projectRoot), 'utf8');

test('HTML entry uses a classic loader with a self-contained file URL path', async () => {
  const html = await readProjectFile('index.html');
  assert.match(html, /<script\s+src="\.\/src\/loader\.js"\s+defer><\/script>/);
  assert.doesNotMatch(html, /<script[^>]+type="module"/);

  const loader = await readProjectFile('src/loader.js');
  assert.match(loader, /location\.protocol\s*===\s*['"]file:/);
  assert.match(loader, /\.\/src\/file-app\.js/);
  assert.match(loader, /import\(['"]\.\/wiki\.js['"]\)/);

  const appendedScripts = [];
  runInNewContext(loader, {
    location: { protocol: 'file:' },
    document: {
      createElement: (tag) => ({ tag }),
      head: { append: (script) => appendedScripts.push(script) },
      getElementById: () => null,
    },
    console,
  });
  assert.equal(appendedScripts.length, 1);
  assert.equal(appendedScripts[0].src, './src/file-app.js');
  appendedScripts[0].onerror();
  assert.equal(appendedScripts.length, 2, 'root index must fall back to its generated dist bundle');
  assert.equal(appendedScripts[1].src, './dist/src/file-app.js');

  const modules = Object.fromEntries(await Promise.all([
    ['routes', 'src/routes.mjs'],
    ['inventoryGrid', 'src/inventory-grid.mjs'],
    ['locale', 'src/locale.mjs'],
    ['iconAssets', 'src/icon-assets.mjs'],
    ['wiki', 'src/wiki.js'],
  ].map(async ([key, path]) => [key, await readProjectFile(path)])));
  const bundle = createFileAppSource({
    modules,
    catalog: { index: { schemaVersion: 6, categories: [], entries: [], iconAssets: [], iconRecipes: [] }, entries: {} },
  });
  assert.doesNotMatch(bundle, /\bimport\.meta\b|^\s*import\s/m);
  assert.match(bundle, /globalThis\.__WIKI_FILE_DATA__/);
  assert.doesNotThrow(() => new Script(bundle));
});


test('HTTP JSON and file bundle independently match every raw SQLite projected field', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { fileURLToPath } = await import('node:url');
  const { mkdtemp, rm, readdir } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { expectedCatalogProjection, contentDifferences } = await import('../tools/catalog-projection.mjs');
  const { writeCatalogArtifacts } = await import('../tools/catalog.mjs');
  const { validatePresentation } = await import('../tools/audit-catalog.mjs');
  const database = new DatabaseSync(fileURLToPath(new URL('content/catalog.sqlite', projectRoot)), { readOnly: true });
  let expected;
  try {
    const tables = database.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
    assert.equal(tables.length, 18);
    const raw = Object.fromEntries(tables.map(({ name }) => [name,
      database.prepare('SELECT * FROM "' + name.replaceAll('"', '""') + '"').all()]));
    expected = expectedCatalogProjection(raw);
  } finally {
    database.close();
  }
  const expectedIndex = { ...expected, entries: expected.entries.map(({ id, category, name, icon, badge, tone, implemented, seasonal }) =>
    ({ id, category, name, icon, badge, tone, implemented, seasonal })) };
  const byId = new Map(expected.entries.map(entry => [entry.id, entry]));
  const check = ({ index, entries }) => {
    assert.deepEqual(contentDifferences(expectedIndex, index), []);
    assert.deepEqual(Object.keys(entries).sort(), [...byId.keys()].sort());
    for (const [id, raw] of byId) {
      const { entry, schemaVersion, ...extra } = entries[id];
      assert.equal(schemaVersion, 6, id);
      assert.deepEqual(extra, {}, id);
      const { presentation, ...projected } = entry;
      assert.deepEqual(contentDifferences(raw, projected), [], id);
      assert.deepEqual(validatePresentation(raw, presentation, byId), [], id);
    }
  };
  const directory = await mkdtemp(join(tmpdir(), 'wiki-release-parity-'));
  try {
    await writeCatalogArtifacts(directory);
    const index = JSON.parse(await readFile(join(directory, 'data/catalog-index.json'), 'utf8'));
    const files = await readdir(join(directory, 'data/entries'));
    assert.deepEqual(files.sort(), [...byId.keys()].map(id => id + '.json').sort());
    const entries = Object.fromEntries(await Promise.all(files.map(async file => [
      file.slice(0, -5), JSON.parse(await readFile(join(directory, 'data/entries', file), 'utf8')),
    ])));
    const http = { index, entries };
    check(http);
    const modules = Object.fromEntries(await Promise.all([
      ['routes', 'src/routes.mjs'], ['inventoryGrid', 'src/inventory-grid.mjs'],
      ['locale', 'src/locale.mjs'], ['iconAssets', 'src/icon-assets.mjs'], ['wiki', 'src/wiki.js'],
    ].map(async ([key, path]) => [key, await readProjectFile(path)])));
    const bundle = createFileAppSource({ modules, catalog: http });
    const prefix = 'globalThis.__WIKI_FILE_DATA__ = ';
    assert.ok(bundle.startsWith(prefix));
    const end = bundle.indexOf('\n\n');
    assert.ok(end > prefix.length && bundle[end - 1] === ';');
    const embedded = JSON.parse(bundle.slice(prefix.length, end - 1));
    check(embedded);
    const fixture = async name => JSON.parse(await readProjectFile('tests/fixtures/' + name + '.json'));
    const [gear, enchantments, items, descriptions, artifacts, markers] = await Promise.all([
      'wiki-gear-roster', 'wiki-enchantment-roster', 'wiki-item-roster',
      'wiki-item-descriptions', 'wiki-artifact-descriptions', 'wiki-built-in-enchantment-markers',
    ].map(fixture));
    // Positive assertions only: absence from a fixture says nothing about an entry.
    for (const rows of [byId, ...[http, embedded].map(data =>
      new Map(Object.entries(data.entries).map(([id, wrapper]) => [id, wrapper.entry])))]) {
      const get = id => {
        assert.ok(rows.has(id), 'fixture entry missing: ' + id);
        return rows.get(id);
      };
      for (const record of [...gear.entries, ...enchantments.entries]) {
        const entry = get(record.id);
        for (const field of ['name', 'badge', 'implemented', 'seasonal', 'description', 'icon']) {
          if (!Object.hasOwn(record, field)) continue;
          const expected = field === 'description' && entry.category === 'enchantments'
            ? Object.fromEntries(['zh-Hant', 'en'].map(language => [language,
              expectedEnchantmentDescription(record.id, language, record.description[language])]))
            : record[field];
          assert.deepEqual(entry[field], expected, record.id + ':' + field);
        }
        if (entry.category === 'enchantments' && entry.presentation) {
          assert.equal(entry.presentation.wikiOriginals.find(row => row.key === 'description')?.value, record.description.en, record.id);
          assert.deepEqual(entry.presentation.formattedDescription, entry.description, record.id);
        }
        for (const source of record.sources ?? []) {
          assert.ok(entry.sources.some(actual => actual.label === source.label && actual.url === source.url), record.id + ':source');
        }
      }
      const rosterRows = (category, statuses) => {
        for (const [status, members] of Object.entries(statuses)) for (const [id] of members) {
          assert.equal(get(id).category, category, id);
          assert.equal(get(id).implemented, status === 'implemented', id);
        }
      };
      rosterRows('artifacts', items.artifacts);
      rosterRows('other-items', items['other-items']);
      for (const group of Object.values(items.consumables)) rosterRows('consumables', group);
      for (const record of descriptions.items) {
        assert.deepEqual(get(record.id).description, record.description, record.id);
        assert.ok(get(record.id).sources.some(source => source.url === record.source), record.id);
      }
      for (const [id, description] of Object.entries(artifacts)) {
        assert.equal(get(id).description.en, description.en, id);
        assert.equal(get(id).description['zh-Hant'], description['zh-Hant'], id);
      }
      const marker = key => {
        const [id, target] = key.split(':');
        const link = get(id).links.find(link => link.id === target && link.builtInEnchantment);
        assert.ok(link, key);
        return link.builtInEnchantment;
      };
      for (const key of markers.unranked) assert.equal(marker(key).tier, null, key);
      for (const [key, tier] of Object.entries(markers.tierOverrides)) assert.equal(marker(key).tier, tier, key);
      for (const key of markers.regularBullet) assert.equal(marker(key).propertyIcon, 'regular-bullet', key);
      for (const [key, position] of Object.entries(markers.propertyTraitPositions)) assert.equal(marker(key).propertyTraitIndex, position, key);
    }
    for (const source of [http, embedded]) {
      const mutations = [
        data => { data.entries['void-strike'].entry.description.en = data.entries['void-strike'].entry.description.en.slice(0, -1); },
        data => { data.entries['void-strike'].entry.presentation.wikiOriginals.find(row => row.key === 'description').value += '.'; },
        data => { data.entries['void-strike'].entry.presentation.formattedDescription.en += ' altered'; },
        data => { data.entries['shadow-shot'].entry.presentation.effects[0].displayValue.en = 'Altered.'; },
        data => { data.index.categories[0].label.en += ' altered'; },
        data => { data.index.iconAssets[0].file = 'altered.png'; },
        data => { Object.values(data.entries)[0].entry.name.en += ' altered'; },
        data => { Object.values(data.entries).find(x => x.entry.facts.length).entry.facts[0].value.en += ' altered'; },
        data => { Object.values(data.entries).find(x => x.entry.sources.length).entry.sources[0].url = 'https://example.org/altered'; },
        data => { Object.values(data.entries).find(x => x.entry.facts.some(f => f.evidence.length)).entry.facts.find(f => f.evidence.length).evidence[0].label += ' altered'; },
        data => { const link = Object.values(data.entries).find(x => x.entry.links.length).entry.links[0]; link.label.en += ' altered'; },
        data => { Object.values(data.entries).find(x => x.entry.traits.length).entry.traits[0].label.en += ' altered'; },
        data => { const profile = Object.values(data.entries).find(x => x.entry.enchantmentEffectProfile).entry.enchantmentEffectProfile; profile.effectRelation = profile.effectRelation === 'same' ? 'different' : 'same'; },
        data => { data.index.iconRecipes[0].overlayPercent += 1; },
        data => { const row = Object.values(data.entries)[0].entry; row.icon = data.index.iconAssets.find(asset => asset.id !== row.icon).id; },
        data => { const fact = Object.values(data.entries).find(x => x.entry.facts.some(f => f.evidence.length)).entry.facts.find(f => f.evidence.length); const evidence = fact.evidence[0]; evidence.relation = evidence.relation === 'supports' ? 'context' : 'supports'; },
        data => { const fact = Object.values(data.entries).find(x => x.entry.facts.some(f => f.evidence.length)).entry.facts.find(f => f.evidence.length); fact.evidence[0].url = 'https://example.org/wrong-evidence'; },
        data => { const asset = data.index.iconAssets.find(a => a.provenance === 'wiki'); asset.sourcePage = 'https://example.org/wrong-icon-source'; },
        data => { Object.values(data.entries).find(x => x.entry.presentation.related.length).entry.presentation.related[0].target.name.en += ' altered'; },
        data => { Object.values(data.entries).find(x => x.entry.presentation.traits.length).entry.presentation.traits[0].label.en += ' altered'; },
      ];
      for (const mutate of mutations) {
        const changed = structuredClone(source);
        mutate(changed);
        assert.throws(() => check(changed), assert.AssertionError);
      }
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});