const test=require('node:test');
const assert=require('node:assert/strict');
const Core=require('../docs/core.js');
const Passives=require('../docs/passives.js');
const Battle=require('../docs/battle.js');
const native=require('../docs/data/catalog.json');
const rules=require('../docs/skill-rules.json');

test('C2.1: eStatusCondition::-prefixed status enforces boss immunity, counts debuffs for Fina, and triggers BreakDmgByProtect',()=>{
  const rawDebuff={
    ...native.effects.find(e=>e.type==='ParameterContinuousVariation' && e.params[1]===6),
    id:96001,status:'eStatusCondition::DeffenceDown',duration:3,proceedTiming:'BeginTurn',
    params:[-30,6,2,0,0,0,-1,-1,-1,-1,-1,-1,-1,-1,-1],condition:{Condition:'None'},prob:100,activationProbability:100,
  };
  const debuffSkill={
    ...native.skills.find(s=>s.id===230040),id:96010,name:'Break Def',relation:'Enemies',target:'Single',cost:5,equipCost:5,
    effects:[96001],effectBundles:[{effectId:96001,TargetType:'Target',targetRelation:'Enemies',activeSkillAddTiming:'UseSkill',conditionData:{Condition:'None'}}],
  };
  const actions=Passives.supportActions({skills:[debuffSkill],effects:[rawDebuff]},[debuffSkill.id]);
  assert.equal(actions.debuffs[0].status,'DeffenceDown','supportActions must normalize eStatusCondition:: prefix');

  // Verify Bastion / BreakDmgByProtect recognizes eStatusCondition::DeffenceUp
  const rawProtect={
    ...native.effects.find(e=>e.id===19047 || (e.type==='Deffence' && e.status==='DeffenceUp')),
    id:96002,status:'eStatusCondition::DeffenceUp',duration:3,proceedTiming:'BeginTurn',condition:{Condition:'None'},prob:100,activationProbability:100,
  };
  const protectPassive={
    id:96020,name:'Raw Auto-Protect',equipCost:0,effects:[96002],
    effectBundles:[{effectId:96002,TargetType:'Self',targetRelation:'Friendlies',passiveSkillAddTiming:'SpawnUnit',conditionData:{Condition:'None'}}],
  };
  const protectSkill={
    ...native.skills.find(s=>s.id===230040),id:96011,name:'Cast Protect',relation:'Friendlies',target:'Self',cost:5,equipCost:5,
    effects:[96002],effectBundles:[{effectId:96002,TargetType:'Self',targetRelation:'Friendlies',activeSkillAddTiming:'AfterDamageCalculation',conditionData:{Condition:'None'}}],
  };
  const breakPassive=native.passives.find(p=>p.id===1454);
  const atkSkill={...native.skills.find(s=>s.id===414700),cost:0};
  const catalog={
    ...native,skillRules:rules,
    skills:[atkSkill,debuffSkill,protectSkill],
    passives:[protectPassive,breakPassive],
    effects:[...native.effects,rawDebuff,rawProtect],
    equipment:[],visions:[],masterSkills:[],artifacts:[],
    statGrowth:{1:{rows:[{level:1,requiredExperience:0,adds:{},skillIds:[]}]}},
  };
  const person=(id,active,equipped=[])=>({
    id,joinStatus:'Join',usable:true,experience:0,baseParameters:[],
    activeSkillIds:active,equippedSkillIds:[...equipped,...Array(8-equipped.length).fill(-1)],
    equipment:{weaponId:-1,armorId:-1,accessoryIds:[],visionId:-1},
  });
  const charBase=native.characters.find(c=>c.id===1001);
  catalog.characters=[
    {...charBase,id:1,levelParamId:1,passiveIds:[96020,1454],baseSkillEquipCost:200,stats:{...charBase.stats,HitPoint:1000,MagicPoint:100,Agility:50}},
    {...charBase,id:2,levelParamId:1,passiveIds:[],baseSkillEquipCost:200,stats:{...charBase.stats,HitPoint:1000,MagicPoint:100,Agility:900}},
  ];
  // 1) Bastion on passive 96020 with prefixed eStatusCondition::DeffenceUp must count protectCount === 1
  const enemy={id:9,name:'Target',level:1,stats:{MaxHitPoint:1e9,MaxBreakPoint:1e9,Defence:50,Mind:50,Agility:0},
    resistances:{},statusResistances:{DeffenceDown:100},passiveIds:[],skillIds:[]};
  const snap1={characters:[person(1,[atkSkill.id])],inventory:[],resonances:[],party:[1],player:{difficulty:'Normal'}};
  const bastion=Battle.createModel(catalog,snap1,enemy,{goals:['stagger'],rounds:1}).evaluate({characterId:1,visionId:-1,equipment:snap1.characters[0].equipment,current:true});
  assert.equal(bastion.stateLeafResults[0].context.sameSideProtectCount,1,'SpawnUnit eStatusCondition::DeffenceUp must count for Bastion');

  // 2) Boss immune to DeffenceDown (statusResistances: {DeffenceDown: 100}) must NOT receive timed debuff casts from unit 2
  const snap2={characters:[person(1,[atkSkill.id]),person(2,[atkSkill.id,debuffSkill.id])],inventory:[],resonances:[],party:[1,2],player:{difficulty:'Normal'}};
  const m2=Battle.createModel(catalog,snap2,enemy,{goals:['damage'],partySize:2,rounds:2,debuffOutcome:'guaranteed'});
  const members2=[1,2].map(id=>({characterId:id,visionId:-1,equipment:snap2.characters[0].equipment,
    evaluation:m2.evaluate({characterId:id,visionId:-1,equipment:snap2.characters[0].equipment,current:true})}));
  const partyRes=m2.evaluateParty(members2);
  assert.equal(partyRes.resourceEvents[2].filter(e=>e.skillId===debuffSkill.id).length,0,'100% immune boss must block eStatusCondition::DeffenceDown timed cast');
});

