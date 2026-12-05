const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../docs/optimizer-worker.js'),'utf8');

test('standard build keeps a better hand-equipped accessory pair and paid command when the search misses them',async()=>{
  const catalog={skillRules:{},enemies:[{id:2}],characters:[{id:1}],visions:[],equipment:[{id:7,type:'Accessory'}]};
  const base={visionId:-1,weaponId:-1,armorId:-1,accessoryIds:[-1,-1]};
  const baseline={...base,accessoryIds:[7,7],equippedSkillIds:[71,72]}, turn={recipeLabel:'Hand sequence'};
  const snapshot={characters:[{id:1,joinStatus:'Join',usable:true,equipment:base,equippedSkillIds:[]}],
    inventory:[{id:7,quantity:2}],resonances:[]};
  const automatic={characterId:1,visionId:-1,equipment:base,score:20,key:'auto',evaluation:{valid:true,skillId:71,score:20,equippedSkillIds:[71]}};
  async function build(copies,freshScore=90){
    const messages=[];
    const model={evaluate:({equipment,fixedRoute,equippedSkillIds})=>({valid:true,skillId:71,equippedSkillIds,
      score:fixedRoute?150:equipment.accessoryIds.includes(7)?freshScore:20,tieBreakDamage:fixedRoute?30:80,turn:fixedRoute?.turn}),explainAbilities:()=>[]};
    const context={importScripts(){},performance:{now:()=>0},self:{postMessage:m=>messages.push(m)},
      Companion:require('../docs/core.js'),CompanionBattle:{createModel:()=>model},CompanionSearch:{
        compareCandidates:require('../docs/search.js').compareCandidates,
        buildCandidates:(_catalog,_snapshot,_id,callbacks)=>{callbacks.candidate(automatic);return [automatic];},
        finalizeBuilds:(_catalog,_snapshot,members)=>members}};
    vm.runInNewContext(source,context);
    await context.self.onmessage({data:{id:1,mode:'single',characterId:1,catalog,snapshot,enemyId:2,available:[[7,copies]],baseline,
      baselineRoute:{skillId:71,turn,equippedSkillIds:[71,72]},options:{characterSearchMs:0}}});
    assert.equal(messages.at(-1).type,'result',messages.at(-1).message);
    return messages.filter(m=>['checkpoint','result'].includes(m.type)).map(m=>m.result);
  }
  const legal=await build(2);
  assert.ok(legal.length>=2);
  for(const result of legal){
    assert.equal(result.results[0].score,150);
    assert.deepEqual([...result.results[0].equipment.accessoryIds],[7,7]);
    assert.deepEqual([...result.results[0].evaluation.equippedSkillIds],[71,72]);
    assert.equal(result.before.score,150);
  }
  for(const result of await build(1))assert.equal(result.results[0].score,20);
  const sameScore=await build(2,150);
  assert.equal(sameScore[0].before.tieBreakDamage,80,'same-goal draft routes use the normal damage tiebreaker');
});

