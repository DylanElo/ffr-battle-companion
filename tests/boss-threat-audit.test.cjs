const test=require('node:test'),assert=require('node:assert/strict');
const Battle=require('../docs/battle.js'),Boss=require('../docs/boss-threat.js'),P=require('../docs/passives.js');
const stock=require('../docs/data/catalog.json'),skillRules=require('../docs/skill-rules.json');
const bySkill=new Map(stock.skills.map(s=>[s.id,s]));
const equipment={visionId:-1,weaponId:-1,armorId:-1,accessoryIds:[]};
const target={id:99001,name:'Training target',isBoss:true,level:1,stats:{MaxHitPoint:100000,MaxBreakPoint:100000,Defence:10,Mind:10,Attack:50,Agility:1},passiveIds:[],resistances:{},skillIds:[500020]};
function fixture({enemy=target,options={},passiveIds=[],free=[],learned=[],slots=8,extra={},inventory=[]}={}){
  const native={...stock.characters[0],id:1001,name:'Rain',levelParamId:1,stats:{HitPoint:9999,MagicPoint:999,Defence:35,Mind:35,Attack:120,Agility:800},baseSkillEquipCost:100,passiveIds};
  const character={id:1001,usable:true,joinStatus:'Join',experience:0,baseParameters:[],activeSkillIds:[401010,...free],equippedSkillIds:Array(slots).fill(-1),equipment};
  const catalog={...stock,skillRules,characters:[native],visions:[],equipment:[],masterSkills:[],artifacts:[],
    statGrowth:{1:{rows:[{level:1,requiredExperience:0,adds:{},skillIds:learned}]}},...extra};
  const snapshot={characters:[character],resonances:[],inventory,party:[1001],player:{difficulty:'Normal'}};
  const model=Battle.createModel(catalog,snapshot,enemy || Battle.generalEnemy(catalog,snapshot),{goals:['damage'],rounds:4,...options});
  return {model,character,input:{characterId:1001,visionId:-1,equipment}};
}
test('25 stock boss variants list magical threats outside every positive-weight pool',()=>{
  const ids=[];
  for(const boss of stock.enemies.filter(e=>e.isBoss)){
    const p=Boss.profile(boss,bySkill);
    if(!p.skills.some(move=>move.damageType==='Magic') && p.damageTypes.includes('Magic'))ids.push(boss.id);
    for(const move of p.scriptedSkills){
      assert.equal(move.share,undefined);
      assert.equal(p.pools.some(pool=>pool.some(m=>m.id===move.id)),false);
    }
  }
  assert.deepEqual(ids.sort((a,b)=>a-b),[250,419,592,601,612,654,690,841,852,904,2032,2046,2047,2052,2087,2089,2090,2091,4002,4014,4015,4016,4020,4021,4022]);
});
test('Any fight retains both guards and all-type Bulwark with no fabricated incoming hit',()=>{
  const {model,input}=fixture({enemy:null,free:[230040,230060,405080,414710,403030],options:{incomingMode:'boss'}});
  const prep=model.prep(1001,-1);
  assert.deepEqual(prep.protectSkills.map(s=>s.id).sort(),[230040,230060,405080]);
  assert.equal(prep.healSkills.some(s=>s.id===403030),false,'Radiant Restoration selects KO targets');
  assert.equal(prep.protections.get(405080).guards[0].type,'all');
  const result=model.evaluate({...input,current:true});
  assert.equal(result.valid,true,result.reason);assert.equal(result.remainingHp,result.stats.MaxHitPoint);
});
test('partially resisted Deprotect and Deshell require the landed scenario and cannot bypass immunity',()=>{
  for(const [resistance,outcome,eligible] of [[0,'guaranteed',true],[30,'guaranteed',false],[50,'landed',true],[100,'landed',false]]){
    const enemy={...target,statusResistances:{DeffenceDown:resistance,MindDown:resistance}};
    const {model}=fixture({enemy,free:[230080,230090],options:{debuffOutcome:outcome}});
    const ids=model.prep(1001,-1).offensiveSupport.map(r=>r.skillId);
    for(const id of [230080,230090])assert.equal(ids.includes(id),eligible);
    assert.equal(model.scenario.resistedDebuffs.MindDown,resistance || undefined);
  }
});
test('encounter notes match owned gear to an actual listed ailment and skip unrelated gear',()=>{
  const {model}=fixture({enemy:{...target,skillIds:[230020]},extra:{equipment:stock.equipment},inventory:[{id:12020,quantity:1},{id:12019,quantity:1}]});
  assert.deepEqual(model.scenario.bossThreat.statusGear,[{id:12020,name:'Silver-Rimmed Glasses',statuses:['Blind']}]);
  assert.deepEqual(model.scenario.bossThreat.skills,[]);
});
test('intrinsic Light Magic uses computed Mind plus Divine and respects source attack modifiers',()=>{
  const light={...bySkill.get(250020),element:'Light',accuracy:100,mag:100};
  const defender={stats:{PhysicalDefense:100,MagicalDefense:100},level:1,analysis:P.analyze(stock,[],{})};
  const hit=(mind,divine,offense)=>Boss.hit(light,{...target,stats:{...target.stats,Mind:mind,Divine:divine}},defender,stock.battleRules,1,offense).parts[0].ordinary;
  assert.ok(hit(90,0)>hit(0,0));assert.equal(hit(90,10),hit(100,0));
  assert.ok(hit(100,0,{modifiers:{},terms:[{kind:'statPercent',parameter:'Divine',value:100}]})>hit(100,0));
  const bosses=stock.enemies.filter(e=>e.isBoss);
  assert.equal(bosses.filter(e=>e.skillIds.some(id=>bySkill.get(id)?.element==='Light' && bySkill.get(id)?.calcType==='Magic')).length,40);
  const guardian=Boss.profile(bosses.find(e=>e.id===406),bySkill);
  assert.deepEqual(guardian.skills.filter(move=>move.element==='Light').map(move=>[move.name,move.share]),[['Laser',1/3]]);
});
test('derived defenses scale their computed parent and enemy Protect uses the realized round',()=>{
  const enemy={...target,stats:{...target.stats,Defence:100,PhysicalDefense:10}};
  const parent=Boss.parameter(enemy,'Defence',[],{Defence:-30});
  const defense=Boss.parameter(enemy,'PhysicalDefense',[{kind:'statPercent',parameter:'PhysicalDefense',value:50}],{},parent);
  assert.equal(defense,121,'native epsilon truncates -30% of 100 to -29 before scaling the derived stat');
  const attacks=passiveIds=>{
    const f=fixture({enemy:{...enemy,passiveIds},options:{actionId:401010}});
    const result=f.model.evaluate({...f.input,current:true});assert.equal(result.valid,true);
    return result.resourceEvents.filter(e=>e.skillId===401010 && e.phase==='normal').map(e=>e.damage);
  };
  const guarded=attacks([1290]),plain=attacks([]);
  assert.equal(guarded.length,4);assert.ok(guarded[0]<plain[0]);assert.equal(guarded[3],plain[3]);
});
test('Protect Opener expires after round three for named and manual incoming hits',()=>{
  for(const options of [{},{incomingDamage:100,incomingType:'Physic'}]){
    const run=passiveIds=>{
      const {model,input}=fixture({passiveIds,options:{...options,actionId:401010}});
      const result=model.evaluate({...input,current:true});assert.equal(result.valid,true,result.reason);
      return result.resourceEvents.filter(e=>e.kind==='incoming').map(e=>e.damage);
    };
    const open=run([1290]),plain=run([]);
    assert.equal(open.length,4);
    assert.ok(open[0]<plain[0]);assert.ok(open[2]<plain[2]);assert.equal(open[3],plain[3]);
  }
});
test('the paid healer competes with a full damage slot and retains a real physical source',()=>{
  for(const spirit of [false,true]){
    const spiritId=98401,options={partySize:2,minHealers:1,jointOptimization:true,goals:['damage'],rounds:1};
    const extra=spirit?{masterSkills:[{id:spiritId,name:'Cure Spirit',equipCost:10,grants:{activeIds:[210010],passiveIds:[]}}]}:{};
    const f=fixture({slots:1,learned:spirit?[1273]:[1273,210010],extra,options});
    if(spirit)f.character.equippedSkillIds=[spiritId];
    const best=f.model.evaluate(f.input);
    assert.equal(best.valid,true);assert.equal(best.canHeal,false);
    const healer=best.roleAlternatives?.find(e=>e.canHeal);
    assert.ok(healer);assert.equal(healer.roleActions.some(a=>a.skillId===210010),true);
    assert.deepEqual(healer.equippedSkillIds,[spirit?spiritId:210010]);
    assert.ok(best.fightDamage>healer.fightDamage);
  }
});
test('Healing Magic passives raise the actual Cure amount additively and leave Ability recovery unchanged',()=>{
  const cure=bySkill.get(210010);
  const amount=(passiveIds,skill=cure)=>{
    const {model,input}=fixture({passiveIds,free:[skill.id],extra:{skills:[bySkill.get(401010),skill]},
      options:{goals:['healing'],partySize:2,incomingMode:'fixed',rounds:1}});
    const result=model.evaluate({...input,current:true});
    assert.equal(result.valid,true);
    return result.roleActions.find(a=>a.role==='healer').amount;
  };
  const baseline=amount([]),both=amount([1282,1283]);
  assert.ok(both>=Math.floor(baseline*1.3) && both<=Math.ceil((baseline+1)*1.3));
  assert.ok(amount([1282])<amount([1283]));
  assert.equal(amount([1282,1283],{...cure,attr:'Ability'}),baseline);
  assert.equal(Battle.isHealing({...cure,calcType:'TargetMaxHPRatio',parameterVariationType:'RatioIncrease'}),true);
});