test('C2.2: non-exhaustive LB fires when normal turn has selectionIssue and does not hijack 0-dmg Witching Hour setup',()=>{
  const fire=native.skills.find(s=>s.id===220010);
  const strong={...fire,id:96101,name:'Costly Spell',mag:500,cost:10,breakDmg:0,criticalHitRate:0};
  const burst={...fire,id:96102,name:'Free LB',attr:'LimitBurst',hasUnit:'TesterLB',cost:100,mag:200,breakDmg:0,criticalHitRate:0};
  const witch=native.skills.find(s=>s.id===408090); // Witching Hour (0 dmg DemonForm setup)
  const demonAtk={...native.skills.find(s=>s.id===220030),id:96103,name:'Demon Nuke',cost:0,equipCost:0,mag:1200,breakDmg:0,criticalHitRate:0};
  const baseChar={id:1,name:'TesterLB',levelParamId:1,baseSkillEquipCost:200,passiveIds:[1004],
    stats:{HitPoint:1000,MagicPoint:0,Attack:100,Intelligence:200,Defence:20,Mind:20,Agility:50}};
  const eq={weaponId:-1,armorId:-1,accessoryIds:[],visionId:-1};
  const catalog={
    ...native,skillRules:rules,characters:[baseChar],
    skills:[strong,burst,witch,demonAtk],
    passives:native.passives.filter(p=>p.id===1004),
    effects:native.effects.map(e=>e.id===1014?{...e,params:[100,...e.params.slice(1)]}:e),
    statGrowth:{1:{rows:[{level:1,requiredExperience:0,adds:{},skillIds:[witch.id]}]}},
    visions:[],masterSkills:[],artifacts:[],equipment:[],
  };
  // Case A: Non-exhaustive evaluation (10 MP, strong costs 10 MP, rounds=2, ready 100 LB) MUST fire free LB in Round 2 when out of MP instead of dealing 0 damage!
  const snapA={characters:[{id:1,joinStatus:'Join',usable:true,experience:0,baseParameters:[],activeSkillIds:[strong.id],equippedSkillIds:[],equipment:eq}],
    resonances:[],inventory:[],party:[1],player:{difficulty:'Normal'}};
  const charA={...baseChar,stats:{...baseChar.stats,MagicPoint:10}};
  const enemy={id:2,name:'Dummy',level:1,stats:{MaxHitPoint:1e9,MaxBreakPoint:1e9,Defence:1,Mind:1,Agility:0},resistances:{},passiveIds:[],skillIds:[]};
  const resA=Battle.createModel({...catalog,characters:[charA]},snapA,enemy,{goals:['damage'],rounds:2,mpPercent:100}).evaluate({characterId:1,visionId:-1,equipment:eq});
  assert.equal(resA.valid,true);
  assert.deepEqual(resA.limitUses,[{round:2,phase:'normal',skillId:burst.id}],'non-exhaustive mode must fire ready LB on Round 2 when normal action is out of MP');
  assert.deepEqual(resA.mpExhaustedRounds,[]);

  // Case B: Ready weak LB (mag 200) must NOT hijack Round-1 0-dmg Witching Hour setup turn across 2 rounds when Demon nuke (mag 1200) follows in Round 2!
  const charB={...baseChar,stats:{...baseChar.stats,MagicPoint:200}};
  const snapB={characters:[{id:1,joinStatus:'Join',usable:true,experience:0,baseParameters:[],activeSkillIds:[witch.id,demonAtk.id],equippedSkillIds:[witch.id,-1],equipment:eq}],
    resonances:[],inventory:[],party:[1],player:{difficulty:'Normal'}};
  const modelB=Battle.createModel({...catalog,characters:[charB]},snapB,enemy,{goals:['damage'],rounds:2});
  const baseEval=modelB.evaluate({characterId:1,visionId:-1,equipment:eq,equippedSkillIds:[witch.id],fixedActionId:demonAtk.id});
  const witchStep={skillId:witch.id,kind:'support',actionIndex:0,context:{}};
  const atkStep={skillId:demonAtk.id,kind:'attack',actionIndex:0,context:{}};
  const policyTurn={leaves:[atkStep],steps:[atkStep],reservedIds:[witch.id],mp:0,explicitPolicy:true,stateful:true,
    openingTurn:{leaves:[witchStep],steps:[witchStep],mp:witch.cost || 0},
    rotationTurns:[{leaves:[atkStep],steps:[atkStep],mp:0}]};
  const resB=modelB.evaluate({characterId:1,visionId:-1,equipment:eq,equippedSkillIds:[witch.id],fixedRoute:{skillId:demonAtk.id,equippedSkillIds:[witch.id],turn:policyTurn}});
  assert.ok(!resB.limitUses.some(u=>u.round===1),'weak LB must not replace Round-1 Witching Hour setup turn');
  assert.ok(resB.resourceEvents.some(e=>e.round===1 && e.skillId===witch.id));
});

