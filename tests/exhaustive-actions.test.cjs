const test=require('node:test'),assert=require('node:assert/strict');
const Battle=require('../docs/battle.js'),native=require('../docs/data/catalog.json'),rules=require('../docs/skill-rules.json');
const arms=400650,double=400710,cheap=910001,strong=910002;
function fixture({rounds=1,mp=1000,broken=true,active=[cheap,strong],wrappers=[arms,double],opts={},lockChild=false,bonus=false}={}){
  const skillRules=structuredClone(rules);
  if(lockChild)skillRules.general.usableData.push({lockSkills:[strong],lockType:'FoundSkillInHierarchy',hierarchySkills:[double]});
  const base=native.skills.find(s=>s.id===220010);
  const attacks=active.map((id,i)=>({...base,id,name:'Attack '+i,attr:'Ability',calcType:'Physic',dmgType:'Physic',
    cost:i===0?0:10,equipCost:5,mag:i===0?10:100,breakDmg:0,criticalHitRate:0,element:'None'}));
  if(bonus){
    const effect=native.skills.find(skill=>skill.id===447810).effectBundles.find(row=>row.effectId===54100);
    attacks[0]={...attacks[0],mag:95,effects:[54100],effectBundles:[effect]};
    attacks[1]={...attacks[1],mag:110,cost:0};
  }
  const skills=[...attacks,...wrappers.map(id=>native.skills.find(s=>s.id===id))];
  const equipment={visionId:-1,weaponId:-1,armorId:-1,accessoryIds:[]};
  const catalog={...native,skillRules,characters:[{id:1,name:'Adventurer',levelParamId:1,
    stats:{HitPoint:500,MagicPoint:mp,Attack:100,Intelligence:100,Defence:10,Mind:10,Agility:50},baseSkillEquipCost:300,passiveIds:[]}],
    statGrowth:{1:{rows:[{level:1,requiredExperience:0,adds:{},skillIds:skills.map(s=>s.id)}]}},skills,visions:[],equipment:[],masterSkills:[],artifacts:[],passives:[]};
  const snapshot={characters:[{id:1,joinStatus:'Join',usable:true,experience:0,baseParameters:[],activeSkillIds:[],
    equippedSkillIds:Array(8).fill(-1),equipment}],resonances:[],inventory:[],party:[1],player:{difficulty:'Normal'}};
  const enemy={id:2,name:'Target',level:1,stats:{MaxHitPoint:1e9,MaxBreakPoint:99999,Defence:1,Mind:1,Agility:0},resistances:{},passiveIds:[]};
  const model=Battle.createModel(catalog,snapshot,enemy,{rounds,goals:['damage'],broken,...opts});
  const input={characterId:1,visionId:-1,equipment,equippedSkillIds:[...wrappers,...active].reverse()};
  return {model,input};
}
test('fixed exhaustive enumerates all 42 ordered nested selectors with independent second and fourth children',()=>{
  const {model,input}=fixture(),progress=[],improvements=[];
  const result=model.evaluate({...input,exhaustiveActions:true,onSearchProgress:p=>progress.push(p),onActionBest:r=>improvements.push(r)});
  assert.equal(result.valid,true);
  // Two direct selections and four ordered Double Action pairs. Both independent Arms slots can use any of these six.
  assert.deepEqual([result.actionSearch.checked,result.actionSearch.legal],[6+6*6,42]);
  assert.deepEqual(result.equippedSkillIds,input.equippedSkillIds);
  assert.deepEqual(result.turn.leaves.map(leaf=>leaf.skillId),[strong,strong,strong,strong]);
  assert.equal(result.mixedSearchApproximate,false);
  assert.equal(progress.at(-1).total,42);
  assert.ok(improvements.every((r,i)=>r.valid && !r.actionSearch.complete && (!i || r.score>improvements[i-1].score)));
  const replay=model.evaluate({...input,fixedRoute:result});
  assert.equal(replay.score,result.score);
});
test('exact nested selections respect a native child hierarchy restriction and a required primary command',()=>{
  const {model,input}=fixture({opts:{actionId:strong},lockChild:true});
  const result=model.evaluate({...input,exhaustiveActions:true});
  // Strong can be selected directly or as the first Arms child. The other Arms slot allows cheap, strong, or Double(cheap,cheap).
  assert.equal(result.skillId,strong);assert.equal(result.actionSearch.checked,4);
});
test('two-round assignment can spend limited MP on a strong command and use its other turn for free damage',()=>{
  const {model,input}=fixture({rounds:2,mp:10,wrappers:[]});
  const bounded=model.evaluate(input),exact=model.evaluate({...input,exhaustiveActions:true});
  assert.ok(exact.score>bounded.score);
  assert.equal(exact.actionSearch.checked,4);
  assert.deepEqual(exact.turn.rotationTurns.map(phase=>phase.leaves[0].skillId).sort(),[cheap,strong]);
  assert.equal(exact.remainingMp,0);
  assert.equal(model.evaluate({...input,fixedRoute:exact}).score,exact.score);
});
test('fixed assignment errors, infeasibility and interruption carry distinct proof state',()=>{
  const {model,input}=fixture(),progress=[];let stopped=false,checkpoint;
  const partial=model.evaluate({...input,exhaustiveActions:true,shouldStop:()=>stopped,onSearchProgress:r=>progress.push(r),
    onActionBest:build=>{checkpoint=build;stopped=true;}});
  assert.equal(checkpoint.valid,true);assert.equal(checkpoint.actionSearch.complete,false);
  assert.equal(partial.valid,false);assert.equal(partial.actionSearch.complete,false);assert.equal(progress.at(-1).total,null);
  for(const extra of [{equippedSkillIds:[]},{equippedSkillIds:[cheap,cheap]},{lockedSkillIds:[777]}]){
    const invalid=model.evaluate({...input,...extra,exhaustiveActions:true});
    assert.equal(invalid.valid,false);assert.equal(invalid.actionSearch.complete,true);assert.equal(invalid.actionSearch.legal,0);
  }
  const missing=model.evaluate({...input,equippedSkillIds:undefined,exhaustiveActions:true});
  assert.equal(missing.valid,false);assert.equal(missing.actionSearch.complete,false);
});
test('a paid setup can precede different expensive and free attacks without locking the rest of the horizon',()=>{
  for(const setup of [400460,230100]){
    const {model,input}=fixture({rounds:3,mp:setup===400460?10:16,wrappers:[setup]});
    const result=model.evaluate({...input,exhaustiveActions:true});
    assert.ok(result.fightDamage>model.evaluate(input).fightDamage);
    const phases=result.turn.rotationTurns.map(phase=>phase.leaves[0].skillId);
    assert.deepEqual(phases.slice().sort((a,b)=>a-b),[setup,cheap,strong].sort((a,b)=>a-b));
    assert.ok(phases.indexOf(setup)<phases.indexOf(strong));
    assert.equal(model.evaluate({...input,fixedRoute:result}).score,result.score);
    if(setup===230100){
      const effects=result.resourceEvents.filter(e=>e.skillId===cheap || e.skillId===strong).map(e=>e.context.activeEffectIds);
      assert.ok(effects.every(ids=>ids.includes(19049)),'Bravery persists across different commands');
    }
  }
});

test('a conditional Additional command preserves the normal proc attack across different sampled phase timings',()=>{
  const {model,input}=fixture({rounds:2,wrappers:[],bonus:true});
  const result=model.evaluate({...input,exhaustiveActions:true});
  assert.equal(result.actionSearch.complete,true);
  assert.equal(result.turn.leaves[0].skillId,cheap);
  assert.equal(result.turn.bonusTurn.leaves[0].skillId,strong);
  assert.equal(result.combatSamples,32);
  assert.ok(result.expectedExtraActions>0 && result.expectedExtraActions<2);
  assert.equal(model.evaluate({...input,fixedRoute:result}).score,result.score);
});
