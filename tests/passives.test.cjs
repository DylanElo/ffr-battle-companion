const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const P=require('../docs/passives.js');
const catalog=JSON.parse(fs.readFileSync(path.join(__dirname,'../docs/data/catalog.json'),'utf8'));
const skillRules=JSON.parse(fs.readFileSync(path.join(__dirname,'../docs/skill-rules.json'),'utf8'));
const skill={id:400100,dmgType:'Physic',attr:'Ability',element:'None',parameterType:'HitPoint',parameterVariationType:'Decrease',calcType:'Physic'};
const context={skill,hpPercent:100,mpPercent:100,lbPercent:0,commandId:1,broken:false,critical:false,extraPhase:false,statusIds:[],targetStatusIds:[]};
const passiveFor=effectId=>catalog.passives.find(p=>p.effects.includes(effectId)).id;
test('Healing Magic adds eligible recovery instance factors in native single precision',()=>{
  const native={...catalog,skillRules},cure=catalog.skills.find(row=>row.name==='Cure');
  const setup={skill:cure};
  assert.equal(P.analyze(native,[1282],setup).modifiers.recoveryFactor,1.1000001430511475);
  assert.equal(P.analyze(native,[1283],setup).modifiers.recoveryFactor,1.2000000476837158);
  assert.equal(P.analyze(native,[1282,1283],setup).modifiers.recoveryFactor,1.3000001907348633);
  assert.equal(P.analyze(native,[1282,1282],setup).modifiers.recoveryFactor,1.1000001430511475);
  const two=P.analyze(native,[],{...setup,activeEffectIds:[1387,1387]});
  assert.equal(two.modifiers.recoveryFactor,1.200000286102295);
  assert.equal(two.damageFactor,1);
  for(const change of [{parameterType:'MagicPoint'},{parameterVariationType:'Decrease'},{attr:'Ability'},{calcType:'TargetMaxHPRatio'}]){
    assert.equal(P.analyze(native,[1283],{skill:{...cure,...change}}).modifiers.recoveryFactor,1);
  }
  assert.equal(P.analyze(native,[1283],{skill:{...cure,attr:'None',calcType:'Fixed'}}).modifiers.recoveryFactor,1.2000000476837158);
  assert.equal(P.analyze(catalog,[1283],setup).deferred.length,1);
  const effect=catalog.effects.find(e=>e.id===1387);
  assert.ok(P.decode({...effect,params:effect.params.map((n,i)=>i===1?1:n)}).unsupported);
  const weakened={...effect,params:effect.params.map((n,i)=>i===0?50:n)};
  assert.equal(P.analyze({...native,effects:[weakened]},[1282],setup).modifiers.recoveryFactor,1);
});
test('opening Haste needs a known battle round and a one-hit guard cannot become a permanent reduction',()=>{
  const noRound=P.analyze(catalog,[1292],{});
  assert.ok(noRound.deferred.some(r=>r.effectId===1007));
  assert.equal(noRound.modifiers.statPercent.Agility,undefined);
  assert.ok(P.analyze(catalog,[1292],{round:1}).modifiers.statPercent.Agility>0);
  assert.equal(P.analyze(catalog,[1292],{round:4}).modifiers.statPercent.Agility,undefined);
  const single=P.analyze(catalog,[1455],{round:1});
  assert.ok(single.deferred.some(r=>r.effectId===16139 && r.reason.includes('SkillEndReducedDamage')));
  assert.equal(single.modifiers.physicalReductionPercent,0);
});
test('Bulwark exposes one ally guard and its applied effect reduces both native damage types',()=>{
  const action=P.supportActions(catalog,[405080]).buffs.find(row=>row.effectId===16126);
  assert.equal(action.kind,'allReductionPercent');
  const active=P.analyze(catalog,[],{activeEffectIds:[16126]});
  assert.equal(active.modifiers.physicalReductionPercent,15);
  assert.equal(active.modifiers.magicReductionPercent,15);
  assert.deepEqual(active.terms.map(t=>t.kind),['physicalReductionPercent','magicReductionPercent']);
});
test('target and buff bonuses use actual nonnegative integer counts in both totals and explanation terms',()=>{
  for(const [id,field,percent] of [[1337,'targetCount',10],[1428,'buffCount',15]]){
    const setup={skill:{...context.skill,target:'Group'}};
    for(const count of [NaN,Infinity,-1,1.5,null,undefined]){
      const result=P.analyze(catalog,[id],{...setup,[field]:count});
      assert.equal(result.damageFactor,1);
      assert.ok(result.deferred.some(term=>term.reason.includes(field)));
    }
    const result=P.analyze(catalog,[id],{...setup,[field]:3});
    assert.equal(result.applied[0].value,3*percent);
    assert.equal(result.terms[0].value,3*percent);
    assert.equal(result.modifiers.damagePercent,3*percent);
  }
});
test('two copies of an inactive skill-scoped effect remain inactive',()=>{
  const inactive=P.analyze(catalog,[1436,1436],{skill:{id:401010}});
  assert.equal(inactive.modifiers.bonusPhaseChancePercent,0);
  assert.equal(inactive.inactive.length,2);
  assert.equal(inactive.deferred.length,0);
  const active=P.analyze(catalog,[1436,1436],{skill:{id:447400}});
  assert.equal(active.modifiers.bonusPhaseChancePercent,15);
  assert.equal(active.deferred.length,1);
});
test('empty native bonus-phase selector slots match no positive skill ID',()=>{
  // Getter 0x14514777C compares each of three slots; after three misses 0x14514778D returns zero.
  const effect=catalog.effects.find(row=>row.id===54104);
  const noSelectors={...effect,params:effect.params.map((value,i)=>i>=1 && i<=3?-1:value)};
  const modified={...catalog,effects:catalog.effects.map(row=>row.id===effect.id?noSelectors:row)};
  const result=P.analyze(modified,[1436],{skill:{id:447400}});
  assert.equal(result.modifiers.bonusPhaseChancePercent,0);
  assert.equal(result.inactive.length,1);
});
const nativeScionArea=require('./fixtures/native-scion-area.json');

