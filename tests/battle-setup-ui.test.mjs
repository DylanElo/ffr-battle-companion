import test from 'node:test';
import assert from 'node:assert/strict';
import {characterBattleSetup,characterEffectResult,partyBattleSetup,effectCoverageDetails,scenarioDifference} from '../docs/battle-setup-ui.js';
import core from '../docs/core.js';

const sakura={id:1005,name:'Sakura'};
const nichol={id:1006,name:'Nichol'};
const choices=[{status:'AttackUp',side:'ally',name:'Bravery'},{status:'MindDown',side:'enemy',name:'Deshell'}];
const characters=new Map([sakura,nichol].map(member=>[member.id,member]));

test('the handoff shows its blocking reason and distinguishes an existing team fight from the character forecast',()=>{
  const solo={enemyId:4023},boss=id=>id===4023?'Omega':'Belmodar';
  assert.equal(scenarioDifference(solo,{enemyId:4023,difficulty:'Expert',mpPercent:100},boss,'Expert'),'');
  const note=scenarioDifference(solo,{enemyId:401,difficulty:'Easy',mpPercent:20,broken:true,critical:true,incomingMode:'fixed',incomingDamage:12345,incomingType:'Magic',debuffOutcome:'landed'},boss,'Expert');
  assert.match(note,/Omega · Expert · 100% MP/);
  assert.match(note,/Belmodar · Easy · 20% MP · starts staggered · forced critical hits · resistible debuffs land · fixed magic hit/);
  const view=characterBattleSetup({character:nichol,choices,opening:[],selected:[],heldLabel:'Held for this party',problem:'Not enough AP',scenarioNote:note});
  assert.match(view,/aria-describedby="handoff-problem" disabled/);
  assert.match(view,/id="handoff-problem"[^>]*>Not enough AP/);
  assert.match(view,/Held for this party/);assert.match(view,/Party forecast uses Belmodar/);
});

test('saved character goals keep valid unique status keys and support older workspaces',()=>{
  assert.deepEqual(core.normalizeGoal({assumedEffects:['AttackUp','AttackUp',null,'<bad>','MindDown']}).assumedEffects,['AttackUp','MindDown']);
  assert.deepEqual(core.normalizeGoal({}).assumedEffects,[]);
});

test('the active party’s requested effects exclude reserves and respect the selected order',()=>{
  const view=characterBattleSetup({character:sakura,choices,opening:[{name:'Concentrate',duration:3}],selected:['MindDown']});
  assert.match(view,/Active at the start.*Concentrate \(3 turns\)/);
  assert.match(view,/data-assume-effect="MindDown"[^>]*checked/);
  assert.match(view,/data-plan-effects="1005"/);
  const plans={1005:['MindDown'],1006:['AttackUp']};
  const party=partyBattleSetup({characters,plans,choices,activeIds:[sakura.id]});
  assert.match(party,/Requested buffs and debuffs/);
  assert.match(party,/Sakura/);
  assert.match(party,/Deshell/);
  assert.doesNotMatch(party,/Nichol|Bravery|data-optimizer-lock|<select/);
  const both=partyBattleSetup({characters,plans,choices,activeIds:[nichol.id,sakura.id]});
  assert.match(both,/Nichol[\s\S]*Bravery[\s\S]*Sakura[\s\S]*Deshell/);
  assert.equal(partyBattleSetup({characters,plans,choices,activeIds:[]}), '');
});

test('party result distinguishes first-turn and all-round timing, actual sources and grouped shortages for each recipient',()=>{
  const indexes={characters,skills:new Map([[230090,{name:'Deshell'}]]),passives:new Map()};
  const view=effectCoverageDetails([
    {characterId:1005,status:'MindDown',state:'partial',coveredActions:2,totalActions:3,roundCoverage:[0,1,1],providers:[{characterId:1006,skillId:230090,supplied:true},{characterId:1005,skillId:230090,supplied:false}]},
    {characterId:1005,status:'AttackUp',state:'unavailable',coveredActions:0,totalActions:3,providers:[],reason:'No equipped provider'},
    {characterId:1005,status:'SageEye',state:'unavailable',coveredActions:0,totalActions:3,providers:[],reason:'No equipped provider'},
    {characterId:1006,status:'MindDown',state:'late',providers:[{characterId:1005,skillId:230090,supplied:false}],reason:'Applied after the recipient took its normal action.'}
  ],indexes,choices,'landed',[{characterId:1006,skillId:230090,rounds:[2]}]);
  assert.match(view,/Before Sakura acts[\s\S]*1 of 3 supplied[\s\S]*First turn[\s\S]*All rounds/);
  assert.match(view,/Deshell<small>Nichol · Deshell<\/small><\/th><td[^>]*>0%<\/td><td[^>]*>66.7%<\/td>/);
  assert.match(view,/Support casts in one sample[\s\S]*Nichol · Deshell · Round 2/);
  assert.match(view,/Round 1 · 0% \/ Round 2 · 100%/);
  assert.doesNotMatch(view,/<small>Nichol · Deshell \/ Sakura/);
  assert.match(view,/Unavailable<\/span><div><strong>Bravery, SageEye<\/strong><p>No equipped provider/);
  assert.equal(view.match(/No equipped provider/g).length,1);
  assert.match(view,/Before Nichol acts[\s\S]*0 of 1 supplied[\s\S]*Applied too late[\s\S]*Equipped source · Sakura · Deshell/);
  assert.match(view,/Timing assumes resistible debuffs land/);
  assert.equal(effectCoverageDetails([],indexes,choices),'');
  assert.doesNotMatch(effectCoverageDetails([{characterId:1005,status:'AttackUp',state:'covered'}],indexes,choices,'landed'),/Timing assumes|>0%</);
});

test('character result reports effective assumptions, immunity and additive passive bonuses',()=>{
  const view=characterEffectResult(['AttackUp','MindDown'],['AttackUp'],choices,[
    {kind:'damagePerBuff',value:45,passiveName:'Tip-Top Shape'},
    {kind:'damagePercent',value:0.00001,badStatusInstances:0,passiveName:'Aggravation'}
  ]);
  assert.match(view,/Assumed active.*Bravery/);
  assert.match(view,/Blocked by immunity · Deshell/);
  assert.match(view,/Tip-Top Shape \+45 \/ Aggravation \+0</);
});

test('a character’s build can be kept for the party without requesting any effects',()=>{
  const view=characterBattleSetup({character:nichol,choices,opening:[],selected:[],busy:false,
    loadout:{vision:'A & B',weapon:'Rod',abilityCount:1,action:'Water'}});
  assert.match(view,/Nichol’s selected build/);
  assert.match(view,/A &#38; B · Rod · 1 equipped ability · Water/);
  assert.match(view,/data-plan-effects="1006"[^>]*>Keep build for party</);
  assert.ok(view.indexOf('data-plan-effects=')<view.indexOf('<details'));
  assert.match(view,/No assumed effects/);
  assert.match(characterBattleSetup({character:nichol,choices,opening:[],selected:['MindDown'],busy:true}),/data-plan-effects="1006"[^>]*disabled/);
});
