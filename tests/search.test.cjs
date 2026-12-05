const test=require('node:test');
const assert=require('node:assert/strict');
const S=require('../docs/search.js');

test('finalization preserves cheaper equal-score abilities while retaining neutral gear fill and upgrades',()=>{
  for(const [cost,score,expectedWeapon] of [[40,10,-1],[0,10,10],[40,11,10]]){
    const {catalog,snapshot}=fixture(1);
    catalog.equipment=catalog.equipment.filter(item=>item.id===10);
    const equipment={weaponId:-1,armorId:-1,accessoryIds:[],visionId:100};
    const member={characterId:1,visionId:100,equipment,score:10,roles:[],evaluation:{skillCost:0,equippedSkillIds:[]}};
    const [result]=S.finalizeBuilds(catalog,snapshot,[member],new Map([[10,1]]),{
      options:{goals:['damage']},evaluate:({equipment})=>({valid:true,score:equipment.weaponId>0?score:10,
        skillCost:equipment.weaponId>0?cost:0,equippedSkillIds:[]})});
    assert.equal(result.equipment.weaponId,expectedWeapon,`cost ${cost}, score ${score}`);
  }
});

test('neutral accessory removal cannot replace a cheaper ability loadout with a costlier one',()=>{
  const {catalog,snapshot}=fixture(1);
  catalog.equipment=catalog.equipment.filter(item=>item.id===30);
  const equipment={weaponId:-1,armorId:-1,accessoryIds:[30],visionId:100};
  const member={characterId:1,visionId:100,equipment,score:10,roles:[],evaluation:{skillCost:0,equippedSkillIds:[]}};
  const [result]=S.finalizeBuilds(catalog,snapshot,[member],new Map([[30,1]]),{
    options:{goals:['damage']},evaluate:({equipment})=>({valid:true,score:10,
      skillCost:equipment.accessoryIds.includes(30)?0:40,equippedSkillIds:[]})});
  assert.deepEqual(result.equipment.accessoryIds,[30]);
  assert.equal(result.evaluation.skillCost,0);
});

function fixture(n=4) {
  return {
    catalog:{characters:Array.from({length:n},(_,i)=>({id:i+1,name:`C${i+1}`,sex:'Male',weaponType:'Sword',armorTypes:['Light']})),
      visions:Array.from({length:n},(_,i)=>({id:100+i,name:`Vision${i}`})),equipment:[
        {id:10,name:'Sword',type:'Weapon',detailType:'Sword',sexLimit:'None',stats:{PhysicalAttack:10}},
        {id:20,name:'Armor',type:'Armor',detailType:'Light',sexLimit:'None',stats:{}},
        {id:30,name:'A',type:'Accessory',detailType:'None',sexLimit:'None',stats:{},passiveIds:[1]},
        {id:31,name:'B',type:'Accessory',detailType:'None',sexLimit:'None',stats:{},passiveIds:[2]},
        {id:32,name:'Plain',type:'Accessory',detailType:'None',sexLimit:'None',stats:{PhysicalAttack:4}}
      ]},
    snapshot:{characters:Array.from({length:n},(_,i)=>({id:i+1,joinStatus:'Join',usable:true,
      equipment:{weaponId:-1,armorId:-1,accessoryIds:[-1,-1],visionId:100+i}})),
      inventory:[{id:10,quantity:1},{id:20,quantity:n},{id:30,quantity:1},{id:31,quantity:1},{id:32,quantity:8}],
      resonances:Array.from({length:n},(_,i)=>({id:100+i})),party:Array.from({length:Math.min(4,n)},(_,i)=>i+1)}
  };
}

function refinementFixture(){
  const f=fixture(2);f.catalog.equipment=[];f.snapshot.inventory=[];
  const evaluate=({characterId})=>({valid:true,score:10,skillId:401010,equippedSkillIds:[],turn:{leaves:[{skillId:401010}],steps:[{skillId:401010}]},canHeal:characterId===1});
  return {...f,evaluate,options:{partySize:2,fixedCharacterIds:[1,2],maxResults:1,maxEvaluations:200,perLoadoutBudget:0,
    timeMs:1000,partyTimeMs:1000,jointOptimization:true,minHealers:1,minProtectors:0}};
}

