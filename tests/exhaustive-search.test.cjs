const test=require('node:test');
const assert=require('node:assert/strict');
const Exhaustive=require('../docs/exhaustive-search.js');
const Stats=require('../docs/stats.js');
const Core=require('../docs/core.js');

function fixture(){
  const gear={weaponId:11,armorId:21,accessoryIds:[31,32],visionId:201};
  const character={id:1,name:'Test mage',sex:'Female',weaponType:'Rod',armorTypes:['Cloth'],stats:{},baseSkillEquipCost:5,levelParamId:8};
  const saved={id:1,joinStatus:'Join',usable:true,experience:0,baseParameters:[],equippedSkillIds:[101,-1,-1],activeSkillIds:[101,106],
    equipment:gear};
  const helper={...saved,id:2,equippedSkillIds:[],equipment:{weaponId:12,armorId:-1,accessoryIds:[31,-1],visionId:202}};
  const item=(id,type,detailType,extra={})=>({id,type,detailType,stats:{},sexLimit:'None',passiveIds:[],...extra});
  const ability=(id,equipCost)=>({id,name:'Ability '+id,equipCost});
  const catalog={characters:[character],equipment:[item(11,'Weapon','Rod'),item(12,'Weapon','Rod'),item(13,'Weapon','Sword'),
    item(14,'Weapon','Rod',{sexLimit:'Male'}),item(21,'Armor','Cloth'),item(31,'Accessory','Ring'),item(32,'Accessory','Ring',{stats:{EquipCost:2}})],
    skills:[ability(101,3),ability(102,2),ability(106,0),ability(108,3)],passives:[ability(103,2),ability(104,0),ability(107,0)],
    masterSkills:[{...ability(105,4),grants:{activeIds:[108],passiveIds:[107]}}],
    visions:[{id:201,awakening:[{requiredPoints:0,grants:[{id:106,type:'ActiveSkill'},{id:107,type:'PassiveSkill'}]}],
      synchro:[{requiredPoints:3,grants:[{id:105,type:'MasterSkill'}]}]},{id:202}],statGrowth:{8:{rows:[{level:1,requiredExperience:0,skillIds:[101,102,103,104]}]}}};
  const snapshot={characters:[saved,helper],resonances:[{id:201,awakeningPoints:0,sync:[{characterId:1,points:3}]},{id:202}],
    inventory:catalog.equipment.map(e=>({id:e.id,quantity:e.id===31?3:1}))};
  return {catalog,snapshot,saved,gear};
}
function result(args,score=0){
  return {valid:true,score,skillCost:0,equippedSkillIds:args.equippedSkillIds,actionSearch:{complete:true,checked:2,legal:1}};
}
function run(f,options){
  return Exhaustive.search(f.catalog,f.snapshot,{characterId:1,evaluateFixed:result,...options});
}

test('every native-compatible gear layout and empty slot is visited with copy counts and reservations',()=>{
  const f=fixture();
  f.saved.equippedSkillIds=[];
  const seen=new Set();
  const res=run(f,{evaluateFixed(args){
    assert.deepEqual(args.equippedSkillIds,[]);
    assert.equal(args.exhaustiveActions,true);
    const k=[args.visionId,args.equipment.weaponId,args.equipment.armorId,...args.equipment.accessoryIds].join(',');
    assert.ok(!seen.has(k));seen.add(k);return result(args);
  }});
  const oracle=new Set(),available=Core.stock(f.snapshot,1,{},true);
  for(const v of [-1,201,202])for(const w of [-1,11,12,13,14])for(const a of [-1,21])
    for(const l of [-1,31,32])for(const r of [-1,31,32]){
      const gear={visionId:v,weaponId:w,armorId:a,accessoryIds:[l,r]};
      if(Core.validPlan(f.catalog,f.snapshot,1,gear)==='')oracle.add([v,w,a,l,r].join(','));
    }
  assert.equal(available.get(31),2);
  assert.deepEqual(seen,oracle);
  assert.equal(res.gearEvaluations,'64');
  assert.equal(res.totalGearLayouts,res.gearEvaluations);
  assert.equal(res.loadoutEvaluations,'64');
  assert.equal(res.actionEvaluations,'128');
  assert.equal(res.visionsCompleted,2);
  assert.ok(res.complete);
  const pinned=run(f,{locks:{accessoryIds:[31,31],accessorySlots:[null,31]}});
  assert.equal(pinned.gearEvaluations,'8');
  assert.equal(pinned.totalGearLayouts,'8');
  assert.equal(run(f,{locks:{accessoryIds:[32,32]}}).loadoutEvaluations,'0');
  assert.equal(run(f,{locks:{visionId:202}}).totalVisions,0);
  assert.equal(run(f,{available:[],taken:[],visionIds:[202]}).gearEvaluations,'1');
  f.snapshot.characters[1].equipment.visionId=-1;
  assert.equal(run(f,{available:[],visionIds:[-1]}).gearEvaluations,'1');
});

