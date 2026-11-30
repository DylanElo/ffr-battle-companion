const test = require('node:test');
const assert = require('node:assert/strict');
const Search = require('../docs/search.js');

const gear = (visionId = -1, weaponId = -1, accessoryIds = [-1, -1]) =>
  ({visionId, weaponId, armorId: -1, accessoryIds});
function fixture() {
  const characters = [1, 2, 3, 4].map(id => ({id, name: 'Host ' + id, weaponType: 'Sword', armorTypes: []}));
  const equipment = [
    {id:11, type:'Weapon', detailType:'Sword', name:'Chosen sword', stats:{}, passiveIds:[]},
    {id:12, type:'Weapon', detailType:'Sword', name:'Other sword', stats:{}, passiveIds:[]},
    {id:15, type:'Accessory', name:'Ring', stats:{}, passiveIds:[]},
  ];
  const catalog = {characters, visions: [{id:21},{id:22}], equipment};
  const snapshot = {characters:characters.map(c => ({id:c.id, usable:true, joinStatus:'Join', equipment:gear(), equippedSkillIds:Array(8).fill(-1)})),
    party:[1,2,3], resonances:catalog.visions, inventory:equipment.map(e=>({id:e.id,quantity:1}))};
  const fixedBuilds = {4:{...gear(21,11,[-1,15]),equippedSkillIds:[92,-1,91],actionId:76,
    actionRoute:{skillId:76,turn:{recipeLabel:'Chosen route'}}},2:{...gear(),equippedSkillIds:[]}};
  return {catalog,snapshot,options:{fixedBuilds,fixedCharacterIds:[2],partySize:3,jointOptimization:true,
    beamWidth:2,candidatesPerVision:2,maxResults:3,maxEvaluations:80,perLoadoutBudget:4}};
}
function evaluate(args) {
  return {valid:true,score:args.characterId,skillId:args.fixedActionId || 77,turn:args.fixedRoute?.turn || {},
    equippedSkillIds:args.equippedSkillIds || [99]};
}
test('every checkpoint and finalist preserves selected builds, including intentional empty slots, independent of the saved party',()=>{
  const {catalog,snapshot,options} = fixture(), checkpoints=[], calls=[];
  const result=Search.rankParties(catalog,snapshot,{options,
    evaluate(args){calls.push(args);return evaluate(args);},
    savedMember:(saved,role,score)=>score([],77),checkpoint:r=>checkpoints.push(r.results[0]),
    refine(args){assert.ok(!options.fixedBuilds[args.characterId],'fixed builds cannot be refined');return evaluate(args);}});
  assert.ok(result.results.length && checkpoints.length);
  assert.equal(result.totalTeams,2);
  for(const party of [...checkpoints,...result.results]){
    for(const [id,build] of Object.entries(options.fixedBuilds)){
      const m=party.members.find(row=>row.characterId===+id);
      assert.ok(m);assert.deepEqual(m.equipment,gear(build.visionId,build.weaponId,build.accessoryIds));
      assert.deepEqual(m.evaluation.equippedSkillIds,build.equippedSkillIds.filter(id=>id>0));
      assert.deepEqual(m.selectedSkillSlots,build.equippedSkillIds);
      if(build.actionRoute)assert.deepEqual(m.evaluation.turn,build.actionRoute.turn);
    }
    assert.equal(Search.validateParty(catalog,snapshot,party.members,options),'');
  }
  const selectedCalls=calls.filter(x=>x.characterId===4);
  assert.equal(selectedCalls.length,1,'score the fixed build once, against the actual encounter');
  assert.deepEqual(selectedCalls[0].fixedRoute,options.fixedBuilds[4].actionRoute);
});
test('a handoff fails explicitly for conflicting copies and rejected paid skills',()=>{
  const f=fixture();
  const run=(options,evaluator)=>Search.rankParties(f.catalog,f.snapshot,{options,evaluate:evaluator});
  const fixedBuilds=structuredClone(f.options.fixedBuilds);
  fixedBuilds[2].weaponId=11;
  assert.throws(()=>run({...f.options,fixedBuilds},evaluate),/copy|stock/i);
  fixedBuilds[2].weaponId=-1;fixedBuilds[2].visionId=21;
  assert.throws(()=>run({...f.options,fixedBuilds},evaluate),/resonance/i);
  assert.throws(()=>run(f.options,args=>args.characterId===4?{valid:false,reason:'AP budget exceeded'}:evaluate(args)),/AP budget exceeded/);
});
test('support teammates receive remaining copies and Resonances and can displace the saved teammates',()=>{
  const {catalog,snapshot,options}=fixture(), checked=[];
  options.effectRequests={4:['Faith']};
  const result=Search.rankParties(catalog,snapshot,{options,evaluate,
    supportCandidates(id,stock,held){
      checked.push(id);assert.ok(!stock.get(11));assert.ok(!stock.get(15));assert.ok(held.has(21));
      const e={...evaluate({characterId:id,equippedSkillIds:[99]}),effectProviders:id===3?[{status:'Faith',rootTarget:'All'}]:[]};
      return [{characterId:id,visionId:22,equipment:gear(22,12),evaluation:e}];
    },
    evaluateParty(members){return {score:1,effectCoverageFraction:Number(members.some(m=>m.evaluation.effectProviders?.length))};}});
  assert.deepEqual(checked.sort(),[1,3]);
  assert.equal(result.results[0].evaluation.effectCoverageFraction,1);
  assert.deepEqual(result.results[0].members.map(m=>m.characterId).sort(),[2,3,4]);
});
test('the starting checkpoint gives a picked build priority over an ally who wore the same gear in the save',()=>{
  const {catalog,snapshot,options}=fixture();
  snapshot.characters[0].equipment=gear(21,11,[15,-1]);
  options.effectRequests={4:['Faith']};
  let startingParty;
  Search.rankParties(catalog,snapshot,{options,evaluate,savedMember:(saved,role,score)=>score([],77),
    checkpoint:result=>{startingParty ||= result.results[0];},
    supportCandidates(){
      assert.ok(startingParty,'A legal starting party must precede the provider search');
      return [];
    }});
  assert.deepEqual(startingParty.members.find(m=>m.characterId===1).equipment,gear());
  assert.deepEqual(startingParty.members.find(m=>m.characterId===4).equipment,gear(21,11,[-1,15]));
  assert.deepEqual(snapshot.characters[0].equipment,gear(21,11,[15,-1]));
});
test('focused candidate counts include rejected loadouts and let every teammate use a share of the search budget',()=>{
  const {catalog,snapshot,options}=fixture(), attempts=[];
  options.maxEvaluations=8;
  options.effectRequests={4:['Faith']};
  const result=Search.rankParties(catalog,snapshot,{options,evaluate,
    supportCandidates(id,stock,held,allowEvaluation){
      const kept=[];
      for(let i=0;i<10 && allowEvaluation();i++){
        attempts.push(id);
        if(i===0)kept.push({characterId:id,visionId:-1,equipment:gear(),evaluation:evaluate({characterId:id})});
      }
      return kept;
    }});
  assert.equal(result.evaluations,8);
  assert.deepEqual(attempts,[1,1,1,3,3,3]);
  assert.ok(result.results.length);
});