test('joint party refinement rejects individual gains that lose a required role or lower the complete party score',()=>{
  const f=refinementFixture(),calls=[],checkpoints=[];
  const result=S.rankParties(f.catalog,f.snapshot,{options:f.options,evaluate:f.evaluate,refine:args=>{
    calls.push(args);
    return {...f.evaluate(args),score:20,canHeal:false,upgraded:true};
  },evaluateParty:members=>({score:members.some(m=>m.evaluation.upgraded)?5:20}),checkpoint:r=>checkpoints.push(r)});
  assert.deepEqual(new Set(calls.map(call=>call.characterId)),new Set([1,2]));
  assert.ok(calls.length<=f.options.partySize*f.options.maxResults*2);
  assert.equal(result.results[0].score,20);
  assert.ok(result.results[0].members.every(m=>!m.evaluation.upgraded));
  assert.deepEqual(calls.find(call=>call.characterId===1).supportRoles,['healer']);
  assert.deepEqual(calls.find(call=>call.characterId===2).supportRoles,[]);
  assert.ok(checkpoints.length>0);
  assert.ok(checkpoints.every(r=>r.results[0].score===20));
});

test('joint party refinement accepts a lower individual score when complete party throughput improves',()=>{
  const f=refinementFixture();
  const result=S.rankParties(f.catalog,f.snapshot,{options:f.options,evaluate:f.evaluate,refine:args=>({
    ...f.evaluate(args),score:args.characterId===2?5:10,upgraded:args.characterId===2}),
    evaluateParty:members=>({score:members.some(m=>m.evaluation.upgraded)?30:20})});
  const best=result.results[0];
  assert.equal(best.score,30);
  assert.equal(best.members.find(member=>member.characterId===2).score,5);
  assert.equal(S.validateParty(f.catalog,f.snapshot,best.members,f.options),'');
});

test('quick party refinement proposals are rolled back if the full party objective declines',()=>{
  const f=refinementFixture(),checkpoints=[];
  const result=S.rankParties(f.catalog,f.snapshot,{options:f.options,evaluate:f.evaluate,
    refine:args=>({...f.evaluate(args),upgraded:args.characterId===2}),
    evaluateParty:(members,{samples}={})=>({score:members.some(member=>member.evaluation.upgraded)?samples===4?30:5:20}),
    checkpoint:result=>checkpoints.push(result)});
  assert.equal(result.results[0].score,20);
  assert.ok(result.results[0].members.every(member=>!member.evaluation.upgraded));
  assert.ok(checkpoints.every(result=>result.results[0].score===20));
});

test('leading party refinement gives every member a trial before further expensive full finalist scoring',()=>withClock(tick=>{
  const f=refinementFixture(),tried=[];
  const result=S.rankParties(f.catalog,f.snapshot,{options:{...f.options,deadline:6100,timeMs:100,partyTimeMs:6000},
    evaluate:args=>{tick(1);return f.evaluate(args);},
    refine:args=>{tried.push(args.characterId);tick(10000);return f.evaluate(args);},
    evaluateParty:(members,{samples}={})=>{tick(samples===4?25:2000);return {score:20};}});
  assert.deepEqual(tried.slice(0,2).sort(),[1,2]);
  assert.equal(result.results[0].score,20);
}));

test('party refinement trims redundant paid role support while preserving the required healer and checkpointing lower AP',()=>{
  const f=refinementFixture(),checkpoints=[];
  const evaluate=args=>({...f.evaluate(args),canHeal:true,skillCost:10});
  const result=S.rankParties(f.catalog,f.snapshot,{options:f.options,evaluate,
    refine:args=>({...evaluate(args),canHeal:args.supportRoles.includes('healer'),skillCost:args.supportRoles.includes('healer')?10:0}),
    evaluateParty:()=>({score:20}),checkpoint:result=>checkpoints.push(result)});
  const best=result.results[0];
  assert.equal(best.members.filter(member=>member.roles.includes('healer')).length,1);
  assert.equal(best.members.reduce((sum,member)=>sum+member.evaluation.skillCost,0),10);
  assert.equal(checkpoints.at(-1).results[0].members.reduce((sum,member)=>sum+member.evaluation.skillCost,0),10);
});

test('party startup reuses its completed evaluation on the same gear',()=>{
  const {catalog,snapshot}=fixture(1);catalog.equipment=[];snapshot.inventory=[];
  catalog.visions=[];snapshot.resonances=[];snapshot.characters[0].equipment.visionId=-1;
  const result=S.rankParties(catalog,snapshot,{options:{partySize:1,maxResults:1,jointOptimization:true,
    timeMs:1000,partyTimeMs:1000,seedEvaluationTimeMs:80,evaluationTimeMs:500,perLoadoutBudget:4,maxEvaluations:100},
    evaluate:()=>({score:30,equippedSkillIds:[]})});
  assert.equal(result.results[0].score,30);
});