test('all affordable physical sources survive grants, including zero AP, physical slots, Spirits and source order',async()=>{
  const f=fixture(),{catalog,snapshot}=f;
  const {validateAbilities,learnedForBuild}=await import('../docs/abilities.js');
  const indexes=Object.fromEntries(['skills','passives','masterSkills','effects'].map(k=>[k,new Map((catalog[k]||[]).map(row=>[row.id,row]))]));
  const calls=new Set(),checkpoints=[],events=[],locks={visionId:201,weaponId:11,armorId:21,accessoryIds:[31,32],accessorySlots:[31,32],skillIds:[101]};
  const normalize=a=>a.slice().sort((x,y)=>x-y).join(',')+'|'+a.filter(id=>[103,104,105].includes(id)).join(',');
  const res=run(f,{locks,evaluateFixed(args){
    const skills=args.equippedSkillIds;
    assert.deepEqual(args.lockedSkillIds,[101]);
    const key=normalize(skills);assert.ok(!calls.has(key));calls.add(key);
    events.push(key);
    return result(args,skills.join(',')==='101,105,104'?100:0);
  },onBest(best){checkpoints.push(best.evaluation.equippedSkillIds);events.push('checkpoint');}});
  const learned=learnedForBuild(Stats,catalog,snapshot,1,f.gear),oracle=new Set();
  assert.equal(learned.skillBudget,7);
  function physicalOrders(stack){
    if(stack.includes(101) && !validateAbilities(stack,learned,indexes))oracle.add(normalize(stack));
    if(stack.length===3)return;
    for(const id of [101,102,103,104,105,106,107,108])if(!stack.includes(id))physicalOrders([...stack,id]);
  }
  physicalOrders([]);
  assert.deepEqual(calls,oracle);
  assert.deepEqual(checkpoints[0],[101]);
  assert.equal(events[1],'checkpoint');
  assert.equal(res.results[0].score,100);
  assert.deepEqual(res.results[0].evaluation.equippedSkillIds,[101,105,104]);
  assert.equal(res.gearEvaluations,'1');
  assert.equal(res.loadoutEvaluations,String(oracle.size));
});

test('legacy count-only pins allow either placement; new positive slot pins also fix position',()=>{
  const f=fixture();f.saved.equippedSkillIds=[];
  const collect=accessorySlots=>{
    const layouts=[];
    run(f,{locks:{weaponId:11,armorId:21,visionId:201,accessoryIds:[32],accessorySlots},evaluateFixed(args){
      layouts.push(args.equipment.accessoryIds.join(','));return result(args);
    }});
    return layouts.sort();
  };
  assert.deepEqual(collect(undefined),['-1,32','31,32','32,-1','32,31']);
  assert.deepEqual(collect([null,32]),['-1,32','31,32']);
});

test('caller overrides cannot release gear or a Resonance on a temporarily absent character',()=>{
  const f=fixture();
  f.snapshot.characters[1].joinStatus='eUnitJoinStatus::Leave';f.saved.equippedSkillIds=[];
  const data=run(f,{available:[[12,1],[31,3]],taken:[],evaluateFixed(args){
    assert.notEqual(args.equipment.weaponId,12);
    assert.notEqual(args.visionId,202);
    return result(args);
  }});
  assert.equal(data.totalVisions,2);
  assert.equal(data.loadoutEvaluations,'8');
});

test('negative imported costs can make an expensive pin legal when paid in the appropriate order',()=>{
  const f=fixture();f.catalog.skills[0].equipCost=8;f.catalog.skills[1].equipCost=-5;
  const paid=[];
  run(f,{available:[],visionIds:[-1],locks:{skillIds:[101]},evaluateFixed(args){paid.push(args.equippedSkillIds);return result(args);}});
  assert.ok(paid.some(order=>order.join(',')==='102,101'));
  assert.ok(!paid.some(order=>order.join(',')==='101,102'));
});