test('C2.3: passivePackage evaluates candidate gear (including EquipCost) without dividing multi-hit turns or bloating DEF under bossThreat',()=>{
  // Give character saved empty gear vs candidate sword granting +30 EquipCost + big MAG,
  // and compare multi-leaf Dualcast spell damage vs defensive passive under requirements.survive!
  const fire=native.skills.find(s=>s.id===220010),dual=native.skills.find(s=>s.id===400730);
  const spell={...fire,id:96201,name:'TwinBolt',cost:0,mag:300,breakDmg:0,criticalHitRate:0};
  const atkPassive={...native.passives.find(p=>p.id===1310),id:96210,equipCost:40}; // requires candidate sword +30 EquipCost (base is 10 AP)
  const costEffect={id:96299,type:'ParameterContinuousVariation',params:[30,11,0,0,0,0,-1,-1,-1,-1,-1,-1,-1,-1,-1],condition:{Condition:'None'},prob:100,activationProbability:100,duration:-1};
  const costPassive={id:96211,name:'Sword AP',equipCost:0,effects:[96299],effectBundles:[{effectId:96299,TargetType:'Self',targetRelation:'Friendlies',passiveSkillAddTiming:'SpawnUnit',conditionData:{Condition:'None'}}]};
  const sword={id:96220,name:'Sage Edge',type:'Weapon',detailType:'Sword',sexLimit:'None',stats:{MagicalAttack:100},passiveIds:[96211]};
  const catalog={
    ...native,skillRules:rules,
    characters:[{...native.characters[0],id:1,levelParamId:1,passiveIds:[],weaponType:'Sword',armorTypes:[],baseSkillEquipCost:10,
      stats:{HitPoint:1000,MagicPoint:200,Attack:50,Intelligence:100,Defence:20,Mind:20,Agility:50}}],
    skills:[spell,dual],passives:[atkPassive,costPassive],effects:[...native.effects,costEffect],equipment:[sword],visions:[],masterSkills:[],artifacts:[],
    statGrowth:{1:{rows:[{level:1,requiredExperience:0,adds:{},skillIds:[atkPassive.id]}]}},
  };
  const savedEq={weaponId:-1,armorId:-1,accessoryIds:[],visionId:-1};
  const candEq={weaponId:sword.id,armorId:-1,accessoryIds:[],visionId:-1};
  const snapshot={characters:[{id:1,joinStatus:'Join',usable:true,experience:0,baseParameters:[],activeSkillIds:[spell.id,dual.id],equippedSkillIds:Array(8).fill(-1),equipment:savedEq}],
    inventory:[{id:sword.id,quantity:1}],resonances:[],party:[1],player:{difficulty:'Normal'}};
  const enemy={id:2,name:'Boss',level:1,stats:{MaxHitPoint:1e9,MaxBreakPoint:1e9,Defence:1,Mind:1,Agility:0},resistances:{},passiveIds:[],skillIds:[]};
  // Even with jointOptimization: false (e.g. fallback gear pass on candidate sword),
  // passivePackage MUST see sword's +30 EquipCost -> equip atkPassive (40 AP <= 10 + 30)!
  const model=Battle.createModel(catalog,snapshot,enemy,{goals:['damage'],jointOptimization:false,rounds:1});
  const ev=model.evaluate({characterId:1,visionId:-1,equipment:candEq});
  assert.equal(ev.valid,true);
  assert.ok(ev.equippedSkillIds.includes(atkPassive.id),'non-joint passivePackage must evaluate candidate sword EquipCost rather than saved empty gear');
});

