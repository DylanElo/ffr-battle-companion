import test from 'node:test';
import assert from 'node:assert/strict';
import {renderOptimizer, partyStepText, partyStepPercent, partyTimeText} from '../docs/optimizer-ui.js';

const catalog={characters:[{id:1,name:'Nichol'},{id:2,name:'Fina'}],skills:[{id:230110,name:'Faith'},{id:500,name:'Blizzard'},{id:501,name:'Cure'}]};
const snapshot={characters:[],resonances:[],party:[],inventory:[]};
const party=(evaluation={})=>renderOptimizer({catalog,snapshot,canEquip:true,result:{results:[{members:[
  {characterId:1,equipment:{accessoryIds:[]},evaluation:{skillId:230110,recipeLabel:'Faith',damage:0,actionDescription:'Recasts a support action each round instead of attacking.'}},
  {characterId:2,equipment:{accessoryIds:[]},evaluation:{skillId:500,recipeLabel:'Blizzard',damage:1234,actionDescription:'Receives Faith only when its caster acts earlier.'}}],
  evaluation:{damage:1234,supportUsed:{characterId:1,skillId:230110,targetIds:[2]},warnings:['A model limit <test>'],...evaluation}}]}});
const card=(html,name)=>html.slice(html.indexOf(`<h4>${name}</h4>`),html.indexOf('</article>',html.indexOf(`<h4>${name}</h4>`)));

test('the composer shows the exact handed-off build and can release gear separately from membership',()=>{
  const build={visionId:8,weaponId:11,armorId:-1,accessoryIds:[12,-1],equippedSkillIds:[501,31],actionId:500};
  const html=renderOptimizer({catalog:{...catalog,visions:[{id:8,name:'Terra'}],equipment:[{id:11,name:'Staff'},{id:12,name:'Ring'}],masterSkills:[{id:31,name:'Spirit of Fina'}]},
    snapshot:{...snapshot,characters:catalog.characters.map(c=>({...c,joinStatus:'Join',usable:true}))},
    state:{manualPartyIds:[1,2],fixedBuilds:{2:build}}});
  assert.match(html,/Keeping Fina’s build · Terra/);
  assert.match(html,/Staff · Empty · Ring · Empty/);
  assert.match(html,/Cure · Spirit of Fina/);
  assert.match(html,/<dt>Selected action<\/dt><dd>Blizzard<\/dd>/);
  assert.match(html,/data-release-party-build="2"/);
  assert.doesNotMatch(html,/Keeping Nichol/);
  assert.doesNotMatch(renderOptimizer({catalog,snapshot,state:{manualPartyIds:[2],fixedBuilds:{2:build}}}),/data-release-party-build/);
});

test('four ordered active seats keep vacant positions, limit the bench, and fold fight settings',()=>{
  const roster=Array.from({length:9},(_,i)=>({id:i+1,name:'Member '+(i+1),joinStatus:'Join',usable:i!==8}));
  const render=(state)=>renderOptimizer({catalog:{...catalog,characters:roster},snapshot:{...snapshot,characters:roster},fixedAgainst:true,
    effectPlans:{2:['Faith'],3:['IgnoreBenchEffect']},state:{goals:['damage'],difficulty:'Expert',debuffOutcome:'landed',mpPercent:60,...state}});
  const html=render({manualPartyIds:[2,0,4,1],benchIds:[3,5,6,7]});
  const selections=(group,html)=>Array.from(html.matchAll(new RegExp('<select[^>]+data-'+group+'="(\\d+)"[^>]*>([\\s\\S]*?)</select>','g')),m=>[Number(m[1]),Number(m[2].match(/<option value="(\d+)" selected>/)[1])]);
  assert.deepEqual(selections('party-seat',html),[[0,2],[1,0],[2,4],[3,1]]);
  assert.deepEqual(selections('party-bench-seat',html),[[0,3],[1,5],[2,6],[3,7]]);
  assert.doesNotMatch(html,/Add reserve|Member 9|IgnoreBenchEffect|data-optimizer-lock/);
  assert.match(html,/Member 3 · Member 5 · Member 6 · Member 7/);
  assert.match(html,/data-party-seat="1"[^>]*aria-label="Active slot 2"/);
  assert.match(html,/Member 2 · Active 1/);
  assert.match(html,/data-edit-party-character="2"[^>]*aria-label="Edit Member 2’s build"[^>]*>Edit build/);
  assert.match(html,/1 requested effect/);
  assert.match(html,/<details class="setup-settings" data-keep="party-expert"><summary[^>]*>Fight &amp; build settings[\s\S]*Requested buffs and debuffs[\s\S]*Member 2<\/strong> · Faith/);
  assert.match(html,/id="optimizer-mp"[^>]*value="60"/);
  assert.match(html,/id="optimizer-debuff-landed" checked/);
  assert.equal(html.match(/data-solve-party/g).length,1);
  assert.match(html,/data-solve-party[^>]*>Build<\/button>/);
  const solo=render({manualPartyIds:[0,0,4,0],benchIds:[]});
  assert.deepEqual(selections('party-bench-seat',solo),[[0,0]]);
  assert.doesNotMatch(solo,/data-solve-party[^>]*disabled/);
  const noActive=render({manualPartyIds:[],benchIds:[2]});
  assert.match(noActive,/data-solve-party[^>]*disabled aria-describedby="party-roster-hint"/);
  assert.match(noActive,/Choose at least one active member/);
});

