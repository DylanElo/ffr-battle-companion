const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const Search=require('../docs/search.js');
function fixture(n=1){
  const characters=Array.from({length:n},(_,i)=>({id:i+1,name:'Host '+i,sex:'Male',weaponType:'Sword',armorTypes:[]}));
  const gear={visionId:-1,weaponId:-1,armorId:-1,accessoryIds:[]};
  return {catalog:{characters,enemies:[{id:1}],skillRules:{},equipment:[],visions:[]},snapshot:{characters:characters.map(c=>({...c,joinStatus:'Join',usable:true,equipment:{...gear}})),inventory:[],resonances:[],party:characters.map(c=>c.id)}};
}
test('a stronger ability package on identical seed gear survives ordinary joint reevaluation',()=>{
  const {catalog,snapshot}=fixture(2),calls=[];
  const r=Search.rankParties(catalog,snapshot,{options:{partySize:2,jointOptimization:true,perLoadoutBudget:12,maxEvaluations:60},evaluate:args=>{
    calls.push([args.characterId,args.jointAbilityBudget]);return {valid:true,score:args.jointAbilityBudget===4?1:5,equippedSkillIds:[]};
  },evaluateGear:()=>({valid:true,score:1,equippedSkillIds:[]})});
  assert.equal(r.results[0].score,10);
  assert.ok(calls.some(([,depth])=>depth===4));
});
test('a scarce early healer survives a narrow damage-ranked party beam',()=>{
  const {catalog,snapshot}=fixture(2);
  catalog.visions=[{id:100},{id:101}];snapshot.resonances=catalog.visions.map(({id})=>({id}));
  const results=Search.rankParties(catalog,snapshot,{options:{partySize:2,minHealers:1,jointOptimization:true,beamWidth:1,maxEvaluations:60,visionIds:[100,101],perLoadoutBudget:4},
    evaluate:({characterId,visionId})=>({valid:true,score:visionId===100?100:1,canHeal:characterId===1 && visionId===101})}).results;
  assert.ok(results.length);
  assert.ok(results[0].members.some(m=>m.characterId===1 && m.roles.includes('healer')));
});
test('fully simulated party checkpoints arrive during team comparison and multiple distinct finalists get full samples',()=>{
  const {catalog,snapshot}=fixture(4),check=[],full=[];
  let phase='';
  const result=Search.rankParties(catalog,snapshot,{options:{partySize:2,maxResults:2,jointOptimization:true,maxEvaluations:100,perLoadoutBudget:4},
    progress:message=>{phase=message;},checkpoint:checkpoint=>check.push([phase,checkpoint.results[0].score]),
    evaluate:({characterId})=>({valid:true,score:characterId}),
    evaluateParty:(members,{samples})=>{
      if(members.length!==2)return {score:1};
      const sum=members.reduce((a,m)=>a+m.characterId,0);
      if(!samples)full.push(members.map(m=>m.characterId).join(','));
      return {score:samples?sum:100+sum};
    }});
  assert.ok(check.some(([stage])=>stage.startsWith('Comparing parties')));
  assert.ok(new Set(full).size>=4);
  assert.equal(result.results[0].score,107);
});
test('gear changes unlocking AP can win even when the fixed command scores lower on them',()=>{
  const {catalog,snapshot}=fixture(2);
  catalog.equipment=[{id:10,type:'Weapon',detailType:'Sword',stats:{Attack:16}},{id:11,type:'Weapon',detailType:'Sword',stats:{EquipCost:40}}];
  snapshot.inventory=catalog.equipment.map(({id})=>({id,quantity:2}));
  const cands=Search.buildCandidates(catalog,snapshot,1,{evaluate:({equipment,jointAbilityBudget})=>({valid:true,skillId:50,score:equipment.weaponId===11 && jointAbilityBudget!==4?200:equipment.weaponId===10?20:1,equippedSkillIds:[50]}),
    evaluateGear:({equipment})=>({valid:true,skillId:50,score:equipment.weaponId===10?20:1,equippedSkillIds:[50]})},
    {jointOptimization:true,partySize:2,visionIds:[-1],maxEvaluations:30,perLoadoutBudget:12});
  assert.equal(Math.max(...cands.map(c=>c.score)),200);
});
test('the scored single finalist keeps exact empty positions and a required accessory stays on its physical slot',()=>{
  const {catalog,snapshot}=fixture();const g=snapshot.characters[0].equipment;g.accessoryIds=[11,12];
  catalog.equipment=[11,12].map(id=>({id,type:'Accessory',stats:{Attack:id}}));
  snapshot.inventory=catalog.equipment.map(({id})=>({id,quantity:1}));
  const score=({equipment})=>({valid:true,score:1,equippedSkillIds:[]});
  const opt={visionIds:[-1],partySize:1,jointOptimization:true,locks:{accessoryIds:[12],accessorySlots:[null,12]},maxEvaluations:16,perLoadoutBudget:8};
  const pooled=Search.buildCandidates(catalog,snapshot,1,{evaluate:score},opt);
  assert.ok(pooled.length);assert.ok(pooled.every(c=>c.equipment.accessoryIds[1]===12));
  const exact={...g,accessoryIds:[-1,12]};
  const refined=Search.buildCandidates(catalog,snapshot,1,{evaluate:score},{...opt,fixedEquipment:exact,maxEvaluations:1});
  assert.deepEqual(refined.map(c=>c.equipment),[exact]);
});

