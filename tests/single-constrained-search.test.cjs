const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const Battle=require('../docs/battle.js');
const Search=require('../docs/search.js');
const native=require('../docs/data/catalog.json');
const rules=require('../docs/skill-rules.json');

function fixture(skills){
  const character={...native.characters.find(row=>row.id===1001),levelParamId:1,passiveIds:[],baseSkillEquipCost:40,
    stats:{HitPoint:1000,MagicPoint:1000,Attack:100,Intelligence:100,Defence:30,Mind:30,Agility:50}};
  const equipment={weaponId:-1,armorId:-1,accessoryIds:[],visionId:-1};
  const person={id:character.id,joinStatus:'Join',usable:true,experience:0,baseParameters:Array(20).fill(0),
    activeSkillIds:skills.map(s=>s.id),equippedSkillIds:Array(8).fill(-1),equipment};
  const enemy={id:999,name:'Test opponent',level:1,stats:{MaxHitPoint:1e9,MaxBreakPoint:1e9,Defence:2000,Mind:50,Agility:0},
    resistances:{},passiveIds:[],skillIds:[]};
  const catalog={...native,skillRules:rules,characters:[character],skills,passives:[],effects:[],visions:[],masterSkills:[],equipment:[],artifacts:[],enemies:[enemy],
    statGrowth:{1:{rows:[{level:1,requiredExperience:0,adds:{},skillIds:[]}]}}};
  const snapshot={characters:[person],inventory:[],resonances:[],party:[character.id],player:{difficulty:'Normal'},artifactOverrides:[]};
  const input={characterId:character.id,visionId:-1,equipment};
  const options={jointOptimization:true,goals:['damage'],difficulty:'Normal',rounds:1};
  return {catalog,snapshot,input,enemy,options};
}
function quick(f,requirements){
  const model=Battle.createModel(f.catalog,f.snapshot,f.enemy,{...f.options,requirements});
  return model.evaluate({...f.input,quickSearch:true,jointAbilityBudget:8});
}

test('single search retains the sole required-element attack outside its eight damage leaders',()=>{
  const spell=native.skills.find(s=>s.id===220010);
  const skills=Array.from({length:10},(_,i)=>({...spell,id:810001+i,mag:i===9?10:500+i*50,
    cost:0,element:i===9?'Ice':'Fire'}));
  const f=fixture(skills);
  const result=quick(f,{element:'Ice'});
  assert.equal(result.valid,true,result.reason);
  assert.equal(result.skillId,skills[9].id);
  assert.deepEqual(result.damageElements,['Ice']);
});

test('single search can replace a damage passive to meet the minimum HP requirement',()=>{
  const f=fixture([native.skills.find(s=>s.id===401010)]);
  const template=native.effects.find(e=>e.id===1341),source=native.passives.find(p=>p.id===1310);
  const bundle=source.effectBundles.find(b=>b.effectId===16011);
  f.catalog.effects=[{...template,id:91001,duration:-1,params:[100,1,2,...template.params.slice(3)]},
    {...template,id:91002,duration:-1,params:[1000,5,0,...template.params.slice(3)]}];
  f.catalog.passives=f.catalog.effects.map((e,i)=>({...source,id:90001+i,equipCost:40,effects:[e.id],effectBundles:[{...bundle,effectId:e.id}]}));
  f.catalog.statGrowth[1].rows[0].skillIds=[90001,90002];
  const result=quick(f,{minHp:2000});
  assert.equal(result.valid,true,result.reason);
  assert.deepEqual(result.equippedSkillIds,[90001]);
  assert.equal(result.stats.MaxHitPoint,2000);
});

test('single search can stand by with Protect when the first four recovery commands exceed available MP',()=>{
  const ids=[210010,210020,210030,414500,230040];
  const f=fixture(ids.map(id=>native.skills.find(s=>s.id===id)));
  f.catalog.effects=native.effects;
  f.options.goals=['protection'];
  f.options.mpPercent=0.5; // 5 MP funds Protect. The cheapest heal, Cure, costs 6.
  const result=quick(f,{});
  assert.equal(result.valid,true,result.reason);
  assert.equal(result.availableMp,5);
  assert.equal(result.skillId,230040);
  assert.equal(result.turn.roleStandby,true);
  assert.equal(result.canProtect,true);
});

test('the single worker compares gear on a Cure-only standby without treating Cure as offensive',async()=>{
  const f=fixture([native.skills.find(s=>s.id===210010)]);
  const accessory=native.equipment.find(item=>item.type==='Accessory');
  const savedRing={...accessory,id:85001,name:'Plain ring',stats:{},passiveIds:[]};
  const betterRing={...savedRing,id:85002,name:'Healing ring',stats:{Divine:200}};
  f.catalog.equipment=[savedRing,betterRing];
  f.input.equipment.accessoryIds=[savedRing.id];
  f.snapshot.inventory=[{id:betterRing.id,quantity:1}];
  const response=[];
  const context={importScripts:()=>{},performance,self:{postMessage:m=>response.push(m)},Companion:require('../docs/core.js'),CompanionBattle:Battle,CompanionSearch:Search};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../docs/optimizer-worker.js'),'utf8'),context);
  await context.self.onmessage({data:{id:1,mode:'single',characterId:1001,enemyId:f.enemy.id,catalog:f.catalog,snapshot:f.snapshot,
    taken:[],available:[[savedRing.id,1],[betterRing.id,1]],baseline:f.input.equipment,
    options:{...f.options,goals:['healing'],maxEvaluations:50,perLoadoutBudget:30,candidatesPerVision:4,characterSearchMs:0}}});
  const error=response.find(m=>m.type==='error');
  assert.equal(error,undefined,error?.message);
  const result=response.find(m=>m.type==='result')?.result;
  const best=result?.results[0];
  assert.ok(best,'The worker should return a legal ally healer.');
  assert.equal(best.evaluation.turn.roleStandby,true);
  assert.equal(best.evaluation.fightDamage,0);
  assert.deepEqual(best.equipment.accessoryIds,[betterRing.id]);
  assert.ok(best.evaluation.healing>result.before.healing);
});
