const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const Core=require('../docs/core.js');
const Passives=require('../docs/passives.js');
const Stats=require('../docs/stats.js');
const Damage=require('../docs/damage.js');
const Battle=require('../docs/battle.js');
const Search=require('../docs/search.js');
const Exhaustive=require('../docs/exhaustive-search.js');
const native=require('../docs/data/catalog.json');
const rules=require('../docs/skill-rules.json');
const workerSrc=fs.readFileSync(path.join(__dirname,'../docs/optimizer-worker.js'),'utf8');

function workerContext(messages){
  const ctx={
    performance,
    importScripts(){},
    fetch:async()=>({ok:true,json:async()=>rules}),
    self:{postMessage:m=>messages.push(m)},
    Companion:Core,
    CompanionPassives:Passives,
    CompanionStats:Stats,
    CompanionDamage:Damage,
    CompanionBattle:Battle,
    CompanionSearch:Search,
    CompanionExhaustive:Exhaustive,
  };
  vm.runInNewContext(workerSrc,ctx);
  return ctx;
}

test('C1.1: checkpointed baseline retains stock and completes finalizeBuilds without TypeError',()=>{
  const sword={id:10,name:'Contested Sword',type:'Weapon',detailType:'Sword',sexLimit:'None',stats:{PhysicalAttack:50},passiveIds:[]};
  const helmet={id:11,name:'Bronze Cap',type:'Armor',detailType:'Light',sexLimit:'None',stats:{HitPoint:10},passiveIds:[]};
  const catalog={
    characters:[
      {id:1,name:'A',sex:'Male',weaponType:'Sword',armorTypes:['Light']},
      {id:2,name:'B',sex:'Male',weaponType:'Sword',armorTypes:['Light']},
    ],
    visions:[],
    equipment:[sword,helmet],
  };
  const empty={weaponId:-1,armorId:-1,accessoryIds:[],visionId:-1};
  const snapshot={
    party:[1,2],
    // Only 1 sword (so fallback[0] for A and B both claim sword=10 and L993 rejects L989!),
    // plus 1 helmet so finalizeBuilds tries to allocate helmet via result.stock!
    inventory:[{id:10,quantity:1},{id:11,quantity:1}],
    resonances:[],
    characters:[
      {id:1,joinStatus:'Join',usable:true,equipment:empty},
      {id:2,joinStatus:'Join',usable:true,equipment:empty},
    ],
  };
  const result=Search.rankParties(catalog,snapshot,{
    options:{partySize:2,maxResults:1,maxEvaluations:40,perLoadoutBudget:0,jointOptimization:true,beamWidth:2},
    evaluate:({equipment})=>({
      valid:true,
      score:equipment.weaponId===10?50:20,
      equippedSkillIds:[],
      skillId:1,
      skillCost:0,
    }),
    evaluateParty:members=>({
      score:members.some(m=>m.equipment.weaponId===10)?5:100,
    }),
  });
  assert.equal(result.results.length,1);
  assert.equal(result.results[0].score,100);
  assert.ok(result.baseline.stock instanceof Map);
  assert.ok(result.results[0].members.some(m=>m.equipment.armorId===11));
});

