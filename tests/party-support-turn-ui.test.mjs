import assert from 'node:assert/strict';
import test from 'node:test';
import {renderOptimizer} from '../docs/optimizer-ui.js';
import {supportTurnDetails} from '../docs/battle-setup-ui.js';

const catalog = {
  characters: [{id:1,name:'Nichol'},{id:2,name:'Rain'},{id:3,name:'Fina'}],
  skills: [{id:4,name:'Dualcast'}, {id:5,name:'Protect',relation:'Friendlies',cost:30},
    {id:6,name:'Deshell',relation:'Enemies',cost:20}, {id:8,name:'Formation: Assail',relation:'Friendlies',cost:6}],
  enemies: [{id:7,name:'Omega'}],
};
const indexes = Object.fromEntries(['characters','skills'].map(kind=>[kind,new Map(catalog[kind].map(row=>[row.id,row]))]));
const turn = {characterId:1, round:1, wrapperIds:[4], wrappers:[{skillId:4,mpCost:1}], mpSpent:10, beforeCharacterIds:[2,3],
  actions:[{skillId:6,side:'enemy',targetIds:[7],mpCost:9},{skillId:5,side:'ally',targetIds:[2],mpCost:0}]};

test('a public result distinguishes the actual cast targets, command costs, and remaining actors from the coverage beneficiary',()=>{
  const supportPolicies=[
    {kind:'opener',characterId:1,skillId:4,targetIds:[2,3]},
    {kind:'requested',characterId:1,skillId:6,targetIds:[2,3]},
  ];
  const members=catalog.characters.map(({id})=>({characterId:id,equipment:{accessoryIds:[]},evaluation:{}}));
  const html=renderOptimizer({catalog,snapshot:{},state:{enemyId:7},result:{results:[{members,evaluation:{
    supportOpeners:[turn],supportPolicies,effectCoverage:[{characterId:2,status:'Protect',state:'covered',coveredActions:5,totalActions:5}],
  }}]}});
  const support=html.slice(html.indexOf('<section class="support-turns">'));
  assert.match(support,/one simulated fight/);
  assert.match(support,/Round 1 · Nichol · Dualcast \(1 MP\)/);
  assert.match(support,/10 MP total/);
  assert.match(support,/Before Rain and Fina act/);
  assert.match(support,/<ol><li><b>Deshell<\/b> on Omega\s+<span[^>]*>9 MP[\s\S]+<li><b>Protect<\/b> on Rain\s+<span[^>]*>0 MP/);
  assert.match(html,/Protect from Nichol/);
  assert.doesNotMatch(html,/Dualcast from Nichol|Deshell from Nichol|20 MP per cast|30 MP per cast/);
  assert.match(html,/9 MP per cast/);
  assert.match(html,/0 MP per cast/);
});

test('later refreshes keep repeated leaves and display when every other living ally has acted',()=>{
  const later={...turn,round:4,wrappers:[],mpSpent:18,beforeCharacterIds:[],actions:[turn.actions[0],{...turn.actions[0],landed:false}]};
  const extra={...turn,grantSkillId:8,wrapperIds:[],wrappers:[],actions:[turn.actions[1]],mpSpent:0};
  const html=supportTurnDetails([turn,extra,later],indexes,catalog.enemies[0]);
  assert.match(html,/Extra action after Formation: Assail/);
  const refresh=html.slice(html.indexOf('Later support turns (1)'));
  assert.match(refresh,/Round 4 · Nichol · Dualcast/);
  assert.match(refresh,/No other living ally had a normal turn left this round/);
  assert.match(refresh,/18 MP total/);
  assert.equal(refresh.match(/on Omega/g).length,2);
  assert.match(refresh,/on Omega · Missed/);
  assert.equal(supportTurnDetails(undefined,indexes,catalog.enemies[0]),'');
});

test('joint setup timing comes from simultaneous windows and stays specific to each recipient',()=>{
  const effectCoverage=['Protect','Faith'].map(status=>({characterId:2,status,state:'partial',
    coveredActions:1.5,totalActions:3,roundCoverage:[0.5,0.5,0.5]}));
  effectCoverage.push({characterId:3,status:'Deshell',state:'covered',coveredActions:3,totalActions:3});
  const render=completeSetupCoverage=>renderOptimizer({catalog,snapshot:{},result:{results:[{members:[],
    evaluation:{effectCoverage,completeSetupCoverage}}]}});
  const html=render({2:[0,0.25,0.5],3:[1,1,1]});
  assert.match(html,/<tr class="coverage-joint"><th scope="row">All requested effects together<\/th><td[^>]*>0%<\/td><td[^>]*>25%<\/td>/);
  assert.match(html,/All requested effects together<\/b> · Round 1 · 0% \/ Round 2 · 25% \/ Round 3 · 50%/);
  assert.doesNotMatch(html.slice(html.indexOf('<h4>Before Fina acts')),/coverage-joint/);
  assert.doesNotMatch(render(undefined),/All requested effects together/);
});

test('a granted damage action remains visible in cast order without becoming a support move on the member card',()=>{
  const hit={skillId:7,side:'enemy',targetIds:[7],mpCost:2,support:false};
  const extra={...turn,grantSkillId:8,wrappers:[],wrapperIds:[],actions:[hit],mpSpent:2};
  const result={results:[{members:[{characterId:1,equipment:{},evaluation:{}}],evaluation:{supportOpeners:[extra]}}]};
  const html=renderOptimizer({catalog:{...catalog,skills:[...catalog.skills,{id:7,name:'Fire',relation:'Enemies',cost:2}]},
    state:{enemyId:7},snapshot:{},result});
  assert.match(html,/Extra action after Formation: Assail[\s\S]+<b>Fire<\/b> on Omega/);
  assert.doesNotMatch(html,/2 MP per cast|class="support">Support/);
});