test('a saved passive-bearing order and its reversed gear trial always retain their own scores',()=>{
  const {catalog,snapshot}=fixture();snapshot.characters[0].equipment.accessoryIds=[12,11];
  catalog.equipment=[11,12].map(id=>({id,type:'Accessory',stats:{},passiveIds:[id+100]}));
  snapshot.inventory=catalog.equipment.map(({id})=>({id,quantity:1}));
  const score=ids=>ids.join(',')==='12,11'?10:ids.join(',')==='11,12'?20:0;
  const candidates=Search.buildCandidates(catalog,snapshot,1,{evaluate:({equipment})=>({valid:true,score:score(equipment.accessoryIds)})},
    {partySize:1,visionIds:[-1],perLoadoutBudget:50,maxEvaluations:50,candidatesPerVision:12});
  assert.ok(candidates.some(c=>c.equipment.accessoryIds.join(',')==='12,11' && c.score===10));
  assert.ok(candidates.some(c=>c.equipment.accessoryIds.join(',')==='11,12' && c.score===20));
});
async function worker(f,model,rankParties,clock=performance){
  const messages=[];
  const context={importScripts(){},performance:clock,self:{postMessage:m=>messages.push(m)},CompanionBattle:{createModel:()=>model},CompanionSearch:{rankParties}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../docs/optimizer-worker.js'),'utf8'),context);
  await context.self.onmessage({data:{...f,id:1,enemyId:1,options:{partySize:2}}});
  return messages;
}
test('a saved free ally action stays out of paid slots, an unlocked Spirit is paid for its granted action, and gear replays standby',async()=>{
  const f=fixture(2),saved=f.snapshot.characters[0],grant=50,spirit=60,free=70,standby={skillId:grant,equippedSkillIds:[spirit],turn:{roleStandby:true}};
  f.catalog.masterSkills=[{id:spirit,grants:{activeIds:[grant]}}];saved.equippedSkillIds=[];
  const evCalls=[],prepared={active:[],learn:{learnedActiveIds:[],learnedPassiveIds:[],masterSkillIds:[spirit],freeActiveIds:[free]},free:new Set([free]),
   healSkills:[{id:free,relation:'Friendlies'},{id:grant,relation:'Friendlies'}]};
  const model={prep:()=>prepared,evaluate:args=>{evCalls.push(args);return {valid:false};}};
  const seen=[],result=await worker(f,model,(_c,_s,cb)=>{
    cb.savedMember(saved,'healer',ids=>{seen.push([...ids]);return {roles:ids.includes(spirit)?['healer']:[]};});
    cb.evaluateGear({characterId:1},standby);return {results:[]};
  });
  assert.equal(result.at(-1).type,'result');assert.ok(!seen.flat().includes(free));
  assert.ok(!seen.flat().includes(grant));assert.ok(seen.some(ids=>ids.includes(spirit)));
  assert.equal(evCalls[0].fixedRoute,standby);
});

test('long party evaluations stream throttled host and encounter activity with reported work counts',async()=>{
  const f=fixture(2);f.snapshot.party=[];let now=0;
  const model={evaluate:({onSearchProgress})=>{
    for(let n=1;n<=150;n++){now+=40;onSearchProgress({stage:'Ability packages',checked:n,total:null});}
    return {valid:true};
  },evaluateParty:(_members,{onSearchProgress})=>{
    for(let n=1;n<=40;n++){now+=50;onSearchProgress({stage:'Party policies',checked:n,total:40});}
    return {score:1};
  }};
  const messages=await worker(f,model,(_c,_s,cb)=>{
    cb.progress('Building Host 0');
    cb.evaluate({characterId:1,visionId:-1});
    cb.evaluateParty([{characterId:1}],{});return {results:[]};
  },{now:()=>now});
  const progress=messages.filter(m=>m.type==='progress').map(m=>m.message);
  assert.ok(progress.some(s=>s.includes('Building Host 0 · Host 0 / No Resonance · Ability packages 10')));
  assert.ok(progress.some(s=>s.includes('Party policies 40 of 40 · 1 member evaluation and')));
  assert.ok(progress.length>=20 && progress.length<=26);
  assert.equal(messages.at(-1).type,'result');
});
test('an unknown saved party character cannot discard completed recommendations',async()=>{
  const f=fixture(2);f.catalog.characters=f.catalog.characters.slice(0,1);
  const result=await worker(f,{evaluate:({characterId})=>{if(characterId===2)throw Error('Unknown saved character');return {valid:true};}},()=>({results:[]}));
  assert.equal(result.at(-1).type,'result');assert.equal(result.at(-1).result.current,null);
});

test('equipment and Resonances held by an unavailable character stay reserved in both party modes',()=>{
  const f=fixture(3),left=f.snapshot.characters[2];
  left.joinStatus='Leave';left.usable=false;left.equipment={...left.equipment,weaponId:22,visionId:100};
  f.catalog.equipment=[{id:22,type:'Weapon',detailType:'Sword',stats:{Attack:20}}];
  f.catalog.visions=[{id:100}];f.snapshot.inventory=[{id:22,quantity:1}];f.snapshot.resonances=[{id:100}];
  for(const reserveNonParty of [true,false]){
    const result=Search.rankParties(f.catalog,f.snapshot,{options:{partySize:2,reserveNonParty,maxEvaluations:50,perLoadoutBudget:10},
      evaluate:({visionId,equipment})=>({valid:true,score:visionId===100 || equipment.weaponId===22?100:1})});
    assert.ok(result.results.length);
    assert.ok(result.results[0].members.every(m=>m.equipment.weaponId!==22 && m.visionId!==100));
  }
});

test('a lower-scoring paid support alternative can satisfy the party role while another member keeps their damage loadout',()=>{
  const f=fixture(3),options={partySize:3,minHealers:1,minProtectors:1,jointOptimization:true,maxResults:3,maxEvaluations:100,perLoadoutBudget:8};
  const evaluate=({characterId})=>{
    const attacker={valid:true,score:100,equippedSkillIds:[11],skillId:11};
    const healer={valid:true,score:70,equippedSkillIds:[12],skillId:11,canHeal:true};
    const guard={valid:true,score:60,equippedSkillIds:[13],skillId:11,canProtect:true};
    return {...attacker,roleAlternatives:characterId===1?[healer]:characterId===2?[guard]:[]};
  };
  const result=Search.rankParties(f.catalog,f.snapshot,{options,evaluate});
  assert.equal(result.results[0].score,230);
  const byHost=new Map(result.results[0].members.map(m=>[m.characterId,m.evaluation.equippedSkillIds]));
  assert.deepEqual(byHost.get(1),[12]);assert.deepEqual(byHost.get(2),[13]);assert.deepEqual(byHost.get(3),[11]);
});

test('the party simulation selects a paid Cure or its granting Spirit alongside a damage specialist',()=>{
  const stock=require('../docs/data/catalog.json'),Battle=require('../docs/battle.js');
  const options={partySize:2,minHealers:1,jointOptimization:true,goals:['damage'],rounds:1,maxEvaluations:60,perLoadoutBudget:6};
  const enemy={id:99001,isBoss:true,level:1,stats:{MaxHitPoint:100000,MaxBreakPoint:100000,Defence:10,Mind:10,Attack:50,Agility:1},passiveIds:[],resistances:{},skillIds:[500020]};
  for(const source of [210010,98401]){
    const f=fixture(2),spirit=source===98401;
    const characters=f.catalog.characters.map((c,i)=>({...stock.characters[i],id:c.id,levelParamId:c.id,
      stats:{HitPoint:9999,MagicPoint:999,Defence:35,Mind:35,Attack:120,Agility:800},baseSkillEquipCost:100,passiveIds:[]}));
    const catalog={...stock,skillRules:require('../docs/skill-rules.json'),characters,visions:[],equipment:[],artifacts:[],
      masterSkills:spirit?[{id:source,name:'Cure Spirit',equipCost:10,grants:{activeIds:[210010],passiveIds:[]}}]:[],
      statGrowth:Object.fromEntries(characters.map(c=>[c.id,{rows:[{level:1,requiredExperience:0,adds:{},skillIds:c.id===1 && !spirit?[1273,source]:[1273]}]}]))};
    const snapshot={...f.snapshot,player:{difficulty:'Normal'},characters:f.snapshot.characters.map(c=>({...c,experience:0,
      baseParameters:[],activeSkillIds:[401010],equippedSkillIds:[spirit && c.id===1?source:-1]}))};
    const model=Battle.createModel(catalog,snapshot,enemy,options);
    const result=Search.rankParties(catalog,snapshot,{options,enemy,evaluate:model.evaluate,evaluateParty:model.evaluateParty});
    const party=result.results[0];assert.ok(party);assert.equal(Search.validateParty(catalog,snapshot,party.members,options),'');
    const healer=party.members.find(m=>m.roles.includes('healer')),damage=party.members.find(m=>m!==healer);
    assert.deepEqual(healer.evaluation.equippedSkillIds,[source]);assert.deepEqual(damage.evaluation.equippedSkillIds,[1273]);
    assert.ok(healer.evaluation.roleActions.some(move=>move.skillId===210010));
  }
});