test('C1.2: supportLoadouts prioritizes offensive break buffs when goal is stagger',()=>{
  const messages=[];
  const ctx=workerContext(messages);
  const breakBoost=native.skills.find(s=>{
    const bundles=(s.effectBundles || []).filter(b=>Number(b.effectId)>0);
    return s.relation==='Friendlies' && bundles.some(b=>{
      const eff=native.effects.find(e=>e.id===Number(b.effectId));
      const term=eff && Passives.decode(eff);
      return term && !term.unsupported && ['breakPercent','damagePercent','statPercent'].includes(term.kind) && term.kind==='breakPercent';
    });
  }) || {
    id:88001,name:'Single Break Boost',relation:'Friendlies',target:'Single',cost:10,equipCost:10,
    attr:'Ability',calcType:'Fixed',parameterType:'None',parameterVariationType:'None',
    effectBundles:[{effectId:88002,TargetType:'Target',targetRelation:'Friendlies',activeSkillAddTiming:'UseSkill',conditionData:{Condition:'None'}}],
  };
  const breakEffect=native.effects.find(e=>e.id===Number(breakBoost.effectBundles[0].effectId)) || {
    id:88002,type:'BreakDamageVariation',params:[50,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1],
    duration:2,status:'BreakUp',prob:100,activationProbability:100,condition:{Condition:'None'},
  };
  const miniCatalog={
    ...native,
    skills:[...native.skills.slice(0,5),breakBoost],
    effects:[...native.effects,breakEffect],
  };
  const model={
    prep:()=>({
      requestedProviders:[],
      offensiveSupport:[{skillId:breakBoost.id}],
      supportProviders:[{skillId:breakBoost.id,effectId:breakEffect.id,side:'ally',rootTarget:'Single',status:'BreakUp'}],
      free:new Set(),
      learn:{learnedActiveIds:[breakBoost.id],masterSkillIds:[]},
      legal:new Set([breakBoost.id]),
      active:[],
    }),
    supportSelectorAllows:()=>false,
  };
  const plansFn=ctx.supportLoadouts(miniCatalog,model,['stagger']);
  const plans=plansFn(1001,-1);
  assert.ok(plans.some(p=>p.skills.includes(breakBoost.id) && p.value>0),'stagger goal must score break/offense support plans > 0');
});

test('C1.3: providerCandidates magicFirst heuristic picks MagicalAttack gear over equal-range PhysicalAttack gear',()=>{
  const messages=[];
  const ctx=workerContext(messages);
  const spear={id:101,name:'Iron Spear',type:'Weapon',detailType:'Spear',sexLimit:'None',stats:{PhysicalAttack:100,MagicalAttack:0},passiveIds:[]};
  const rod={id:102,name:'Arcane Rod',type:'Weapon',detailType:'Rod',sexLimit:'None',stats:{PhysicalAttack:0,MagicalAttack:100},passiveIds:[]};
  const catalog={
    characters:[{id:1,name:'Mage',sex:'Female',weaponType:'Rod',armorTypes:[],roles:['Attacker'],stats:{Attack:10,Intelligence:100},passiveIds:[]}],
    skills:[],passives:[],masterSkills:[],effects:[],
    equipment:[spear,rod],
    visions:[],
  };
  // Even if hero can equip Both (use 'Any' or give rod & spear equal eligibility by setting spear detailType:'Rod' so item ID 101 Spear comes before 102 Rod)
  spear.detailType='Rod';
  const blank={weaponId:-1,armorId:-1,accessoryIds:[],visionId:-1};
  const snapshot={
    characters:[{id:1,joinStatus:'Join',usable:true,equipment:blank,equippedSkillIds:[]}],
    inventory:[{id:101,quantity:1},{id:102,quantity:1}],
    resonances:[],
    party:[1],
  };
  const model={
    prep:()=>({requestedProviders:[],supportProviders:[],borrowed:[],free:new Set(),learn:{learnedPassiveIds:[],learnedActiveIds:[],masterSkillIds:[]},active:[],legal:new Set(),healSkills:[],protectSkills:[]}),
    requestedPassives:()=>[],
    openingInitiative:()=>1,
  };
  const triedGear=[];
  const provider=ctx.providerCandidates(
    catalog,snapshot,model,{manualPartyIds:[1],fixedBuilds:{},goals:['damage']},
    args=>{triedGear.push(args.equipment);return {valid:true,score:10,equippedSkillIds:[],skillId:1};},
    ()=>[[]],()=>[],()=>new Set()
  );
  provider(1,new Map([[101,1],[102,1]]),new Set(),()=>true);
  // Look at damageGear chosen for manualPartyIds sweep or damage variant
  assert.ok(triedGear.some(g=>g.weaponId===rod.id),'magicFirst mage must select Arcane Rod (MAG 100) over lower-ID Spear (ATK 100)');
});

