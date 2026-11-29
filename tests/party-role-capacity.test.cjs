const test=require('node:test');
const assert=require('node:assert/strict');
const B=require('../docs/battle.js'),Search=require('../docs/search.js');
const native=require('../docs/data/catalog.json'),rules=require('../docs/skill-rules.json');
const catalog={...native,skillRules:rules};
const enemy={id:999999,name:'Role target',level:1,stats:{MaxHitPoint:1000000,MaxBreakPoint:1000000,Defence:1,Mind:1,Agility:0},resistances:{},passiveIds:[],skillIds:[]};
function party(visionId,points=0,extra={},opponent=enemy,experience=0){
  const characters=[1001,1002].map((id,index)=>({id,joinStatus:'Join',usable:true,experience,baseParameters:Array(20).fill(0),
    activeSkillIds:[401010],equippedSkillIds:Array(8).fill(-1),equipment:{weaponId:-1,armorId:-1,accessoryIds:[],visionId:index===0?visionId:-1}}));
  const snapshot={characters,resonances:[{id:visionId,awakeningPoints:0,sync:[{characterId:1001,points}]}],inventory:[],
    party:characters.map(c=>c.id),player:{difficulty:'Normal'},artifactOverrides:[]};
  const options={goals:['damage'],partySize:2,fixedCharacterIds:snapshot.party,includeSupportOptions:true,rounds:1,maxEvaluations:100,perLoadoutBudget:10,...extra};
  const model=B.createModel(catalog,snapshot,opponent,options);
  const members=characters.map(c=>({characterId:c.id,visionId:c.equipment.visionId,equipment:c.equipment,evaluation:model.evaluate({characterId:c.id,visionId:c.equipment.visionId,equipment:c.equipment})}));
  return {model,members,rank:()=>Search.rankParties(catalog,snapshot,{evaluate:model.evaluate,evaluateParty:model.evaluateParty,options})};
}

test('Wilhelm Sync 95 learns Chakra but cannot meet the party healer requirement',()=>{
  for(const points of [94,95]){
    const f=party(13062,points,{minHealers:1});
    const prep=f.model.prep(1001,13062);
    assert.equal(prep.legal.has(400440),points===95);
    assert.equal(f.members[0].evaluation.canHeal,false);
    assert.equal(f.rank().results.length,0);
  }
});

test('Ayaka grants a real available ally heal and physical protection through rankParties',()=>{
  const f=party(13051,0,{minHealers:1,minProtectors:1,goals:['healing','protection'],jointOptimization:true});
  const result=f.rank().results[0];
  assert.ok(result);
  const {roleOptions,healing,protection}=result.evaluation;
  assert.equal(roleOptions.healer.skillId,210010);
  assert.equal(roleOptions.protector.skillId,230040);
  assert.ok(healing>0);assert.equal(protection,30);
  assert.deepEqual(roleOptions.healer.targetIds,[result.members.find(m=>m.characterId!==roleOptions.healer.characterId).characterId]);
  assert.equal(result.evaluation.supportUsed,null);
  const empty=party(13051,0,{mpPercent:0,minHealers:1});
  assert.equal(empty.rank().results.length,0);
  const magic=party(13051,0,{incomingType:'Magic',incomingDamage:20,minProtectors:1});
  assert.equal(magic.rank().results.length,0);
});

