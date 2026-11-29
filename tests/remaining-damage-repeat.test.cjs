const test=require('node:test');
const assert=require('node:assert/strict');
const B=require('../docs/battle.js');
const D=require('../docs/damage.js');
const native=require('../docs/data/catalog.json');
const rules=require('../docs/skill-rules.json');

function fixture({mp=200,skills=[420010],passives=[1414],breakPoint=1e12,incomingDamage=0,critical=false,configure=()=>{},options={}}={}){
  const equipment={weaponId:-1,armorId:-1,accessoryIds:[],visionId:-1};
  const character={...native.characters.find(row=>row.id===1001),levelParamId:1,passiveIds:[],baseSkillEquipCost:500,
    stats:{HitPoint:1000,MagicPoint:mp,Attack:100,Intelligence:100,Divine:30,Defence:30,Mind:30,Agility:50}};
  const catalog={...native,skillRules:rules,characters:[character],skills:native.skills.filter(row=>skills.includes(row.id)),
    visions:[],masterSkills:[],equipment:[],artifacts:[],statGrowth:{1:{rows:[{level:1,requiredExperience:0,adds:{},skillIds:[...skills,...passives]}]}}};
  const snapshot={characters:[{id:1001,joinStatus:'Join',usable:true,experience:0,baseParameters:Array(20).fill(0),activeSkillIds:[],equippedSkillIds:Array(8).fill(-1),equipment}],
    inventory:[],resonances:[],party:[1001],player:{difficulty:'Normal'}};
  const enemy={id:999,level:1,stats:{MaxHitPoint:1e12,MaxBreakPoint:breakPoint,Defence:50,Mind:50,Agility:0},resistances:{},passiveIds:[],skillIds:[]};
  configure(catalog,snapshot,enemy);
  const model=B.createModel(catalog,snapshot,enemy,{goals:['damage'],jointOptimization:true,jointAbilityBudget:8,rounds:1,includeSupportOptions:false,incomingDamage,critical,...options});
  const input={characterId:1001,visionId:equipment.visionId,equipment};
  const fixed=ids=>{
    const result=model.evaluate({...input,equippedSkillIds:ids});
    assert.equal(result.valid,true,JSON.stringify(result));
    assert.ok(result.skillCost<=result.skillBudget);
    assert.ok(result.equippedSkillIds.length<=result.maxSkillSlots);
    return result;
  };
  return {catalog,model,input,fixed};
}

test('native Dual Spellblade adds exactly one separately paid ordinary cast without another active AP charge',()=>{
  const {fixed}=fixture();
  const plain=fixed([420010]),repeated=fixed([420010,1414]);
  assert.equal(plain.actionCount,1);
  assert.equal(repeated.actionCount,2);
  assert.deepEqual(repeated.turn.leaves.map(leaf=>[leaf.skillId,!!leaf.nativeRepeat]),[[420010,false],[420010,true]]);
  assert.equal(repeated.turnMp,10);
  assert.equal(repeated.remainingMp,190);
  assert.equal(repeated.skillCost-plain.skillCost,40);
  assert.equal(repeated.equippedSkillIds.filter(id=>id===420010).length,1);
  assert.deepEqual(repeated.resourceEvents.filter(event=>event.mpCost>0).map(event=>[event.skillId,event.mpCost]),[[420010,5],[420010,5]]);
});

test('the original Spellblade remains valid when its generated clone fails fresh MP affordability',()=>{
  const {fixed}=fixture({mp:7});
  const result=fixed([420010,1414]);
  assert.equal(result.actionCount,2,'the selected queue includes the generated clone');
  assert.equal(result.turn.selectionMp,5,'selection does not require both payments upfront');
  assert.equal(result.remainingMp,2);
  assert.deepEqual(result.resourceEvents.filter(event=>event.mpCost>0).map(event=>[event.skillId,event.mpCost]),[[420010,5]]);
  assert.ok(result.resourceSkips.some(event=>event.skillId===420010 && /Insufficient MP/.test(event.reason)));
  assert.ok(result.fightDamage>0,'the original completed damage is retained');
});

