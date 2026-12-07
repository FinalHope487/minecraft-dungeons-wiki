import { isDeepStrictEqual } from 'node:util';

const languages = ['zh-Hant', 'en'];
const ordered = rows => [...rows].sort((a,b) => a.position-b.position);
const idOrder = (a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

// Independent field mapping from the raw SQLite snapshot.
export function expectedCatalogProjection(raw) {
  const rows = table => raw[table] ?? [];
  const by = (table,key,value) => rows(table).filter(row => row[key] === value);
  const localized = (table,key,id,field) => Object.fromEntries(languages.map(lang =>
    [lang, by(table,key,id).find(row => row.language === lang)?.[field]]));
  const sources = new Map(rows('entry_sources').map(row => [row.id,row]));
  const relations = new Map(rows('entry_relations').map(row => [row.id,row]));
  const metadata = new Map(rows('entry_built_in_enchantments').map(row => [row.link_id,row]));
  const profiles = new Map(rows('enchantment_effect_profiles').map(row => [row.entry_id,row]));
  return {
    schemaVersion: 6,
    categories: ordered(rows('categories')).map(row => ({
      id: row.id, position: row.position, icon: row.icon,
      label: localized('category_translations','category_id',row.id,'label'),
      ...(row.group_key == null ? {} : {group:row.group_key}),
    })),
    entries: ordered(rows('entries')).map(row => {
      const traits = ordered(by('traits','entry_id',row.id)).map(t => ({
        id:t.id, icon:t.icon, position:t.position,
        label:localized('trait_translations','trait_id',t.id,'label'),
      }));
      const facts = ordered(by('facts','entry_id',row.id)).map(f => ({
        id:f.id, position:f.position, semanticKey:f.semantic_key, claimOrigin:f.claim_origin, wikiStatus:f.wiki_status,
        label:localized('fact_translations','fact_id',f.id,'label'),
        value:localized('fact_translations','fact_id',f.id,'value'),
        evidence:by('fact_evidence','fact_id',f.id).filter(ev=>sources.has(ev.source_id))
          .sort((a,b)=>sources.get(a.source_id).position-sources.get(b.source_id).position
            || (a.relation<b.relation?-1:a.relation>b.relation?1:0))
          .map(ev=>({id:ev.source_id,label:sources.get(ev.source_id).label,url:sources.get(ev.source_id).url,relation:ev.relation})),
      }));
      const links = ordered(rows('entry_links').filter(l=>{
        const r=relations.get(l.relation_id);
        return r && (l.direction==='forward'?r.source_entry_id:r.target_entry_id)===row.id;
      })).map(l=>{
        const r=relations.get(l.relation_id), m=metadata.get(l.id);
        return {id:l.direction==='forward'?r.target_entry_id:r.source_entry_id,linkId:l.id,
          kind:r.relation_kind,direction:l.direction,position:l.position,
          label:Object.fromEntries(languages.map(language=>[language,rows('relation_type_translations')
            .find(t=>t.relation_kind===r.relation_kind&&t.direction===l.direction&&t.language===language)?.label])),
          ...(m?{builtInEnchantment:{tier:m.tier,propertyIcon:m.property_icon,
            propertyTraitIndex:traits.findIndex(t=>t.id===m.property_trait_id)}}:{}),
        };
      });
      const p=profiles.get(row.id);
      return {id:row.id,category:row.category_id,position:row.position,
        name:localized('entry_translations','entry_id',row.id,'name'),
        badge:localized('entry_translations','entry_id',row.id,'badge'),
        description:localized('entry_translations','entry_id',row.id,'description'),
        icon:row.icon,tone:row.tone,implemented:row.implemented===1,seasonal:row.seasonal===1,
        descriptionStatus:row.description_status,facts,traits,links,
        sources:ordered(by('entry_sources','entry_id',row.id)).map(({id,label,url,position})=>({id,label,url,position})),
        ...(p?{enchantmentEffectProfile:{playerAvailability:p.player_availability,mobAvailability:p.mob_availability,
          effectRelation:p.effect_relation,playerFactId:p.player_fact_id,mobFactId:p.mob_fact_id}}:{}),
      };
    }),
    iconAssets:[...rows('icon_assets')].sort(idOrder).map(r=>({id:r.id,file:r.file,kind:r.kind,
      sourcePage:r.source_page,wikiFileTitle:r.wiki_file_title,provenance:r.provenance})),
    iconRecipes:[...rows('icon_recipes')].sort(idOrder).map(r=>({id:r.id,baseRole:r.base_role,
      overlayRole:r.overlay_role,overlayPercent:r.overlay_percent,frameStyle:r.frame_style})),
  };
}

// Exact own-key comparison, including absent vs undefined and nonfinite numbers.
export function contentDifferences(expected,actual,path='') {
  if (isDeepStrictEqual(expected,actual)) return [];
  if (expected!==null&&actual!==null&&typeof expected==='object'&&typeof actual==='object'
    &&Array.isArray(expected)===Array.isArray(actual)) {
    const differences=[];
    for (const key of new Set([...Object.keys(expected),...Object.keys(actual)])) {
      const next=Array.isArray(expected)?path+'['+key+']':(path?path+'.':'')+key;
      if (!Object.hasOwn(expected,key)||!Object.hasOwn(actual,key)) differences.push(next);
      else differences.push(...contentDifferences(expected[key],actual[key],next));
    }
    return differences;
  }
  return [path||'catalog'];
}

export function serializationDifferences(value) {
  try { return contentDifferences(value,JSON.parse(JSON.stringify(value))); }
  catch(error) { return ['JSON: '+error.message]; }
}