test('only the support caster is labelled Support',()=>{
  assert.match(card(party(),'Nichol'),/class="support">Support</);
});
test('the ally a support action boosts keeps its own damage',()=>{
  assert.doesNotMatch(card(party(),'Fina'),/class="support"/);
});
test('the boosted ally names the support it receives',()=>{
  assert.match(card(party(),'Fina'),/<span>Faith from Nichol<\/span>/);
});
test('a defensive caster shows the scheduled support move and the attack for its other turns',()=>{
  const html=party({supportUsed:{kind:'healer',characterId:2,skillId:501,targetIds:[1]}});
  assert.match(card(html,'Fina'),/<b>Cure<\/b>[\s\S]*Healing[\s\S]*On other turns[\s\S]*Blizzard/);
});
test('concurrent support casters show their own command costs and conditional attack fallback',()=>{
  const html=renderOptimizer({catalog,snapshot,result:{results:[{members:[
    {characterId:1,equipment:{accessoryIds:[]},evaluation:{skillId:500,rolePolicy:[{skillId:230110,mpCost:17}]}},
    {characterId:2,equipment:{accessoryIds:[]},evaluation:{skillId:500,resourceEvents:[{kind:'ally-heal',skillId:501,mpCost:7}]}}],
    evaluation:{damage:234,supportPolicies:[{kind:'buff',characterId:1,skillId:230110,targetIds:[2]},
      {kind:'combined',characterId:2,skillId:501,targetIds:[1]}]}}]}});
  assert.match(card(html,'Nichol'),/Faith.*17 MP per cast[\s\S]*On other turns/);
  assert.match(card(html,'Fina'),/Cure.*7 MP per cast[\s\S]*Healing[\s\S]*On other turns/);
});
test('Equip in my save comes before the member cards',()=>{
  const html=party();
  assert.ok(html.indexOf('data-equip-party-index')<html.indexOf('class="member"'));
});
test('the result carries no engine notes, sample counts or model warnings',()=>{
  const html=party({initiativeSamples:16});
  assert.doesNotMatch(html,/Model estimate|How this is estimated|native-priority samples|A model limit|Why this build/);
});
test('each card lists its abilities with their AP and what they do',()=>{
  const html=renderOptimizer({catalog:{...catalog,passives:[{id:900,name:'Mana Overload',desc:'Magic damage +35% while MP is high.',equipCost:20}]},snapshot,canEquip:true,result:{results:[{members:[
    {characterId:2,equipment:{accessoryIds:[]},abilityReasons:[{id:900,cost:20,damageDelta:918.2}],evaluation:{skillId:500,damage:1234,equippedSkillIds:[900],skillCost:20,skillBudget:100}}],
    evaluation:{damage:1234}}]}});
  assert.match(card(html,'Fina'),/Abilities <span class="dim">20 \/ 100 AP<\/span>[\s\S]*Mana Overload[\s\S]*\+918 damage per round[\s\S]*Magic damage \+35%/);
});
test('a card shows the round its member runs out of MP',()=>{
  const html=renderOptimizer({catalog,snapshot,result:{results:[{members:[
    {characterId:2,equipment:{accessoryIds:[]},evaluation:{skillId:500,damage:1234,mpExhaustedRounds:[4,5]}}],evaluation:{damage:1234}}]}});
  assert.match(card(html,'Fina'),/class="warn">Out of MP from round 4</);
});
test('the picture shape toggle sits next to Copy image and marks the chosen shape',()=>{
  const html=renderOptimizer({catalog,snapshot,picture:'square',result:{results:[{members:[
    {characterId:2,equipment:{accessoryIds:[]},evaluation:{skillId:500,damage:1234}}],evaluation:{damage:1234}}]}});
  assert.match(html,/Copy image<\/button><span class="shape" role="group" aria-label="Picture shape"><button[^>]*data-picture="wide"[^>]*aria-pressed="false">Wide<\/button><button[^>]*data-picture="square"[^>]*aria-pressed="true">Square<\/button>/);
});