test('a gear replay recalculates repeat sources and MP, and cannot use a removed selector or lose a pinned slot',()=>{
  const accessoryId=9876,ids=[420010,400710];
  const f=fixture({skills:ids,passives:[],configure:catalog=>{
    const item=native.equipment.find(item=>item.type==='Accessory');
    catalog.equipment=[{...item,id:accessoryId,stats:{},passiveIds:[1414]}];
  }});
  const plain=f.fixed(ids),equipment={...f.input.equipment,accessoryIds:[accessoryId]};
  const replay=f.model.evaluate({...f.input,equipment,equippedSkillIds:ids,fixedRoute:plain});
  const independent=f.model.evaluate({...f.input,equipment,equippedSkillIds:ids});
  assert.equal(replay.valid,true);assert.equal(plain.actionCount,2);assert.equal(replay.actionCount,4);
  assert.equal(replay.remainingMp,180);assert.equal(replay.fightDamage,independent.fightDamage);
  const returned=f.model.evaluate({...f.input,equippedSkillIds:ids,fixedRoute:replay});
  assert.equal(returned.fightDamage,plain.fightDamage);assert.equal(returned.remainingMp,190);
  assert.equal(f.model.evaluate({...f.input,equippedSkillIds:[420010],fixedRoute:plain}).valid,false);
  assert.equal(f.model.evaluate({...f.input,equippedSkillIds:ids,lockedSkillIds:[1414],fixedRoute:plain}).valid,false);
  const explanations=f.model.explainAbilities({...f.input,evaluation:plain},{quickSearch:true});
  assert.equal(explanations.find(row=>row.id===400710).without.valid,false);
});

test('Spellblade Wielder alone is not mistaken for the native repeat source',()=>{
  const {fixed}=fixture({passives:[1415]});
  const result=fixed([420010,1415]);
  assert.equal(result.actionCount,1);
  assert.equal(result.remainingMp,195);
  assert.equal(result.turn.leaves.some(leaf=>leaf.nativeRepeat),false);
});

test('a learned repeat gated by both attribute and Resonance command wins the bounded shortlist and pays each of eight casts',()=>{
  const passiveId=98101,effectId=98201,visionId=98301,commandId=98401,blade=420010,otherBlade=420040,spell=220010;
  function configure(catalog,snapshot){
    const base=catalog.effects.find(effect=>effect.id===54212),params=base.params.slice();
    params[7]=commandId;
    catalog.effects=[...catalog.effects,{...base,id:effectId,params}];
    const donor=catalog.passives.find(passive=>passive.id===1414);
    catalog.passives=[{...donor,id:passiveId,effects:[effectId],effectBundles:donor.effectBundles.map(bundle=>({...bundle,effectId}))}];
    catalog.visions=[{id:visionId,name:'Custom Resonance',commandId,awakening:[{requiredPoints:0,grants:[blade,spell].map(id=>({type:'ActiveSkill',id}))}],synchro:[]}];
    snapshot.resonances=[{id:visionId,awakeningPoints:0,sync:[]}];snapshot.characters[0].equipment.visionId=visionId;
  }
  const make=actionId=>fixture({skills:[blade,otherBlade,spell,400650,400710],passives:[passiveId],configure,
    options:{actionId,jointAbilityBudget:1}});
  const f=make(blade),best=f.model.evaluate(f.input);
  assert.equal(best.valid,true);
  assert.ok(best.equippedSkillIds.includes(passiveId),'the optional learned passive was equipped on the first complete ability package');
  assert.equal(best.actionCount,8);
  assert.deepEqual(best.turn.wrapperIds.sort(),[400650,400710]);
  assert.ok(best.turn.leaves.every(leaf=>leaf.context.queuedCommandId===commandId));
  assert.equal(best.turn.leaves.filter(leaf=>leaf.nativeRepeat).length,4);
  assert.equal(best.resourceEvents.filter(event=>event.skillId===blade && event.mpCost===5).length,8);
  assert.equal(best.remainingMp,120);
  assert.equal(best.skillCost,150,'only the two wrappers and the repeat passive consume AP');
  for(const id of [otherBlade,spell]){
    const mismatch=make(id),result=mismatch.fixed([id,passiveId,400650,400710]);
    assert.ok(result.turn.leaves.every(leaf=>!leaf.nativeRepeat),'both the selected command source and the attribute must match');
  }
});

test('the first budgeted recipe exploits the target weakness with an affordable wrapper at low MP',()=>{
  for(const [weak,absorbed,expected] of [['Ice','Fire',420040],['Fire','Ice',420010]]){
    const f=fixture({mp:10,skills:[420010,420040,400650,400710],passives:[],
      configure:(_catalog,_snapshot,enemy)=>{enemy.resistances={[weak]:'Weakness',[absorbed]:'Absorb'};},
      options:{jointAbilityBudget:1}});
    const result=f.model.evaluate(f.input);
    assert.equal(result.valid,true);
    assert.equal(result.skillId,expected);
    assert.deepEqual(result.turn.wrapperIds,[400710]);
    assert.equal(result.fightDamage,f.fixed([expected,400710]).fightDamage);
    assert.equal(result.remainingMp,0);
  }
});