test('a paid ally heal replaces the normal action when the party can benefit',()=>{
  const f=party(13051,0,{goals:['durability'],incomingDamage:90,rounds:3});
  const supported=f.model.evaluateParty(f.members);
  const baseline=f.model.evaluateParty(f.members.map(m=>({...m,evaluation:{...m.evaluation,roleActions:[]}})));
  const checkpoint=f.model.evaluateParty(f.members,{compareSupportPolicies:false});
  assert.equal(checkpoint.supportSearchTruncated,true);assert.equal(checkpoint.supportUsed,null);
  assert.equal(checkpoint.damage,baseline.damage);assert.deepEqual(checkpoint.remainingHp,baseline.remainingHp);
  const caster=supported.supportUsed?.characterId;
  assert.ok(caster);
  const casts=supported.resourceEvents[caster].filter(e=>e.kind==='ally-heal');
  assert.ok(casts.length>0);
  assert.ok(casts.some(cast=>cast.targets.some(target=>target.characterId!==caster && target.healed>0)));
  for(const cast of casts){
    assert.equal(cast.mpBefore-cast.mpAfter,6);
    assert.ok(cast.targets.some(target=>target.healed>0));
    assert.equal(supported.resourceEvents[caster].some(e=>e.round===cast.round && e.phase==='normal' && e.damage>0 && e.kind!=='incoming'),false);
  }
  assert.ok(supported.score>baseline.score);
  assert.ok(supported.damage<baseline.damage);
  const quiet=party(13051,0,{goals:['durability'],incomingDamage:0,rounds:3});
  assert.equal(quiet.model.evaluateParty(quiet.members).supportUsed,null);
});

test('lasting matching mitigation is paid once per recipient and the caster resumes attacking',()=>{
  const f=party(13062,0,{goals:['durability'],incomingDamage:85,rounds:3});
  const result=f.model.evaluateParty(f.members);
  assert.equal(result.supportUsed?.kind,'protector');
  const caster=result.supportUsed.characterId,casts=result.resourceEvents[caster].filter(e=>e.kind==='ally-protection');
  assert.ok(casts.length>=1);
  const protectedIds=casts.flatMap(cast=>cast.targets.map(t=>t.characterId));
  assert.equal(new Set(protectedIds).size,protectedIds.length,'protection is not repurchased before expiry');
  assert.equal(casts[0].skillId,230040);
  assert.ok(casts[0].mpCost>0);
  const ally=f.members.find(m=>m.characterId!==caster).characterId;
  assert.ok(result.resourceEvents[ally].some(e=>e.kind==='incoming' && e.guardEffects.some(g=>g.effectId===19047) && e.damage<85));
  assert.ok(result.resourceEvents[caster].some(e=>e.round>casts[0].round && e.damage>0 && e.kind!=='incoming'));
});

test('a stock boss with the normal damage and durability goals can choose a healer without a mandatory role',()=>{
  const opponent=native.enemies.find(e=>e.id===159); // Hell’s Rider, full stock AI, actions and stats.
  const f=party(13051,0,{goals:['damage','durability'],rounds:5},opponent,565);
  assert.equal(f.model.scenario.incomingMode,'boss');
  const supported=f.model.evaluateParty(f.members);
  const baseline=f.model.evaluateParty(f.members.map(m=>({...m,evaluation:{...m.evaluation,roleActions:[]}})));
  assert.equal(supported.supportUsed?.kind,'healer');
  assert.ok(supported.remainingHp[1002]>baseline.remainingHp[1002]);
  assert.ok(supported.score>baseline.score);
  assert.equal(supported.supportGain,0,'healing earns durability rather than offensive support credit');
  const recommendation=f.rank().results[0];
  assert.ok(recommendation);
  assert.equal(recommendation.evaluation.supportUsed?.kind,'healer');
});