test('Alpherg reflects eligible spells before HP and stagger, including during a break',()=>{
  const alpherg=stock.enemies.find(enemy=>enemy.id===651),blizzaga=220070,meteor=220350;
  assert.ok(alpherg.passiveIds.includes(1071));
  const cast=(actionId,{passiveIds=[],enemy=alpherg,broken=false}={})=>{
    const {model,input}=fixture({enemy,free:[actionId],passiveIds,options:{actionId,broken,rounds:1,incomingMode:'fixed'}});
    const result=model.evaluate({...input,current:true});
    assert.equal(result.valid,true,result.reason);
    return result;
  };
  const unguarded={...alpherg,passiveIds:alpherg.passiveIds.filter(id=>id!==1071)};
  const reflected=cast(blizzaga);
  assert.deepEqual([reflected.fightDamage,reflected.fightBreakDamage,reflected.damageMin,reflected.damageMax],[0,0,0,0]);
  assert.ok(reflected.warnings.some(warning=>warning.includes('Reflect redirects')));
  assert.equal(cast(blizzaga,{broken:true}).fightDamage,0);
  assert.ok(cast(blizzaga,{enemy:unguarded}).fightDamage>0);
  assert.ok(cast(blizzaga,{passiveIds:[1065]}).fightDamage>0,'Piercing Magic');
  assert.ok(cast(meteor).fightDamage>0,'native spell penetration');
  assert.ok(cast(401010).fightDamage>0,'ordinary weapon attack');
});