test('single worker checkpoints only improving owned, unreserved completed candidates without extra evaluations',async()=>{
  const messages=[];let evaluated=0,modelOptions;
  const model={evaluate:()=>{evaluated++;return {valid:true};},explainAbilities:()=>[],
    scenario:{rounds:5},evidence:{formula:'Native arithmetic'},globalWarnings:['Known limitation']};
  const candidates=[
    {visionId:100,score:10},{visionId:101,score:500},{visionId:999,score:1000},
    {visionId:100,score:9},{visionId:100,score:10},{visionId:100,score:10,cost:5},{visionId:102,score:11},
    {visionId:102,score:NaN},{visionId:-1,score:12},
  ].map(row=>({...row,characterId:1,equipment:{weaponId:10,accessoryIds:[]},evaluation:{valid:true,skillCost:row.cost ?? 10,skillId:1,equippedSkillIds:[5],warnings:['Known limitation','Local warning']}}));
  const context={importScripts:()=>{},performance:{now:()=>0},fetch:async()=>({ok:true,json:async()=>({})}),
    self:{postMessage:message=>messages.push(message)},CompanionBattle:{createModel:(c,s,e,options)=>{modelOptions=options;return model;}},
    CompanionSearch:{compareCandidates:require('../docs/search.js').compareCandidates,buildCandidates:(c,s,id,callbacks)=>{
      assert.equal(modelOptions.deadline,undefined);
      assert.equal(callbacks.options.deadline,undefined);
      for(const candidate of candidates){callbacks.candidate(candidate);assert.equal(evaluated,0,'A checkpoint cannot trigger another model evaluation');}
      return [];
    },finalizeBuilds:()=>[]}};
  vm.runInNewContext(source,context);
  await context.self.onmessage({data:{id:77,mode:'single',catalog:{enemies:[{id:1}]},
    snapshot:{characters:[{id:1,equipment:{visionId:100}}],resonances:[{id:100},{id:101},{id:102}]},
    characterId:1,enemyId:1,taken:[101],available:[],options:{timeMs:8000}}});
  const checkpoints=messages.filter(message=>message.type==='checkpoint');
  assert.deepEqual(checkpoints.map(message=>message.result.results[0].score),[10,10,11,12]);
  assert.deepEqual(checkpoints.map(message=>message.result.results[0].visionId),[100,100,102,-1]);
  assert.equal(checkpoints[1].result.results[0].evaluation.skillCost,5);
  assert.equal(checkpoints.every(message=>message.id===77),true);
  assert.equal(checkpoints[0].result.before,null);
  assert.equal(checkpoints[0].result.current,null);
  assert.equal(checkpoints[0].result.scenario,model.scenario);
  assert.equal(checkpoints[0].result.modelEvidence,model.evidence);
  assert.equal(JSON.stringify(checkpoints[0].result.results[0].evaluation.warnings),JSON.stringify(['Known limitation','Local warning']));
  assert.equal(evaluated,1,'Only the existing saved-setup comparison evaluates after searching');
  assert.equal(modelOptions.includeSupportOptions,true);
  assert.equal(modelOptions.fillAbilitySlots,true);
});

test('search publishes a candidate checkpoint only after its evaluation passed validation',()=>{
  const Search=require('../docs/search.js'),seen=[];
  const catalog={characters:[{id:1,sex:'Male',weaponType:'Sword',armorTypes:[]}],equipment:[],visions:[{id:100},{id:101}]};
  const snapshot={characters:[{id:1,joinStatus:'Join',usable:true,equipment:{weaponId:-1,armorId:-1,accessoryIds:[],visionId:100}}],
    inventory:[],resonances:[{id:100},{id:101}],party:[1]};
  const options={timeMs:0,maxEvaluations:2,perLoadoutBudget:1,visionIds:[100,101]};
  const results=Search.buildCandidates(catalog,snapshot,1,{evaluate:({visionId})=>visionId===100?{valid:false,score:100}:{valid:true,score:3},
    candidate:member=>{assert.equal(member.evaluation.valid,true);assert.ok(Number.isFinite(member.score));seen.push(member);}},options);
  assert.equal(seen.length,1);
  assert.equal(seen[0].visionId,101);
  assert.equal(results.length,1);
  assert.equal(results[0],seen[0]);
});