test('the completed result offers alternative loadouts for the same lineup and exposes the selected member build',()=>{
  const members=[{characterId:2,visionId:8,equipment:{accessoryIds:[]},evaluation:{skillId:500,damage:10}}];
  const html=renderOptimizer({catalog:{...catalog,visions:[{id:8,name:'Terra'}]},snapshot,
    result:{results:[{members,evaluation:{damage:10}},{members,evaluation:{damage:8}}],scenario:{difficulty:'Expert',enemyName:'Omega',rounds:5}},
    state:{fixedBuilds:{2:{}}}});
  assert.match(html,/Party build[\s\S]*Expert · Omega · 5 rounds/);
  assert.match(html,/class="result-lineup"[^>]*><li class="lineup-kept">[\s\S]*?<strong>Fina<\/strong><span>Terra<\/span><small>Kept build/);
  assert.match(html,/Compare 2 loadouts[\s\S]*?aria-pressed="true" data-party-tab="0"[\s\S]*?aria-pressed="false" data-party-tab="1"/);
  assert.ok(html.indexOf('Edit party') < html.indexOf('Use loadouts'));
  assert.match(html,/data-party-loadout="2" aria-controls="party-build-2" aria-expanded="false"/);
  assert.match(html,/<article class="member" id="party-build-2"[^>]* hidden>/);
  assert.match(html,/<details class="result-disclosure party-edit" data-keep="party-edit-setup">/);
});

test('the bench shows the worker’s reserve loadouts in order without adding their damage or party roles to the forecast',()=>{
  const roster=[...catalog.characters,{id:3,name:'Rain'},{id:4,name:'Sakura'}];
  const member=(characterId,weaponId,damage)=>({characterId,equipment:{weaponId,accessoryIds:[]},evaluation:{skillId:500,damage,mpExhaustedRounds:[4]}});
  const html=renderOptimizer({catalog:{...catalog,characters:roster,equipment:[{id:22,name:'Healing Staff'}]},snapshot,
    expandedMemberId:2,result:{results:[{members:[member(4,-1,3),member(1,-1,7)],
      benchMembers:[member(3,-1,900000),member(2,22,600000)],evaluation:{damage:10}}]}});
  assert.match(html,/<strong>10<\/strong><span>active party damage per round/);
  assert.match(html,/<h3>Active party<\/h3>[\s\S]*?<ol[^>]*aria-label="Active party builds">[\s\S]*?data-party-loadout="4"[\s\S]*?data-party-loadout="1"/);
  assert.match(html,/<h3>Bench<\/h3>[\s\S]*?Only the active party fights in the forecast[\s\S]*?<ol[^>]*aria-label="Bench builds">[\s\S]*?data-party-loadout="3"[\s\S]*?data-party-loadout="2"/);
  assert.match(html,/data-party-loadout="2" aria-controls="party-build-2" aria-expanded="true"/);
  assert.match(html,/<article class="member" id="party-build-2"[^>]*aria-labelledby="party-member-2">/);
  assert.match(card(html,'Fina'),/Healing Staff/);
  assert.doesNotMatch(card(html,'Fina'),/damage per use|Out of MP from round/);
  assert.doesNotMatch(html,/600,000|900,000/);
});

