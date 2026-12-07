export function validHttpsUrl(value) {
  if (typeof value !== 'string' || !/^https:\/\/[^/?#\s\\]+(?:[/?#]|$)/.test(value)
    || /[\s\\\x00-\x1f\x7f]/u.test(value) || /%(?![0-9a-f]{2})/i.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && Boolean(url.hostname) && !url.username && !url.password;
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return false;
  }
}

export function validWikiFileTitle(value) {
  return typeof value === 'string' && value.trim() === value
    && /^File:\S(?:[^\x00-\x1f\x7f]*\S)?$/u.test(value);
}

// Category membership and icon roles are semantic format constraints, not text style.
const categoryIconKinds = new Map([
  ['equipment', 'equipment'], ['ranged', 'equipment'], ['armor', 'equipment'],
  ['artifacts', 'artifact'], ['enchantments', 'enchantment'],
  ['consumables', 'consumable'], ['other-items', 'consumable'],
]);
const equipmentCategories = new Set(['equipment', 'ranged', 'armor', 'artifacts']);

export function validCategoryGroup(category, group) {
  if (!categoryIconKinds.has(category)) return group == null || group === 'equipment';
  return equipmentCategories.has(category) ? group === 'equipment' : group == null;
}

export function validEntryIconKind(category, kind) {
  const expected = categoryIconKinds.get(category);
  return expected === undefined || kind === expected || kind === 'placeholder';
}

export function validPlaceholderIcon(id, kind, provenance, wikiFileTitle) {
  if (id !== 'wiki-placeholder' && kind !== 'placeholder') return true;
  return id === 'wiki-placeholder' && kind === 'placeholder' && provenance === 'wiki'
    && wikiFileTitle === 'File:DungeonsMiscellaneousSprite ?.png';
}


export function validTraitIconKind(kind) {
  return kind === 'built-in-property';
}


// Catalog text is stored as one line, without layout whitespace or hidden controls.
// Never silently repair literal source fields.
export function validCatalogText(value) {
  return typeof value === 'string' && value.length > 0 && value === value.trim()
    && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|[^\S ]| {2,}/u.test(value);
}

// Quantitative counts in Chinese enchantment translations use Arabic digits.
// Ordinals (第二支), ordinary wording (下一次, 一次), and idioms are not rewritten.
const chineseCount = /(?<![第一二兩三四五六七八九十百千])(?:[一二兩三四五六七八九十百千]+|雙)(?:支|隻|名|個|秒|層|倍)|(?<![第一二兩三四五六七八九十百千])[二兩三四五六七八九十百千]+次/u;
const unspacedQuantity = /[\p{Script=Han}]\d|\d%?[\p{Script=Han}]/u;

// Explicit quantitative measurements/counts use digits; grammatical words
// such as "triple damage", "at once", and "with one" retain their wording.
const englishCount = /\b(?:one hundred|one|two|three|four|five|six|seven|eight|nine|ten)(?= (?:seconds?|arrows?|stacks?|blocks?|(?:nearby )?enemies|bees|times)\b)/iu;

export function validEnchantmentDescriptionFormat(language, value) {
  if (!validCatalogText(value)) return false;
  if (language === 'zh-Hant') {
    return /[^。！？]。$/.test(value) && !/[,;:!?()]/u.test(value)
      && !chineseCount.test(value) && !unspacedQuantity.test(value)
      && !/[，、；：] | [，、；：。]/u.test(value);
  }
  if (language === 'en') {
    return /^[A-Z0-9]/.test(value) && /[^.!?]\.$/.test(value)
      && !/[，。；：！？（）]/u.test(value) && !englishCount.test(value)
      && !/\s[,.!?;:]|\d %/u.test(value);
  }
  return false;
}

// Known semantic keys have a shared bilingual label, independent of entry.
const factLabels = new Map([
  ['type', ['類型', 'Type']],
  ['cooldown', ['冷卻時間', 'Cooldown']],
  ['fixed_effects', ['固定效果', 'Fixed effects']],
  ['missions_found_in', ['出現任務', 'Missions found in']],
  ['applicable_to', ['適用類別', 'Applicable to']],
  ['wiki_section', ['Wiki 分類', 'Wiki section']],
  ['audience', ['使用對象', 'Audience']],
  ['player_availability', ['英雄可用性', 'Hero availability']],
  ['player_effect', ['玩家效果', 'Player effect']],
  ['mob_availability', ['怪物可用性', 'Mob availability']],
  ['mob_effect', ['怪物效果', 'Mob effect']],
  ['evidence_confidence', ['查證可信度', 'Evidence confidence']],
  ['ranged_name', ['遠程名稱', 'Ranged name']],
]);

export function validFactLabelFormat(semanticKey, language, value) {
  const pair = factLabels.get(semanticKey);
  return ['zh-Hant', 'en'].includes(language) && (!pair || value === pair[language === 'zh-Hant' ? 0 : 1]);
}
