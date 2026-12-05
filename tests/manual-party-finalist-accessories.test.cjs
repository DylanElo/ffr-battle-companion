const assert=require('node:assert/strict');
const test=require('node:test');
const Search=require('../docs/search.js');
const Core=require('../docs/core.js');
const catalog=require('../docs/data/catalog.json');
const sakura=1008,ally=1001,earrings=12023,wristbands=12021,hairpin=12099,hairpinPlus=12097;

test('the winning support Vision outside the three solo leaders replaces an occupied off-stat accessory without using a held copy',()=>{
  const ids=[sakura,ally],visions=[13101,13102,13103,13105],supportVision=visions[3];
  const native=catalog.characters.find(m=>m.id===sakura);
  const [weapon,armor]=['weapon','armor'].map(slot=>catalog.equipment.find(item=>Core.eligible(item,native,slot) && item.stats.MagicalAttack>0));
  const items=[weapon,armor,...catalog.equipment.filter(item=>[earrings,wristbands,hairpin,hairpinPlus].includes(item.id))];
  const data={...catalog,equipment:items,visions:catalog.visions.filter(v=>visions.includes(v.id))};
  const gear=(visionId,accessoryIds)=>({visionId,weaponId:-1,armorId:-1,accessoryIds});
  const seed=gear(supportVision,[earrings,wristbands]),held=gear(-1,[hairpinPlus,-1]),stock=id=>items.find(i=>i.id===id);
  const snapshot={party:ids,characters:ids.map(id=>({id,usable:true,joinStatus:'Join',equipment:id===ally?held:seed})),
    resonances:visions.map(id=>({id})),inventory:[hairpin,weapon.id,armor.id].map(id=>({id,quantity:1}))};
  const skill=407010,paid=[230110],route={recipeLabel:'Sakura attack'};
  const visited=[],paidChecks=[];
  function evaluate({characterId,visionId,equipment}){
    const magic=Core.equipmentIds(equipment).reduce((n,id)=>n+Number(stock(id)?.stats?.MagicalAttack || 0),0);
    const score=characterId===ally?60:visionId===supportVision?magic:300+visions.indexOf(visionId);
    return {valid:true,score,damage:score,skillId:skill,equippedSkillIds:characterId===ally?[]:paid,turn:route,
      passiveAnalysis:{unsupported:[],deferred:[]},
      effectProviders:visionId===supportVision?[{status:'IntelligenceUp',skillId:230110,rootTarget:'Single'}]:[]};
  }
  const run=Search.rankParties(data,snapshot,{
    options:{partySize:2,manualPartyIds:ids,fixedCharacterIds:ids,effectRequests:{[ally]:['IntelligenceUp']},
      fixedBuilds:{[ally]:{...held,equippedSkillIds:[],actionId:skill}},locks:{accessorySlots:[earrings,null]},
      goals:['damage'],jointOptimization:true,maxEvaluations:500,perLoadoutBudget:6,maxResults:1,beamWidth:8},
    supportCandidates(id){return visions.map(visionId=>{
      const args={characterId:id,visionId,equipment:{...seed,visionId}};
      return {...args,evaluation:evaluate(args)};
    });},
    evaluate(args){if(args.characterId===sakura)visited.push(args.visionId);return evaluate(args);},
    evaluateGear(args,original){if(args.visionId===supportVision)paidChecks.push([original.skillId,...original.equippedSkillIds]);return evaluate(args);},
    evaluateParty(members){const covers=Number(members.some(m=>m.characterId===sakura && m.visionId===supportVision));
      return {score:members.reduce((s,m)=>s+m.score,0),effectCoverageFraction:covers};}
  });
  const result=run.results[0],mage=result.members.find(m=>m.characterId===sakura);
  assert.equal(visited.includes(supportVision),false,'this Vision did not receive the full three-Vision solo gear sweep');
  assert.equal(mage.visionId,supportVision);assert.equal(result.evaluation.effectCoverageFraction,1);
  assert.deepEqual(mage.equipment.accessoryIds,[earrings,hairpin]);
  assert.equal(mage.equipment.weaponId,weapon.id);assert.equal(mage.equipment.armorId,armor.id);
  assert.deepEqual(result.members.find(m=>m.characterId===ally).equipment,held);
  // A focused (Workbench) search still explains each fitted piece, re-scored on the member's own route.
  assert.deepEqual(mage.gearReasons.map(r=>[r.slot,r.index,r.reason]),[['weapon',0,'improves-model'],['armor',0,'improves-model'],
    ['accessory',0,'improves-model'],['accessory',1,'improves-model']]);
  assert.ok(mage.gearReasons.every(r=>r.evaluationMode==='same-abilities-without-item' && r.damageDelta>0));
  assert.ok(paidChecks.length && paidChecks.every(ids=>ids.join()===String([skill,...paid])));
  assert.ok(run.evaluations<=500);
});