test('a fully fixed party checkpoints its saved gear before option generation and never searches other characters',()=>{
  const {catalog,snapshot}=fixture(4),calls=[],checkpoints=[];
  snapshot.characters[0].equipment.weaponId=10;
  const result=S.rankParties(catalog,snapshot,{options:{partySize:2,fixedCharacterIds:[1,2],minHealers:1,
    jointOptimization:true,maxResults:1,timeMs:1000,partyTimeMs:1000,seedEvaluationTimeMs:80,evaluationTimeMs:500},
    evaluate:args=>{calls.push(args);return {score:10,canHeal:args.characterId===1};},
    evaluateParty:()=>({score:20}),checkpoint:result=>checkpoints.push({result,calls:calls.length})});
  assert.equal(checkpoints[0].calls,2);
  assert.deepEqual(calls.slice(0,2).map(call=>call.equipment.weaponId),[10,-1]);
  assert.ok(calls.every(call=>[1,2].includes(call.characterId)));
  assert.equal(result.results[0].score,20);
});

test('a fully scored party remains available while elapsed clocks advance',()=>withClock(tick=>{
  const f=refinementFixture(),checkpoints=[];
  const result=S.rankParties(f.catalog,f.snapshot,{options:{...f.options,deadline:50,timeMs:10,partyTimeMs:40},
    evaluate:args=>{tick(1);return f.evaluate(args);},evaluateParty:(members,{deadline})=>{
      assert.equal(deadline,undefined);tick(100);return {score:20};},checkpoint:result=>checkpoints.push(result)});
  assert.ok(checkpoints.length>0);
  assert.equal(result.results[0].score,20);
  assert.equal(S.validateParty(f.catalog,f.snapshot,result.results[0].members,f.options),'');
}));
const options={timeMs:0,maxEvaluations:100000,perLoadoutBudget:10000,candidatesPerVision:6,beamWidth:100,maxResults:3};

test('a budget exhausted by initial evaluations still returns the saved Resonance seed',()=>{
  const {catalog,snapshot}=fixture();
  const result=S.buildCandidates(catalog,snapshot,1,{evaluate:()=>({valid:true,score:10})},
    {maxEvaluations:1,timeMs:0,perLoadoutBudget:1,candidatesPerVision:1});
  assert.ok(result.some(c=>c.visionId===snapshot.characters[0].equipment.visionId));
});

test('budget exhaustion preserves every completed Resonance seed, including the better one',()=>{
  const {catalog,snapshot}=fixture(2),seen=[];
  const result=S.buildCandidates(catalog,snapshot,1,{evaluate:({visionId})=>{
    seen.push(visionId);return {score:visionId===101?100:1};
  }},{visionIds:[100,101],maxEvaluations:2,perLoadoutBudget:250,timeMs:0});
  assert.deepEqual(seen,[100,101]);
  assert.ok(result.some(c=>c.visionId===101 && c.score===100));
});

test('large accessory spaces preserve the baseline without materializing combinations',()=>{
  const {catalog,snapshot}=fixture(1);
  catalog.equipment=Array.from({length:96},(_,i)=>({id:1000+i,name:'Accessory',type:'Accessory',stats:{}}));
  snapshot.inventory=catalog.equipment.map(e=>({id:e.id,quantity:4}));
  snapshot.characters[0].equipment.accessoryIds=[-1,-1,-1,-1];
  let calls=0;
  const started=Date.now();
  const result=S.buildCandidates(catalog,snapshot,1,{evaluate:()=>{calls++;return {score:1};}},
    {visionIds:[100],maxEvaluations:1,perLoadoutBudget:1,timeMs:1});
  assert.ok(Date.now()-started<500,'preparing combinations must not enumerate millions of arrays');
  assert.equal(calls,1);
  assert.equal(result.length,1);
});

test('search ownership includes equipped-only items without double-counting inventory ownership',()=>{
  const {catalog,snapshot}=fixture(1);
  snapshot.characters[0].equipment.weaponId=10;
  snapshot.inventory=snapshot.inventory.filter(item=>item.id!==10);
  assert.equal(S.inventory(snapshot).get(10),1);
  const candidates=S.buildCandidates(catalog,snapshot,1,{evaluate:({equipment})=>({score:equipment.weaponId===10?100:0})},options);
  assert.ok(candidates.some(c=>c.equipment.weaponId===10));
  snapshot.inventory.push({id:10,quantity:1});
  assert.equal(S.inventory(snapshot).get(10),1);
});
test('evaluates passive accessory pairs together instead of discarding individually weak effects',()=>{
  const {catalog,snapshot}=fixture(1);
  const candidates=S.buildCandidates(catalog,snapshot,1,{evaluate:({equipment})=>({score:
    equipment.accessoryIds.includes(30)&&equipment.accessoryIds.includes(31)?100:
      equipment.accessoryIds.filter(id=>id===32).length*4})},options);
  const best=candidates.sort((a,b)=>b.score-a.score)[0];
  assert.equal(best.score,100);
  assert.deepEqual(best.equipment.accessoryIds,[30,31]);
});