test('the unpinned action shortlist values learned Spellblade repeats and Magic Barrage power per cast',()=>{
  const blade=420010,spell=220010;
  const f=fixture({mp:400,skills:[blade,spell,400650,400710,400360],
    configure:catalog=>{catalog.skills=catalog.skills.map(row=>row.id===spell?{...row,mag:row.mag*1.4}:row);},
    options:{jointAbilityBudget:1}});
  assert.ok(f.fixed([spell]).fightDamage>f.fixed([blade]).fightDamage,'the individual spell is stronger');
  const physical=f.fixed([blade,1414,400650,400710]),magical=f.fixed([spell,400650,400360]);
  assert.equal(physical.actionCount,8);assert.equal(magical.actionCount,8);
  assert.ok(physical.fightDamage>magical.fightDamage,'the complete physical sequence is stronger');
  const automatic=f.model.evaluate(f.input);
  assert.equal(automatic.skillId,blade);
  assert.equal(automatic.fightDamage,physical.fightDamage);
});

test('an optional zero-AP ability which contributes nothing to this fight leaves its slot free unless pinned',()=>{
  const fillerId=11;
  const f=fixture({passives:[1414,fillerId],configure:catalog=>{
    catalog.passives=[...catalog.passives,{id:fillerId,name:'Field ability',equipCost:0,effects:[],effectBundles:[]}];
  }});
  const best=f.model.evaluate(f.input),pinned=f.model.evaluate({...f.input,lockedSkillIds:[fillerId]});
  assert.equal(best.valid,true);assert.equal(pinned.valid,true);
  assert.equal(best.score,pinned.score);assert.equal(best.skillCost,pinned.skillCost);
  assert.ok(best.equippedSkillIds.includes(1414));
  assert.ok(!best.equippedSkillIds.includes(fillerId));assert.ok(pinned.equippedSkillIds.includes(fillerId));
});

test('manual Arms A/B selection appends one A/B repeat batch, also once in Additional',()=>{
  const f=fixture({skills:[420010,420040,400650],breakPoint:1});
  const ids=[420010,420040,400650,1414],initial=f.fixed(ids);
  assert.equal(initial.actionCount,4);
  const base=initial.turn.leaves.filter(leaf=>!leaf.nativeRepeat).map((leaf,index)=>({...leaf,skillId:index?420040:420010}));
  const turn={...initial.turn,leaves:base,steps:[...initial.turn.steps.filter(step=>step.kind==='wrapper'),...base],actions:2,hasNativeRepeats:false,mp:50};
  const result=f.model.evaluate({...f.input,lockedSkillIds:ids,refineEvaluation:{...initial,skillId:420010,turn,equippedSkillIds:ids}});
  assert.equal(result.valid,true,JSON.stringify(result));
  assert.deepEqual(result.turn.leaves.map(leaf=>leaf.skillId),[420010,420040,420010,420040]);
  assert.equal(result.turn.leaves.filter(leaf=>leaf.nativeRepeat).length,2);
  assert.equal(result.skillCost,initial.skillCost);
  const events=result.resourceEvents.filter(event=>[420010,420040].includes(event.skillId));
  assert.deepEqual(events.filter(event=>event.phase==='normal').map(event=>event.skillId),[420010,420040,420010,420040]);
  assert.deepEqual(events.filter(event=>event.phase==='additional').map(event=>event.skillId),[420010,420040,420010,420040]);
  assert.equal(result.remainingMp,80,'each participation pays Arms40 and four Spellblade5 costs');
});

test('Braver intrinsic CritMul13300 contributes once to HP and stagger in static and live scoring',()=>{
  const still=fixture({skills:[446000],passives:[],critical:true});
  const live=fixture({skills:[446000],passives:[],critical:true,incomingDamage:1});
  const staticResult=still.fixed([446000]),liveResult=live.fixed([446000]);
  const leaf=staticResult.leafResults[0],skill=still.catalog.skills[0];
  assert.equal(leaf.common.criticalBonus,.05);
  assert.equal(leaf.damage,D.damage({...leaf.common,critical:true}).amount);
  assert.equal(leaf.breakDamage,D.breakDamage({skill,level:1,targetLevel:1,critical:true,criticalBonus:.05,rules:still.catalog.battleRules}).amount);
  const row=liveResult.stateLeafResults.find(row=>row.skillId===446000);
  assert.equal(row.common.criticalBonus,.05);
  assert.equal(row.damage,leaf.damage);
  assert.equal(row.breakDamage,leaf.breakDamage);
});
