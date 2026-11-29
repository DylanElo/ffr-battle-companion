const test = require('node:test');
const assert = require('node:assert/strict');
const Battle = require('../docs/battle.js');
const Passives = require('../docs/passives.js');
const catalog = {...require('../docs/data/catalog.json'), skillRules:require('../docs/skill-rules.json')};

const host = catalog.characters.find(character => character.name === 'Sakura');
const rod = catalog.equipment.find(item => item.name === 'Roselia');
const terra = catalog.visions.find(vision => vision.name === 'Terra');
const equipment = {weaponId:rod.id, armorId:-1, accessoryIds:[-1,-1], visionId:terra.id};
const skills = [1428,1468];
const character = {
  id:host.id, usable:true, joinStatus:'Join',
  experience:catalog.statGrowth[host.levelParamId].rows.reduce((sum,row)=>sum+row.requiredExperience,0),
  equipment, activeSkillIds:[407010,220340], equippedSkillIds:[...skills,...Array(6).fill(-1)], baseParameters:[],
};
const snapshot = {characters:[character],party:[host.id],inventory:[],player:{difficulty:'Normal'},
  resonances:catalog.visions.map(v=>({id:v.id,awakeningPoints:3,sync:[{characterId:host.id,points:v.synchro.at(-1).requiredPoints}]}))};
const dummy = Battle.generalEnemy(catalog,snapshot);
function forecast(assumedEffects, enemy=dummy, overrides={}) {
  const model=Battle.createModel(catalog,snapshot,enemy,{goals:['damage'],rounds:1,incomingMode:'fixed',incomingDamage:0,assumedEffects,...overrides});
  const result=model.evaluate({characterId:host.id,visionId:terra.id,equipment,equippedSkillIds:skills,fixedActionId:220340});
  assert.equal(result.valid,true,result.reason);
  return result;
}
const bonus=(result,id)=>result.passiveAnalysis.applied.find(row=>row.passiveId===id).value;

test('Sakura and Terra openings count one native status apiece, expire and overlap assumptions',()=>{
  const baseline=forecast([]);
  const overlap=forecast(['IntelligenceUp','MindFocus','MindFocus','SageEye']);
  assert.equal(bonus(baseline,1428),45);
  assert.equal(overlap.fightDamage,baseline.fightDamage);
  assert.equal(overlap.stats.Agility,baseline.stats.Agility);
  const ids=[1304,...rod.passiveIds];
  assert.deepEqual(Passives.openingBattleEffects(catalog,ids,4).map(x=>x.status).sort(),['IntelligenceUp','SageEye']);
  assert.deepEqual(Passives.openingBattleEffects(catalog,ids,5).map(x=>x.status),['IntelligenceUp']);
  assert.ok(forecast(['MindFocus','SageEye'],dummy,{rounds:5}).fightDamage>forecast([],dummy,{rounds:5}).fightDamage);
  for(const sources of [[1295,1304],[1304,1295]]){
    const [faith]=Passives.openingBattleEffects(catalog,sources);
    assert.equal(faith.duration,-1,'Auto-Faith and the three-turn Faith Opener share the permanent native status');
    assert.deepEqual(faith.managedEffectIds.toSorted(),[16102,60000]);
    const analyzed=Passives.analyze(catalog,sources,{skill:catalog.skills.find(s=>s.id===220340),round:1,
      activeEffectIds:faith.effectIds,managedOpeningEffectIds:faith.managedEffectIds});
    assert.equal(analyzed.modifiers.damagePercent,50,'both opening source IDs are replaced by a single Faith multiplier');
  }
});

test('Aggravation counts native bad statuses, deduplicates repeated names and excludes immune and tactical effects',()=>{
  const statuses=['MindDown','DeffenceDown','IntelligenceDown','AttackDown','MindDown','TacticalAssault'];
  assert.ok(Math.abs(bonus(forecast(statuses),1468)-60)<0.001);
  const immune={...dummy,statusResistances:{MindDown:100,DeffenceDown:50}};
  assert.ok(Math.abs(bonus(forecast(statuses,immune),1468)-45)<0.001);
  const baseline=forecast([]),stratagem=forecast(['TacticalAssault']);
  assert.equal(stratagem.fightDamage,baseline.fightDamage);
  assert.ok(stratagem.fightBreakDamage>baseline.fightBreakDamage);
  assert.equal(bonus(stratagem,1468),bonus(baseline,1468));
});

test('Eminent Casting applies its companion effect rows and MP cost to a group spell',()=>{
  const ordinary=forecast([]),buffed=forecast(['GrandMagic']);
  assert.equal(bonus(buffed,1428)-bonus(ordinary,1428),15);
  assert.ok(buffed.fightDamage>ordinary.fightDamage);
  assert.ok(buffed.fightBreakDamage>ordinary.fightBreakDamage);
  assert.ok(buffed.turnMp>ordinary.turnMp);
  assert.equal(ordinary.remainingMp-buffed.remainingMp,buffed.turnMp-ordinary.turnMp);
});