test('C2.4: overhealing beyond maxHp computes finite native negative lost HP without NaN',()=>{
  const missingHpEffect={
    id:96301,type:'DmgMulHitPoint',applyTiming:'DamageCalculation',proceedTiming:'None',duration:-1,
    params:[50,10,0,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1],condition:{Condition:'None'},prob:100,activationProbability:100,
  };
  const p={id:96302,name:'LowHP',equipCost:0,effects:[missingHpEffect.id],
    effectBundles:[{effectId:missingHpEffect.id,TargetType:'Self',targetRelation:'Friendlies',passiveSkillAddTiming:'BeginDmgCalc',conditionData:{Condition:'None'}}]};
  const res=Passives.analyze({skills:[],passives:[p],effects:[missingHpEffect],skillRules:rules},[p.id],{
    skill:{id:401010,attr:'Fight',dmgType:'Physic',parameterType:'HitPoint',parameterVariationType:'Decrease'},
    normalAttackSkillId:401010,
    currentHp:2000,maxHp:1000,
  });
  assert.equal(res.applied.length,1,'missingHpBonus must decode and apply cleanly');
  assert.ok(Number.isFinite(res.modifiers.damagePercent) && res.modifiers.damagePercent<0 && res.modifiers.breakPercent===0,
    `native negative lost HP is preserved finitely without NaN (got damagePercent=${res.modifiers.damagePercent}, breakPercent=${res.modifiers.breakPercent})`);
});

