const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const stock = require('../docs/data/catalog.json');
const rules = require('../docs/skill-rules.json');
const Battle = require('../docs/battle.js');
const Stats = require('../docs/stats.js');
const Core = require('../docs/core.js');
const Passives = require('../docs/passives.js');
const worker = {importScripts(){},self:{},Companion:Core,CompanionStats:Stats,CompanionPassives:Passives};
vm.runInNewContext(fs.readFileSync(require.resolve('../docs/optimizer-worker.js'),'utf8'),worker);

const omega=stock.enemies.find(enemy=>enemy.id===4023), nichol=1005, sakura=1008;
const arms=400650, firion=13101, spirit=1310100, faith=230110, deshell=230090, codex=10590;
const formations=[405060,405070,405080,405110], empty={visionId:-1,weaponId:-1,armorId:-1,accessoryIds:[]};
const seven=['IntelligenceUp','MindFocus','SageEye','AttackDown','DeffenceDown','IntelligenceDown','MindDown'];
function scenario(requests,{book=true,vision=true,equipped=[],debuffOutcome='guaranteed'}={}){
  const catalog={...stock,skillRules:rules,equipment:stock.equipment.filter(row=>row.id===codex),
    visions:stock.visions.filter(row=>row.id===firion)};
  const characters=[nichol,sakura].map(id=>{
    const native=catalog.characters.find(row=>row.id===id);
    const xp=catalog.statGrowth[native.levelParamId].rows.filter(row=>row.level<=99).reduce((sum,row)=>sum+row.requiredExperience,0);
    return {id,experience:xp,usable:true,joinStatus:'Join',baseParameters:[],
      activeSkillIds:id===nichol?[405010]:[407010],equippedSkillIds:[...equipped,...Array(8-equipped.length).fill(-1)],equipment:empty};
  });
  const snapshot={characters,party:[sakura,nichol],inventory:book?[{id:codex,quantity:1}]:[],
    resonances:vision?[{id:firion,awakeningPoints:3,sync:[{characterId:nichol,points:9999}]}]:[],player:{difficulty:'Expert'}};
  const options={partySize:2,goals:['damage'],fixedBuilds:{[sakura]:empty},effectRequests:{[sakura]:requests},
    jointOptimization:true,incomingMode:'fixed',incomingDamage:0,debuffOutcome,rounds:3};
  const model=Battle.createModel(catalog,snapshot,omega,options);
  return {catalog,snapshot,model,options};
}

for(const requests of [[],seven,['IntelligenceUp','OffensiveFormation','ChargeFormation','BreathRecoveryFormation']]){
  test('stock Nichol gear and selector packages preserve the three offensive formations with '+requests.length+' named effects',()=>{
    const {catalog,snapshot,model,options}=scenario(requests);
    const plans=worker.supportLoadouts(catalog,model);
    const full=plans(nichol,firion).find(plan=>[faith,...formations].every(id=>plan.skills.includes(id)) &&
      plan.selectors.includes(arms) && !plan.grantSkillId);
    assert.ok(full);
    assert.ok(!full.ids.includes(arms),'the sync-unlocked selector is free on the assigned Firion');
    assert.ok(plans(nichol,firion).some(plan=>[faith,405060,405070,405110].every(id=>plan.skills.includes(id)) &&
      plan.skills.length===4 && plan.selectors.includes(arms)),'preserve Regroup when pruning the optional fifth command');
    const gear=worker.supportGrantGear(catalog,model);
    const supplied=worker.providerCandidates(catalog,snapshot,model,options,args=>({valid:true,ids:args.lockedSkillIds || []}),()=>[],plans,gear);
    const admissible=supplied(nichol,new Map([[codex,1]]),new Set());
    const legal=admissible.find(row=>row.visionId===firion && row.equipment.weaponId===codex &&
      [faith,...formations].every(id=>row.evaluation.ids.includes(id)));
    assert.ok(legal,'search must emit the whole paid assignment with its actual stock weapon');
    assert.ok(!legal.evaluation.ids.includes(1049),'the weapon already grants First Strike');
    const stats=Stats.characterStats(catalog,snapshot,nichol,legal.equipment,[]);
    const cost=legal.evaluation.ids.reduce((sum,id)=>sum+(catalog.skills.find(s=>s.id===id)?.equipCost || 0),0);
    assert.ok(cost<=stats.skillBudget && legal.evaluation.ids.length<=stats.maxSkillSlots);
    assert.ok(supplied(nichol,new Map(),new Set([firion])).every(row=>row.equipment.weaponId!==codex && row.visionId!==firion));
  });
}