test('single worker completes equipment alternatives before ranking and deduplicating attacks',async()=>{
  const messages=[],finalized=[];
  const candidates=[{visionId:100,equipment:{weaponId:10},score:100,evaluation:{skillId:1}},
    {visionId:100,equipment:{weaponId:11},score:99,evaluation:{skillId:1}},
    {visionId:101,equipment:{weaponId:10},score:98,evaluation:{skillId:1}}];
  const context={importScripts:()=>{},performance:{now:()=>0},fetch:async()=>({ok:true,json:async()=>({})}),
    self:{postMessage:m=>messages.push(m)},CompanionBattle:{GENERAL_ENEMY_ID:'general',createModel:()=>({evaluate:()=>({valid:true}),explainAbilities:()=>[],
      scenario:{rounds:7},evidence:{formula:'Native arithmetic'},globalWarnings:['Active artifact effects are not modeled.']})},
    CompanionSearch:{compareCandidates:require('../docs/search.js').compareCandidates,buildCandidates:()=>candidates,finalizeBuilds:(c,s,[x])=>{
      finalized.push(x.equipment.weaponId);return [{...x,score:x.equipment.weaponId===11?199:x.score}];
    }}};
  vm.runInNewContext(source,context);
  await context.self.onmessage({data:{id:1,mode:'single',catalog:{enemies:[{id:1}]},
    snapshot:{characters:[{id:1,equipment:{visionId:100}}]},characterId:1,enemyId:1,available:[],options:{}}});
  const response=messages.find(m=>m.type==='result').result, rows=response.results;
  assert.ok(finalized.includes(11));
  assert.equal(rows[0].equipment.weaponId,11);
  assert.equal(rows[0].score,199);
  assert.equal(rows.filter(c=>c.visionId===100 && c.evaluation.skillId===1).length,1);
  assert.equal(response.scenario.rounds,7);
  assert.equal(response.modelEvidence.formula,'Native arithmetic');
  assert.ok(rows[0].evaluation.warnings.includes('Active artifact effects are not modeled.'));
});

test('single worker compares the pre-Build draft with its exact fixed abilities under the same model',async()=>{
  const messages=[],evaluated=[];
  const model={evaluate:args=>{evaluated.push(args);return {valid:true,damage:args.equipment.weaponId};},explainAbilities:()=>[]};
  const context={importScripts:()=>{},performance:{now:()=>0},fetch:async()=>({ok:true,json:async()=>({})}),
    self:{postMessage:m=>messages.push(m)},CompanionBattle:{createModel:()=>model},
    CompanionSearch:{compareCandidates:require('../docs/search.js').compareCandidates,buildCandidates:()=>[],finalizeBuilds:()=>[]}};
  vm.runInNewContext(source,context);
  const baseline={weaponId:77,visionId:100,accessoryIds:[3],equippedSkillIds:[8,9]};
  await context.self.onmessage({data:{id:1,mode:'single',catalog:{enemies:[{id:1}]},
    snapshot:{characters:[{id:1,equipment:{weaponId:10,visionId:100}}]},characterId:1,enemyId:1,available:[],baseline,options:{goals:['stagger']}}});
  const result=messages.find(m=>m.type==='result').result;
  assert.equal(result.before.damage,77); assert.equal(result.current.damage,10);
  const call=evaluated.find(args=>args.equipment.weaponId===77);
  assert.equal(call.current,true); assert.deepEqual(call.equippedSkillIds,[8,9]);
  assert.equal(call.equipment,baseline);
});