test('a bounded search improves every accessory slot instead of spending its budget on low item IDs',()=>{
  const {catalog,snapshot}=fixture(1);
  catalog.equipment=Array.from({length:20},(_,i)=>({id:30+i,name:`Accessory ${i}`,type:'Accessory',sexLimit:'None',stats:{}}));
  snapshot.inventory=catalog.equipment.map(e=>({id:e.id,quantity:3}));
  snapshot.characters[0].equipment.accessoryIds=[-1,-1,-1];
  let evaluations=0;
  const candidates=S.buildCandidates(catalog,snapshot,1,{evaluate:({equipment})=>{
    evaluations++;
    return {score:equipment.accessoryIds.reduce((sum,id)=>sum+(id>0?id:0),0)};
  }},{...options,visionIds:[100],perLoadoutBudget:250});
  const best=candidates.sort((a,b)=>b.score-a.score)[0];
  assert.deepEqual(best.equipment.accessoryIds,[49,49,49]);
  assert.equal(best.score,147);
  assert.ok(evaluations<=251,'the existing budget plus one saved-loadout seed is respected');
});

test('bounded slot improvements combine weapon, armor and accessories while preserving pinned copies',()=>{
  const {catalog,snapshot}=fixture(1);
  catalog.equipment.push(...Array.from({length:20},(_,i)=>({id:40+i,name:`Accessory ${i}`,type:'Accessory',sexLimit:'None',stats:{}})));
  snapshot.inventory.push(...catalog.equipment.filter(e=>e.id>=40).map(e=>({id:e.id,quantity:1})));
  snapshot.characters[0].equipment.accessoryIds=[30,-1,-1];
  const candidates=S.buildCandidates(catalog,snapshot,1,{evaluate:({equipment:e})=>({score:
    (e.weaponId===10?100:0)+(e.armorId===20?100:0)+e.accessoryIds.reduce((sum,id)=>sum+(id>0?id:0),0)})},
  {...options,visionIds:[100],perLoadoutBudget:250,locks:{accessoryIds:[30]}});
  const best=candidates.sort((a,b)=>b.score-a.score)[0];
  assert.equal(best.equipment.weaponId,10);
  assert.equal(best.equipment.armorId,20);
  assert.deepEqual(best.equipment.accessoryIds.slice().sort((a,b)=>a-b),[30,58,59]);
});

