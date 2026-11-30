const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const stock = require('../docs/data/catalog.json');
const skillRules = require('../docs/skill-rules.json');
const Battle = require('../docs/battle.js');
const Search = require('../docs/search.js');
const Core = require('../docs/core.js');
const Passives = require('../docs/passives.js');
const Stats = require('../docs/stats.js');

test('a chosen attack stays on its route while paid support comes from a compatible faster teammate', async () => {
  // Learned support and gear are separate from the initially empty saved slots.
  const strike = 401010, faith = 230110, sageEye = 407080;
  const catalog = {...stock, skillRules, visions: [], masterSkills: [], artifacts: [],
    skills: stock.skills.filter(s => [strike,faith,sageEye].includes(s.id)),
    equipment: [1,2,3,4].map(id => ({id, name:'Blade ' + id, type:'Weapon', detailType:'Sword', sexLimit:'None', stats:{PhysicalAttack:id},passiveIds:[]})),
    characters: [1,2,3].map(id => ({id, name:'Unit ' + id, levelParamId:id, weaponType:'Sword', armorTypes:[], passiveIds:[], baseSkillEquipCost:150,
      stats:{HitPoint:1000, MagicPoint:150, Attack:150, Defence:80, Intelligence:130, Mind:80, Agility:id===2?200:30}})),
    statGrowth:Object.fromEntries([1,2,3].map(id => [id,{rows:[{level:1,requiredExperience:0,adds:{},skillIds:id===1?[sageEye]:id===2?[faith]:[]}]}]))};
  const empty = {weaponId:-1,armorId:-1,visionId:-1,accessoryIds:[]};
  const snapshot = {party:[1,3],inventory:catalog.equipment.map(e=>({id:e.id,quantity:1})),resonances:[],
    player:{difficulty:'Expert'},characters:catalog.characters.map(c => ({id:c.id,experience:0,usable:true,joinStatus:'Join',baseParameters:[],
      activeSkillIds:[strike],equippedSkillIds:Array(8).fill(-1),equipment:empty}))};
  const options = {fixedCharacterIds:[1], fixedBuilds:{1:{...empty,weaponId:4,equippedSkillIds:[sageEye],actionId:strike}},
    effectRequests:{1:['IntelligenceUp','SageEye']},partySize:2,goals:['damage'],difficulty:'Expert',incomingMode:'fixed',incomingDamage:0,
    rounds:3,maxEvaluations:48,maxResults:1,perLoadoutBudget:3,beamWidth:4};
  const messages=[];
  const context={performance,importScripts(){},self:{postMessage:m=>messages.push(m)},Companion:Core,CompanionStats:Stats,CompanionPassives:Passives,CompanionSearch:Search,CompanionBattle:Battle};
  vm.runInNewContext(fs.readFileSync(require.resolve('../docs/optimizer-worker.js'),'utf8'),context);
  await context.self.onmessage({data:{id:1,catalog,snapshot,enemyId:4023,options}});
  const result=messages.at(-1);
  assert.equal(result.type,'result',result.message);
  const top=result.result.results[0],recipient=top.members.find(m=>m.characterId===1),provider=top.members.find(m=>m.characterId===2);
  assert.equal(recipient.equipment.weaponId,4);
  assert.deepEqual([...recipient.evaluation.equippedSkillIds],[sageEye]);
  assert.ok(provider,'select the legal provider from outside the starting party');
  assert.ok(provider.equipment.weaponId>0 && provider.equipment.weaponId!==4);
  const requests=top.evaluation.effectCoverage;
  assert.equal(requests.find(row=>row.status==='SageEye').coveredActions,0,'do not substitute the equipped self-buff for the chosen attack');
  const supplied=requests.find(row=>row.status==='IntelligenceUp');
  assert.ok(supplied.roundCoverage[0]>0);
  assert.ok(supplied.providers.some(p=>p.characterId===2&&p.skillId===faith&&p.supplied));
  assert.ok(provider.evaluation.equippedSkillIds.includes(faith));
  assert.ok(messages.filter(m=>m.type==='checkpoint').every(m=>m.result.results.every(p=>p.members.find(a=>a.characterId===1)?.equipment.weaponId===4)));
});