test('C1.4: single-character gear search retries legal abilities when swapped gear drops seed EquipCost',()=>{
  const seedSword={id:10,name:'AP Sword',type:'Weapon',detailType:'Sword',sexLimit:'None',stats:{PhysicalAttack:10,EquipCost:20},passiveIds:[]};
  const bigSword={id:11,name:'Dragon Sword',type:'Weapon',detailType:'Sword',sexLimit:'None',stats:{PhysicalAttack:500},passiveIds:[]};
  const catalog={
    characters:[{id:1,name:'Rain',sex:'Male',weaponType:'Sword',armorTypes:[],baseSkillEquipCost:20,stats:{Attack:50,Intelligence:10}}],
    equipment:[seedSword,bigSword],
    visions:[],
  };
  const snapshot={
    characters:[{id:1,joinStatus:'Join',usable:true,equipment:{weaponId:seedSword.id,armorId:-1,accessoryIds:[],visionId:-1}}],
    inventory:[{id:10,quantity:1},{id:11,quantity:1}],
    resonances:[],
    party:[1],
  };
  const evaluate=({equipment,equippedSkillIds})=>{
    const budget=20+(equipment.weaponId===seedSword.id?20:0);
    if(equippedSkillIds){
      const cost=equippedSkillIds.reduce((s,id)=>s+id,0);
      if(cost>budget)return {valid:false};
      const atk=equipment.weaponId===bigSword.id?500:10;
      return {valid:true,score:atk+cost,skillId:1,equippedSkillIds};
    }
    if(equipment.weaponId===seedSword.id){
      return {valid:true,score:50,skillId:1,equippedSkillIds:[20,20]}; // costs 40 AP (only fits on seedSword)
    }
    return {valid:true,score:520,skillId:1,equippedSkillIds:[20]}; // bigSword with 20 AP fits and destroys seedSword!
  };
  const results=Search.buildCandidates(catalog,snapshot,1,{
    evaluate,
    evaluateGear:(args,seed)=>evaluate({...args,equippedSkillIds:seed.equippedSkillIds}),
  },{jointOptimization:true,partySize:1,visionIds:[-1],maxEvaluations:20,perLoadoutBudget:20,candidatesPerVision:4});
  const best=results.slice().sort(Search.compareCandidates)[0];
  assert.equal(best.equipment.weaponId,bigSword.id);
  assert.equal(best.score,520);
});

test('C1.5a-b: focused party search honors larger beamWidth and preserves diverse Vision/role profiles',()=>{
  const empty={weaponId:-1,armorId:-1,accessoryIds:[],visionId:-1};
  const catalog={
    characters:[1,2].map(id=>({id,name:'U'+id,sex:'Male',weaponType:'Sword',armorTypes:[]})),
    visions:[1,2,3,4,5,6,7,8].map(id=>({id,name:'V'+id})),
    equipment:[],
  };
  const snapshot={
    party:[1,2],
    inventory:[],
    resonances:catalog.visions.map(v=>({id:v.id})),
    characters:[1,2].map(id=>({id,joinStatus:'Join',usable:true,equipment:empty})),
  };
  let fullTeamRankCalls=0;
  // u1 has 7 variants (6 same-profile Visions + 1 low-score support Vision=-1).
  // u2 has 8 variants so order=[1, 2]: u1 truncates at depth=0 when beamWidth=6, testing diversity reservation!
  const result=Search.rankParties(catalog,snapshot,{
    options:{partySize:2,manualPartyIds:[1,2],fixedCharacterIds:[1,2],beamWidth:6,jointOptimization:true,maxEvaluations:500,perLoadoutBudget:0,maxResults:1},
    evaluate:()=>({valid:false}),
    supportCandidates(id){
      if(id===1){
        return [
          ...[1,2,3,4,5,6].map((v,i)=>({characterId:1,visionId:v,equipment:{...empty,visionId:v},
            evaluation:{valid:true,score:100-i,equippedSkillIds:[],skillId:1,roles:[]}})),
          {characterId:1,visionId:-1,equipment:{...empty},
            evaluation:{valid:true,score:10,equippedSkillIds:[],skillId:2,roles:['support']}},
        ];
      }
      return Array.from({length:8},(_,i)=>({characterId:2,visionId:7,equipment:{...empty,visionId:7},
        evaluation:{valid:true,score:50-i,equippedSkillIds:[i+1],skillId:1,roles:[]}}));
    },
    evaluateParty(members){
      if(members.length===2)fullTeamRankCalls++;
      // Best team pairs u1(visionId:-1, role:'support', ranked #7 individually!) with u2(visionId:7).
      const bonus=members.length===2 && members[0].visionId===-1 && members[1].visionId===7?5000:0;
      return {score:members.reduce((s,m)=>s+m.score,0)+bonus};
    },
  });
  assert.ok(fullTeamRankCalls>=6,'focused trialLimit must scale with beamWidth rather than hardcoding 5');
  assert.equal(result.results[0].score,5060);
});

