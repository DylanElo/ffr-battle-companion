const test=require('node:test'),assert=require('node:assert/strict');
const Search=require('../docs/search.js'),C=require('../docs/core.js');
function fixture(){
  const equipment=[{id:1,type:'Weapon',detailType:'Staff',stats:{MagicalAttack:10}},
    {id:2,type:'Armor',detailType:'Robe',stats:{MagicalDefense:20}},
    {id:3,type:'Accessory',stats:{HitPoint:100}},{id:4,type:'Accessory',stats:{HitPoint:50}}];
  const characters=[1,2].map(id=>({id,sex:'Female',weaponType:'Staff',armorTypes:['Robe'],stats:{Intelligence:30,Attack:5}}));
  const snapshot={characters:characters.map(({id})=>({id,joinStatus:'Join',usable:true,equipment:{weaponId:-1,armorId:-1,accessoryIds:[-1],visionId:100}})),inventory:equipment.map(({id})=>({id,quantity:1})),resonances:[{id:100}]};
  return {catalog:{characters,equipment,visions:[{id:100,attackType:'Magic'}]},snapshot};
}
const options={jointOptimization:true,visionIds:[100],goals:['damage'],maxEvaluations:1,timeMs:0,partySize:1};
test('one evaluation publishes a fully scored mage seed including damage-neutral armor and accessory',()=>{
  const {catalog,snapshot}=fixture(),checkpoints=[];
  const results=Search.buildCandidates(catalog,snapshot,1,{evaluate:({equipment})=>({valid:true,score:equipment.weaponId===1?10:0}),candidate:c=>checkpoints.push(c)},options);
  assert.equal(results.length,1);assert.equal(checkpoints.length,1);
  assert.deepEqual(results[0].equipment,{weaponId:1,armorId:2,accessoryIds:[3],visionId:100});
  assert.equal(results[0].score,10);
});
test('elapsed time does not stop finite gear work and every published build was fully scored',()=>{
  const {catalog,snapshot}=fixture(),original=Date.now;let now=0,calls=0;
  const scored=new Set(),key=equipment=>JSON.stringify([equipment.weaponId,equipment.armorId,...equipment.accessoryIds.slice().sort((a,b)=>a-b)]);
  try{Date.now=()=>now;
    const results=Search.buildCandidates(catalog,snapshot,1,{evaluate:({equipment})=>{calls++;now+=1000000;scored.add(key(equipment));return {valid:true,score:10};}}, {...options,maxEvaluations:10,deadline:5});
    assert.equal(calls,10);assert.equal(C.equipmentIds(results[0].equipment).length,3);
    for(const result of results){assert.ok(scored.has(key(result.equipment)));assert.equal(result.evaluation.valid,true);assert.equal(C.validPlan(catalog,snapshot,1,result.equipment,{},false),'');}
  }finally{Date.now=original;}
});
test('a one-evaluation mage seed prefers stronger neutral defense over a low item ID',()=>{
  const {catalog,snapshot}=fixture();
  catalog.equipment.push({id:9,type:'Armor',detailType:'Robe',stats:{MagicalDefense:100}});
  snapshot.inventory.push({id:9,quantity:1});
  const [result]=Search.buildCandidates(catalog,snapshot,1,{evaluate:()=>({valid:true,score:10})},options);
  assert.equal(result.equipment.armorId,9);
});
test('a long weapon list cannot crowd boss-survival armor out of the gear trials',()=>{
  const {catalog,snapshot}=fixture();
  const cloak={id:50,type:'Armor',detailType:'Robe',stats:{MagicalAttack:30}};
  const guard={id:51,type:'Armor',detailType:'Robe',stats:{Agility:20,MagicalDefense:50}};
  const weapons=Array.from({length:30},(_,i)=>({id:100+i,type:'Weapon',detailType:'Staff',stats:{MagicalAttack:20+i}}));
  catalog.equipment.push(cloak,guard,...weapons);
  snapshot.inventory.push(...[cloak,guard,...weapons].map(({id})=>({id,quantity:1})));
  const tried=[];
  function evaluate({equipment}){
    tried.push({...equipment});
    const damage=equipment.weaponId>0?100:0;
    return {valid:true,score:equipment.armorId===guard.id?damage*3:damage,equippedSkillIds:[]};
  }
  const candidates=Search.buildCandidates(catalog,snapshot,1,{evaluate,evaluateGear:evaluate},
    {...options,rounds:5,incomingMode:'boss',maxEvaluations:18,perLoadoutBudget:18});
  const [winner]=candidates.sort(Search.compareCandidates);
  assert.equal(tried[0].armorId,cloak.id);
  assert.equal(winner.equipment.armorId,guard.id);
  assert.ok(new Set(tried.filter(g=>g.weaponId>0).map(g=>g.weaponId)).size>1);
});
test('sequential builds use only stock remaining after the first kept plan',()=>{
  const {catalog,snapshot}=fixture(),evaluate=()=>({valid:true,score:10});
  const first=Search.buildCandidates(catalog,snapshot,1,{evaluate},options)[0];
  const stock=C.stock(snapshot,2,{1:first.equipment},false);
  const second=Search.buildCandidates(catalog,snapshot,2,{evaluate},{...options,visionIds:[-1]},stock)[0];
  assert.equal(second.equipment.weaponId,-1);assert.equal(second.equipment.armorId,-1);
  assert.deepEqual(second.equipment.accessoryIds,[4]);
  assert.equal(C.validPlan(catalog,snapshot,2,second.equipment,{1:first.equipment},false),'');
});
test('gear fill wins equal-score equal-AP ties, while lower AP remains the earlier preference',()=>{
  const bare={score:10,key:'-1',equipment:{weaponId:-1,armorId:-1,accessoryIds:[-1]},evaluation:{skillCost:5}};
  const filled={...bare,key:'1',equipment:{weaponId:1,armorId:2,accessoryIds:[3]}};
  assert.ok(Search.compareCandidates(filled,bare)<0);
  assert.ok(Search.compareCandidates({...filled,evaluation:{skillCost:6}},bare)>0);
  assert.ok(Search.compareCandidates({...filled,key:'9',evaluation:{skillCost:5,durability:100}},
    {...filled,key:'1',evaluation:{skillCost:5,durability:10}})<0);
});
