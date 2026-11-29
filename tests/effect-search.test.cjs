const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const Search=require('../docs/search.js');

const effect='ChargeFormation';
const recipient=1;
function fixture(){
  const characters=[{id:1,name:'Sakura'},{id:2,name:'Nichol'},{id:3,name:'Attacker'}];
  const gear={visionId:-1,weaponId:-1,armorId:-1,accessoryIds:[]};
  return {catalog:{characters,equipment:[],visions:[],enemies:[{id:4023}],skillRules:{}},
    snapshot:{inventory:[],resonances:[],party:[1,3],characters:characters.map(c=>({...c,joinStatus:'Join',usable:true,equipment:{...gear}}))}};
}
const providers=[{status:effect,side:'ally',skillId:11,rootTarget:'Group'}];
const evaluate=({characterId})=>{
  const member={valid:true,score:10,skillId:3,equippedSkillIds:[]};
  if(characterId===3)return {...member,score:5000};
  if(characterId===2)member.roleAlternatives=[{...member,score:1,equippedSkillIds:[11],effectProviders:providers}];
  return member;
};
function scoreTeam(members){
  const hasRecipient=members.some(m=>m.characterId===recipient);
  const supported=hasRecipient && members.some(m=>m.evaluation.effectProviders?.length);
  const empowered=supported && members.some(m=>m.characterId===recipient && m.evaluation.equippedSkillIds.includes(12));
  return {score:members.reduce((sum,m)=>sum+m.score,0)+(empowered?30:0),effectCoverageFraction:supported?1:0};
}
test('requested effects preserve the paid provider and the conditional recipient through a one-slot beam',()=>{
  const {catalog,snapshot}=fixture();
  const checkpoints=[];
  const options={jointOptimization:true,partySize:2,beamWidth:1,maxResults:1,candidatesPerVision:1,maxEvaluations:70,perLoadoutBudget:10,
    effectRequests:{[recipient]:[effect]}};
  const result=Search.rankParties(catalog,snapshot,{options,evaluate,evaluateParty:scoreTeam,
    requestedLoadout:()=>({evaluation:{valid:true,score:2,equippedSkillIds:[12],skillId:3},preparedScore:500000}),
    checkpoint:packet=>checkpoints.push(packet.results[0])});
  const first=result.results[0];
  assert.deepEqual(first.members.map(m=>m.characterId).sort(),[1,2]);
  assert.equal(first.evaluation.effectCoverageFraction,1);
  assert.equal(first.score,33,'only real team damage reaches the returned result');
  assert.deepEqual(first.members.find(m=>m.characterId===recipient).evaluation.equippedSkillIds,[12]);
  assert.ok(checkpoints.some(r=>r.evaluation.effectCoverageFraction===0));
  assert.ok(checkpoints.every((r,i)=>!i || r.evaluation.effectCoverageFraction>=checkpoints[i-1].evaluation.effectCoverageFraction));
  assert.equal(checkpoints.at(-1).score,first.score);
  const noProvider=Search.rankParties(catalog,snapshot,{options:{...options,fixedCharacterIds:[1,3]},evaluate,evaluateParty:scoreTeam});
  assert.equal(noProvider.results[0].evaluation.effectCoverageFraction,0);
  assert.equal(noProvider.results[0].score,5010);
});

test('a paid provider trial can replace a personal damage passive that fills the final ability slot',()=>{
  const {catalog,snapshot}=fixture(),locked=[];
  const options={effectRequests:{1:[effect]},partySize:2,jointOptimization:true,maxEvaluations:60,perLoadoutBudget:8,beamWidth:2};
  const result=Search.rankParties(catalog,snapshot,{options,providerAssignments:m=>m.characterId===2?[[99]]:[],
    evaluate:args=>{
      if(args.lockedSkillIds?.includes(99)){
        locked.push(args.characterId);
        return {valid:true,score:1,skillId:3,equippedSkillIds:[99],effectProviders:providers};
      }
      return {valid:true,score:10,skillId:3,equippedSkillIds:[10]};
    },evaluateParty:scoreTeam});
  assert.ok(locked.length);
  assert.equal(result.results[0].evaluation.effectCoverageFraction,1);
  assert.deepEqual(result.results[0].members.find(m=>m.characterId===2).evaluation.equippedSkillIds,[99]);
});