test('single-build finalization keeps pinned equipment and forwards required abilities to completion probes',()=>{
  const {catalog,snapshot}=fixture(1), locks={weaponId:10,armorId:20,accessoryIds:[30],skillIds:[99]};
  const callbacks={options:{locks},evaluate:args=>{
    if (!args.equippedSkillIds) assert.deepEqual(args.lockedSkillIds,[99]);
    return {score:0,equippedSkillIds:[99]};
  }};
  const member={characterId:1,visionId:100,equipment:{weaponId:10,armorId:20,accessoryIds:[30,-1]},score:0,roles:[],evaluation:{equippedSkillIds:[99]}};
  const [complete]=S.finalizeBuilds(catalog,snapshot,[member],S.inventory(snapshot),callbacks);
  assert.equal(complete.equipment.weaponId,10);
  assert.equal(complete.equipment.armorId,20);
  assert.equal(complete.equipment.accessoryIds[0],30);
  assert.deepEqual(complete.evaluation.equippedSkillIds,[99]);
});
test('joint party search obeys stock and conservative distinct Resonance reservations',()=>{
  const {catalog,snapshot}=fixture();
  const result=S.rankParties(catalog,snapshot,{options,evaluate:({equipment,visionId})=>({score:
    (equipment.weaponId===10?100:0)+(visionId>0?10:0)})});
  assert.ok(result.results.length);
  for(const party of result.results) {
    assert.equal(S.validateParty(catalog,snapshot,party.members,{partySize:4}),'');
    assert.equal(party.members.filter(m=>m.equipment.weaponId===10).length,1);
    const assigned=party.members.map(m=>m.visionId).filter(id=>id>0);
    assert.equal(new Set(assigned).size,assigned.length);
  }
  assert.equal(result.results[0].score,140);
  assert.equal(result.baseline.valid,true);
  assert.equal(result.baseline.score,40);
});
test('role constraints retain a low personal-damage healer instead of choosing four attackers',()=>{
  const {catalog,snapshot}=fixture(5);
  const result=S.rankParties(catalog,snapshot,{options:{...options,minHealers:1},
    evaluate:({characterId,visionId})=>({score:characterId===5?0:100,canHeal:characterId===5,healing:characterId===5?50:0})});
  assert.ok(result.results.length);
  for(const party of result.results)assert.ok(party.members.some(m=>m.characterId===5 && m.roles.includes('healer')));
  assert.equal(result.results[0].score,300);
});
test('retains a nearly-best weapon alternative when a stronger weapon has only one copy',()=>{
  const {catalog,snapshot}=fixture(2);
  catalog.equipment.push({id:11,name:'Alternative',type:'Weapon',detailType:'Sword',sexLimit:'None',stats:{PhysicalAttack:9}});
  snapshot.inventory.push({id:11,quantity:1});
  const result=S.rankParties(catalog,snapshot,{options:{...options,partySize:2,candidatesPerVision:1},
    evaluate:({equipment})=>({score:equipment.weaponId===10?100:equipment.weaponId===11?99:0})});
  assert.equal(result.results[0].score,199);
});
test('party callback scores support synergy instead of summing only individual attack scores',()=>{
  const {catalog,snapshot}=fixture(5);
  const result=S.rankParties(catalog,snapshot,{options,
    evaluate:({characterId})=>({score:characterId===5?0:10,supportScore:characterId===5?1:0}),
    evaluateParty:members=>({score:members.reduce((n,m)=>n+m.score,0)*(members.some(m=>m.characterId===5)?2:1)})});
  assert.ok(result.results[0].members.some(m=>m.characterId===5));
  assert.equal(result.results[0].score,60);
});
test('cannot borrow equipment reserved on recruited characters outside a chosen party',()=>{
  const {catalog,snapshot}=fixture(5);
  snapshot.characters[4].equipment.weaponId=10;
  const result=S.rankParties(catalog,snapshot,{options:{...options,reserveNonParty:true,fixedCharacterIds:[1,2,3,4]},
    evaluate:({equipment})=>({score:equipment.weaponId===10?100:1})});
  assert.ok(result.results.length);
  assert.equal(result.results[0].members.some(m=>m.equipment.weaponId===10),false);
});
test('invalid evaluator output is excluded, unknown IDs stay excluded and budget limits are explicit',()=>{
  const {catalog,snapshot}=fixture();
  snapshot.resonances.push({id:999});snapshot.inventory.push({id:999,quantity:99});
  const result=S.rankParties(catalog,snapshot,{options:{...options,perLoadoutBudget:2,beamWidth:3},
    evaluate:({visionId})=>visionId===100?{score:NaN}:{score:1}});
  assert.ok(result.approximate);
  assert.ok(result.reasons.includes('loadout budget'));
  for(const party of result.results)for(const member of party.members){
    assert.notEqual(member.visionId,999);
    assert.equal([member.equipment.weaponId,member.equipment.armorId,...member.equipment.accessoryIds].includes(999),false);
  }
});
test('fills slots that later members would otherwise leave empty from leftover stock',()=>{
  const {catalog,snapshot}=fixture();
  const result=S.rankParties(catalog,snapshot,{options:{...options,candidatesPerVision:1},
    evaluate:({equipment})=>({score:equipment.weaponId===10?100:0})});
  for(const party of result.results) {
    assert.equal(S.validateParty(catalog,snapshot,party.members,{partySize:4}),'');
    for(const m of party.members) {
      assert.equal(m.equipment.armorId,20);
      assert.ok(m.equipment.accessoryIds.every(id=>id>0));
    }
  }
});

test('single-character finalization fills neutral accessories left empty by a score tie',()=>{
  const {catalog,snapshot}=fixture(1);
  const callbacks={evaluate:()=>({score:10,damage:10,equippedSkillIds:[500]})};
  const candidates=S.buildCandidates(catalog,snapshot,1,callbacks,options).sort((a,b)=>b.score-a.score);
  assert.ok(candidates[0].equipment.accessoryIds.some(id=>id<0),'fixture reproduces the bounded search result');
  const [result]=S.finalizeBuilds(catalog,snapshot,[candidates[0]],S.inventory(snapshot),callbacks);
  assert.ok(result.equipment.accessoryIds.every(id=>id>0));
  assert.equal(result.gearReasons.filter(r=>r.slot==='accessory').every(r=>r.reason==='neutral-model'),true);
  assert.equal(S.validateParty(catalog,snapshot,[result],{partySize:1}),'');
});

test('damage builds retain neutral accessories while filling remaining slots with damage upgrades',()=>{
  const {catalog,snapshot}=fixture(1);
  const callbacks={options:{goals:['damage']},evaluate:({equipment})=>({score:10+equipment.accessoryIds.filter(id=>id===32).length*4})};
  const stock=new Map([[30,1],[32,1]]);
  const candidate=S.buildCandidates(catalog,snapshot,1,callbacks,{...options,visionIds:[100],maxEvaluations:1},stock)[0];
  candidate.equipment.accessoryIds=[30,-1];
  const [result]=S.finalizeBuilds(catalog,snapshot,[candidate],stock,callbacks);
  assert.deepEqual(result.equipment.accessoryIds,[30,32]);
  assert.equal(result.score,14);
  const pinned={...callbacks,options:{goals:['damage'],locks:{accessoryIds:[30]}}};
  const [kept]=S.finalizeBuilds(catalog,snapshot,[candidate],stock,pinned);
  assert.deepEqual(kept.equipment.accessoryIds,[30,32]);
});

