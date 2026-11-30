const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const stock = require('../docs/data/catalog.json');
const skillRules = require('../docs/skill-rules.json');
const worker = fs.readFileSync(require.resolve('../docs/optimizer-worker.js'), 'utf8');
const engine = {
  Companion: require('../docs/core.js'), CompanionBattle: require('../docs/battle.js'),
  CompanionStats: require('../docs/stats.js'), CompanionSearch: require('../docs/search.js'),
  CompanionPassives: require('../docs/passives.js'),
};

const mage=1008, provider=1004, alternative=1002, spell=220070, charge=405070, rod=10890;
const arms=400650,assail=405060;
const normalAttack=new Map([[1001,401010],[1002,402010],[1003,403010],[provider,404010]]);
const empty={visionId:-1,weaponId:-1,armorId:-1,accessoryIds:[]};

async function run({kept=false,learned=true,mp=100,lockCaster=false,twoFormations=false}={}) {
  // Give the paid formation to a different host through the same progression table used for ordinary skills.
  const savedParty=[mage,1001,1003,alternative],roster=[...savedParty,provider];
  const progression=learned?(twoFormations?[charge,assail,arms]:[charge]):[];
  const catalog={...stock,skillRules,visions:[],artifacts:[],masterSkills:[],
    skills:stock.skills.filter(s=>[spell,charge,assail,arms,...normalAttack.values()].includes(s.id)),
    equipment:stock.equipment.filter(item=>item.id===rod),
    characters:roster.map(id=>({...stock.characters.find(c=>c.id===id),levelParamId:id,baseSkillEquipCost:100,
      passiveIds:id===mage?[1428]:[], stats:{HitPoint:1000,MagicPoint:id===provider?mp:1000,
        Attack:id===provider?5:id===alternative?15:35,Intelligence:id===mage?300:5,Defence:10,Mind:10,Agility:id===provider?1000:30}})),
    statGrowth:Object.fromEntries(roster.map(id=>[id,{rows:[{level:1,requiredExperience:0,adds:{},skillIds:id===provider?progression:[]}]}])),
    battleRules:{...stock.battleRules,actionTimeCalcValueWithAgilityRatio:0,actionTimeCalcValueWithFixValue:0},
    enemies:[{id:30101,name:'Training target',level:1,passiveIds:[],resistances:{},statusResistances:{},
      stats:{MaxHitPoint:1e8,MaxBreakPoint:1e8,Mind:10,Defence:10,Agility:0}}]};
  const snapshot={party:savedParty,inventory:[{id:rod,quantity:1}],resonances:[],player:{difficulty:'Normal'},
    characters:roster.map(id=>({id,experience:0,usable:true,joinStatus:'Join',baseParameters:[],
      activeSkillIds:id===mage?[spell]:[normalAttack.get(id)],equippedSkillIds:Array(8).fill(-1),equipment:{...empty}}))};
  const options={partySize:4,goals:['damage'],rounds:3,incomingMode:'fixed',incomingDamage:0,
    maxEvaluations:240,maxResults:1,beamWidth:8,candidatesPerVision:4,perLoadoutBudget:4,
    ...(kept?{fixedCharacterIds:[mage],fixedBuilds:{[mage]:{...empty,weaponId:rod,actionId:spell,equippedSkillIds:[]}}}:{})};
  if(lockCaster){
    options.fixedCharacterIds=[...(options.fixedCharacterIds || []),provider];
    options.fixedBuilds={...options.fixedBuilds,[provider]:{...empty,equippedSkillIds:[charge],actionId:normalAttack.get(provider)}};
  }
  const messages=[], self={postMessage:m=>messages.push(m)};
  vm.runInNewContext(worker,{...engine,self,importScripts(){},performance});
  await self.onmessage({data:{id:1,catalog,snapshot,enemyId:30101,options}});
  const response=messages.at(-1);
  assert.equal(response.type,'result',response.message);
  assert.ok(response.result.results.length);
  return response.result.results[0];
}

