const test=require('node:test');
const assert=require('node:assert/strict');
const Battle=require('../docs/battle.js');
const native=require('../docs/data/catalog.json');
const rules=require('../docs/skill-rules.json');
const pick=(rows,id)=>rows.find(row=>row.id===id);

function fixture({size=1,rounds=1,difficulty='Normal',speed=10,double=false,random=false,accuracy=100,
  bossPower=1,breakPower=0,breakBar=100,hp=1000,playerSkill=220010,costPercent,broken=false,finishGuard=false,goals=['durability']}={}){
  const action={...pick(native.skills,playerSkill),cost:0,criticalHitRate:0,mag:10,breakDmg:breakPower};
  const enemySkill={...pick(native.skills,random?505940:250020),mag:bossPower,accuracy,criticalHitRate:0,element:'None'};
  const characters=native.characters.slice(0,size).map(c=>({...c,levelParamId:1,stats:{
    HitPoint:hp,MagicPoint:100,Attack:100,Intelligence:100,Defence:50,Mind:50,Agility:50},passiveIds:[]}));
  const enemy={...pick(native.enemies,206),id:777776,aiId:-1,name:'Timing fixture',level:1,
    stats:{MaxHitPoint:10000,MaxBreakPoint:breakBar,Defence:50,Mind:50,Agility:speed,Attack:100,Intelligence:100},
    resistances:{},skillIds:[enemySkill.id],passiveIds:double?[1003]:[]};
  const skillRules=structuredClone(rules);
  if(costPercent)skillRules.general.costOverrideData.find(row=>row.SkillId===playerSkill).Cost=costPercent;
  const unpaid={...action,id:910025,cost:200};
  const catalog={...native,characters,skillRules,visions:[],equipment:[],masterSkills:[],artifacts:[],skills:[action,unpaid,enemySkill,pick(native.skills,412620)],
    statGrowth:{1:{rows:[{level:1,requiredExperience:0,adds:{},skillIds:[]}]}},
    battleRules:{...native.battleRules,actionTimeCalcValueWithAgilityRatio:0,actionTimeCalcValueWithFixValue:0}};
  const gear={weaponId:-1,armorId:-1,accessoryIds:[],visionId:-1};
  const saved=characters.map(c=>({id:c.id,experience:0,joinStatus:'Join',usable:true,activeSkillIds:[action.id,unpaid.id],
    equippedSkillIds:[],baseParameters:[],equipment:gear}));
  const snapshot={characters:saved,party:saved.map(c=>c.id),inventory:[],resonances:[],player:{difficulty}};
  const model=Battle.createModel(catalog,snapshot,enemy,{difficulty,goals,rounds,broken,incomingMode:'boss'});
  const members=saved.map(row=>{
    const input={characterId:row.id,visionId:-1,equipment:gear,equippedSkillIds:[]},evaluation=model.evaluate(input);
    assert.equal(evaluation.valid,true,evaluation.reason);
    if(finishGuard)evaluation.finish={skillId:412620,visionId:13062,name:'Towering Rampart',kind:'protection',supported:true,mpCost:0,apCost:0};
    return {...input,evaluation};
  });
  return {scenario:model.scenario,solo:members[0].evaluation,members,party:()=>model.evaluateParty(members,{compareSupportPolicies:false}),
    exact:skillId=>model.evaluate({characterId:saved[0].id,visionId:-1,equipment:gear,equippedSkillIds:[],fixedActionId:skillId,exhaustiveActions:true})};
}
const hits=e=>e.resourceEvents.filter(event=>event.kind==='incoming');

test('difficulty scales enemy bars and Agility before the staggered boss can act',()=>{
  const config={speed:40,breakPower:100,breakBar:100};
  const easy=fixture({...config,difficulty:'Easy'}),expert=fixture({...config,difficulty:'Expert'});
  assert.deepEqual([easy.scenario.enemyHp,easy.scenario.enemyBreak,easy.scenario.enemyAgility],[6000,40,32]);
  assert.deepEqual([expert.scenario.enemyHp,expert.scenario.enemyBreak,expert.scenario.enemyAgility],[16000,160,56]);
  assert.equal(easy.solo.firstStagger,1);
  assert.equal(hits(easy.solo).length,0);
  assert.equal(expert.solo.firstStagger,0);
  assert.equal(hits(expert.solo).length,1);
  assert.equal(hits(fixture({broken:true,speed:300}).solo).length,0);
});