test('finalization respects reserved stock and explains unavailable accessory copies',()=>{
  const {catalog,snapshot}=fixture(1);
  const stock=new Map([[10,1],[20,1],[30,0],[31,0],[32,1]]);
  const callbacks={evaluate:()=>({score:10})};
  const candidate=S.buildCandidates(catalog,snapshot,1,callbacks,options,stock)[0];
  const [result]=S.finalizeBuilds(catalog,snapshot,[candidate],stock,callbacks);
  assert.equal(result.equipment.accessoryIds.filter(id=>id>0).length,1);
  assert.equal(result.gearReasons.find(r=>r.slot==='accessory' && r.status==='empty').reason,'reserved-or-used');
});

test('empty-slot finalization cannot lower the party score or remove a required role',()=>{
  const {catalog,snapshot}=fixture(1);
  const callbacks={evaluate:({equipment})=>({score:10,canHeal:equipment.armorId<0}),
    evaluateParty:members=>({score:members.some(m=>m.equipment.accessoryIds.some(id=>id>0))?5:10})};
  const candidate=S.buildCandidates(catalog,snapshot,1,callbacks,options).find(c=>c.equipment.armorId<0 && c.equipment.accessoryIds.every(id=>id<0));
  const [result]=S.finalizeBuilds(catalog,snapshot,[candidate],S.inventory(snapshot),callbacks);
  assert.equal(result.equipment.armorId,-1);
  assert.ok(result.equipment.accessoryIds.every(id=>id<0));
  assert.equal(result.gearReasons.find(r=>r.slot==='armor').reason,'preserves-role');
  assert.equal(result.gearReasons.find(r=>r.slot==='accessory').reason,'lowers-model');
});

test('gear explanations hold equipped abilities fixed and do not invent deltas for unsupported probes',()=>{
  const {catalog,snapshot}=fixture(1);
  const seen=[];
  const callbacks={evaluate:args=>{
    seen.push(args);
    if(args.equippedSkillIds && args.equipment.weaponId<0)return {valid:false};
    return {score:10+(args.equipment.weaponId===10?5:0),damage:10,equippedSkillIds:[500]};
  }};
  const candidate=S.buildCandidates(catalog,snapshot,1,callbacks,options).sort((a,b)=>b.score-a.score)[0];
  const [result]=S.finalizeBuilds(catalog,snapshot,[candidate],S.inventory(snapshot),callbacks);
  const weapon=result.gearReasons.find(r=>r.slot==='weapon');
  assert.equal(weapon.reason,'required-for-evaluation');
  assert.equal(weapon.damageDelta,undefined);
  assert.ok(seen.some(args=>args.equippedSkillIds?.[0]===500));
});

test('completion does not silently fill an accessory whose effects cannot be evaluated',()=>{
  const {catalog,snapshot}=fixture(1);
  snapshot.inventory=snapshot.inventory.filter(item=>item.id===30);
  const callbacks={evaluate:({equipment})=>({score:10,passiveAnalysis:{unsupported:equipment.accessoryIds.includes(30)?[{passiveId:1,reason:'Unknown effect.'}]:[]}})};
  const candidate=S.buildCandidates(catalog,snapshot,1,callbacks,options).find(c=>c.equipment.accessoryIds.every(id=>id<0));
  const [result]=S.finalizeBuilds(catalog,snapshot,[candidate],S.inventory(snapshot),callbacks);
  assert.ok(result.equipment.accessoryIds.every(id=>id<0));
  assert.ok(result.gearReasons.filter(r=>r.slot==='accessory').every(r=>r.reason==='unsupported'));
});

test('party startup evaluates saved setups before alternative Resonances',()=>{
  const {catalog,snapshot}=fixture();
  const seen=[],originalNow=Date.now;
  let tick=0;
  try{
    Date.now=()=>tick++*100;
    S.rankParties(catalog,snapshot,{options:{...options,timeMs:1,perLoadoutBudget:0,maxResults:1},evaluate:input=>{
      seen.push(input);return {valid:true,score:1};
    }});
  }finally{Date.now=originalNow;}
  assert.deepEqual(seen.slice(0,4).map(input=>input.characterId),[1,2,3,4]);
  assert.ok(seen.slice(0,4).every(input=>input.visionId===snapshot.characters.find(c=>c.id===input.characterId).equipment.visionId));
});
// Advance a fake clock to prove elapsed time cannot truncate finite work.
function withClock(fn){
  const originalNow=Date.now;let clock=0;
  try{Date.now=()=>clock;return fn(ms=>{clock+=ms;});}finally{Date.now=originalNow;}
}