test('Scion occurrence products match native getter/aggregate execution fixtures',()=>{
  for(const row of nativeScionArea.scion){
    const activeEffectIds=Array(row.instances).fill(19012);
    assert.equal(P.analyze(catalog,[],{...context,activeEffectIds}).modifiers.skillHistoryMultiplier,row.multiplier);
  }
});

test('Scion Sorceress scales both Skill Flow increments and its cap regardless of passive order',()=>{
  const ctx={...context,currentSkillIds:[1,2,3,4,5,6],skillHistory:[]};
  const a=P.analyze(catalog,[1464,1441],ctx),b=P.analyze(catalog,[1441,1464],ctx);
  assert.equal(a.modifiers.skillHistoryMultiplier,1.5000001192092896);
  assert.ok(Math.abs(a.modifiers.damagePercent-75)<.0001);
  assert.ok(Math.abs(a.modifiers.breakPercent-75)<.0001);
  assert.equal(a.modifiers.damagePercent,b.modifiers.damagePercent);
  const three=P.analyze(catalog,[1464,1441],{...ctx,currentSkillIds:[1,2,3]});
  assert.ok(Math.abs(three.modifiers.damagePercent-45)<.0001);
});

test('Scion multiplies known physical instances without duplicating ordinary semantic references',()=>{
  assert.equal(P.analyze(catalog,[1441,1441],context).modifiers.skillHistoryMultiplier,1.5000001192092896);
  const twice=P.analyze(catalog,[1441],{...context,passiveIdOccurrences:[1441,1441]});
  assert.equal(twice.modifiers.skillHistoryMultiplier,2.250000476837158);
  assert.equal(twice.deferred.length,0);
  assert.equal(P.analyze(catalog,[],{...context,activeEffectIds:[19012,19012]}).modifiers.skillHistoryMultiplier,2.250000476837158);
});