for(const full of [true,false])test((full?'Full':'Timed')+' finalist command comparison preserves the equipment, paid abilities and pins',async()=>{
  const messages=[],sweeps=[],explained=[],gearChecks=[];
  const candidates=[100,90,80,70].map((score,index)=>({
    characterId:1,visionId:100,equipment:{visionId:100,weaponId:10+index,armorId:21,accessoryIds:[33,-1]},
    score,key:'gear'+index,gearReasons:[{itemId:10+index,scoreDelta:index+1}],
    evaluation:{valid:true,score,skillId:1000+index,equippedSkillIds:[500,600+index],skillCost:40,recipeLabel:'Single command '+index}
  }));
  const saved={visionId:100,weaponId:22,armorId:25,accessoryIds:[44]};
  const savedCopy=JSON.stringify(saved);
  let modelOptions;
  const model={scenario:{rounds:5},globalWarnings:[],evidence:{},
    evaluate:args=>{
      if(args.current){
        assert.equal(args.quickSearch,!full,'the saved build uses the same command search depth as the finalists');
        return {valid:true,score:1};
      }
      if(args.fixedRoute){
        gearChecks.push(args.fixedRoute.recipeLabel);
        assert.equal(args.equipment.weaponId,-1);
        assert.deepEqual([...args.equippedSkillIds],[601,500]);
        return {valid:true,score:120};
      }
      sweeps.push(args);
      assert.equal(modelOptions.goals[0],'damage');
      assert.equal(args.quickSearch,undefined);
      assert.equal(args.fixedRoute,undefined);
      assert.equal(args.fixedActionId,undefined);
      assert.deepEqual([...args.lockedSkillIds],[500]);
      const i=args.equipment.weaponId-10,prior=candidates[i];
      assert.equal(args.characterId,prior.characterId);
      assert.equal(args.visionId,prior.visionId);
      assert.deepEqual(args.equipment,prior.equipment);
      assert.deepEqual([...args.equippedSkillIds],prior.evaluation.equippedSkillIds);
      if(i===0)return {...prior.evaluation,score:99}; // Never replace a stronger incumbent.
      if(i===2)return {...prior.evaluation,valid:false,score:250};
      return {...prior.evaluation,score:135,skillId:1000,recipeLabel:'Mixed commands',equippedSkillIds:[601,500]};
    },
    explainAbilities:member=>{explained.push(member.evaluation.recipeLabel);return [member.evaluation.recipeLabel];}
  };
  const context={importScripts(){},performance:{now:()=>0},self:{postMessage:message=>messages.push(message)},
    CompanionBattle:{createModel:(_c,_s,_enemy,options)=>{modelOptions=options;return model;}},
    CompanionSearch:{compareCandidates:require('../docs/search.js').compareCandidates,
      buildCandidates:(_c,_s,_id,callbacks,opts)=>{
        if(opts.maxEvaluations===1)return [];
        callbacks.candidate(candidates[0]);return candidates;
      },finalizeBuilds:(_c,_s,members,stock,callbacks)=>{
        const member=members[0];
        if(member.evaluation.recipeLabel!=='Mixed commands')return members;
        assert.deepEqual(Array.from(stock,([id,count])=>[id,count]),[[11,1],[21,1],[33,1]],'comparison cannot spend stock on filling the empty slot');
        const without=callbacks.evaluate({characterId:member.characterId,visionId:member.visionId,
          equipment:{...member.equipment,weaponId:-1},equippedSkillIds:member.evaluation.equippedSkillIds});
        return [{...member,gearReasons:[{itemId:11,scoreDelta:member.score-without.score},{itemId:-1,reason:'reserved-or-used'}]}];
      }}};
  vm.runInNewContext(source,context);
  await context.self.onmessage({data:{id:1,mode:'single',characterId:1,enemyId:1,available:[],
    catalog:{skillRules:{},enemies:[{id:1}],visions:[{id:100}]},snapshot:{characters:[{id:1,equipment:saved,equippedSkillIds:[99]}],resonances:[{id:100}]},
    options:{goals:['damage'],characterSearchMs:full?0:15000,maxEvaluations:5000,locks:{skillIds:[500]}}}});
  const result=messages.find(m=>m.type==='result')?.result;
  assert.ok(result,JSON.stringify(messages));
  assert.deepEqual(sweeps.map(args=>args.equipment.weaponId),full?[10,11,12]:[]);
  assert.deepEqual(messages.filter(m=>m.type==='checkpoint').map(m=>m.result.results[0].score),full?[100,135]:[100]);
  assert.deepEqual(Array.from(result.results,m=>m.score),full?[135,80,70]:[100,90,80]);
  assert.deepEqual(Array.from(result.results,m=>m.evaluation.recipeLabel),explained);
  assert.equal(result.results[0].gearReasons[0].itemId,full?11:10);
  assert.equal(result.results[0].gearReasons[0].scoreDelta,full?15:1);
  assert.deepEqual(gearChecks,full?['Mixed commands']:[]);
  assert.deepEqual([...result.results[0].equipment.accessoryIds],[33,-1]);
  assert.equal(result.results[0].gearReasons.length,1);
  assert.equal(JSON.stringify(saved),savedCopy);
});