test('obsolete elapsed limits do not truncate candidate traversal',()=>withClock(tick=>{
  const {catalog,snapshot}=fixture(2);let calls=0;
  S.buildCandidates(catalog,snapshot,1,{evaluate:()=>{calls++;tick(10000);return {score:1};}},
    {...options,deadline:5,timeMs:1,visionIds:[100,101],maxEvaluations:20});
  assert.ok(calls>1);
  assert.ok(calls<=20);
}));

test('finalization evaluates its finite comparisons after obsolete shared deadlines',()=>withClock(tick=>{
  const {catalog,snapshot}=fixture(1),equipment={weaponId:10,armorId:20,accessoryIds:[30,-1]};
  const member={characterId:1,visionId:100,equipment,score:100,roles:[],evaluation:{equippedSkillIds:[99]}};
  tick(10000);let calls=0;
  const [result]=S.finalizeBuilds(catalog,snapshot,[member],S.inventory(snapshot),{
    options:{...options,deadline:5},evaluate:()=>{calls++;tick(10000);return {score:0};}});
  assert.ok(calls>1);
  assert.deepEqual(result.equipment,equipment);
  assert.ok(result.gearReasons.every(reason=>reason.reason!=='budget-exhausted'));
}));

test('finalization preserves a supplied evaluation budget instead of granting unlimited probes',()=>{
  const {catalog,snapshot}=fixture(1),equipment={weaponId:10,armorId:20,accessoryIds:[30,-1]};
  const member={characterId:1,visionId:100,equipment,score:100,roles:[],evaluation:{equippedSkillIds:[]}};
  const state={evaluations:1,cache:new Map(),deadline:Infinity,options:{...options,maxEvaluations:1},reasons:new Set()};
  let calls=0;
  const [result]=S.finalizeBuilds(catalog,snapshot,[member],S.inventory(snapshot),{evaluate:()=>{calls++;return {score:0};}},state);
  assert.equal(calls,0);
  assert.deepEqual(result.equipment,equipment);
  assert.ok(state.reasons.has('evaluation budget'));
});
test('slow party simulations finish a finite beam regardless of elapsed time',()=>withClock(tick=>{
  const {catalog,snapshot}=fixture(6);
  let simulations=0;
  S.rankParties(catalog,snapshot,{options:{...options,timeMs:1000,partyTimeMs:1000},evaluate:({characterId})=>({score:characterId}),
    evaluateParty:members=>{simulations++;tick(100);return {score:members.reduce((sum,m)=>sum+m.score,0)};}});
  assert.ok(simulations>10,`${simulations} party simulations must not stop at the old time limit`);
  assert.ok(simulations<100000,`${simulations} simulations remain bounded by the finite beam`);
}));
test('all finite team combinations are compared despite large elapsed time',()=>withClock(tick=>{
  const {catalog,snapshot}=fixture(6);
  const result=S.rankParties(catalog,snapshot,{options:{...options,timeMs:1000,partyTimeMs:1000},evaluate:({characterId})=>({score:characterId}),
    evaluateParty:members=>{tick(100);return {score:members.reduce((sum,m)=>sum+m.score,0)};}});
  assert.deepEqual(result.results[0].members.map(m=>m.characterId).sort(),[3,4,5,6]);
}));
test('slow candidate evaluation does not limit the search to the first team',()=>withClock(tick=>{
  const {catalog,snapshot}=fixture(6);
  const result=S.rankParties(catalog,snapshot,{options:{...options,timeMs:40},evaluate:({characterId})=>{tick(1);return {score:characterId};}});
  assert.deepEqual(result.results[0].members.map(m=>m.characterId).sort(),[3,4,5,6]);
}));
test('every character receives its finite candidate search regardless of elapsed time',()=>withClock(tick=>{
  const {catalog,snapshot}=fixture(6);
  const explored=new Set();
  S.rankParties(catalog,snapshot,{options:{...options,timeMs:60},evaluate:({characterId,equipment})=>{
    tick(1);if(equipment.weaponId>0)explored.add(characterId);return {score:characterId};}});
  assert.deepEqual([...explored].sort(),[1,2,3,4,5,6]);
}));
test('party search reports progress while it runs',()=>{
  const {catalog,snapshot}=fixture(5);
  const messages=[];
  S.rankParties(catalog,snapshot,{options,progress:message=>messages.push(message),evaluate:({characterId})=>({score:characterId})});
  assert.deepEqual([messages[0],messages.at(-1)],['Building C1’s options (1 of 5)…','Finishing option 3 of 3…']);
  assert.ok(messages.includes('Finishing the top parties…'));
});
test('the search ranks parties on a few samples and scores every party it shows on all of them',()=>{
  const {catalog,snapshot}=fixture(5);
  const requested=[];
  const result=S.rankParties(catalog,snapshot,{options,evaluate:({characterId})=>({score:characterId}),
    evaluateParty:(members,{samples}={})=>{requested.push(samples);return {score:members.reduce((sum,m)=>sum+m.score,0),samples:samples ?? 'all'};}});
  assert.deepEqual([requested.includes(4),result.results.map(r=>r.evaluation.samples)],[true,['all','all','all']]);
});

