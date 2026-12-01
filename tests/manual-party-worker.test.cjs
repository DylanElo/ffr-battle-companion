const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const stock = require('../docs/data/catalog.json');
const rules = require('../docs/skill-rules.json');
const Battle = require('../docs/battle.js');
const Search = require('../docs/search.js');
const Core = require('../docs/core.js');
const Passives = require('../docs/passives.js');
const Stats = require('../docs/stats.js');
const source = fs.readFileSync(require.resolve('../docs/optimizer-worker.js'),'utf8');
const empty = {weaponId:-1,armorId:-1,visionId:-1,accessoryIds:[]};
const strike=401010, faith=230110;

function fixture() {
  const ids=[1,2,3,4,5,6,7,8];
  const catalog={...stock,skillRules:rules,visions:stock.visions.slice(0,2),masterSkills:[],artifacts:[],
    skills:stock.skills.filter(s=>[strike,faith].includes(s.id)),
    equipment:ids.map(id=>({id, name:'Sword '+id,type:'Weapon',detailType:'Sword',stats:{PhysicalAttack:10*id},passiveIds:[]})),
    characters:ids.map(id=>({id,name:'Person '+id,levelParamId:id,weaponType:'Sword',armorTypes:[],passiveIds:[],baseSkillEquipCost:150,
      stats:{HitPoint:1200,MagicPoint:200,Attack:150,Defence:80,Intelligence:110,Mind:90,Agility:50*id}})),
    statGrowth:Object.fromEntries(ids.map(id=>[id,{rows:[{level:1,requiredExperience:0,adds:{},skillIds:[faith]}]}]))};
  const snapshot={party:[3,4,5,6],inventory:ids.map(id=>({id,quantity:1})),resonances:catalog.visions.map(v=>({id:v.id,sync:[],awakeningPoints:0})),
    characters:ids.map(id=>({id,experience:0,joinStatus:'Join',usable:true,activeSkillIds:[strike],equippedSkillIds:Array(4).fill(-1),equipment:{...empty}}))};
  return {catalog,snapshot};
}

async function run(f, options,enemyId=4023,stripGearVision=false) {
  const messages=[], forecasts=[],individuals=[],targetRosters=[],reservePools=[];
  const battle={...Battle,generalEnemy(c,s){targetRosters.push([...s.party]);return Battle.generalEnemy(c,s);},createModel(c,s,e,o){
    const model=Battle.createModel(c,s,e,o);
    return {...model,evaluate(args){individuals.push(args.characterId);return model.evaluate(args);},
      evaluateParty(members,context){forecasts.push(Array.from(members,m=>m.characterId));return model.evaluateParty(members,context);}};
  }};
  const search={...Search,rankParties(c,s,cb){
    if(!cb.options.manualPartyIds)reservePools.push({id:s.party[0],visions:s.resonances.map(row=>row.id)});
    const result=Search.rankParties(c,s,cb);
    if(stripGearVision)for(const p of result.results)p.members=p.members.map(m=>{
      const {visionId,...equipment}=m.equipment; return {...m,equipment};
    });
    return result;
  }};
  const context={performance,importScripts(){},self:{postMessage:m=>messages.push(m)},Companion:Core,CompanionStats:Stats,
    CompanionPassives:Passives,CompanionSearch:search,CompanionBattle:battle};
  vm.runInNewContext(source,context);
  await context.self.onmessage({data:{id:1,...f,enemyId,options:{goals:['damage'],rounds:1,incomingMode:'fixed',incomingDamage:0,
    maxEvaluations:55,perLoadoutBudget:5,beamWidth:4,maxResults:1,...options}}});
  return {messages,forecasts,individuals,targetRosters,reservePools,final:messages.at(-1)};
}

