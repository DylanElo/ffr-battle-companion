const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {compareCandidates}=require('../docs/search.js');
const source=fs.readFileSync(path.join(__dirname,'../docs/optimizer-worker.js'),'utf8');

const gear={visionId:100,weaponId:5,armorId:2,accessoryIds:[3,-1]};
const paid=[8,7];
const draft={...gear,equippedSkillIds:paid};
const request={id:25,characterId:1,mode:'single',enemyId:2,baseline:draft,available:[[5,1],[2,1],[3,1]],taken:[101],
  catalog:{skillRules:{},enemies:[{id:2}],visions:[{id:100,name:'First'}]},
  snapshot:{characters:[{id:1,equipment:gear,equippedSkillIds:[8,7,-1]}],resonances:[{id:100},{id:101},{id:999}]},
  options:{exhaustive:true,characterSearchMs:1,maxEvaluations:1,locks:{skillIds:[8]}}};
const counts={gearEvaluations:'3',loadoutEvaluations:'7',validEvaluations:'2',
  actionEvaluations:'12',legalActionEvaluations:'8',visionsCompleted:2,totalVisions:2};
const completed={...counts,complete:true,results:[],missingVisionIds:[],missingSyncVisionIds:[],missingEquipmentIds:[],missingAbilityIds:[],unclassifiedInventoryIds:[]};
const evaluation=(score,complete=true)=>({valid:true,score,skillId:75,equippedSkillIds:paid,warnings:['Policy caveat'],
  actionSearch:{checked:4,legal:1,complete}});
const candidate=ev=>({characterId:1,visionId:100,equipment:gear,evaluation:ev,score:ev.score});
const fixed={characterId:1,visionId:100,equipment:gear,equippedSkillIds:paid,lockedSkillIds:[8]};

async function run(search,evaluate,now=()=>0,onModel=()=>{},data=request){
  const messages=[],imports=[];
  const context={importScripts:(...scripts)=>imports.push(...scripts),performance:{now},
    self:{postMessage:message=>messages.push(structuredClone(message))},CompanionExhaustive:{search:(catalog,snapshot,opts)=>search(opts,messages)},
    CompanionBattle:{createModel:(_catalog,snapshot)=>{
      onModel(snapshot);
      return {evaluate,scenario:{rounds:5},evidence:{formula:'test'},globalWarnings:['Model caveat']};
    }},
    CompanionSearch:{compareCandidates,buildCandidates:()=>assert.fail('bounded search was used')}};
  vm.runInNewContext(source,context);
  await context.self.onmessage({data});
  assert.ok(imports.some(script=>/^exhaustive-search\.js\?v=\d+$/.test(script)));
  return messages;
}