test('saved and draft comparisons share one model call after finalist time ends, including missing Visions',async()=>{
  for(const known of [true,false]){
    let now=0;const calls=[],messages=[];
    const gear={weaponId:7,armorId:17,visionId:13521,accessoryIds:[3,4]};
    const model={explainAbilities:()=>[],evaluate(args){
      calls.push(args);assert.equal(args.current,true);assert.equal(args.shouldStop(),false);
      assert.deepEqual(Array.from(args.equippedSkillIds),[8,9]);now+=26;
      assert.equal(args.shouldStop(),false);
      return known?{valid:true,fightDamage:149836}:{valid:false,reason:'Missing Vision'};
    }};
    const context={performance:{now:()=>now},importScripts(){},fetch:async()=>({ok:true,json:async()=>({})}),
      self:{postMessage:m=>messages.push(m)},CompanionBattle:{createModel:()=>model},CompanionSearch:{
        compareCandidates:require('../docs/search.js').compareCandidates,buildCandidates(){now=910;return [];}}};
    vm.runInNewContext(source,context);
    await context.self.onmessage({data:{id:1,mode:'single',characterId:1,enemyId:1,available:[],
      options:{characterSearchMs:1000},catalog:{enemies:[{id:1}],visions:known?[{id:13521}]:[]},
      snapshot:{characters:[{id:1,equipment:gear,equippedSkillIds:[8,-1,9,-1]}],resonances:[{id:13521}]},
      baseline:{...gear,accessoryIds:[3,4],equippedSkillIds:[8,9]}}});
    const result=messages.find(m=>m.type==='result').result;
    assert.equal(calls.length,1);
    assert.equal(result.current,result.before);
    if(known)assert.equal(result.before.fightDamage,149836);else assert.equal(result.before,null);
    assert.ok(now<1000);
  }
});

test('unlock worker routes an isolated preview without invoking the ordinary build search',async()=>{
  const messages=[],build={visionId:100,weaponId:10},snapshot={characters:[]},catalog={enemies:[{id:1}]};
  const output={results:[{required:95}],checked:1,total:1};
  const context={importScripts:()=>{},fetch:async()=>({ok:true,json:async()=>({})}),self:{postMessage:m=>messages.push(m)},
    Companion:{},CompanionStats:{},CompanionBattle:{},CompanionUnlocks:{recommend:(c,s,id,b,e,options,deps,progress)=>{
      assert.equal(c,catalog);assert.equal(s,snapshot);assert.equal(b,build);assert.equal(id,1001);assert.equal(e.id,1);
      assert.equal(options.goals[0],'stagger');assert.equal(deps.core,context.Companion);
      progress('Checking one milestone');return output;
    }}};
  vm.runInNewContext(source,context);
  await context.self.onmessage({data:{id:7,mode:'unlocks',catalog,snapshot,characterId:1001,build,enemyId:1,options:{goals:['stagger']}}});
  assert.equal(messages.find(m=>m.type==='result').result,output);
  assert.equal(messages.find(m=>m.type==='progress').message,'Checking one milestone');
});

