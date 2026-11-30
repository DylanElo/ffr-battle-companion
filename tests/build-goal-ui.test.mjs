import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {buildActionChoices,buildMetric,renderBuildRequest,renderRequirementChecks} from '../docs/build-goal-ui.js';

test('result metrics follow the selected goal rather than always leading with damage',()=>{
  const evaluation={fightDamage:999,fightBreakDamage:77,gaugePerRound:32.5,durability:123,remainingHp:456};
  assert.equal(buildMetric(evaluation,['damage']),'999 damage / round');
  assert.equal(buildMetric(evaluation,['stagger']),'77 stagger / round');
  assert.equal(buildMetric(evaluation,['limit']),'32.5 LB gauge / round');
  assert.equal(buildMetric(evaluation,['durability']),'123 durability · 456 HP remaining');
  assert.equal(buildMetric(evaluation,['limit','durability']).includes('damage'),false);
  assert.equal(buildMetric({fightDamage:0},['damage']),'0 damage / round');
});

test('request controls preserve requirements and make unavailable selected actions explicit',()=>{
  const html=renderBuildRequest({goal:{actionId:42,incomingDamage:0,requirements:{minHp:6000,survive:true,element:'Water'}},actions:[{id:9,name:'<spell>'}],busy:true});
  assert.match(html,/Action #42 — unavailable in this save/);
  assert.match(html,/value="6000" disabled/);
  assert.match(html,/value="Water" selected/);
  assert.match(html,/Set Hit damage above 0/);
  assert.doesNotMatch(html,/<spell>/);
  assert.match(html,/&#60;spell&#62;/);
});

test('required checks stay separate from optimization preferences and escape supplied text',()=>{
  const html=renderRequirementChecks({requirementChecks:[{label:'Minimum HP',met:true,actual:6000,minimum:6000},{label:'Damage element',met:true,actual:['<Water>'],expected:'Water'}]},{goals:['durability']});
  assert.match(html,/Optimized for: Durability/);
  assert.match(html,/Met: Minimum HP/);
  assert.match(html,/minimum 6,000/);
  assert.doesNotMatch(html,/<Water>/);
});


test('Lid’s action picker shows the native gate for Mechabo Kick and keeps legal attacks selectable',()=>{
  const require=createRequire(import.meta.url);
  const catalog=require('../docs/data/catalog.json'),rules=require('../docs/skill-rules.json');
  const core=require('../docs/core.js'),passives=require('../docs/passives.js'),stats=require('../docs/stats.js');
  const vision=catalog.visions.find(v=>v.id===13017); // Amelia
  const indexes=Object.fromEntries(['skills','effects','masterSkills'].map(table=>[table,new Map(catalog[table].map(row=>[row.id,row]))]));
  const snapshot={characters:[{id:1004,usable:true,joinStatus:'Join',experience:0,baseParameters:Array(20).fill(0),activeSkillIds:[404010],
    equippedSkillIds:Array(8).fill(-1),equipment:{visionId:-1,weaponId:-1,armorId:-1,accessoryIds:[-1,-1]}}],inventory:[],
    resonances:[{id:vision.id,awakeningPoints:Math.max(...vision.awakening.map(stage=>stage.requiredPoints)),sync:[]}]};
  const choices=(visionIds,exhaustive)=>buildActionChoices({visionIds,exhaustive,rules,indexes,passives,isAttack:core.isOrdinaryAttack,
    learnedFor:id=>stats.learned(catalog,snapshot,1004,id)});
  for(const exhaustive of [false,true]){
    const actions=choices([-1,vision.id],exhaustive);
    assert.match(actions.find(action=>action.id===404080).blockedReason,/EventFlag gate #213/);
    assert.equal(actions.find(action=>action.id===404010).blockedReason,undefined);
    const html=renderBuildRequest({goal:{actionId:404080},actions});
    assert.match(html,/value="404080" selected disabled>Mechabo Kick — .*gate #213/);
    assert.match(html,/value="404010">Attack/);
    assert.match(html,/Choose Automatic or an available action/);
    const noVision=new Set(choices([-1],exhaustive).map(action=>action.id));
    assert.ok(actions.some(action=>!noVision.has(action.id)),'an ineligible Vision loses its exclusive actions');
  }
});
