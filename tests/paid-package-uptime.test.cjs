const test=require('node:test'),assert=require('node:assert/strict');
const B=require('../docs/battle.js'),stock=require('../docs/data/catalog.json'),rules=require('../docs/skill-rules.json');
const nativePassive=id=>stock.passives.find(p=>p.id===id);
const spell=stock.skills.find(s=>s.id===220110);
function fixture(passives,mp,budget,rounds=2,id=1008,enemySpell=null){
  const host={...stock.characters.find(c=>c.id===id),levelParamId:1,passiveIds:[],baseSkillEquipCost:budget,
    stats:{HitPoint:1000,MagicPoint:mp,Attack:100,Intelligence:150,Defence:50,Mind:50,Agility:50}};
  const equipment={weaponId:-1,armorId:-1,accessoryIds:[],visionId:-1};
  const catalog={...stock,skillRules:rules,characters:[host],skills:[spell,...(enemySpell?[enemySpell]:[])],passives,visions:[],masterSkills:[],equipment:[],artifacts:[],
    statGrowth:{1:{rows:[{level:1,requiredExperience:0,adds:{},skillIds:[spell.id,...passives.map(p=>p.id)]}]}}};
  const snapshot={party:[id],characters:[{id,joinStatus:'Join',usable:true,experience:0,equipment,activeSkillIds:[],equippedSkillIds:Array(8).fill(-1)}],
    player:{},inventory:[],resonances:[]};
  const enemy={id:1,level:1,stats:{MaxHitPoint:1e8,MaxBreakPoint:1e8,Mind:20,Defence:20,Intelligence:500,Agility:0},
    passiveIds:[],resistances:{},skillIds:enemySpell?[enemySpell.id]:[]};
  const model=B.createModel(catalog,snapshot,enemy,{jointOptimization:true,goals:['damage'],rounds,incomingMode:enemySpell?'boss':'fixed',incomingDamage:0});
  const input={characterId:id,visionId:-1,equipment,fixedActionId:spell.id};
  const fixed=ids=>model.evaluate({...input,equippedSkillIds:[spell.id,...ids]});
  const select=()=>model.evaluate({...input,quickSearch:true,jointAbilityBudget:1});
  return {fixed,select};
}
test('the quick seed values a paid spell as an equipped command when comparing Versatility',()=>{
  const {fixed,select}=fixture([nativePassive(1340)],100,50,1,1005);
  const empty=fixed([]),oracle=fixed([1340]);
  assert.ok(oracle.fightDamage>empty.fightDamage);
  const found=select();assert.equal(found.valid,true);
  assert.ok(found.equippedSkillIds.includes(1340));
  assert.equal(found.fightDamage,oracle.fightDamage);
});
test('the damage seed can trade raw offense for an absorb that keeps the caster acting against the boss',()=>{
  const fire=stock.skills.find(s=>s.id===220030);
  const magical=nativePassive(1311),pool=[...Array.from({length:25},(_,i)=>({...magical,id:90100+i})),nativePassive(1038)];
  const {fixed,select}=fixture(pool,500,60,5,1008,fire);
  const protectedBuild=fixed([1038]),offense=fixed([pool[0].id]);
  assert.ok(protectedBuild.fightDamage>offense.fightDamage);
  assert.ok(select().equippedSkillIds.includes(1038));
});
test('a resource passive that pays for a second spell survives a large quick offensive shortlist',()=>{
  const magical=nativePassive(1310);
  const alternatives=Array.from({length:25},(_,i)=>({...magical,id:90000+i}));
  const pool=[...alternatives,nativePassive(1380)];
  const {fixed,select}=fixture(pool,84,30);
  const offense=fixed([alternatives[0].id]),economy=fixed([1380]);
  assert.ok(economy.fightDamage>offense.fightDamage && economy.mpExhaustedRounds.length===0);
  assert.deepEqual(select().equippedSkillIds.sort((a,b)=>a-b),[1380,spell.id]);
  const one=fixture(pool,84,30,1);
  assert.ok(one.select().equippedSkillIds.some(id=>alternatives.some(p=>p.id===id)));
});

