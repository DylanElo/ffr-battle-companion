const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const stock=require('../docs/data/catalog.json');
const skillRules=require('../docs/skill-rules.json');
const Battle=require('../docs/battle.js');
const Search=require('../docs/search.js');
const Core=require('../docs/core.js');
const Passives=require('../docs/passives.js');
const Stats=require('../docs/stats.js');
const worker=fs.readFileSync(require.resolve('../docs/optimizer-worker.js'),'utf8');
const party=[1001,1002],attacks=[401010,402010],weapons=[10115,10296];
const thunderEarrings=12080,ultimaReactor=12095,genjiGloves=12096;

function fixture(passives=[]){
  const equipment=stock.equipment.filter(e=>weapons.includes(e.id) || e.type==='Accessory');
  const statGrowth={...stock.statGrowth};
  for(const native of stock.characters.filter(c=>party.includes(c.id))){
    const growth=statGrowth[native.levelParamId];
    statGrowth[native.levelParamId]={...growth,rows:growth.rows.map((row,i)=>i?row:{...row,skillIds:[...row.skillIds,...passives]})};
  }
  const catalog={...stock,skillRules,statGrowth,visions:[],masterSkills:[],equipment,skills:stock.skills.filter(s=>attacks.includes(s.id))};
  const snapshot={party,inventory:equipment.map(e=>({id:e.id,quantity:e.type==='Accessory'?2:1})),resonances:[],
    characters:party.map((id,i)=>({id,joinStatus:'Join',usable:true,experience:500000000,baseParameters:[],activeSkillIds:[attacks[i]],
      equippedSkillIds:Array(8).fill(-1),equipment:{weaponId:weapons[i],armorId:-1,accessoryIds:[-1,-1],visionId:-1}}))};
  return {catalog,snapshot};
}

async function search(f,fixedBuilds={},options={},battle=Battle){
  let response;
  const context={self:{postMessage(m){response=m;}},performance,importScripts(){},Companion:Core,CompanionPassives:Passives,
    CompanionStats:Stats,CompanionSearch:Search,CompanionBattle:battle};
  vm.runInNewContext(worker,context);
  await context.self.onmessage({data:{...f,id:1,enemyId:4023,options:{manualPartyIds:party,benchIds:[],fixedBuilds,
    difficulty:'Expert',rounds:3,goals:['damage'],incomingMode:'fixed',incomingDamage:0,maxEvaluations:12000,maxResults:1,beamWidth:40,perLoadoutBudget:120,...options}}});
  assert.equal(response.type,'result',response.message);
  return response.result.results[0];
}

function handBuilds(f,accessoryIds,equippedSkillIds=[]){
  return Object.fromEntries(f.snapshot.characters.map((c,i)=>[c.id,{...c.equipment,accessoryIds,equippedSkillIds,actionId:attacks[i]}]));
}

test('free Rain and Lasswell recover passive accessory pairs against Expert Omega and match the original normal search',async()=>{
  const f=fixture(),auto=await search(f),reference=await search(f,handBuilds(f,[thunderEarrings,ultimaReactor]));
  assert.ok(reference.evaluation.damage>1000);
  assert.ok(auto.evaluation.damage>=reference.evaluation.damage);
  for(const m of auto.members){
    assert.equal(m.evaluation.skillId,attacks[party.indexOf(m.characterId)]);
    assert.deepEqual([...m.equipment.accessoryIds].sort(),[thunderEarrings,ultimaReactor]);
  }
});

test('free members equip a learned physical damage package within 100 AP while optimizing their accessories',async()=>{
  const f=fixture([1273,1309,1308]),auto=await search(f),reference=await search(f,handBuilds(f,[thunderEarrings,genjiGloves],[1273,1309]));
  assert.ok(reference.evaluation.damage>1400);
  assert.ok(auto.evaluation.damage>=reference.evaluation.damage);
  for(const m of auto.members){
    assert.deepEqual([...m.evaluation.equippedSkillIds].sort(),[1273,1309]);
    assert.equal(m.evaluation.skillCost,100);assert.equal(m.evaluation.skillBudget,100);
    assert.equal(new Set(m.equipment.accessoryIds).size,2);
  }
});