test('neutral vacancies on support gear use shared stock, preserve a held ally and keep the full-party tie break',()=>{
  const ring=70,sword=71,body=72,spare=73,deferred=74,unknown=75,harmful=76,skill=81;
  const equipment=[
    {id:ring,type:'Accessory',stats:{Mind:1}},
    {id:sword,type:'Weapon',detailType:'Sword',stats:{PhysicalAttack:10}},
    {id:body,type:'Armor',detailType:'Cloth',stats:{PhysicalDefense:20}},
    {id:spare,type:'Accessory',stats:{MagicPoint:10}},
    {id:deferred,type:'Accessory',stats:{},passiveIds:[101]},
    {id:unknown,type:'Accessory',stats:{},passiveIds:[102]},
    {id:harmful,type:'Accessory',stats:{MagicPoint:90}},
  ].map(i=>({passiveIds:[],...i}));
  const ids=[1,2,3],gear=()=>({visionId:-1,weaponId:-1,armorId:-1,accessoryIds:[-1,-1]});
  const data={equipment,visions:[],characters:ids.map(id=>({id,weaponType:'Sword',armorTypes:['Cloth']}))};
  const held={...gear(),accessoryIds:[ring,-1],equippedSkillIds:[skill],actionId:skill};
  const snapshot={party:ids,characters:ids.map(id=>({id,joinStatus:'Join',usable:true,equipment:gear()})),
    resonances:[],inventory:equipment.map(i=>({id:i.id,quantity:i.id===ring?2:1}))};
  const replayed=[];
  const evaluate=({characterId,equipment:g})=>({
    valid:true,score:1,skillId:skill,equippedSkillIds:[skill],turn:{},roles:characterId===1?['healer']:[],
    passiveAnalysis:{deferred:g.accessoryIds.includes(deferred)?[{passiveId:101}]:[],unsupported:g.accessoryIds.includes(unknown)?[{passiveId:102}]:[]},
  });
  const result=Search.rankParties(data,snapshot,{
    options:{partySize:3,manualPartyIds:ids,fixedCharacterIds:ids,fixedBuilds:{3:held},goals:['damage'],
      minHealers:1,jointOptimization:true,maxEvaluations:600,perLoadoutBudget:0,maxResults:1,beamWidth:4},
    evaluate:args=>args.characterId===3?evaluate(args):{valid:false},
    supportCandidates(id){const equipment={...gear(),accessoryIds:id===1?[ring,-1]:[-1,-1]};
      return [{characterId:id,visionId:-1,equipment,evaluation:evaluate({characterId:id,equipment})}];},
    evaluateGear:(args,seed)=>{assert.deepEqual(seed.equippedSkillIds,[skill]);return evaluate(args);},
    evaluateParty(members,context){
      const worn=members.flatMap(m=>Core.equipmentIds(m.equipment));
      const tieBreakDamage=worn.includes(harmful)?20:30;
      if(context.finalist)replayed.push(worn);
      return {score:members.length,effectCoverageFraction:1,tieBreakDamage,
        effectCoverage:[{characterId:1,status:'Haste',coveredActions:2}]};
    },
  });
  const best=result.results[0],worn=best.members.flatMap(m=>Core.equipmentIds(m.equipment));
  assert.deepEqual(best.members.find(m=>m.characterId===3).equipment,{...gear(),accessoryIds:[ring,-1]});
  assert.equal(best.members.find(m=>m.characterId===1).equipment.accessoryIds[0],ring);
  for(const item of [sword,body,spare])assert.equal(worn.filter(id=>id===item).length,1);
  for(const item of [harmful,deferred,unknown])assert.ok(!worn.includes(item));
  assert.equal(best.evaluation.tieBreakDamage,30);
  assert.ok(replayed.some(ids=>ids.includes(harmful)),'reject the misleading higher-MP accessory in the full forecast');
  assert.ok(best.members.find(m=>m.characterId===1).roles.includes('healer'));
});