test('Area Effect Adept exposes an idempotent reduction bypass and delegates MP cost to the resource model',()=>{
  const result=P.analyze(catalog,[1351],context);
  assert.equal(result.modifiers.ignoreAreaReduction,true);
  assert.equal(result.damageFactor,1);
  assert.ok(result.deferred.some(effect=>effect.effectId===61001 && /separately/.test(effect.reason)));
  assert.ok(!result.unsupported.some(effect=>effect.effectId===61001));
  const twice=P.analyze(catalog,[],{...context,activeEffectIds:[19002,19002]});
  assert.equal(twice.modifiers.ignoreAreaReduction,true);
  assert.equal(twice.deferred.length,0);
});

test('Scion and area bypass reject unrecognized native parameter layouts',()=>{
  for(const id of [19012,19002]){
    const effect=catalog.effects.find(effect=>effect.id===id),params=effect.params.slice();params[4]=3;
    assert.ok(P.decode({...effect,params}).unsupported);
  }
});

test('only verified auto-MP recovery rows decode and stay deferred outside ActionBegin',()=>{
  for(const [id,kind,value] of [[1282,'mpRecoveryFlat',5],[1283,'mpRecoveryPercent',3],[1284,'mpRecoveryPercent',5]]){
    const effect=catalog.effects.find(effect=>effect.id===id),decoded=P.decode(effect);
    assert.equal(decoded.kind,kind);assert.equal(decoded.value,value);assert.equal(decoded.eventTiming,'ActionBegin');
    const result=P.analyze(catalog,[],{...context,activeEffectIds:[id]});
    assert.equal(result.applied.length,0);assert.match(result.deferred[0].reason,/ActionBegin/);
    const event=P.analyze(catalog,[],{...context,activeEffectIds:[id],eventTimings:['ActionBegin']});
    assert.equal(event.modifiers[kind],value);assert.equal(event.modifiers.damagePercent,0);
    assert.ok(P.decode({...effect,id:999999}).unsupported);
    assert.ok(P.decode({...effect,applyTiming:'DamageCalculation'}).unsupported);
    assert.ok(P.decode({...effect,params:effect.params.map((value,index)=>index===4?1:value)}).unsupported);
  }
});

test('native physical and magic damage passives filter by damage type and stack in one additive bucket',()=>{
  const physical=passiveFor(16001),magic=passiveFor(16011);
  const result=P.analyze(catalog,[physical,magic],context);
  assert.equal(result.modifiers.damagePercent,10);
  assert.equal(result.damageFactor,1.1);
  const both=P.analyze(catalog,[physical,passiveFor(16002)],context);
  assert.equal(both.modifiers.damagePercent,30);
  assert.equal(both.damageFactor,1.3);
  assert.notEqual(both.damageFactor,1.1*1.2);
});

test('passive counter and after-kill effects cannot be treated as permanent damage bonuses',()=>{
  const counter=P.analyze(catalog,[1408],context);
  assert.equal(counter.modifiers.breakPercent,0);
  assert.equal(counter.modifiers.element,'None');
  assert.equal(counter.deferred.length,2);
  const kill=P.analyze(catalog,[1438],context);
  assert.equal(kill.modifiers.breakPercent,0);
  assert.match(kill.deferred[0].reason,/OnDefeat/);
});

test('Power Stagger is conditional on target break even though its effect is a DamageMultiplier',()=>{
  assert.equal(P.analyze(catalog,[1385],context).damageFactor,1);
  assert.equal(P.analyze(catalog,[1385],{...context,broken:true}).damageFactor,1.35);
});