test('C1.5c: focused manual lookahead does not let two remaining teammates claim the same single-copy item',()=>{
  const ring={id:99,name:'Unique Ring',type:'Accessory',detailType:'Accessory',sexLimit:'None',stats:{},passiveIds:[]};
  const empty={weaponId:-1,armorId:-1,accessoryIds:[-1],visionId:-1};
  const catalog={
    characters:[1,2,3].map(id=>({id,name:'C'+id,sex:'Male',weaponType:'Sword',armorTypes:[]})),
    visions:[],
    equipment:[ring],
  };
  const snapshot={
    party:[1,2,3],
    inventory:[{id:99,quantity:1}],
    resonances:[],
    characters:[1,2,3].map(id=>({id,joinStatus:'Join',usable:true,equipment:empty})),
  };
  // Suppose depth=0 (C1) has 6 variants: 5 with Ring (scores 100..96) and 1 without Ring (score 95).
  // C2 only has 1 option WITH Ring (score 1000) and 1 option WITHOUT (score 10).
  // C3 ONLY has 1 option WITH Ring (score 1000) and 1 option WITHOUT (score 10).
  // Wait: if C2+C3 are after C1 in order:
  // If lookahead does not subtract C2's Ring claim before checking C3:
  // Entry=[C1 + Ring] still looks like total = 100 + 10(C2 no ring) + 10(C3 no ring) vs Entry=[C1 no Ring]:
  // Wait: construct so Entry=[C1 + no Ring] is ONLY saved if lookahead checks stock!
  // Better: give C1 TWO non-ring variants or make C1=7 variants with 6 Ring (scores 200..195) vs C1=low non-ring(50),
  // AND make C2+C3 beamWidth=2 so only 2 trials at depth=0 survive! Wait: one slot is top-score(C1+Ring), one slot is lookahead-best:
  // At depth=0 with beamWidth=2:
  // Trial 1a: C1 wears Item A (only 1 copy, score 500) -> lookahead WITHOUT tracking claims sees C2(Item A, score 900) + C3(Item A, score 900) = 2300 (ILLEGAL! Only 1 copy of Item A exists, actual max remaining is 900 + 10 = 1410!)
  // Trial 1b: C1 wears nothing (score 400) -> legal total with C2(Item A, 900) + C3(nothing, 10) or wait: if Item A + Item B:
  // Make C1_opt1 wear nothing (score 100), C2 has [Item A: 200, nothing: 10], C3 has [Item A: 200, nothing: 10], and make C1 have 6 irrelevant options with scores 150..145 plus C1_wait(100)!
  // Let C1 have options: [X1..X6 with scores 160..155 wearing Item B?]. Let's make Item R unique (qty=1) vs Item B unique (qty=1):
  // Let order be C1 (8 opts), C2 (8 opts), C3 (9 opts): C1 options #1..6 wear Item R (160..155), #7 wears Item B (120), #8 wears nothing (110).
  // C2 options: wears Item R (1000), nothing (10). C3 options: wears Item B (1000), wears Item R (50), nothing (1).
  // Notice:
  //  - Real optimal total: C1(nothing 110) + C2(R 1000) + C3(B 1000) = 2110!
  //  - Buggy lookahead for C1(Item B, 120): remaining=[C2,C3].
  //    C2 canAdd(C1+B, C2+R) => true (1000). Buggy code forgets C2 took R, OR wait:
  //    What if C2 only gains 1000 with R and C3 gains 900 with R (no B)? Then C1(nothing 110) gives C2(R 1000) + C3(nothing 10) = 1120.
  //    Whereas if C1 has (B=120) vs (R=150): lookahead for C1(B=120) picks C2(B?, wait R=1000) + C3(R=900) IF buggy lookahead ignores that C2 already took R!
  //    Specifically: give C2 ONLY ItemB(800) & ItemR(900) & none(10), and C3 ONLY ItemB(800) & ItemR(900) & none(10) - with equal candidates lengths!
  //    Then if C1(Item B, 150) is checked, remaining has C2 & C3:
  //    For C1(Item B): canAdd allows C2(Item R, 900) AND buggy lookahead ALSO picks C3(Item R, 900) -> fake total = 150 + 900 + 900 = 1950!
  //    Whereas for C1(none, 100): buggy lookahead picks C2(Item R, 900) + C3(Item R, 900) = 1900 < 1950!
  //    With FIXED lookahead (tracking claims across remaining):
  //    C1(Item B, 150) + C2(Item R, 900) + C3(none, 10) = 1060.
  //    C1(none, 100) + C2(Item R, 900) + C3(Item B, 800) = 1800 > 1060! Lookahead chooses C1(none)!
  const sword={id:88,name:'Unique Sword',type:'Weapon',detailType:'Sword',sexLimit:'None',stats:{},passiveIds:[]};
  catalog.equipment.push(sword);
  snapshot.inventory.push({id:88,quantity:1});
  const res=Search.rankParties(catalog,snapshot,{
    options:{partySize:3,manualPartyIds:[1,2,3],fixedCharacterIds:[1,2,3],beamWidth:2,jointOptimization:true,maxEvaluations:400,perLoadoutBudget:0,maxResults:1},
    evaluate:()=>({valid:false}),
    supportCandidates(id){
      if(id===1){
        // 6 dummy high-score Sword variants + 1 lower none variant + extra copies so 7 entries > trialLimit(2)
        return [
          ...Array.from({length:6},(_,i)=>({characterId:1,visionId:-1,equipment:{...empty,weaponId:88},evaluation:{valid:true,score:200-i,equippedSkillIds:[i+1],skillId:1,roles:[]}})),
          {characterId:1,visionId:-1,equipment:{...empty},evaluation:{valid:true,score:100,equippedSkillIds:[99],skillId:1,roles:[]}},
        ];
      }
      if(id===2){
        return [
          ...Array.from({length:7},(_,i)=>({characterId:2,visionId:-1,equipment:{...empty,accessoryIds:[99]},evaluation:{valid:true,score:900-i,equippedSkillIds:[i+1],skillId:1,roles:[]}})),
          {characterId:2,visionId:-1,equipment:{...empty,weaponId:88},evaluation:{valid:true,score:800,equippedSkillIds:[80],skillId:1,roles:[]}},
          {characterId:2,visionId:-1,equipment:{...empty},evaluation:{valid:true,score:10,equippedSkillIds:[81],skillId:1,roles:[]}},
        ];
      }
      return [
        ...Array.from({length:8},(_,i)=>({characterId:3,visionId:-1,equipment:{...empty,accessoryIds:[99]},evaluation:{valid:true,score:900-i,equippedSkillIds:[i+1],skillId:1,roles:[]}})),
        {characterId:3,visionId:-1,equipment:{...empty,weaponId:88},evaluation:{valid:true,score:800,equippedSkillIds:[80],skillId:1,roles:[]}},
        {characterId:3,visionId:-1,equipment:{...empty},evaluation:{valid:true,score:10,equippedSkillIds:[81],skillId:1,roles:[]}},
      ];
    },
    evaluateParty:members=>({score:members.reduce((s,m)=>s+m.score,0)}),
  });
  assert.equal(res.results[0].score,1800);
});