test('manual selection preserves both orders, holds gear and unique Visions, and simulates active members only',async()=>{
  const f=fixture(),[v1,v2]=f.catalog.visions.map(v=>v.id);
  const options={manualPartyIds:[4,1],benchIds:[5,2],fixedBuilds:{4:{...empty,visionId:v1,weaponId:5,equippedSkillIds:[-1,faith],actionId:strike},
    2:{...empty,visionId:v2,weaponId:7,equippedSkillIds:[-1,faith],actionId:strike}},heldPlans:{8:{...empty,weaponId:8}}};
  const r=await run(f,options,'general');
  assert.equal(r.final.type,'result',r.final.message);
  assert.deepEqual(r.targetRosters,[[4,1]]);
  assert.deepEqual([...new Set(r.individuals)].sort(),[1,2,4,5]);
  assert.ok(r.forecasts.length && r.forecasts.every(ids=>ids.every(id=>[4,1].includes(id)) && (ids.length!==2 || ids.join(',')==='4,1')));
  for(const msg of r.messages.filter(m=>m.type==='result' || m.type==='checkpoint')){
    assert.ok(msg.result.results.length);
    for(const p of msg.result.results){
      assert.deepEqual(Array.from(p.members,m=>m.characterId),[4,1]);
      assert.deepEqual(Array.from(p.benchMembers,m=>m.characterId),[5,2]);
      const all=[...p.members,...p.benchMembers],weapons=all.map(m=>m.equipment.weaponId).filter(id=>id>0);
      assert.equal(new Set(weapons).size,weapons.length);assert.ok(!weapons.includes(8));
      assert.deepEqual(Array.from(p.benchMembers[1].selectedSkillSlots),[-1,faith]);
      assert.equal(p.benchMembers[1].visionId,v2);assert.equal(p.members[0].visionId,v1);
    }
  }
  assert.ok(r.final.result.results[0].benchMembers[0].equipment.weaponId>0,'build a real reserve loadout');
});

test('four active and four reserves share no Vision, including member results storing Vision only at top level',async()=>{
  const f=fixture(),[first,second]=f.catalog.visions.map(v=>v.id);
  const r=await run(f,{manualPartyIds:[4,3,7,6],benchIds:[1,5,8,2],fixedBuilds:{
    4:{...empty,visionId:first,equippedSkillIds:[],actionId:strike},1:{...empty,visionId:second,equippedSkillIds:[],actionId:strike}}},4023,true);
  assert.equal(r.final.type,'result',r.final.message);
  const p=r.final.result.results[0];assert.ok(p);
  assert.deepEqual(Array.from(p.benchMembers,m=>m.characterId),[1,5,8,2]);
  assert.ok(r.reservePools.some(row=>row.id===5));
  assert.ok(r.reservePools.filter(row=>row.id!==1).every(row=>!row.visions.includes(first) && !row.visions.includes(second)));
  const all=[...p.members,...p.benchMembers],gear=all.flatMap(m=>Core.equipmentIds(m.equipment));
  assert.equal(new Set(gear).size,gear.length);
  assert.equal(all.filter(m=>m.visionId>0).length,2);
  assert.ok(r.forecasts.every(ids=>ids.every(id=>[4,3,7,6].includes(id))));
});

test('manual solo runs without substituting characters, and overlapping, unavailable or empty rosters are rejected',async()=>{
  const f=fixture();f.snapshot.characters[7].usable=false;
  const solo=await run(f,{manualPartyIds:[3],benchIds:[]});assert.equal(solo.final.type,'result',solo.final.message);
  assert.deepEqual(Array.from(solo.final.result.results[0].members,m=>m.characterId),[3]);assert.deepEqual([...new Set(solo.individuals)],[3]);
  for(const [manualPartyIds,benchIds] of [[[],[]],[[1,1],[]],[[1],[1]],[[1],[8]],[[1,2,3,4,5],[]]]){
    const bad=await run(f,{manualPartyIds,benchIds});assert.equal(bad.final.type,'error');assert.deepEqual(bad.forecasts,[]);
  }
  const bad=await run(f,{manualPartyIds:[1],benchIds:[2],fixedBuilds:{2:{...empty,equippedSkillIds:[-1,-1,-1,-1,faith]}}});
  assert.equal(bad.final.type,'error');assert.match(bad.final.message,/available slots/);
});