test('missing owned definitions and unclassified inventory are reported separately',()=>{
  const f=fixture();
  f.snapshot.resonances.push({id:299,sync:[]});
  f.saved.equipment.weaponId=89;f.saved.equippedSkillIds=[97,-1];
  f.snapshot.inventory.push({id:888,quantity:2});
  f.catalog.statGrowth[8].rows[0].skillIds.push(98);
  f.catalog.artifacts=[{id:30000}];f.catalog.awakeningUpgradeItems=[{ItemId:25002}];
  for(const id of [30000,25002,201])f.snapshot.inventory.push({id,quantity:1});
  const res=run(f,{locks:{skillIds:[97]}});
  assert.deepEqual(res.missingVisionIds,[299]);
  assert.deepEqual(res.missingAbilityIds,[97,98]);
  assert.deepEqual(res.missingEquipmentIds,[89]);
  assert.deepEqual(res.unclassifiedInventoryIds,[888]);
  assert.equal(res.loadoutEvaluations,'0');
  const scoped=run(f,{locks:{visionId:201,skillIds:[97]},actionId:5678});
  assert.deepEqual(scoped.missingVisionIds,[]);
  assert.deepEqual(scoped.missingSyncVisionIds,[299]);
  assert.ok(scoped.missingAbilityIds.includes(5678));
});

test('the exact ordered-layout denominator exceeds Number precision without materializing the domain',()=>{
  const f=fixture(),stop=new Error('stop the synthetic run');
  f.saved.equipment.accessoryIds=Array(36).fill(-1);f.saved.equippedSkillIds=[];
  let checked=0,seenInitial=false,complete=false;
  assert.throws(()=>run(f,{visionIds:[-1],available:[[31,36],[32,36]],
    evaluateFixed(args){return result(args,++checked);},
    progress(state){if(state.stage==='Complete')complete=true;},
    onBest(candidate,state){
      if(checked===1){seenInitial=true;assert.equal(state.totalGearLayouts,null);return;}
      assert.equal(state.totalGearLayouts,String(3n**36n));
      assert.equal(state.gearEvaluations,'2');
      throw stop;
    }}),e=>e===stop);
  assert.ok(seenInitial);
  assert.equal(complete,false);
});

test('no bounded or failed action search can issue an exhaustive completion',()=>{
  for(const evaluation of [{valid:true,score:1},{valid:false,actionSearch:{complete:false,checked:3,legal:0}},
    {valid:true,score:1,searchTruncated:true,actionSearch:{complete:true,checked:1,legal:1}}]){
    const f=fixture(),progress=[];
    assert.throws(()=>run(f,{evaluateFixed:()=>evaluation,progress:s=>progress.push(s.stage)}),/incomplete/);
    assert.ok(!progress.includes('Complete'));
  }
  for(const evaluation of [{valid:true,score:NaN,actionSearch:{complete:true,checked:1,legal:1}},
    {valid:true,score:1,actionSearch:{complete:true,checked:Number.MAX_SAFE_INTEGER+1,legal:1}}])
    assert.throws(()=>run(fixture(),{evaluateFixed:()=>evaluation}),/inexact|inconsistent/);
});


test('saved-order equivalence keeps passive-bearing source order and nonstandard-cost order significant',()=>{
  const f=fixture(),check=(saved,baseline)=>{
    f.saved.equippedSkillIds=saved;
    const matches=[];
    run(f,{available:[],visionIds:[-1],baseline:{...f.gear,visionId:-1,weaponId:-1,armorId:-1,accessoryIds:[-1,-1],equippedSkillIds:baseline},
      locks:{skillIds:saved},evaluateFixed(args){matches.push([args.equippedSkillIds,args.matchesSavedSkills]);return result(args);}});
    return matches;
  };
  f.catalog.characters[0].baseSkillEquipCost=16;
  const saved=[103,101,104];
  const passiveRows=check(saved,[104,101,103]);
  assert.equal(passiveRows.length,2);
  assert.equal(passiveRows.filter(([,match])=>match).length,1);
  assert.deepEqual(passiveRows.find(([,match])=>match)[0].filter(id=>id!==101),[103,104]);
  f.catalog.skills[0].equipCost=-1;
  const nonstandard=check([101,102],[102,101]);
  assert.equal(nonstandard.length,2);
  assert.deepEqual(nonstandard.filter(([,match])=>match).map(([ids])=>ids),[[101,102]]);
});