test('a learned passive can add a native stacking occurrence alongside gear; a second opener gives no benefit',async()=>{
  const core=require('../docs/core.js'),stats=require('../docs/stats.js'),{validateAbilities}=await import('../docs/abilities.js');
  const catalog={...stock,skillRules:rules},id=1008,ring=12056,hairpin=12027,magicUp=1310,firstStrike=1049;
  const gear={visionId:-1,weaponId:-1,armorId:-1,accessoryIds:[ring,hairpin]};
  const person={id,experience:0,joinStatus:'Join',usable:true,equipment:gear,activeSkillIds:[407010],equippedSkillIds:[spell.id,...Array(7).fill(-1)]};
  const snapshot={characters:[person],party:[id],inventory:[],player:{},resonances:[
    {id:13127,sync:[{characterId:id,points:395}],awakeningPoints:0},{id:13120,sync:[{characterId:id,points:95}],awakeningPoints:0}]};
  const indexes=Object.fromEntries(['characters','equipment','skills','passives','masterSkills'].map(k=>[k,new Map(catalog[k].map(item=>[item.id,item]))]));
  const learned=stats.learned(catalog,snapshot,id,-1);
  for(const item of gear.accessoryIds)assert.ok(core.eligible(indexes.equipment.get(item),indexes.characters.get(id),'accessory'));
  for(const passive of [magicUp,firstStrike]){
    assert.ok(learned.learnedPassiveIds.includes(passive));
    assert.equal(validateAbilities([spell.id,passive],learned,indexes),'');
  }
  const enemy={id:1,level:1,stats:{MaxHitPoint:1e7,MaxBreakPoint:1e7,Mind:20,Defence:20},passiveIds:[],resistances:{}};
  const model=B.createModel(catalog,snapshot,enemy,{jointOptimization:true,goals:['damage'],rounds:1,incomingMode:'fixed',incomingDamage:0,mpPercent:100});
  const input={characterId:id,visionId:-1,equipment:gear,fixedActionId:spell.id};
  const exact=ids=>model.evaluate({...input,equippedSkillIds:[spell.id,...ids]});
  const base=exact([]),stacked=exact([magicUp]),opener=exact([firstStrike]);
  assert.ok(stacked.fightDamage>base.fightDamage);assert.equal(opener.fightDamage,base.fightDamage);
  assert.equal(stacked.skillCost-base.skillCost,indexes.passives.get(magicUp).equipCost);
  const best=model.evaluate({...input,quickSearch:true,jointAbilityBudget:1});
  assert.ok(best.equippedSkillIds.includes(magicUp));assert.ok(!best.equippedSkillIds.includes(firstStrike));
  assert.ok(best.skillCost<=best.skillBudget);assert.equal(best.equippedSkillIds.filter(i=>i===magicUp).length,1);
});

test('quick damage packages reuse paid slots freed by an absorb shared with a Spirit',()=>{
  const catalog={...stock,skillRules:rules},id=1002,visionId=13105,action=420090;
  const gear={weaponId:10297,armorId:11329,accessoryIds:[12096,12097],visionId};
  const saved={id,joinStatus:'Join',usable:true,experience:15848325,baseParameters:Array(20).fill(0),
    equippedSkillIds:Array(8).fill(-1),activeSkillIds:[402010],equipment:{weaponId:-1,armorId:-1,accessoryIds:[-1,-1],visionId:-1}};
  const maximum=stages=>Math.max(0,...stages.map(row=>row.requiredPoints));
  const snapshot={characters:[saved],party:[id],player:{GameDifficulty:'Expert'},inventory:[10297,11329,12096,12097].map(id=>({id,quantity:1})),
    resonances:catalog.visions.map(v=>({id:v.id,awakeningPoints:maximum(v.awakening),sync:[{characterId:id,points:maximum(v.synchro)}]}))};
  const model=B.createModel(catalog,snapshot,catalog.enemies.find(e=>e.id===4023),{
    jointOptimization:true,fillAbilitySlots:true,goals:['damage'],difficulty:'Expert',rounds:5,incomingMode:'boss',debuffOutcome:'landed'});
  const input={characterId:id,visionId,equipment:gear,fixedActionId:action};
  const incomplete=[1340,1383,1312500,1313000,400650,400710];
  const short=model.evaluate({...input,equippedSkillIds:incomplete});
  const alternative=model.evaluate({...input,equippedSkillIds:[...incomplete,1308000,1464]});
  assert.ok(alternative.fightDamage>short.fightDamage && alternative.skillCost<=alternative.skillBudget);
  const picked=model.evaluate({...input,quickSearch:true,jointAbilityBudget:4});
  assert.ok(picked.fightDamage>=alternative.fightDamage,JSON.stringify({picked:picked.fightDamage,alternative:alternative.fightDamage,ids:picked.equippedSkillIds}));
  assert.ok(picked.skillCost<=picked.skillBudget && picked.equippedSkillIds.length<=picked.maxSkillSlots);
});