test('critical physical damage bonus is absent on a noncritical hit and included on critical',()=>{
  const id=passiveFor(12928);
  assert.equal(P.analyze(catalog,[id],context).damageFactor,1);
  assert.equal(P.analyze(catalog,[id],{...context,critical:true}).damageFactor,1.4);
});

test('HP/MP/speed percentages come from native parameter enum, not descriptions',()=>{
  const hp=P.analyze(catalog,[passiveFor(16301)],context);
  assert.equal(hp.modifiers.statPercent.HitPoint,10);
  const mp=P.analyze(catalog,[passiveFor(16401)],context);
  assert.equal(mp.modifiers.statPercent.MagicPoint,10);
  const speed=P.analyze(catalog,[passiveFor(1403)],context);
  assert.equal(speed.modifiers.statPercent.Agility,20);
});

test('native elemental resistance priority selects absorption over half damage',()=>{
  const half=passiveFor(1276);
  const windAbsorb=catalog.passives.find(p=>p.effects.some(id=>{const e=catalog.effects.find(e=>e.id===id);return e?.type==='AddElementResistance' && e.params[0]===3 && e.params[1]===4;}));
  assert.equal(P.analyze(catalog,[half],context).modifiers.resistances.Wind,'Halved');
  if(windAbsorb)assert.equal(P.analyze(catalog,[half,windAbsorb.id],context).modifiers.resistances.Wind,'Absorb');
});

test('none-only imbue enables matching elemental bonus without changing an already elemental skill',()=>{
  const imbue=passiveFor(40202),boost=passiveFor(12955);
  const result=P.analyze(catalog,[boost,imbue],context);
  assert.equal(result.modifiers.element,'Fire');
  assert.equal(result.modifiers.elementDamagePercent,20);
  const ice=P.analyze(catalog,[boost,imbue],{...context,skill:{...skill,element:'Ice'}});
  assert.equal(ice.modifiers.element,'Ice');
  assert.equal(ice.modifiers.elementDamagePercent,0);
});

test('conflicting imbues and missing conditional inputs are reported rather than silently applied',()=>{
  const conflicting=P.analyze(catalog,[passiveFor(40202),passiveFor(40203)],context);
  assert.equal(conflicting.elementAmbiguous,true);
  assert.equal(conflicting.modifiers.element,'None');
  assert.equal(conflicting.complete,false);
  const hpConditional=passiveFor(12924);
  const missing=P.analyze(catalog,[hpConditional],{skill});
  assert.equal(missing.damageFactor,1);
  assert.match(missing.deferred[0].reason,/hpPercent/);
});

test('elemental break bonus is never included in normal HP damage',()=>{
  const result=P.analyze(catalog,[passiveFor(15141)],{...context,skill:{...skill,element:'Thunder'}});
  assert.equal(result.modifiers.elementDamagePercent,0);
  assert.equal(result.modifiers.elementBreakPercent,30);
  assert.equal(result.damageFactor,1);
  assert.equal(result.breakFactor,1.3);
});

test('probabilistic and non-self party effects stay out of deterministic modifiers',()=>{
  const party=P.analyze(catalog,[1391],context);
  assert.equal(party.applied.length,0);
  assert.match(party.deferred[0].reason,/Non-self/);
  const effect={...catalog.effects.find(e=>e.id===16001),id:999999,prob:50};
  const p={id:999999,name:'fixture',effects:[999999],effectBundles:[{effectId:999999,TargetType:'Self',targetRelation:'Friendlies',passiveSkillAddTiming:'SpawnUnit',conditionData:{Condition:'None'}}]};
  const result=P.analyze({...catalog,effects:[effect],passives:[p]},[p.id],context);
  assert.equal(result.damageFactor,1);
  assert.match(result.deferred[0].reason,/Random/);
});