test('incoming spells reflect only with an active target effect and without penetration',()=>{
  const spell=bySkill.get(250070);
  const hit=(skill,sourceIds,targetIds,round=1)=>{
    const defender={level:50,stats:{PhysicalDefense:50,MagicalDefense:50},analysis:P.analyze(stock,targetIds,{skill,round})};
    return Boss.hit(skill,target,defender,stock.battleRules,1,P.analyze(stock,sourceIds,{skill,round}));
  };
  assert.ok(Boss.expected(hit(spell,[],[]))>0);
  assert.equal(Boss.expected(hit(spell,[],[1071])),0);
  assert.ok(Boss.expected(hit(spell,[1065],[1071]))>0);
  assert.ok(Boss.expected(hit({...spell,attr:'Ability'},[],[1071]))>0,'magical Ability damage');
  assert.ok(Boss.expected(hit(bySkill.get(250350),[],[1071]))>0,'penetrating Meteor');
});

test('a stagger-only search uses damage only when the stagger result is tied',()=>{
  const base=bySkill.get(401010),make=(id,mag,breakDmg)=>({...base,id,name:String(id),mag,breakDmg});
  const attacks=[make(998001,1,70),make(998002,12,70),make(998003,300,60)];
  const enemy={...target,stats:{...target.stats,MaxHitPoint:10,MaxBreakPoint:10000000}};
  const {model,input}=fixture({enemy,free:attacks.map(skill=>skill.id),extra:{skills:attacks},
    options:{goals:['stagger'],rounds:1,incomingMode:'fixed'}});
  const evaluate=id=>model.evaluate({...input,current:true,fixedActionId:id});
  const [low,high,weaker]=attacks.map(skill=>evaluate(skill.id));
  for(const r of [low,high,weaker])assert.equal(r.valid,true,r.reason);
  assert.equal(low.fightBreakDamage,high.fightBreakDamage);
  assert.ok(low.fightBreakDamage>weaker.fightBreakDamage && weaker.fightDamage>high.fightDamage);
  assert.equal(low.score,high.score);
  assert.ok(high.score>weaker.score && high.tieBreakDamage>low.tieBreakDamage);
  assert.equal(evaluate(0).skillId,high.skillId);
});

test('Any fight samples the seven nearest bosses using the active formation level',()=>{
  const party=[1001,1002,1003,1004];
  const characters=stock.characters.map(native=>({
    id:native.id,equipment,joinStatus:'Join',usable:true,baseParameters:[],equippedSkillIds:[],
    experience:party.includes(native.id)?stock.statGrowth[native.levelParamId].rows.reduce((sum,row)=>sum+row.requiredExperience,0):0,
  }));
  const snapshot={characters,resonances:[],inventory:[],party};
  const full=Battle.generalEnemy(stock,snapshot);
  assert.equal(full.level,99);
  const onlyActive=Battle.generalEnemy(stock,{...snapshot,characters:characters.filter(row=>party.includes(row.id))});
  assert.deepEqual(full,onlyActive);
  assert.equal(Battle.generalEnemy(stock,{...snapshot,party:[-1,0,999999]}).level,1);
});