test('a checkpoint keeps Stop accessible beside the build and reports progress',()=>{
  const html=renderOptimizer({catalog,snapshot,busy:true,state:{progress:'Comparing selected loadouts'},result:{results:[{members:[],evaluation:{damage:10}}]}});
  assert.match(html,/Build in progress[\s\S]*data-cancel-party[^>]*>Stop and keep best[\s\S]*id="party-step" role="status">Preparing the search[\s\S]*id="party-progress">Comparing selected loadouts/);
  assert.equal(html.match(/data-cancel-party/g)?.length,1);
  assert.doesNotMatch(html,/data-apply-party-index|data-share-party-index/);
});

test('party member passive coverage stays in a compact disclosure and distinguishes partial search',()=>{
  const html=renderOptimizer({catalog,snapshot,result:{results:[{members:[{characterId:2,equipment:{accessoryIds:[]},evaluation:{skillId:500,damage:1234,
    jointPassiveCoverage:{eligibleIds:[1,2],triedIds:[1],complete:false}}}],evaluation:{damage:1234}}]}});
  assert.match(card(html,'Fina'),/<summary>Passive search: 1 \/ 2 sources<\/summary>/);
  assert.match(html,/Search budget limited coverage/);assert.match(html,/does not guarantee optimal combinations/);
});

test('an incomplete build explicitly identifies the stopped search',()=>{
  const stopped=renderOptimizer({catalog,snapshot,result:{stopMessage:'Search stopped early.',approximate:true,results:[{members:[],evaluation:{damage:10}},{members:[],evaluation:{damage:9}}]}});
  assert.match(stopped,/Build stopped/);
  assert.doesNotMatch(stopped,/Compare 2 parties|characters the search had not reached/);
  assert.match(stopped,/Showing the best completed loadouts/);
  const finished=renderOptimizer({catalog,snapshot,result:{results:[{members:[],evaluation:{damage:10}}]}});
  assert.match(finished,/Party build/);
});

test('a running party search shows its step, how far through it is, and the time',()=>{
  const stage={key:'options',step:1,steps:3,done:2,total:8,startedAt:1000,doneAt:1000+240000};
  assert.equal(partyStepText(stage),'Step 1 of 3 · Building each character’s options · 2 of 8 done');
  assert.equal(partyStepText({key:'finish',step:3,steps:3}),'Step 3 of 3 · Refining active builds');
  assert.equal(partyStepText({key:'bench',step:4,steps:4,done:1,total:2}),'Step 4 of 4 · Equipping the bench · 1 of 2 done');
  assert.equal(partyStepText(null),'Preparing the search');
  assert.equal(partyStepPercent(stage),25); assert.equal(partyStepPercent({key:'finish'}),null);
  // 2 of 8 characters took 4 minutes, so the other 6 need about 12; time spent on the 3rd counts down from that.
  assert.equal(partyTimeText({startedAt:0,stage},1000+240000),'4:01 elapsed · about 12 min left in this step');
  assert.equal(partyTimeText({startedAt:0,stage},1000+240000+60000),'5:01 elapsed · about 11 min left in this step');
  // A slow 3rd character never pushes the estimate below what the other 5 need.
  assert.equal(partyTimeText({startedAt:0,stage},1000+240000+600000),'14:01 elapsed · about 10 min left in this step');
  assert.equal(partyTimeText({startedAt:0,stage:{...stage,done:0}},61000),'1:01 elapsed');
  assert.equal(partyTimeText({startedAt:0,stage:{...stage,done:7,doneAt:1000+70000}},1000+70000),'1:11 elapsed · under a minute left in this step');
  const html=renderOptimizer({catalog,snapshot,busy:true,state:{progress:'Building Fina’s options',stage,startedAt:Date.now()}});
  assert.match(html,/<progress id="party-bar" max="100" value="25" aria-labelledby="party-step">25%<\/progress>/);
  assert.doesNotMatch(html,/style=/,'the page policy blocks inline styles');
});
test('a timed party search fills its bar by elapsed time and counts down to its budget',()=>{
  const state={startedAt:0,budgetMs:5000,stage:{key:'options',step:1,steps:3,done:0,total:4}};
  assert.equal(partyStepPercent(state.stage,state,2500),50);
  assert.equal(partyStepPercent(state.stage,state,9000),99);
  assert.equal(partyTimeText(state,2100),'0:02 elapsed · about 3 s left');
  assert.equal(partyTimeText(state,6000),'0:06 elapsed · finishing the best party found');
  assert.equal(partyStepPercent(state.stage,{startedAt:0},2500),0);
});
