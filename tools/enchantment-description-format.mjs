import { readFileSync } from 'node:fs';

// Reviewed editorial changes, preserving the pinned source verbatim.
// Only description cells are changed; facts and evidence remain untouched.
export const descriptionFormatChanges = Object.freeze([
  {
    "entry_id": "enigma-resonator",
    "language": "zh-Hant",
    "before": "依你持有的靈魂數量，有機率造成三倍傷害。",
    "after": "依你持有的靈魂數量，有機率造成 3 倍傷害。"
  },
  {
    "entry_id": "fire-aspect",
    "language": "en",
    "before": "Sets mobs on fire for three seconds, dealing damage over time.",
    "after": "Sets mobs on fire for 3 seconds, dealing damage over time."
  },
  {
    "entry_id": "freezing",
    "language": "en",
    "before": "Slows mobs after hit for three seconds.",
    "after": "Slows mobs after hit for 3 seconds."
  },
  {
    "entry_id": "pain-cycle",
    "language": "zh-Hant",
    "before": "攻擊會消耗生命並取得一層痛苦循環；累積 5 層後，痛苦會灌注至下一次攻擊。",
    "after": "攻擊會消耗生命並取得 1 層痛苦循環；累積 5 層後，痛苦會灌注至下一次攻擊。"
  },
  {
    "entry_id": "pain-cycle",
    "language": "en",
    "before": "Attacking drains your life to grant one stack of Pain Cycle. At 5 stacks, your pain is channeled into your next attack.",
    "after": "Attacking drains your life to grant 1 stack of Pain Cycle. At 5 stacks, your pain is channeled into your next attack."
  },
  {
    "entry_id": "poison-cloud",
    "language": "en",
    "before": "Has a 30% chance to summon a poison cloud that deals damage to enemies in an area for three seconds.",
    "after": "Has a 30% chance to summon a poison cloud that deals damage to enemies in an area for 3 seconds."
  },
  {
    "entry_id": "weakening",
    "language": "en",
    "before": "Your attacks decrease the attack damage of all nearby enemies for five seconds.",
    "after": "Your attacks decrease the attack damage of all nearby enemies for 5 seconds."
  },
  {
    "entry_id": "critical-hit",
    "language": "zh-Hant",
    "before": "有機率造成三倍傷害的暴擊。",
    "after": "有機率造成 3 倍傷害的暴擊。"
  },
  {
    "entry_id": "void-strike",
    "language": "en",
    "before": "Attacking a target applies a damage multiplier that rises steadily to a max level, then is removed",
    "after": "Attacking a target applies a damage multiplier that rises steadily to a max level, then is removed."
  },
  {
    "entry_id": "accelerate",
    "language": "en",
    "before": "Increases attack speed for each consecutive shot. Resets one second after the attack.",
    "after": "Increases attack speed for each consecutive shot. Resets 1 second after the attack."
  },
  {
    "entry_id": "burst-bowstring",
    "language": "en",
    "before": "Shoots nearby mobs when you roll, costing one arrow per roll. Projectiles deal 40% of a charged shot's damage.",
    "after": "Shoots nearby mobs when you roll, costing 1 arrow per roll. Projectiles deal 40% of a charged shot's damage."
  },
  {
    "entry_id": "fuse-shot",
    "language": "en",
    "before": "Every few shots has a timed charge that explodes one second after impact, dealing 100% damage to nearby mobs.",
    "after": "Every few shots has a timed charge that explodes 1 second after impact, dealing 100% damage to nearby mobs."
  },
  {
    "entry_id": "infinity",
    "language": "zh-Hant",
    "before": "射擊後有機率立即補回一支箭。",
    "after": "射擊後有機率立即補回 1 支箭。"
  },
  {
    "entry_id": "multishot",
    "language": "zh-Hant",
    "before": "有機率一次射出五支箭。",
    "after": "有機率一次射出 5 支箭。"
  },
  {
    "entry_id": "multishot",
    "language": "en",
    "before": "Grants the chance to fire five arrows at once.",
    "after": "Grants the chance to fire 5 arrows at once."
  },
  {
    "entry_id": "chain-reaction",
    "language": "zh-Hant",
    "before": "有機率在命中時向四面八方射出五支箭。",
    "after": "有機率在命中時向四面八方射出 5 支箭。"
  },
  {
    "entry_id": "chain-reaction",
    "language": "en",
    "before": "Has a chance to fire five arrows in all directions on impact.",
    "after": "Has a chance to fire 5 arrows in all directions on impact."
  },
  {
    "entry_id": "overcharge",
    "language": "zh-Hant",
    "before": "持續按住遠程攻擊可讓弓蓄力至雙倍、三倍或四倍，並逐步提高傷害。",
    "after": "持續按住遠程攻擊可讓弓蓄力至 2 倍、3 倍或 4 倍，並逐步提高傷害。"
  },
  {
    "entry_id": "tempo-theft",
    "language": "en",
    "before": "Steals a small amount of a mob's movement speed and gives it to you for four seconds.",
    "after": "Steals a small amount of a mob's movement speed and gives it to you for 4 seconds."
  },
  {
    "entry_id": "electrified",
    "language": "zh-Hant",
    "before": "翻滾時以閃電擊中附近兩名敵人並造成傷害。",
    "after": "翻滾時以閃電擊中附近 2 名敵人並造成傷害。"
  },
  {
    "entry_id": "electrified",
    "language": "en",
    "before": "Rolling zaps two nearby enemies with lightning bolts, dealing damage.",
    "after": "Rolling zaps 2 nearby enemies with lightning bolts, dealing damage."
  },
  {
    "entry_id": "explorer",
    "language": "en",
    "before": "For every one hundred blocks explored on the map, you regain a small amount of health.",
    "after": "For every 100 blocks explored on the map, you regain a small amount of health."
  },
  {
    "entry_id": "fire-trail",
    "language": "en",
    "before": "Rolling creates a trail of fire behind you, which deals damage to mobs for four seconds.",
    "after": "Rolling creates a trail of fire behind you, which deals damage to mobs for 4 seconds."
  },
  {
    "entry_id": "rush",
    "language": "en",
    "before": "Increases movement speed for one second after taking damage.",
    "after": "Increases movement speed for 1 second after taking damage."
  },
  {
    "entry_id": "shadow-surge",
    "language": "en",
    "before": "Mobs defeated while in Shadow Form grant extra souls",
    "after": "Mobs defeated while in Shadow Form grant extra souls."
  },
  {
    "entry_id": "swiftfooted",
    "language": "en",
    "before": "Rolling makes you move faster for three seconds.",
    "after": "Rolling makes you move faster for 3 seconds."
  },
  {
    "entry_id": "chilling",
    "language": "en",
    "before": "Emits a blast every two seconds that reduces the movement and attack speed of nearby enemies for one second.",
    "after": "Emits a blast every 2 seconds that reduces the movement and attack speed of nearby enemies for 1 second."
  },
  {
    "entry_id": "gravity-pulse",
    "language": "en",
    "before": "A blast occurs every three seconds that pulls nearby enemies towards you.",
    "after": "A blast occurs every 3 seconds that pulls nearby enemies towards you."
  },
  {
    "entry_id": "jungle-poison",
    "language": "en",
    "before": "Inflicts Poison",
    "after": "Inflicts Poison."
  },
  {
    "entry_id": "reliable-ricochet",
    "language": "zh-Hant",
    "before": "蓄力箭會在怪物之間彈射，最多命中三次。",
    "after": "蓄力箭會在怪物之間彈射，最多命中 3 次。"
  },
  {
    "entry_id": "reliable-ricochet",
    "language": "en",
    "before": "Hits Multiple targets when charged",
    "after": "Hits Multiple targets when charged."
  },
  {
    "entry_id": "shadow-shot",
    "language": "en",
    "before": "Chance of Shadow Form on kills",
    "after": "Chance of Shadow Form on kills."
  },
  {
    "entry_id": "emerald-shield",
    "language": "en",
    "before": "Brief damage immunity when collects an emerald",
    "after": "Brief damage immunity when collects an emerald."
  }
].map(Object.freeze));