test('an eligible scored policy is available to Stop before its fixed assignment is exhausted',async()=>{
  let evaluated=0;
  const messages=await run((opts,live)=>{
    assert.equal(opts.characterId,1);
    assert.equal(opts.available,request.available);
    assert.deepEqual([...opts.taken],[101]);
    assert.equal(opts.locks,request.options.locks);
    assert.equal(opts.baseline,draft);
    assert.equal(opts.visionIds,undefined,'unknown owned Visions must reach the enumerator');
    opts.progress({...counts,stage:'Checking gear',visionId:100});
    const ev=opts.evaluateFixed({...fixed,onSearchProgress:detail=>opts.progress({detail}),
      assignmentProgress:detail=>({...counts,gearEvaluations:'1',detail})});
    assert.deepEqual(live.filter(m=>m.type==='checkpoint').map(m=>m.result.results[0].score),[3,7]);
    opts.onBest(candidate(ev),counts);
    return {...completed,results:[candidate(ev)]};
  },args=>{
    evaluated++;
    assert.equal(args.exhaustiveActions,true);
    assert.deepEqual(args.equippedSkillIds,paid);
    assert.deepEqual(args.lockedSkillIds,[8]);
    assert.equal(args.quickSearch,undefined);
    assert.equal(args.shouldStop,undefined);
    args.onSearchProgress({stage:'action policies',checked:1,total:null,legal:1});
    args.onActionBest(evaluation(3,false));
    args.onActionBest(evaluation(2,false));
    args.onActionBest(evaluation(7,false));
    return evaluation(9);
  });
  assert.equal(evaluated,1,'baseline and saved comparison must reuse the actual traversal');
  const checkpoints=messages.filter(m=>m.type==='checkpoint');
  assert.deepEqual(checkpoints.map(m=>m.result.results[0].score),[3,7,9]);
  assert.equal(checkpoints[0].result.beforeStatus,'policy-scored');
  assert.equal(checkpoints[0].result.before.score,3);
  assert.equal(checkpoints[0].result.exhaustive.gearEvaluations,'1');
  assert.equal(checkpoints[0].result.exhaustive.detail.checked,4);
  for(const {result} of checkpoints){
    assert.equal(result.exhaustive.completed,false);
    assert.equal(result.approximate,true);
    assert.deepEqual(result.results[0].evaluation.warnings,['Model caveat','Policy caveat']);
    assert.deepEqual(result.results[0].equipment,gear);
    assert.deepEqual(result.results[0].evaluation.equippedSkillIds,paid);
  }
  const {result,type}=messages.at(-1);
  assert.equal(type,'result');
  assert.equal(result.exhaustive.completed,true);
  assert.equal(result.exhaustive.coverageComplete,true);
  assert.equal(result.before.score,9);
  assert.equal(result.beforeStatus,'scored');
  assert.equal(result.current.score,9);
  assert.equal(result.approximate,false);
  assert.equal(result.results[0].evaluation.actionSearch.complete,true);
});

test('rate-limited progress and scoped completion preserve exact large decimal counts and absent IDs',async()=>{
  let time=0;
  const big='999999999999999999998';
  const coverage={...counts,gearEvaluations:big,totalGearLayouts:big,actionEvaluations:big,stage:'Trying policies',visionId:100,missingVisionIds:[999]};
  const messages=await run(opts=>{
    for(let i=0;i<250;i++){
      time++;
      opts.progress({...coverage,detail:{stage:'action policies',checked:big,total:null,legal:1}});
    }
    return {...completed,...coverage,missingVisionIds:[999],missingEquipmentIds:[777],missingAbilityIds:[555],unclassifiedInventoryIds:[333]};
  },()=>assert.fail('no assignments are feasible'),()=>time);
  const progress=messages.filter(m=>m.type==='progress');
  assert.equal(progress.length,2);
  assert.equal(progress[1].exhaustive.gearEvaluations,big);
  assert.equal(progress[1].exhaustive.totalGearLayouts,big);
  assert.equal(progress[1].exhaustive.detail.checked,big);
  assert.deepEqual([...progress[1].exhaustive.missingVisionIds],[999]);
  assert.ok(progress[1].message.includes(BigInt(big).toLocaleString()+' command sequences checked in current loadout'));
  const {result}=messages.at(-1);
  assert.equal(result.exhaustive.completed,true);
  assert.equal(result.exhaustive.coverageComplete,false);
  assert.equal(result.exhaustive.scope,'known-catalog');
  assert.equal(result.exhaustive.actionEvaluations,big);
  assert.equal(result.approximate,true);
  assert.deepEqual(result.exhaustive.missingVisionIds,[999]);
  assert.deepEqual(result.exhaustive.missingEquipmentIds,[777]);
  assert.deepEqual(result.exhaustive.missingAbilityIds,[555]);
  assert.deepEqual(result.exhaustive.unclassifiedInventoryIds,[333]);
});