for(const kept of [false,true])test('unrequested learned formation can beat saved damage dealers '+(kept?'beside a kept weapon and spell':'with the full roster open'),async()=>{
  const fight=await run({kept}),caster=fight.members.find(member=>member.characterId===provider);
  assert.ok(caster,'select the outside support provider over a saved attacker');
  assert.ok(caster.evaluation.equippedSkillIds.includes(charge),'the provider must equip and pay AP for the command');
  const anchor=fight.members.find(member=>member.characterId===mage);
  assert.equal(anchor.equipment.weaponId,rod);
  assert.equal(anchor.evaluation.skillId,spell);
  assert.deepEqual([...anchor.evaluation.equippedSkillIds],[]);
  const ev=fight.evaluation;
  assert.equal(ev.effectCoverage?.length || 0,0,'no recipient requested a status');
  const cast=ev.resourceEvents[provider].find(event=>event.skillId===charge);
  assert.equal(cast?.mpCost,6,'pay the native cost for the real cast');
  const received=ev.resourceEvents[mage].filter(event=>event.skillId===spell &&
    event.context.battleEffects.some(effect=>effect.skillId===charge && effect.status==='ChargeFormation'));
  assert.ok(received.length>0,'the recipient must actually have the formation while attacking');
  assert.ok(received.every(event=>event.round>=cast.round && event.round<cast.round+3));
  const control=await run({kept,learned:false});
  assert.ok(ev.damage>control.evaluation.damage,'only the supplied effect should win against the no-provider roster');
  assert.ok(!Object.values(control.evaluation.resourceEvents).flat().some(event=>event.skillId===charge));
  const untreated=control.evaluation.resourceEvents[mage].find(event=>event.skillId===spell);
  assert.ok(Math.abs(received[0].common.outgoingFactor-untreated.common.outgoingFactor-0.15)<1e-6,
    'the landed formation supplies exactly one Tip-Top Shape buff');
});

test('a learned formation with no MP supplies no buff or forecast gain',async()=>{
  const exhausted=await run({kept:true,mp:0}),unlearned=await run({kept:true,learned:false});
  assert.equal(exhausted.evaluation.damage,unlearned.evaluation.damage);
  assert.ok(!Object.values(exhausted.evaluation.resourceEvents).flat().some(event=>event.skillId===charge));
  assert.ok(exhausted.evaluation.resourceEvents[mage].filter(event=>event.skillId===spell)
    .every(event=>event.context.battleEffects.every(effect=>effect.status!=='ChargeFormation')));
});

test('a kept caster continues attacking even when their paid formation would strengthen their teammates',async()=>{
  const held=await run({kept:true,lockCaster:true});
  const caster=held.members.find(member=>member.characterId===provider);
  assert.deepEqual([...caster.evaluation.equippedSkillIds],[charge]);assert.equal(caster.evaluation.skillId,normalAttack.get(provider));
  assert.ok(!held.evaluation.resourceEvents[provider].some(event=>event.skillId===charge));
  const attacks=held.evaluation.resourceEvents[mage].filter(event=>event.skillId===spell);
  assert.ok(attacks.length>0);assert.ok(attacks.every(event=>event.context.battleEffects.every(effect=>effect.status!=='ChargeFormation')));
});

test('a free host earns and casts two unrequested formations in one paid Arms Akimbo opener',async()=>{
  const fight=await run({kept:true,twoFormations:true}),single=await run({kept:true});
  const caster=fight.members.find(member=>member.characterId===provider);
  assert.ok(caster);assert.deepEqual(new Set(caster.evaluation.equippedSkillIds),new Set([arms,charge,assail]));
  const opener=fight.evaluation.supportOpeners.find(turn=>turn.characterId===provider);
  assert.equal(opener.round,1);assert.deepEqual([...opener.wrapperIds],[arms]);
  assert.equal(opener.wrappers[0].mpCost,40);assert.equal(opener.mpSpent,52);
  assert.deepEqual(new Set(opener.actions.map(action=>action.skillId)),new Set([charge,assail]));
  assert.equal(opener.actions.length,2);
  assert.ok(opener.actions.every(action=>action.support && action.landed && action.mpCost===6 && action.targetIds.includes(mage)));
  assert.ok(opener.beforeCharacterIds.includes(mage));
  const firstSpell=party=>party.evaluation.resourceEvents[mage].find(event=>event.skillId===spell);
  const cast=firstSpell(fight);
  assert.deepEqual(new Set(cast.context.battleEffects.map(effect=>effect.status)),new Set(['OffensiveFormation','ChargeFormation']));
  assert.ok(Math.abs(cast.common.outgoingFactor-firstSpell(single).common.outgoingFactor-0.15)<1e-6);
  assert.ok(fight.evaluation.damage>single.evaluation.damage);
  assert.equal(fight.evaluation.effectCoverage?.length || 0,0);
});