test('a boss with two selections can act before the breaker and lose its later selection to stagger',()=>{
  const f=fixture({speed:70,double:true,breakPower:1000});
  assert.equal(f.scenario.bossThreat.selections,2);
  assert.deepEqual(hits(f.solo).map(h=>h.bossSelection),[1]);
});

test('Double Action retargets after a knockout and Random Triple Threat distributes its three damage parts',()=>{
  const lethal=fixture({size:2,double:true,speed:500,bossPower:10000,hp:100}).party();
  for(const id of Object.keys(lethal.remainingHp)){
    assert.equal(lethal.remainingHp[id],0);
    assert.equal(lethal.resourceEvents[id].filter(h=>h.kind==='incoming').length,1);
  }
  const party=fixture({size:4,random:true}).party();
  const allocations=Object.values(party.resourceEvents).flat().filter(h=>h.kind==='incoming');
  assert.equal(allocations.reduce((sum,h)=>sum+h.landed,0),3);
  assert.ok(allocations.length>1,'the representative sample distributes hits over multiple living targets');
});

test('sampled durability charges failed paths even when other samples survive at full HP',()=>{
  const {solo,scenario}=fixture({accuracy:10,bossPower:9999,hp:100});
  assert.equal(solo.minimumRemainingHp,0);
  assert.ok(solo.remainingHp>0 && solo.remainingHp<100);
  const perPathMean=solo.remainingHp*.5-(1-solo.survivalProgress)*scenario.enemyHp;
  assert.ok(Math.abs(solo.durability-perPathMean)<1e-8);
  assert.ok(solo.durability<0);
});

test('a fourth-round HP-cost self-KO retains the three completed rounds',()=>{
  const {solo}=fixture({rounds:4,accuracy:0,playerSkill:400490,costPercent:25,hp:100});
  assert.equal(solo.remainingHp,0);
  assert.equal(solo.hpSpent,100);
  assert.equal(solo.survivalProgress,.75);
});

test('an entirely missed boss selection preserves Wilhelm’s one-use barrier',()=>{
  const f=fixture({speed:100,accuracy:0,rounds:2,breakPower:1000,finishGuard:true});
  const events=Object.values(f.party().resourceEvents).flat();
  assert.ok(events.some(event=>event.round===1 && event.kind==='finish-protection'));
  const second=events.find(event=>event.round===2 && event.kind==='incoming');
  assert.ok(second.guardEffects.some(guard=>guard.effectId===16129));
  assert.equal(second.landed,0);
  assert.equal(second.guardsConsumed,false);
});

test('a 50% ally heal keeps the same goal contribution when its recipient adds HP gear',()=>{
  const f=fixture({size:2,goals:['healing']});
  f.members[0].evaluation.roleActions=[{skillId:210010,role:'healer',group:false,hpPercent:50,mpCost:6}];
  const plain=f.party();
  f.members[1].evaluation.stats={...f.members[1].evaluation.stats,MaxHitPoint:2000};
  const higherHp=f.party();
  assert.equal(plain.healing,500);
  assert.equal(higherHp.healing,1000);
  assert.equal(plain.roleOptions.healer.share,.5);
  assert.equal(higherHp.roleOptions.healer.share,.5);
  assert.equal(plain.score,higherHp.score);
});

test('an affordable exact durability build can rank after preemption and cannot claim an unpaid action',()=>{
  const weak=fixture({speed:500,bossPower:10000,hp:100}),strong=fixture({speed:500,bossPower:10000,hp:500});
  const a=weak.exact(220010),b=strong.exact(220010);
  assert.ok(a.valid && b.valid);
  assert.equal(a.fightDamage,0);
  assert.equal(b.fightDamage,0);
  assert.ok(b.survivalProgress>a.survivalProgress && b.score>a.score);
  assert.equal(strong.exact(910025).valid,false);
  const preempted=fixture({speed:500,bossPower:10000,hp:100,goals:['damage']}).exact(220010);
  assert.equal(preempted.valid,true);
  assert.equal(preempted.score,0);
});