test('every current native passive produces finite supported modifiers or an explicit exclusion',()=>{
  for(const passive of catalog.passives){
    const result=P.analyze(catalog,[passive.id],context);
    assert.ok(Number.isFinite(result.damageFactor),`Damage factor for ${passive.id}`);
    assert.ok(Number.isFinite(result.breakFactor),`Break factor for ${passive.id}`);
    assert.equal(result.coverage.effects,result.applied.length+result.inactive.length+result.deferred.length+result.unsupported.length,`Coverage accounting ${passive.id}`);
  }
});

test('support actions retain real enemy/friendly scope, duration and multi-action restrictions',()=>{
  const actions=P.supportActions(catalog,[230080,400650,400730]);
  const deprotect=actions.debuffs.find(a=>a.effectId===19054);
  assert.equal(deprotect.parameter,'Defence');
  assert.equal(deprotect.value,-30);
  assert.equal(deprotect.duration,5);
  assert.equal(deprotect.rootRelation,'Enemies');
  assert.equal(actions.multiActions.find(a=>a.skillId===400650).mpCost,40);
  assert.equal(actions.multiActions.find(a=>a.skillId===400730).scope,'blackWhiteMagic');
  assert.equal(actions.multiActions.find(a=>a.skillId===400730).verifiedRestrictions,false);
});

test('already-applied party buffs join the same native bucket as passive damage bonuses',()=>{
  const result=P.analyze(catalog,[passiveFor(16001)],{...context,activeEffectIds:[16101]});
  assert.equal(result.modifiers.damagePercent,60);
  assert.equal(result.damageFactor,1.6);
  assert.equal(result.applied.find(t=>t.effectId===16101).source,'activeEffect');
  const debuff=P.analyze(catalog,[],{...context,activeEffectIds:[19054]});
  assert.equal(debuff.modifiers.statPercent.Defence,-30);
});

test('distinct active DamageMultiplier instances with identical IDs sum in the native bucket',()=>{
  const ultima=catalog.skills.find(s=>s.id===220340);
  const result=P.analyze(catalog,[],{...context,skill:ultima,activeEffectIds:[16011,16011]});
  assert.equal(result.modifiers.damagePercent,20);
  assert.equal(result.damageFactor,1.2);
  assert.equal(result.applied.filter(t=>t.effectId===16011).length,2);
  assert.equal(result.deferred.length,0);
  assert.equal(result.coverage.effects,2);
  assert.equal(result.identicalEffectStackingVerified,false,'Other effect-type stacking remains unverified');
});

test('active DamageMultiplier copies still require matching type, conditions, layout and activation',()=>{
  const inactive=P.analyze(catalog,[],{...context,activeEffectIds:[16011,16011]});
  assert.equal(inactive.damageFactor,1);
  assert.equal(inactive.applied.length,0);
  const missing=P.analyze(catalog,[],{skill,activeEffectIds:[12924,12924]});
  assert.equal(missing.damageFactor,1);
  assert.ok(missing.deferred.some(t=>/hpPercent/.test(t.reason)));
  for(const overrides of [{activationProbability:50},{params:[10]}]){
    const effect={...catalog.effects.find(e=>e.id===16001),...overrides};
    const excluded=P.analyze({...catalog,effects:[effect]},[],{...context,activeEffectIds:[16001,16001]});
    assert.equal(excluded.damageFactor,1);
    assert.equal(excluded.applied.length,0);
    assert.equal(excluded.deferred.length+excluded.unsupported.length,2);
  }
});

test('other identical active effects and repeated semantic passive references remain conservative',()=>{
  const stat=P.analyze(catalog,[],{...context,activeEffectIds:[16301,16301]});
  assert.equal(stat.modifiers.statPercent.HitPoint,10);
  assert.match(stat.deferred[0].reason,/identical-effect stacking has not been verified/);
  const magic=passiveFor(16011),ultima=catalog.skills.find(s=>s.id===220340);
  const references=P.analyze(catalog,[magic,magic],{...context,skill:ultima});
  assert.equal(references.damageFactor,1.1);
  assert.match(references.deferred[0].reason,/Duplicate native effect/);
});