test('party worker isolates assumed effects in a proposal model and rebuilds the actual recipient loadout',async()=>{
  const {catalog,snapshot}=fixture();
  snapshot.party=[];
  catalog.skills=[{id:11,equipCost:6}];
  catalog.masterSkills=[{id:99,equipCost:12,grants:{activeIds:[11,13]}}];
  const options={effectRequests:{[recipient]:[effect]},assumedEffects:['unearned']};
  const messages=[],models=[],calls=[];
  const context={importScripts(){},performance,self:{postMessage:message=>messages.push(message)},
    CompanionBattle:{createModel:(_catalog,_snapshot,_enemy,settings)=>{
      models.push(settings);
      return {prep:()=>({learn:{learnedActiveIds:[11],masterSkillIds:[99]},requestedProviders:[
        {status:effect,skillId:11},{status:'MindDown',skillId:13}]}),evaluate:args=>{
        calls.push({args,settings});
        return settings.assumedEffects?.length?{valid:true,score:500000,skillId:3,equippedSkillIds:[12],turn:{external:'cannot be replayed'}}:
          {valid:true,score:2,skillId:3,equippedSkillIds:args.equippedSkillIds};
      }};
    }},
    CompanionSearch:{rankParties:(_catalog,_snapshot,cb)=>{
      assert.equal(JSON.stringify(cb.providerAssignments({characterId:2,visionId:-1,evaluation:{}})),JSON.stringify([[99],[11]]));
      assert.equal(JSON.stringify(cb.providerAssignments({characterId:2,visionId:-1,evaluation:{effectProviders:[...providers,{status:'MindDown'}]}})),'[]');
      const result=cb.requestedLoadout({characterId:recipient,visionId:-1,equipment:snapshot.characters[0].equipment});
      assert.equal(result.preparedScore,500000);assert.equal(result.evaluation.score,2);
      return {results:[]};
    }}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../docs/optimizer-worker.js'),'utf8'),context);
  await context.self.onmessage({data:{id:1,catalog,snapshot,enemyId:4023,options}});
  assert.equal(messages.at(-1).type,'result',messages.at(-1).message);
  assert.equal(models.length,2);assert.equal(models[0].assumedEffects,undefined);
  assert.deepEqual([...models[1].assumedEffects],[effect]);
  assert.equal(models[1].effectRequests,undefined);
  assert.equal(calls[1].settings,models[0]);assert.deepEqual([...calls[1].args.equippedSkillIds],[12]);
  assert.equal(calls[1].args.fixedRoute,undefined);
  let unlockOptions;
  context.Companion={};context.CompanionStats={};
  context.CompanionUnlocks={recommend:(_c,_s,_id,_build,_enemy,opts)=>{unlockOptions=opts;return {};}};
  await context.self.onmessage({data:{mode:'unlocks',id:2,catalog,snapshot,characterId:recipient,enemyId:4023,options:{assumedEffects:[effect]}}});
  assert.deepEqual([...unlockOptions.assumedEffects],[effect]);
});

test('end-to-end party search equips Nichol’s learned Formation: Charge before Sakura acts against Expert Omega',async()=>{
  const stock=require('../docs/data/catalog.json'),skillRules=require('../docs/skill-rules.json');
  const sakura=1008,nichol=1005,charge=405070,meteor=220350;
  const roster=[[sakura,407010],[1001,401010],[1002,402010],[nichol,405010]];
  // Restrict the search space to each character's native attack, the formation and Meteor.
  // Damage, AP, speed, status application and the enemy come from the stock game catalog.
  const skills=new Set([charge,meteor,...roster.map(([,attack])=>attack)]);
  const catalog={...stock,skills:stock.skills.filter(s=>skills.has(s.id)),visions:[],equipment:[],masterSkills:[],artifacts:[],skillRules};
  const characters=roster.map(([id,attack])=>{
    const native=stock.characters.find(c=>c.id===id),growth=stock.statGrowth[native.levelParamId].rows;
    const experience=growth.filter(row=>row.level<=99).reduce((n,row)=>n+row.requiredExperience,0);
    const paid=id===sakura?[meteor]:[];
    return {id,experience,joinStatus:'Join',usable:true,baseParameters:[],activeSkillIds:[attack],
      equippedSkillIds:[...paid,...Array(8-paid.length).fill(-1)],equipment:{visionId:-1,weaponId:-1,armorId:-1,accessoryIds:[]}};
  });
  const snapshot={characters,party:characters.map(c=>c.id),inventory:[],resonances:[],player:{difficulty:'Expert'}};
  const options={effectRequests:{[sakura]:[effect]},goals:['damage'],difficulty:'Expert',incomingMode:'fixed',incomingDamage:0,
    rounds:1,partySize:4,maxResults:1,maxEvaluations:40,perLoadoutBudget:5,beamWidth:2};
  const messages=[],context={performance,importScripts(){},self:{postMessage:m=>messages.push(m)},
    CompanionBattle:require('../docs/battle.js'),CompanionSearch:Search};
  vm.runInNewContext(fs.readFileSync(require.resolve('../docs/optimizer-worker.js'),'utf8'),context);
  await context.self.onmessage({data:{id:1,catalog,snapshot,enemyId:4023,options}});
  const last=messages.at(-1);
  assert.equal(last.type,'result',last.message);
  const party=last.result.results[0],coverage=party.evaluation.effectCoverage[0];
  assert.equal(coverage.characterId,sakura);assert.equal(coverage.state,'covered');
  assert.ok(coverage.providers.some(source=>source.characterId===nichol && source.skillId===charge));
  assert.ok(party.members.find(m=>m.characterId===nichol).evaluation.equippedSkillIds.includes(charge));
  assert.ok(!snapshot.characters.find(c=>c.id===nichol).equippedSkillIds.includes(charge));
});