async function run({party=[1,2,3,4],invalid=[],partySize=4,partyState={}}={}){
  const messages=[],compared=[];let modelOptions;
  const model={
    evaluate:({characterId})=>({valid:!invalid.includes(characterId),damage:10}),
    evaluateParty:members=>{compared.push(members.map(m=>m.characterId));return {damage:members.length*10};},
    explainAbilities:()=>[]
  };
  const context={importScripts:()=>{},performance:{now:()=>0},
    fetch:async()=>({ok:true,json:async()=>({})}),self:{postMessage:message=>messages.push(message)},
    CompanionBattle:{createModel:(c,s,e,options)=>{modelOptions=options;return model;}},CompanionSearch:{compareCandidates:require('../docs/search.js').compareCandidates,rankParties:()=>({results:[{
      members:[{characterId:1,equipment:{},evaluation:{remainingMp:99,remainingHp:100,mpExhaustedRounds:[5],common:{attack:77},damage:10,resourceEvents:[{round:1,skillId:1}],stateLeafResults:[{skillId:1}],overheat:true,demonForm:true}}],
      evaluation:{mpExhaustedRounds:{1:[3,4,5]},remainingMp:{1:0},...partyState}
    }]})}
  };
  vm.runInNewContext(source,context);
  await context.self.onmessage({data:{id:1,catalog:{enemies:[{id:1}]},snapshot:{party,characters:[1,2,3,4].map(id=>({id,equipment:{visionId:-1}}))},enemyId:1,options:{partySize}}});
  const result=messages.find(message=>message.type==='result');
  assert.ok(result,JSON.stringify(messages));
  return {result:result.result,compared,modelOptions};
}

test('party mode enables joint passive search while retaining required role support',async()=>{
  const {modelOptions}=await run();
  assert.equal(modelOptions.jointOptimization,true);
  assert.equal(modelOptions.includeSupportOptions,true);
  assert.equal(modelOptions.fillAbilitySlots,false);
  assert.equal(modelOptions.seedEvaluationTimeMs,undefined);
  assert.equal(modelOptions.deadline,undefined);
});

test('worker never compares a partially evaluable saved party against a complete recommendation',async()=>{
  const {result,compared}=await run({invalid:[3]});
  assert.equal(result.current,null);
  assert.equal(compared.length,0);
});

test('worker requires the requested saved party size and unique members for before/after',async()=>{
  for(const party of [[1,2,3],[1,2,3,3]]){
    const {result}=await run({party});
    assert.equal(result.current,null);
  }
  const {result}=await run({party:[1,2],partySize:2});
  assert.equal(result.current.damage,20);
});

test('worker compares all valid saved members and keeps party MP results including zero',async()=>{
  const {result,compared}=await run();
  assert.equal(result.current.damage,40);
  assert.equal(JSON.stringify(compared),JSON.stringify([[1,2,3,4]]));
  const member=result.results[0].members[0];
  assert.equal(member.evaluation.remainingMp,0);
  assert.equal(JSON.stringify(member.evaluation.mpExhaustedRounds),JSON.stringify([3,4,5]));
});


test('party resource outputs update both displayed and explanation state while preserving reference formula inputs',async()=>{
 const partyState={gambleSamples:32,sampleKind:'native-initiative-and-gamble',initiativeSamples:32,remainingHp:{1:0},hpSpent:{1:100},resourceSkips:{1:[{round:4,reason:'HP'}]},stateLeafResults:{1:[{skillId:2,damage:7}]},
 resourceEvents:{1:[{round:2,kind:'incoming',damage:100}]},remainingGoodLuck:{1:0},overclockCharges:{1:0},overclockStates:{1:[]},overheat:{1:false},demonForm:{1:false},
 actionOverrides:{1:{damage:5}},limitUses:{1:[{round:3,skillId:9}]}};
 const {result}=await run({partyState}),member=result.results[0].members[0];
 for(const key of ['remainingHp','hpSpent','resourceSkips','stateLeafResults','resourceEvents','remainingGoodLuck','overclockCharges','overclockStates','overheat','demonForm']){
  assert.equal(JSON.stringify(member.evaluation[key]),JSON.stringify(partyState[key][1]),key);
  assert.equal(JSON.stringify(member.explanationEvaluation[key]),JSON.stringify(partyState[key][1]),key);
 }
 for(const key of ['gambleSamples','sampleKind','initiativeSamples']){assert.equal(member.evaluation[key],partyState[key]);assert.equal(member.explanationEvaluation[key],partyState[key]);}
 assert.equal(member.explanationEvaluation.remainingMp,0);
 assert.equal(member.evaluation.damage,5);assert.equal(member.explanationEvaluation.damage,10);
 assert.equal(member.evaluation.common.attack,77);assert.equal(member.explanationEvaluation.common.attack,77);
 assert.equal(JSON.stringify(member.explanationEvaluation.leafResults),JSON.stringify(partyState.stateLeafResults[1]));
 assert.equal(JSON.stringify(member.explanationEvaluation.limitUses),JSON.stringify(partyState.limitUses[1]));
});