test('C1.6: ordinaryState isolates cache/reasons and buildCandidates respects its options over state.options',()=>{
  const empty={weaponId:-1,armorId:-1,accessoryIds:[],visionId:-1};
  const catalog={
    characters:[{id:1,name:'Hero',sex:'Male',weaponType:'Sword',armorTypes:[]}],
    visions:[],
    equipment:[{id:10,name:'Sword',type:'Weapon',detailType:'Sword',sexLimit:'None',stats:{PhysicalAttack:10},passiveIds:[]}],
  };
  const snapshot={party:[1],inventory:[{id:10,quantity:1}],resonances:[],characters:[{id:1,joinStatus:'Join',usable:true,equipment:empty}]};
  // Part A: In manual rankParties, ordinaryState truncation must propagate to result.reasons
  // and must NOT pollute a shared state.cache key used by non-quick evaluate().
  const sharedState={evaluations:0,cache:new Map(),routeCaches:new WeakMap(),truncated:false,reasons:new Set(),
    options:{jointOptimization:true,partySize:2,maxEvaluations:20,perLoadoutBudget:4,visionIds:[-1]}};
  // First run buildCandidates with quickSearch flag (simulated via options override + quick wrapper),
  // then run buildCandidates with full options sharing cache: sharedState.cache.
  let seenJoint=[];
  Search.buildCandidates(catalog,snapshot,1,{
    evaluate:args=>{seenJoint.push(args.options.jointOptimization);return {valid:true,score:10,skillId:1,equippedSkillIds:[]};},
  },{...sharedState.options,jointOptimization:false,perLoadoutBudget:0},Search.inventory(snapshot),sharedState);
  assert.deepEqual(seenJoint,[false],'buildCandidates must pass its own options override to evaluate rather than stale state.options');

  const quickCb={quickSearch:true,evaluate:()=>({valid:true,score:5,skillId:1,equippedSkillIds:[]})};
  const fullCb={evaluate:()=>({valid:true,score:99,skillId:1,equippedSkillIds:[1]})};
  const sharedCache={evaluations:0,cache:new Map(),routeCaches:new WeakMap(),truncated:false,reasons:new Set(),
    options:{jointOptimization:true,partySize:1,maxEvaluations:20,perLoadoutBudget:0,visionIds:[-1]}};
  Search.buildCandidates(catalog,snapshot,1,quickCb,sharedCache.options,Search.inventory(snapshot),sharedCache);
  const full=Search.buildCandidates(catalog,snapshot,1,fullCb,sharedCache.options,Search.inventory(snapshot),sharedCache);
  assert.equal(full[0].score,99,'full evaluate must not reuse cached quickSearch:true result');

  // Part B: rankParties focused ordinaryState truncation reasons must not be dropped.
  const truncated=Search.rankParties(catalog,snapshot,{
    options:{partySize:1,manualPartyIds:[1],fixedCharacterIds:[1],goals:['damage'],jointOptimization:true,maxEvaluations:3,perLoadoutBudget:10,beamWidth:4,maxResults:1},
    supportCandidates(){return [];},
    evaluate:()=>({valid:true,score:10,skillId:1,equippedSkillIds:[]}),
    evaluateParty:members=>({score:members.reduce((s,m)=>s+m.score,0)}),
  });
  assert.ok(truncated.truncated,'focused rankParties hitting ordinaryState budget must record truncation');
});