test('incomplete, bounded and erroneous traversals preserve the last checkpoint and never issue a certificate',async()=>{
  for(const [search,evaluate] of [
    [opts=>{opts.evaluateFixed(fixed);return completed;},args=>{args.onActionBest(evaluation(2,false));return evaluation(2,false);}],
    [opts=>{opts.evaluateFixed(fixed);return completed;},args=>{args.onActionBest(evaluation(2,false));return {...evaluation(2),jointSearchTruncated:true};}],
    [opts=>{opts.onBest(candidate(evaluation(2)));return {...completed,complete:false};}],
    [opts=>{opts.onBest(candidate(evaluation(2)));return {...completed,missingAbilityIds:undefined};}],
    [opts=>{opts.onBest(candidate(evaluation(2)));throw new Error('Scoring failed');}],
    [opts=>{opts.onBest(candidate(evaluation(2)));return {...completed,results:[candidate(evaluation(1))]};}],
  ]){
    const messages=await run(search,evaluate);
    assert.equal(messages.at(-1).type,'error');
    assert.equal(messages.some(m=>m.type==='result'),false);
    const checkpoint=messages.find(m=>m.type==='checkpoint').result;
    assert.equal(checkpoint.exhaustive.completed,false);
    assert.equal(checkpoint.results[0].score,2);
  }
});

test('excluded policy classes from losing or infeasible assignments remain visible in the final scope',async()=>{
  const messages=await run(opts=>{
    opts.evaluateFixed({...fixed,equippedSkillIds:[]});
    const ev=opts.evaluateFixed(fixed);
    return {...completed,results:[candidate(ev)]};
  },args=>{
    const result=evaluation(9);
    if(!args.equippedSkillIds.length){
      result.valid=false;
      result.actionSearch.excludedPolicies=['One unsupported repeat interaction'];
    }
    result.actionSearch.scope='Verified command policies';
    return result;
  });
  const result=messages.at(-1).result;
  assert.equal(result.exhaustive.completed,true);
  assert.equal(result.exhaustive.catalogCoverageComplete,true);
  assert.equal(result.exhaustive.coverageComplete,false);
  assert.equal(result.exhaustive.actionScope,'Verified command policies');
  assert.deepEqual(result.exhaustive.excludedPolicies,['One unsupported repeat interaction']);
});

test('only the exact saved and draft equipment and paid order are recorded as comparisons',async()=>{
  const messages=await run(opts=>{
    opts.evaluateFixed({...fixed,equippedSkillIds:[7,8]});
    opts.evaluateFixed({...fixed,equipment:{...gear,accessoryIds:[-1,3]}});
    return completed;
  },()=>evaluation(1));
  assert.equal(messages.at(-1).result.before,null);
  assert.equal(messages.at(-1).result.beforeStatus,'outside-search');
  assert.equal(messages.at(-1).result.current,null);
});

test('the worker periodically retires model and stats caches without changing assignment scores',async()=>{
  const snapshots=[];
  const messages=await run(opts=>{
    for(let i=0;i<70;i++){
      const ev=opts.evaluateFixed(fixed);
      assert.equal(ev.score,5);
      opts.onBest(candidate(ev));
    }
    return {...completed,results:[candidate(evaluation(5))]};
  },args=>evaluation(args.equipment.weaponId),()=>0,snapshot=>snapshots.push(snapshot));
  assert.ok(snapshots.length>1);
  assert.equal(new Set(snapshots).size,snapshots.length);
  for(const snapshot of snapshots){
    assert.notEqual(snapshot,request.snapshot);
    assert.equal(snapshot.characters,request.snapshot.characters);
  }
  assert.deepEqual(messages.filter(m=>m.type==='checkpoint').map(m=>m.result.results[0].score),[5]);
  assert.equal(messages.at(-1).result.results[0].score,5);
});