test('single worker refines leading gear with a finite evaluation count regardless of elapsed time and preserves ability pins',async()=>{
  const messages=[],calls=[],evaluated=[];let now=1000;
  const equipment={weaponId:10,armorId:20,accessoryIds:[30,31]};
  const first={characterId:1,visionId:100,equipment,key:'leader',score:10,evaluation:{skillId:1,skillCost:50}};
  const refined={...first,score:12,evaluation:{skillId:1,skillCost:40,equippedSkillIds:[88,99]}};
  const context={Date:{now:()=>now},importScripts:()=>{},performance:{now:()=>now},fetch:async()=>({ok:true,json:async()=>({})}),
    self:{postMessage:m=>messages.push(m)},CompanionBattle:{createModel:()=>({evaluate:args=>{evaluated.push(args);return {valid:true};},explainAbilities:()=>[]})},
    CompanionSearch:{compareCandidates:require('../docs/search.js').compareCandidates,buildCandidates:(c,s,id,callbacks,options)=>{
      calls.push(options);
      if(calls.length===1){assert.equal(options.deadline,undefined);now=1e12;return [first];}
      assert.equal(options.maxEvaluations,1);assert.equal(options.seedEvaluationTimeMs,undefined);assert.equal(options.deadline,undefined);
      assert.equal(options.timeMs,undefined);assert.equal(options.evaluationTimeMs,undefined);
      assert.deepEqual([...options.visionIds],[100]);assert.equal(options.locks.weaponId,10);assert.equal(options.locks.armorId,20);
      assert.deepEqual([...options.locks.accessoryIds],[30,31]);assert.deepEqual([...options.locks.skillIds],[88]);
      callbacks.evaluate({characterId:1,visionId:100,equipment,jointAbilityBudget:4});
      assert.equal(evaluated.at(-1).refineEvaluation,first.evaluation);
      assert.equal(evaluated.at(-1).jointAbilityBudget,32,'Final refinement gets a larger finite allowance than the four-trial seed');
      assert.equal(evaluated.at(-1).quickSearch,true);
      now+=1e12;callbacks.candidate(refined);return [refined];
    },finalizeBuilds:(c,s,rows,stock,callbacks)=>{assert.equal(callbacks.options.deadline,undefined);return rows;}}};
  vm.runInNewContext(source,context);
  await context.self.onmessage({data:{id:1,mode:'single',catalog:{enemies:[{id:1}]},snapshot:{characters:[{id:1,equipment:{visionId:100}}],resonances:[{id:100}]},
    characterId:1,enemyId:1,available:[],options:{timeMs:0,partyTimeMs:1,deadline:0,evaluationTimeMs:1,seedEvaluationTimeMs:1,locks:{skillIds:[88]}}}});
  assert.equal(calls.length,2);
  assert.equal(messages.find(m=>m.type==='result').result.results[0].score,12);
});