test('C1.7: exhaustive-search accounts for passive EquipCost bonuses on gear and equipped passives',()=>{
  const gear={weaponId:-1,armorId:-1,accessoryIds:[],visionId:-1};
  const equipCostEffect={
    id:99001,type:'ParameterContinuousVariation',
    params:[20,11,0,0,0,0,-1,-1,-1,-1,-1,-1,-1,-1,-1],
    condition:{Condition:'None'},prob:100,activationProbability:100,duration:-1,
  };
  const nativeCostUp={
    id:9001,name:'Native Capacity',equipCost:0,
    effectBundles:[{effectId:99001,TargetType:'Self',targetRelation:'Friendlies',passiveSkillAddTiming:'SpawnUnit',conditionData:{Condition:'None'}}],
  };
  const equippableCostUp={
    id:9002,name:'Equipped Capacity',equipCost:0,
    effectBundles:[{effectId:99001,TargetType:'Self',targetRelation:'Friendlies',passiveSkillAddTiming:'SpawnUnit',conditionData:{Condition:'None'}}],
  };
  const heavyPassive={
    id:9003,name:'Heavy Power',equipCost:25,
    effectBundles:[],
  };
  const catalog={
    characters:[{id:1,name:'Hero',sex:'Male',weaponType:'Sword',armorTypes:[],stats:{},baseSkillEquipCost:10,passiveIds:[9001],levelParamId:8}],
    equipment:[],visions:[],skills:[],masterSkills:[],
    passives:[nativeCostUp,equippableCostUp,heavyPassive],
    effects:[equipCostEffect],
    statGrowth:{8:{rows:[{level:1,requiredExperience:0,skillIds:[9002,9003]}]}},
  };
  const snapshot={
    characters:[{id:1,joinStatus:'Join',usable:true,experience:0,baseParameters:[],equippedSkillIds:[-1,-1,-1],activeSkillIds:[],equipment:gear}],
    inventory:[],resonances:[],
  };
  // Case A: Native passive gives +20 EquipCost (10 + 20 = 30 AP), making 25 AP heavyPassive legal!
  const seenA=[];
  const resA=Exhaustive.search(catalog,snapshot,{
    characterId:1,
    evaluateFixed:args=>{
      seenA.push(args.equippedSkillIds.slice().sort((a,b)=>a-b).join(','));
      return {valid:true,score:args.equippedSkillIds.includes(9003)?100:1,skillCost:0,equippedSkillIds:args.equippedSkillIds,actionSearch:{complete:true,checked:1,legal:1}};
    },
  });
  assert.ok(seenA.includes('9003'),'native +EquipCost passive must expand exhaustive skillBudget from 10 to 30');
  assert.equal(resA.results[0].score,100);

  // Case B: Remove native passive (base AP=10). Equipping equippableCostUp (0 AP, +20 AP) + heavyPassive (25 AP) is legal (25 <= 30),
  // whereas heavyPassive alone (25 > 10) MUST NOT be yielded to evaluateFixed!
  catalog.characters[0].passiveIds=[];
  const seenB=[];
  const resB=Exhaustive.search(catalog,snapshot,{
    characterId:1,
    evaluateFixed:args=>{
      seenB.push(args.equippedSkillIds.slice().sort((a,b)=>a-b).join(','));
      if(!args.equippedSkillIds.includes(9002) && args.equippedSkillIds.includes(9003)){
        throw new Error('Exhaustive yielded an AP-illegal assignment without the +EquipCost passive!');
      }
      return {valid:true,score:args.equippedSkillIds.includes(9003)?200:1,skillCost:0,equippedSkillIds:args.equippedSkillIds,actionSearch:{complete:true,checked:1,legal:1}};
    },
  });
  assert.ok(seenB.includes('9002,9003'),'equippable +EquipCost passive must unlock 25 AP combo');
  assert.equal(resB.results[0].score,200);
});
