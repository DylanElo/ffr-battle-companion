import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {buildFinderIndex, defaultFinderState, queryFinder, renderFinder} from '../docs/catalog-finder.js';
const require=createRequire(import.meta.url);
const catalog={...require('../docs/data/catalog.json'),skillRules:require('../docs/skill-rules.json')};
const core=require('../docs/core.js'), stats=require('../docs/stats.js');
const gear=()=>({visionId:-1,weaponId:-1,armorId:-1,accessoryIds:[-1,-1]});
const recruit=id=>({id,experience:0,joinStatus:'Join',usable:true,activeSkillIds:[],equippedSkillIds:Array(8).fill(-1),equipment:gear()});
const query=(state,options={})=>queryFinder(catalog,state,{core,stats,...options});
const keys=result=>new Set(result.matches.map(m=>m.entry.key));

test('reserved or unavailable gear cannot unlock its passive; ordinary ownership and a usable source remain distinct',()=>{
  const held=recruit(1001),sakura=recruit(1008);
  held.equipment.accessoryIds[0]=12027; // Gale Hairpin grants First Strike
  const snapshot={characters:[held,sakura],resonances:[],inventory:[],party:[1008]};
  const rows=(char,reserve=true)=>keys(query({characterId:char,ownedOnly:true},{snapshot,reserve}));
  assert.equal(rows(1008).has('passive:1049'),false);
  assert.equal(rows(1008).has('equipment:12027'),false);
  assert.ok(rows(1001).has('passive:1049')); assert.ok(rows(0).has('passive:1049'));
  assert.ok(rows(1008,false).has('passive:1049'));
  held.joinStatus='Leave';held.usable=false;
  assert.equal(rows(0,false).has('passive:1049'),false);assert.equal(rows(1001,false).has('passive:1049'),false);
  assert.equal(rows(0,false).has('equipment:12027'),false);
  assert.equal(query({characterId:1008},{snapshot}).matches.find(row=>row.entry.key==='equipment:12027').ownedCount,1);
});

test('an inaccessible Vision cannot supply Awakening grants, but personal Sync unlocks and Spirit grants survive changing Vision',()=>{
  const held=recruit(1001),sakura=recruit(1008);held.equipment.visionId=13120;
  const snapshot={characters:[held,sakura],resonances:[{id:13120,awakeningPoints:999,sync:[]}],inventory:[]};
  const awakening=catalog.visions.find(v=>v.id===13120).awakening.flatMap(s=>s.grants).find(g=>g.type==='ActiveSkill');
  const find=()=>keys(query({characterId:1008,ownedOnly:true},{snapshot}));
  assert.equal(find().has('ability:'+awakening.id),false);
  assert.ok(keys(query({characterId:1001,ownedOnly:true},{snapshot})).has('ability:'+awakening.id));
  sakura.equippedSkillIds[0]=1312000;
  assert.ok(find().has('spirit:1312000'));
  assert.ok(find().has('passive:1428'));
  assert.ok(find().has('ability:400700'));
  delete sakura.experience;
  assert.ok(find().has('spirit:1312000'),'equipped skills in a partial save still establish ownership');
});

test('damage and stagger filters distinguish native conditional bonuses and propagate them through gear and Spirits',()=>{
  const index=buildFinderIndex(catalog,core).byKey;
  for(const key of ['passive:1428','passive:1337','passive:1421','passive:1464','spirit:1312000','passive:1099'])
    assert.ok(index.get(key).tags.has('dmg-up'),key);
  for(const key of ['passive:1537','equipment:10427']){
    assert.ok(index.get(key).tags.has('stagger-up'));assert.equal(index.get(key).tags.has('dmg-up'),false);
  }
});

test('Match ANY is a union across tags, elements and stats, ALL is an intersection and tabs count eligible hits',()=>{
  const state={tags:['heal'],elements:['Thunder'],stats:['Agility']};
  const groups=Object.entries(state).map(([key,val])=>keys(query({[key]:val})));
  const union=new Set(groups.flatMap(s=>[...s])),all=[...groups[0]].filter(key=>groups.every(g=>g.has(key)));
  const any=query({...state,matchMode:'any'});assert.deepEqual(keys(any),union);
  assert.deepEqual(keys(query({...state,matchMode:'all'})),new Set(all));
  const weapons=query({...state,matchMode:'any',category:'Weapon'});
  assert.equal(weapons.counts.all,union.size);assert.equal(weapons.matches.length,any.counts.Weapon);
  assert.deepEqual(weapons.counts,any.counts);
});

test('Finder ability cards show the native resource, HP overrides, and secondary costs',()=>{
  const card=name=>renderFinder({catalog,state:{...defaultFinderState(),q:name},core,stats}).split('<article ').find(fragment=>fragment.includes('<h3>'+name+'</h3>'));
  assert.match(card('Infinity Drive'),/100 LB/);assert.doesNotMatch(card('Infinity Drive'),/100 MP/);
  assert.match(card('Thundaga'),/44 MP/);assert.match(card('Darkness'),/5% (?:of )?max HP/i);
  assert.match(card('Shadow Unending'),/70 MP/);assert.match(card('Shadow Unending'),/10% (?:of )?max HP/i);
  assert.match(card('Demolisher Rush'),/5 luck/i);
});