test('pinned pieces restrict the search, reach the evaluator and survive the seed',()=>{
  const {catalog,snapshot}=fixture(1);
  const run=(locks,extra={},evaluate=({equipment})=>({score:equipment.accessoryIds.filter(id=>id===32).length+(equipment.weaponId===10?5:0)}))=>
    S.buildCandidates(catalog,snapshot,1,{evaluate},{...options,locks,...extra});
  assert.ok(run({weaponId:-1}).some(c=>c.equipment.weaponId===10),'a lock without an id is ignored');
  const armored=run({armorId:20});
  assert.ok(armored.length>0&&armored.every(c=>c.equipment.armorId===20));
  const weaponless=run({weaponId:10},{maxEvaluations:3});
  assert.ok(weaponless.length>0&&weaponless.every(c=>c.equipment.weaponId===10),'seed uses the pin under a tiny budget');
  const withAccessory=run({accessoryIds:[31]});
  assert.ok(withAccessory.length>0&&withAccessory.every(c=>c.equipment.accessoryIds.includes(31)));
  const vision=run({visionId:101},{visionIds:[100]});
  assert.ok(vision.length===0,'unowned pinned Resonance cannot be satisfied');
  snapshot.resonances.push({id:101});catalog.visions.push({id:101,name:'V'});
  const pinnedVision=run({visionId:101},{visionIds:[100]});
  assert.ok(pinnedVision.length>0&&pinnedVision.every(c=>c.visionId===101));
  let seen;
  run({skillIds:[7,8]},{},input=>{seen=input.lockedSkillIds;return {score:1};});
  assert.deepEqual(seen,[7,8]);
  run({},{},input=>{assert.equal('lockedSkillIds' in input,false);return {score:1};});
});

test('pinning every slot yields exactly that build; impossible pins return no candidates',()=>{
  const {catalog,snapshot}=fixture(1);
  const evaluate=()=>({score:1});
  const all=S.buildCandidates(catalog,snapshot,1,{evaluate},{...options,locks:{weaponId:10,armorId:20,accessoryIds:[30,31]}});
  assert.equal(all.length,2,'one loadout per Resonance (owned one and none)');
  assert.ok(all.every(c=>c.equipment.weaponId===10&&c.equipment.armorId===20&&c.equipment.accessoryIds.join()==='30,31'));
  const twice=S.buildCandidates(catalog,snapshot,1,{evaluate},{...options,locks:{accessoryIds:[32,32]}});
  assert.ok(twice.length>0&&twice.every(c=>c.equipment.accessoryIds.join()==='32,32'));
  const none=locks=>S.buildCandidates(catalog,snapshot,1,{evaluate},{...options,locks});
  assert.deepEqual(none({accessoryIds:[30,30]}),[],'only one copy of 30');
  assert.deepEqual(none({accessoryIds:[30,31,32]}),[],'more pins than slots');
  assert.deepEqual(none({weaponId:99}),[]);
  assert.deepEqual(none({armorId:10}),[],'ineligible slot');
  assert.deepEqual(none({weaponId:10}).length>0,true);
});
test('a party time budget ends each phase on the clock, leaves no member ungeared and passes the stop to support comparisons',()=>{
  const {catalog,snapshot}=fixture(4);
  let now=0;const stops=[];
  const callbacks=budget=>({options:{...options,partySize:4,partySearchMs:budget},now:()=>now,
    evaluate:({characterId,equipment})=>{now+=1;return {score:characterId+(equipment.weaponId>0?10:0)};},
    evaluateParty:(members,context={})=>{now+=1;stops.push(typeof context.shouldStop);return {score:members.reduce((sum,m)=>sum+m.score,0)};}});
  const full=S.rankParties(catalog,snapshot,callbacks(0));
  assert.ok(!full.reasons.includes('time budget'));
  assert.ok(stops.every(kind=>kind==='undefined'));
  now=0;stops.length=0;
  const timed=S.rankParties(catalog,snapshot,callbacks(12));
  assert.ok(timed.reasons.includes('time budget'));
  assert.ok(timed.evaluations<full.evaluations,`${timed.evaluations} < ${full.evaluations}`);
  assert.ok(timed.results.length>0);
  assert.ok(stops.length && stops.every(kind=>kind==='function'));
  for(const result of timed.results)assert.equal(result.members.length,4);
});