test('fresh native state rules exclude story-only finishers and wrong-form actions',()=>{
  const get=id=>catalog.skills.find(s=>s.id===id);
  const normal={demonForm:false,extraPhase:false,awakeningPower:false,hasEscaped:false,lbPercent:0};
  assert.equal(P.skillEligibility(get(401300),normal,skillRules).eligible,false);
  assert.match(P.skillEligibility(get(401300),normal,skillRules).deferred[0],/DivineRadiance/);
  assert.equal(P.skillEligibility(get(408150),normal,skillRules).eligible,false);
  assert.equal(P.skillEligibility(get(408150),{...normal,demonForm:true},skillRules).eligible,true);
  assert.equal(P.skillEligibility(get(408090),{...normal,demonForm:true},skillRules).eligible,false);
  assert.equal(P.skillEligibility(get(404080),normal,skillRules).eligible,false);
  assert.equal(P.skillEligibility(get(404080),{...normal,validatedUsableSkillIds:[404080]},skillRules).eligible,true);
});

test('native wrapper exclusions and selector attributes are enforced without extrapolating nesting',()=>{
  const get=id=>catalog.skills.find(s=>s.id===id),normal={demonForm:false,extraPhase:false,awakeningPower:false,hasEscaped:false,lbPercent:0};
  assert.equal(P.skillEligibility(get(400650),{...normal,selectorId:400650},skillRules).eligible,false);
  assert.equal(P.skillEligibility(get(220010),{...normal,selectorId:400730},skillRules).eligible,true);
  assert.equal(P.skillEligibility(get(446000),{...normal,selectorId:400730},skillRules).eligible,false);
  assert.equal(P.skillEligibility(get(220010),{...normal,selectorId:400710},skillRules).eligible,false);
  assert.equal(P.skillEligibility(get(401140),{...normal,extraPhase:true},skillRules).eligible,false);
});

test('native damage calculation flags prevent fixed damage receiving regular damage modifiers',()=>{
  assert.equal(skillRules.damageCalc.Fixed.doCalcSkillDamage,false);
  assert.equal(skillRules.damageCalc.Fixed.doCalcElement,false);
  assert.equal(skillRules.damageCalc.Fixed.doCalcCritical,false);
  assert.equal(skillRules.damageCalc.Fixed.doCalcSkillEffect,false);
  assert.equal(skillRules.damageCalc.Physic.doCalcSkillDamage,true);
  assert.ok(skillRules.provenance.every(p=>p.currentGameExtract && p.matchesHistoricalSnapshot));
});

test('Decimating Attacks scales with targets on area attacks only; Tip-Top Shape scales with buffs',()=>{
  const catalog=require('../docs/data/catalog.json'),P=require('../docs/passives.js');
  const area={id:1,target:'Group',attr:'Magic',dmgType:'Magic',element:'None'},single={...area,target:'Single'};
  assert.equal(P.analyze(catalog,[1337],{skill:area,targetCount:3}).modifiers.damagePercent,30);
  assert.equal(P.analyze(catalog,[1337],{skill:single,targetCount:3}).modifiers.damagePercent,0);
  assert.equal(P.analyze(catalog,[1428],{skill:area,buffCount:0}).modifiers.damagePercent,0);
  assert.equal(P.analyze(catalog,[1428],{skill:area,buffCount:2}).modifiers.damagePercent,30);
});

test('Limit Burst power scales by level: native adds 100/p0 per level to the coefficient scale',()=>{
  const catalog=require('../docs/data/catalog.json'),P=require('../docs/passives.js');
  const skill=catalog.skills.find(s=>s.id===401040);
  const r=P.analyze(catalog,[],{skill,activeEffectIds:[12966],broken:false});
  assert.equal(r.modifiers.coefficientPerLevel,100/1500);
});