test('a matching draft route is replayed with current equipment, paid abilities and pins before policy traversal',async()=>{
  const route={skillId:75,turn:{steps:[]},equippedSkillIds:paid,score:99999,actionSearch:{scope:'Enumerated policies',checked:1,legal:1}};
  for(const replay of ['valid','removed','obsolete']){
    const sequence=[];
    const messages=await run(opts=>{
      opts.evaluateFixed({...fixed,equippedSkillIds:[7,8]});
      const ev=opts.evaluateFixed(fixed);
      opts.onBest(candidate(ev));
      return {...completed,results:[candidate(ev)]};
    },args=>{
      if(args.fixedRoute){
        sequence.push('replay');
        assert.equal(args.exhaustiveActions,undefined);
        assert.equal(args.quickSearch,false);
        assert.equal(args.equipment,gear);
        assert.equal(args.lockedSkillIds,fixed.lockedSkillIds);
        assert.equal(args.fixedRoute.score,undefined);
        if(replay==='obsolete')throw new Error('No longer replayable');
        return replay==='valid'?evaluation(4):{valid:false,score:10000};
      }
      sequence.push('search');
      return evaluation(12);
    },()=>0,()=>{},{...request,baselineRoute:route});
    assert.deepEqual(sequence,['search','replay','search']);
    assert.equal(messages.at(-1).type,'result');
    assert.deepEqual(messages.filter(m=>m.type==='checkpoint').map(m=>m.result.results[0].score),replay==='valid'?[4,12]:[12]);
  }
});

test('a Standard trace outside the enumerated policy grammar cannot replace or invalidate a completed exhaustive result',async()=>{
  const route={skillId:75,turn:{steps:[]},equippedSkillIds:paid};
  const messages=await run(opts=>{
    const ev=opts.evaluateFixed(fixed);
    opts.onBest(candidate(ev));
    return {...completed,results:[candidate(ev)]};
  },args=>{
    if(args.fixedRoute)return evaluation(999999);
    return evaluation(12);
  },()=>0,()=>{},{...request,baselineRoute:route});
  assert.equal(messages.at(-1).type,'result');
  assert.equal(messages.at(-1).result.exhaustive.completed,true);
  assert.deepEqual(messages.filter(m=>m.type==='checkpoint').map(m=>m.result.results[0].score),[12]);
});


test('swapping Cure and Cura preserves the saved and draft comparisons without a second exhaustive traversal',async()=>{
  const catalog={...require('../docs/data/catalog.json'),skillRules:require('../docs/skill-rules.json')};
  const paid=[210010,210020,210030,210120,210140,210150,210160,403210];
  const equipped={visionId:-1,weaponId:-1,armorId:-1,accessoryIds:[-1,-1]};
  const saved={id:1003,joinStatus:'Join',usable:true,experience:15848325,baseParameters:Array(20).fill(0),activeSkillIds:[403010],equippedSkillIds:paid,equipment:equipped};
  const snapshot={characters:[saved],resonances:[],party:[1003],inventory:[],player:{difficulty:'Normal'}};
  const reordered=[paid[1],paid[0],...paid.slice(2)],messages=[];
  const context={importScripts(){},performance,self:{postMessage:m=>messages.push(m)},Companion:require('../docs/core.js'),CompanionBattle:require('../docs/battle.js'),
    CompanionExhaustive:require('../docs/exhaustive-search.js'),CompanionSearch:require('../docs/search.js')};
  vm.runInNewContext(source,context);
  await context.self.onmessage({data:{id:1,mode:'single',characterId:1003,enemyId:4023,catalog,snapshot,available:[],taken:[],
    baseline:{...equipped,equippedSkillIds:reordered},options:{goals:['damage'],difficulty:'Normal',incomingMode:'boss',exhaustive:true,locks:{skillIds:paid}}}});
  const final=messages.at(-1);
  assert.equal(final.type,'result',final.message);
  assert.equal(final.result.exhaustive.loadoutEvaluations,'1');
  assert.equal(final.result.exhaustive.coverageComplete,true);
  assert.equal(final.result.beforeStatus,'scored');
  assert.ok(final.result.current?.valid);
  assert.equal(final.result.current.score,final.result.before.score);
  assert.deepEqual([...final.result.current.equippedSkillIds],paid);
});