test('a known Spirit can pay for its granted selector while an unlearned one is unavailable',()=>{
  const withSpirit=scenario([],{vision:false,equipped:[spirit,faith,deshell],debuffOutcome:'landed'});
  const plans=worker.supportLoadouts(withSpirit.catalog,withSpirit.model)(nichol,-1);
  assert.ok(plans.some(p=>p.selectors.includes(arms) && p.skills.includes(faith) && p.skills.includes(deshell) &&
    p.ids.includes(spirit) && !p.ids.includes(arms)),'unrequested friendly and enemy single-target commands can share an earned selector');
  const missing=scenario([],{vision:false,equipped:[faith,deshell],debuffOutcome:'landed'});
  assert.ok(worker.supportLoadouts(missing.catalog,missing.model)(nichol,-1).every(plan=>!plan.selectors.includes(arms)));
});

test('a held anchor with no named requests still compares full offensive equipment and the saved party',async()=>{
  const members=[1001,1002],attack=401010;
  const swords=[{id:11,name:'Saved blade',stats:{PhysicalAttack:1}},{id:12,name:'Stronger blade',stats:{PhysicalAttack:90}}]
    .map(row=>({...row,type:'Weapon',detailType:'Sword',sexLimit:'None',passiveIds:[]}));
  const catalog={...stock,skillRules:rules,skills:stock.skills.filter(row=>row.id===attack),passives:[],masterSkills:[],visions:[],artifacts:[],
    equipment:swords,characters:members.map(id=>({id,name:String(id),levelParamId:id,weaponType:'Sword',armorTypes:[],passiveIds:[],
      baseSkillEquipCost:100,stats:{HitPoint:1000,MagicPoint:200,Attack:100,Defence:50,Intelligence:50,Mind:50,Agility:60}})),
    statGrowth:Object.fromEntries(members.map(id=>[id,{rows:[{level:1,requiredExperience:0,adds:{},skillIds:[]}]}]))};
  const snapshot={party:members,resonances:[],player:{difficulty:'Expert'},inventory:swords.map(row=>({id:row.id,quantity:1})),
    characters:members.map((id,i)=>({id,experience:0,joinStatus:'Join',usable:true,baseParameters:[],activeSkillIds:[attack],
      equippedSkillIds:Array(4).fill(-1),equipment:{...empty,weaponId:i===0?11:-1}}))};
  const options={partySize:2,goals:['damage'],rounds:2,incomingMode:'fixed',incomingDamage:0,maxEvaluations:60,maxResults:1,
    fixedBuilds:{1001:{...empty,weaponId:11,actionId:attack,equippedSkillIds:[]}}};
  const messages=[],context={...worker,self:{postMessage:m=>messages.push(m)},performance,
    CompanionBattle:Battle,CompanionSearch:require('../docs/search.js')};
  vm.runInNewContext(fs.readFileSync(require.resolve('../docs/optimizer-worker.js'),'utf8'),context);
  await context.self.onmessage({data:{id:1,catalog,snapshot,enemyId:omega.id,options}});
  const response=messages.at(-1);assert.equal(response.type,'result',response.message);
  const best=response.result.results[0];
  assert.equal(best.members.find(m=>m.characterId===1001).equipment.weaponId,11);
  assert.equal(best.members.find(m=>m.characterId===1002).equipment.weaponId,12);
  assert.ok(response.result.current && best.evaluation.damage>response.result.current.damage);
  assert.ok(messages.some(m=>m.type==='checkpoint' && m.result.results[0].members.length===2));
  const allFixed={...options,fixedBuilds:{...options.fixedBuilds,1002:{...empty,actionId:attack,equippedSkillIds:[]}}};
  await context.self.onmessage({data:{id:2,catalog,snapshot,enemyId:omega.id,options:allFixed}});
  const held=messages.at(-1);assert.equal(held.type,'result',held.message);
  assert.equal(held.result.results[0].members.find(m=>m.characterId===1002).equipment.weaponId,-1);
  assert.equal(held.result.results[0].evaluation.damage,held.result.current.damage);
});