test('a weaker finalist completion retains the best legal checkpoint and the other Vision alternative',async()=>{
  const first={characterId:1,visionId:11,equipment:{weaponId:1,accessoryIds:[]},score:15,
    key:'first',evaluation:{valid:true,score:15,skillId:20,equippedSkillIds:[]}};
  const second={...first,key:'second',visionId:12,score:10,evaluation:{...first.evaluation,score:10}};
  const messages=[];
  const context={performance,importScripts(){},fetch:async()=>({ok:true,json:async()=>({})}),self:{postMessage:m=>messages.push(m)},
    CompanionBattle:{createModel:()=>({evaluate:()=>({valid:true}),explainAbilities:()=>[]})},
    CompanionSearch:{compareCandidates:require('../docs/search.js').compareCandidates,buildCandidates:(c,s,id,callbacks,opts)=>{
      if(opts.maxEvaluations===1)return [];
      callbacks.candidate(first);return [first,second];
    },finalizeBuilds:(_c,_s,[m])=>[{...m,score:5,evaluation:{...m.evaluation,score:5}}]}};
  vm.runInNewContext(source,context);
  await context.self.onmessage({data:{id:1,mode:'single',catalog:{enemies:[{id:1}],visions:[{id:11},{id:12}]},
    snapshot:{characters:[],resonances:[{id:11},{id:12}]},characterId:1,enemyId:1,available:[],options:{}}});
  const result=messages.find(m=>m.type==='result').result;
  assert.deepEqual(Array.from(result.results,m=>[m.visionId,m.score]),[[11,15],[12,10]]);
});

test('single search reports completed gear and per-Vision work and returns a legal result inside the time allowance',async()=>{
  const Search=require('../docs/search.js'),messages=[],calls=[];
  const equipment={weaponId:-1,armorId:-1,accessoryIds:[31,31],visionId:10};
  const visions=[{id:10,name:'One'},{id:11,name:'Two'},{id:12,name:'Three'}];
  const items=Array.from({length:16},(_,i)=>({id:31+i,type:'Accessory',stats:{PhysicalAttack:i},passiveIds:[]}));
  const catalog={characters:[{id:1,sex:'Male',weaponType:'Sword',armorTypes:[]}],equipment:items,visions,enemies:[{id:1}]};
  const snapshot={characters:[{id:1,usable:true,joinStatus:'Join',equipment}],resonances:visions,inventory:items.map(item=>({id:item.id,quantity:2}))};
  let now=0;
  const model={evaluate(args){
    calls.push(args);now+=args.fixedRoute?12:35;
    args.onSearchProgress?.({stage:'actions',checked:1,total:1});
    const score=1+args.equipment.accessoryIds.reduce((sum,id)=>sum+Math.max(id-31,0),0);
    return {valid:true,score,skillId:50,equippedSkillIds:[],turn:{steps:[],leaves:[]}};
  },explainAbilities:()=>[]};
  const context={performance:{now:()=>now},importScripts(){},fetch:async()=>({ok:true,json:async()=>({})}),
    self:{postMessage:m=>messages.push(m)},CompanionBattle:{createModel:()=>model},CompanionSearch:Search};
  vm.runInNewContext(source,context);
  await context.self.onmessage({data:{id:1,mode:'single',catalog,snapshot,characterId:1,enemyId:1,
    available:[...Search.inventory(snapshot)],options:{goals:['damage'],visionIds:visions.map(v=>v.id),maxEvaluations:5000,perLoadoutBudget:250,characterSearchMs:1600}}});
  const result=messages.find(m=>m.type==='result').result;
  assert.equal(result.visionsSeeded,3);assert.equal(result.visionsCompared,3);
  assert.equal(result.totalVisions,3);assert.equal(result.timeLimited,true);
  assert.ok(result.results[0].score>1);
  assert.ok(result.results[0].evaluation.searchTruncated);
  assert.ok(calls.some(a=>a.fixedRoute && Array.isArray(a.equippedSkillIds)));
  assert.ok(calls.filter(a=>a.refineEvaluation).every(a=>a.quickSearch && a.jointAbilityBudget<=32));
  assert.ok(messages.some(m=>m.type==='progress' && /gear evaluations completed/.test(m.message)));
  assert.ok(now<1600);
});