const sourceRoster = JSON.parse(readFileSync(new URL('../tests/fixtures/wiki-enchantment-roster.json', import.meta.url), 'utf8'));
const sourceById = new Map(sourceRoster.entries.map(row => [row.id, row.description]));

export function pinnedEnchantmentDescription(id, language) {
  return sourceById.get(id)?.[language];
}

export function validEnchantmentDescriptionSource(id, language, value) {
  const original = pinnedEnchantmentDescription(id, language);
  return typeof original === 'string' && value === expectedEnchantmentDescription(id, language, original);
}

// Independently derive the permitted editorial delta from pinned source text.
// The manifest is an assertion of the result, never the authority for the target.
const digits = Object.freeze({一:'1',二:'2',兩:'2',三:'3',四:'4',五:'5',雙:'2',one:'1',two:'2',three:'3',four:'4',five:'5','one hundred':'100'});
export function deriveEnchantmentDescription(language, original) {
  if (typeof original !== 'string') throw new TypeError('Expected pinned description text');
  if (language === 'zh-Hant') {
    return original.replace(/(?<![第一二兩三四五六七八九十百千])([一二兩三四五雙])(?=支|名|層|倍|次)/gu,
      (match, numeral, offset, text) => {
        if (numeral === '一' && text[offset + 1] === '次') return match;
        return (offset > 0 && /[\p{Script=Han}]/u.test(text[offset - 1]) ? ' ' : '') + digits[numeral] + ' ';
      });
  }
  if (language === 'en') {
    const formatted = original.replace(/\b(one hundred|one|two|three|four|five)(?= (?:seconds?|arrows?|stacks?|blocks?|nearby enemies)\b)/g,
      (_, numeral) => digits[numeral]);
    return formatted.endsWith('.') ? formatted : formatted + '.';
  }
  throw new Error('Unknown description language: ' + language);
}

const byKey = new Map(descriptionFormatChanges.map(row => [row.entry_id + ':' + row.language, row]));
if (sourceRoster.entries.length !== 124 || sourceById.size !== 124 || byKey.size !== 33 || descriptionFormatChanges.length !== 33)
  throw new Error('Unexpected description roster or manifest size');
let verifiedChanges = 0;
for (const [id, descriptions] of sourceById) {
  for (const language of ['zh-Hant', 'en']) {
    const original = descriptions[language];
    const derived = deriveEnchantmentDescription(language, original);
    const row = byKey.get(id + ':' + language);
    if (row ? row.before !== original || row.after !== derived || original === derived : original !== derived)
      throw new Error('Description manifest differs from independent formatting: ' + id + ':' + language);
    if (row) verifiedChanges++;
  }
}
if (verifiedChanges !== byKey.size) throw new Error('Unknown description manifest identity');

export function originalEnchantmentDescription(id, language, value) {
  const row = byKey.get(id + ':' + language);
  return row && value === row.after ? row.before : value;
}

export function expectedEnchantmentDescription(id, language, original) {
  const pinned = pinnedEnchantmentDescription(id, language);
  return typeof pinned === 'string' && original === pinned ? deriveEnchantmentDescription(language, pinned) : original;
}