test('C2.5: normal healing updates DmgMulByRecoveryVal and respects term.cap < 50 without deferring',()=>{
  const fire=native.skills.find(s=>s.id===220010),cure=native.skills.find(s=>s.id===210010);
  const lowCapEffect={
    id:96401,type:'DmgMulByRecoveryVal',applyTiming:'DamageCalculation',proceedTiming:'None',duration:-1,
    params:[20,10,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1],condition:{Condition:'None'},prob:100,activationProbability:100,
  };
  const accPassive={id:96402,name:'Custom Heal Acc',equipCost:0,effects:[lowCapEffect.id],
    effectBundles:[{effectId:lowCapEffect.id,TargetType:'Self',targetRelation:'Friendlies',passiveSkillAddTiming:'SpawnUnit',conditionData:{Condition:'None'}}]};
  const healerChar={...native.characters.find(c=>c.id===1005),id:1,levelParamId:1,passiveIds:[accPassive.id],baseSkillEquipCost:200,
    stats:{HitPoint:1600,MagicPoint:500,Attack:50,Intelligence:200,Divine:200,Defence:20,Mind:50,Agility:500}};
  const eq={weaponId:-1,armorId:-1,accessoryIds:[],visionId:-1};
  const catalog={...native,skillRules:rules,characters:[healerChar],skills:[fire,cure],passives:[accPassive],effects:[...native.effects,lowCapEffect],
    equipment:[],visions:[],masterSkills:[],artifacts:[],statGrowth:{1:{rows:[{level:1,requiredExperience:0,adds:{},skillIds:[]}]}}};
  const snap={characters:[{id:1,joinStatus:'Join',usable:true,experience:0,baseParameters:[],activeSkillIds:[fire.id,cure.id],equippedSkillIds:[],equipment:eq}],
    inventory:[],resonances:[],party:[1],player:{difficulty:'Normal'}};
  const enemy={id:2,name:'Boss',level:1,stats:{MaxHitPoint:1e9,MaxBreakPoint:1e9,Defence:1,Mind:1,Agility:0},resistances:{},passiveIds:[],skillIds:[]};
  const model=Battle.createModel(catalog,snap,enemy,{goals:['damage'],partySize:2,rounds:4,incomingDamage:250});
  const baseEval=model.evaluate({characterId:1,visionId:-1,equipment:eq,fixedActionId:fire.id});
  const healedMember={characterId:1,visionId:-1,equipment:eq,evaluation:baseEval};
  const curePolicy=[{skillId:cure.id,role:'healer',group:false,hpPercent:0,amount:600,mpCost:cure.cost,targetIds:[1]}];
  const r2=model.evaluateParty([{...healedMember,evaluation:{...baseEval,rolePolicy:curePolicy,actionPlan:{...baseEval.actionPlan,rolePolicy:curePolicy}}}],{compareSupportPolicies:false});
  const atkEvents=r2.resourceEvents[1].filter(e=>e.skillId===fire.id);
  const healEvents=r2.resourceEvents[1].filter(e=>e.kind==='ally-heal');
  assert.ok(healEvents.length>0,'normal Cure cast must occur');
  assert.ok(atkEvents.some(e=>e.round>=2 && e.context.recoveryDamageBonus>0 && e.context.recoveryDamageBonus<=0.200001),
    'normal heal must accumulate recoveryDamageBonus clamped at term.cap=20% without exceeding into deferral');
});

test('C2.6: roleAlternatives produces a legal healer swap even when best uses all AP/slots',()=>{
  const cure=native.skills.find(s=>s.id===210010),atk=native.skills.find(s=>s.id===401010);
  const p1={...native.passives.find(p=>p.id===1273),id:96501,name:'Phys Filler A',equipCost:5};
  const p2={...native.passives.find(p=>p.id===1309),id:96502,name:'Phys Filler B',equipCost:5};
  const curePaid={...cure,equipCost:5};
  const eq={weaponId:-1,armorId:-1,accessoryIds:[],visionId:-1};
  const catalog={...native,skillRules:rules,
    characters:[{...native.characters[0],id:1,levelParamId:1,passiveIds:[],baseSkillEquipCost:10,
      stats:{HitPoint:1000,MagicPoint:200,Attack:100,Intelligence:100,Defence:20,Mind:20,Agility:50}}],
    skills:[atk,curePaid],passives:[p1,p2],effects:native.effects,equipment:[],visions:[],masterSkills:[],artifacts:[],
    statGrowth:{1:{rows:[{level:1,requiredExperience:0,adds:{},skillIds:[p1.id,p2.id,curePaid.id]}]}},
  };
  const snap={characters:[{id:1,joinStatus:'Join',usable:true,experience:0,baseParameters:[],activeSkillIds:[atk.id],
    equippedSkillIds:[-1,-1],equipment:eq}],inventory:[],resonances:[],party:[1],player:{difficulty:'Normal'}};
  const enemy={id:2,name:'Boss',level:1,stats:{MaxHitPoint:1e9,MaxBreakPoint:1e9,Defence:1,Mind:1,Agility:0},resistances:{},passiveIds:[],skillIds:[]};
  // budget=10 AP, slots=2. best fills [p1, p2] (10/10 AP, 2/2 slots). roleAlternatives needs minHealers:1 -> must drop one filler for curePaid (5+5=10 AP)!
  const model=Battle.createModel(catalog,snap,enemy,{goals:['damage'],partySize:2,minHealers:1,jointOptimization:true,rounds:1});
  const best=model.evaluate({characterId:1,visionId:-1,equipment:eq,quickSearch:true,jointAbilityBudget:1});
  assert.equal(best.canHeal,false);
  assert.ok(best.roleAlternatives?.some(alt=>alt.canHeal && alt.equippedSkillIds.includes(curePaid.id) && alt.equippedSkillIds.length===2),
    'roleAlternatives must refine to drop one offensive passive and keep the other when slots/AP are full');
});