test('the manual beam saves a contested accessory for the teammate who gains more from it',()=>{
  const ids=[1,2],ring=15,blank={visionId:-1,weaponId:-1,armorId:-1,accessoryIds:[-1]};
  const catalog={characters:ids.map(id=>({id})),visions:[],equipment:[{id:ring,type:'Accessory'}]};
  const snapshot={party:ids,characters:ids.map(id=>({id,usable:true,joinStatus:'Join',equipment:blank})),
    inventory:[{id:ring,quantity:1}],resonances:[]};
  const result=Search.rankParties(catalog,snapshot,{
    options:{partySize:2,manualPartyIds:ids,fixedCharacterIds:ids,beamWidth:5,jointOptimization:true,maxEvaluations:40,perLoadoutBudget:0},
    evaluate:()=>({valid:false}),
    supportCandidates(id,stock,held,allowEvaluation){
      // Six paid setups contend for the only ring. The first wearer gains 10; the second gains 990.
      return Array.from({length:id===1?7:8},(_,i)=>{
        assert.ok(allowEvaluation());
        const equipped=i<6,score=(id===1?(equipped?100-i:90):(equipped?1000-i:10));
        return {characterId:id,visionId:-1,equipment:{...blank,accessoryIds:[equipped?ring:-1]},
          evaluation:{valid:true,score,equippedSkillIds:[i+1],skillId:1}};
      });
    },
    evaluateParty(members){return {score:members.reduce((sum,m)=>sum+m.score,0)};}
  });
  assert.equal(result.results[0].score,1090);
  assert.deepEqual(result.results[0].members.find(m=>m.characterId===2).equipment.accessoryIds,[ring]);
});

test('a provider can spend permanent Sync AP from a Vision held outside the active roster',async()=>{
  const faith=230110,holder=1003,vision=stock.visions.find(v=>v.id===13017);
  const f=fixture([faith]),empty={weaponId:-1,armorId:-1,accessoryIds:[-1,-1],visionId:-1};
  f.catalog.skills.push(stock.skills.find(s=>s.id===faith));
  f.catalog.visions=[vision];
  f.catalog.characters=stock.characters.map(c=>c.id===1002?{...c,baseSkillEquipCost:5,stats:{...c.stats,Agility:250}}:c);
  f.snapshot.characters.forEach(c=>{c.experience=0;});
  f.snapshot.characters.push({...f.snapshot.characters[0],id:holder,equipment:empty});
  f.snapshot.resonances=[{id:vision.id,awakeningPoints:0,sync:[{characterId:1002,points:195}]}];
  const fixed={1001:{...f.snapshot.characters[0].equipment,equippedSkillIds:[],actionId:attacks[0]}};
  const paidTrials=[];
  const battle={...Battle,createModel(...args){
    const model=Battle.createModel(...args);
    return {...model,evaluate(trial){
      if(trial.characterId===1002 && trial.lockedSkillIds?.includes(faith))paidTrials.push(trial);
      return model.evaluate(trial);
    }};
  }};
  const result=await search(f,fixed,{maxEvaluations:5,effectRequests:{1001:['IntelligenceUp']},heldPlans:{[holder]:{...empty,visionId:vision.id}}},battle);
  assert.ok(paidTrials.length,'the provider shortlist must try the paid Faith assignment');
  const provider=result.members.find(m=>m.characterId===1002);
  assert.equal(provider.visionId,-1);
  assert.equal(provider.evaluation.skillBudget,13);
  assert.ok(provider.evaluation.equippedSkillIds.includes(faith));
  assert.ok(result.evaluation.effectCoverage[0].providers.some(p=>p.skillId===faith && p.characterId===1002 && p.supplied));
});

test('a complete attacker and support trial can reserve the only support accessory before another member takes it',()=>{
  const ids=[1,2,3],ring=17,blank={visionId:-1,weaponId:-1,armorId:-1,accessoryIds:[-1]};
  const catalog={characters:ids.map(id=>({id})),visions:[],equipment:[{id:ring,type:'Accessory'}]};
  const snapshot={party:ids,characters:ids.map(id=>({id,usable:true,joinStatus:'Join',equipment:blank})),
    inventory:[{id:ring,quantity:1}],resonances:[]};
  const result=Search.rankParties(catalog,snapshot,{
    options:{goals:['damage'],partySize:3,manualPartyIds:ids,fixedCharacterIds:ids,beamWidth:5,jointOptimization:true,maxEvaluations:80,perLoadoutBudget:0},
    evaluate:()=>({valid:false}),
    supportCandidates(id,stock,held,allowEvaluation){
      return Array.from({length:6+id},(_,i)=>{
        assert.ok(allowEvaluation());
        const wear=id===1?i<6:id===3 && i===8;
        const score=id===1?(wear?100-i:90):id===2?900-i:(wear?1:60-i);
        return {characterId:id,visionId:-1,equipment:{...blank,accessoryIds:[wear?ring:-1]},
          evaluation:{valid:true,score,equippedSkillIds:[i+1],skillId:1,canSetUp:id===3 && wear}};
      });
    },
    supportProfile:e=>({group:Number(e.canSetUp),immediate:0,single:0,enabler:0}),
    evaluateParty(members){
      const setup=members.some(m=>m.evaluation.canSetUp) && members.some(m=>m.characterId===2);
      return {score:members.reduce((sum,m)=>sum+m.score,0)+(setup?3000:0)};
    }
  });
  assert.equal(result.results[0].score,3991);
  assert.deepEqual(result.results[0].members.find(m=>m.characterId===3).equipment.accessoryIds,[ring]);
});