test('offensive support ranks the measured benefit after sacrificing the caster’s normal turn',()=>{
  const skills=native.skills.filter(s=>[401010,402010,230100].includes(s.id));
  const characters=native.characters.filter(c=>[1001,1002].includes(c.id)).map((c,i)=>({...c,
    stats:{...c.stats,Attack:i?100:1,Agility:i?1:100,MaxMagicPoint:1000},levelParamId:c.id}));
  const data={...catalog,characters,skills,visions:[],masterSkills:[],equipment:[],artifacts:[],
    statGrowth:Object.fromEntries(characters.map(c=>[c.id,{rows:[{level:1,requiredExperience:0,adds:{},skillIds:c.id===1001?[230100]:[]}]}]))};
  const members=characters.map((c,i)=>({id:c.id,experience:0,joinStatus:'Join',usable:true,baseParameters:[],
    activeSkillIds:[i?402010:401010],equippedSkillIds:Array(8).fill(-1),equipment:{weaponId:-1,armorId:-1,accessoryIds:[],visionId:-1}}));
  const snapshot={characters:members,inventory:[],resonances:[],party:[1001,1002],player:{difficulty:'Normal'}};
  const options={goals:['support'],rounds:2,partySize:2,includeSupportOptions:true,maxEvaluations:50,perLoadoutBudget:10};
  const model=B.createModel(data,snapshot,enemy,options);
  const result=Search.rankParties(data,snapshot,{evaluate:model.evaluate,evaluateParty:model.evaluateParty,options}).results[0];
  assert.ok(result);
  assert.ok(result.members.find(m=>m.characterId===1001).roles.includes('support'));
  assert.equal(result.evaluation.supportUsed?.skillId,230100);
  assert.deepEqual(result.evaluation.supportUsed.targetIds,[1002]);
  assert.ok(result.evaluation.supportGain>0);
  const noSupport=model.evaluateParty(result.members.map(m=>({...m,evaluation:{...m.evaluation,supportActions:[]}})));
  assert.equal(result.evaluation.supportGain,result.evaluation.damage-noSupport.damage);
});

test('fixed Cure-only loadout can heal a teammate and earns no ordinary attack or idle MP charge',()=>{
  const skills=native.skills.filter(s=>[210010,401010,402010].includes(s.id));
  const characters=native.characters.filter(c=>[1001,1002].includes(c.id)).map(c=>({...c,levelParamId:c.id}));
  const data={...catalog,characters,skills,visions:[],masterSkills:[],equipment:[],artifacts:[],
    statGrowth:Object.fromEntries(characters.map(c=>[c.id,{rows:[{level:1,requiredExperience:0,adds:{},skillIds:c.id===1001?[210010]:[]}]}]))};
  const people=characters.map((c,i)=>({id:c.id,experience:0,joinStatus:'Join',usable:true,baseParameters:[],
    activeSkillIds:i?[402010]:[],equippedSkillIds:i?Array(8).fill(-1):[210010,...Array(7).fill(-1)],equipment:{weaponId:-1,armorId:-1,accessoryIds:[],visionId:-1}}));
  const snapshot={characters:people,inventory:[],resonances:[],party:people.map(c=>c.id),player:{difficulty:'Normal'}};
  const options={goals:['durability'],partySize:2,minHealers:1,rounds:3,incomingDamage:60,includeSupportOptions:true};
  const model=B.createModel(data,snapshot,enemy,options);
  const input={characterId:1001,visionId:-1,equipment:people[0].equipment,current:true};
  const caster=model.evaluate(input);
  assert.ok(caster.valid);assert.equal(caster.turn.roleStandby,true);
  assert.equal(caster.canHeal,true);assert.equal(caster.fightDamage,0);assert.equal(caster.turnMp,0);
  assert.equal(caster.remainingMp,caster.availableMp);
  const ally=model.evaluate({characterId:1002,visionId:-1,equipment:people[1].equipment,current:true});
  const result=model.evaluateParty([{characterId:1001,evaluation:caster},{characterId:1002,evaluation:ally}]);
  const paid=result.resourceEvents[1001].filter(e=>e.kind==='ally-heal');
  assert.ok(paid.length>0);assert.ok(paid.every(e=>e.mpCost===6 && e.targets[0].healed>0));
  assert.ok(paid.some(e=>e.targets[0].characterId===1002),'a teammate receives an effective paid heal');
  assert.equal(paid.at(-1).mpAfter,caster.availableMp-paid.length*6);
  const ranked=Search.rankParties(data,snapshot,{options,evaluate:model.evaluate,evaluateParty:model.evaluateParty}).results[0];
  assert.ok(ranked.members.find(m=>m.characterId===1001).evaluation.turn.roleStandby);
  const dry=B.createModel(data,snapshot,enemy,{...options,mpPercent:0}).evaluate(input);
  assert.equal(dry.valid,false);
  people[0].activeSkillIds.push(401010);
  const basic=B.createModel(data,snapshot,enemy,options).evaluate(input);
  assert.equal(basic.turn.roleStandby,undefined);assert.equal(basic.skillId,401010);
});