test('C2.7: fixed-incoming defeats differentiate survival rounds and damage+support does not double-count support damage',()=>{
  const atk=native.skills.find(s=>s.id===401010);
  const fire=native.skills.find(s=>s.id===220010);
  const bravery=native.skills.find(s=>s.id===230100);
  const catalog={...native,skillRules:rules,
    characters:[
      {...native.characters[0],id:1,levelParamId:1,passiveIds:[],baseSkillEquipCost:100,
        stats:{HitPoint:500,MagicPoint:200,Attack:100,Intelligence:10,Defence:1,Mind:1,Agility:50}},
      {...native.characters[0],id:2,levelParamId:2,passiveIds:[],baseSkillEquipCost:100,
        stats:{HitPoint:1000,MagicPoint:200,Attack:100,Intelligence:10,Defence:1,Mind:1,Agility:50}},
    ],
    skills:[atk,fire,bravery],passives:[],effects:native.effects,equipment:[],visions:[],masterSkills:[],artifacts:[],
    statGrowth:{
      1:{rows:[{level:1,requiredExperience:0,adds:{},skillIds:[atk.id]}]},
      2:{rows:[{level:1,requiredExperience:0,adds:{},skillIds:[atk.id,bravery.id]}]},
    },
  };
  const eq={weaponId:-1,armorId:-1,accessoryIds:[],visionId:-1};
  const snap={characters:[
    {id:1,joinStatus:'Join',usable:true,experience:0,baseParameters:[],activeSkillIds:[atk.id],equippedSkillIds:[],equipment:eq},
    {id:2,joinStatus:'Join',usable:true,experience:0,baseParameters:[],activeSkillIds:[atk.id,bravery.id],equippedSkillIds:[],equipment:eq},
  ],inventory:[],resonances:[],party:[1,2],player:{difficulty:'Normal'}};
  const enemy={id:9,name:'Boss',level:1,stats:{MaxHitPoint:100000,MaxBreakPoint:1e9,Defence:10,Mind:10,Agility:0},resistances:{},passiveIds:[],skillIds:[]};

  // Part A: Fixed incomingDamage=200 over 4 rounds. HP 500 dies Round 3; HP 750 dies Round 4 -> Round 4 defeat MUST score higher durability than Round 3 defeat!
  const dying3=Battle.createModel(catalog,snap,enemy,{goals:['durability'],rounds:4,incomingMode:'fixed',incomingDamage:200}).evaluate({characterId:1,visionId:-1,equipment:eq});
  const snap750=structuredClone(snap);
  catalog.characters[0].stats.HitPoint=750;
  const dying4=Battle.createModel(catalog,snap750,enemy,{goals:['durability'],rounds:4,incomingMode:'fixed',incomingDamage:200}).evaluate({characterId:1,visionId:-1,equipment:eq});
  assert.ok(dying4.durability>dying3.durability && dying4.durability<0 && dying3.durability<0,
    `fixed-incoming defeats must rank by rounds survived (dying4=${dying4.durability}, dying3=${dying3.durability})`);

  // Part B: With goals:['damage','support'], support-driven damage must NOT double-count against equivalent direct damage!
  const noSupModel=Battle.createModel(catalog,snap,{...enemy},{goals:['damage','support'],partySize:2,rounds:2,incomingDamage:0});
  const weakMember={characterId:1,visionId:-1,equipment:eq,evaluation:noSupModel.evaluate({characterId:1,visionId:-1,equipment:eq,current:true})};
  const supporter={characterId:2,visionId:-1,equipment:eq,evaluation:noSupModel.evaluate({characterId:2,visionId:-1,equipment:eq,current:true})};
  const resWithSupport=noSupModel.evaluateParty([weakMember,supporter],{compareSupportPolicies:true});
  assert.equal(resWithSupport.score,resWithSupport.damage/enemy.stats.MaxHitPoint,
    'damage+support must not double-count support damage on top of total party damage');
});
