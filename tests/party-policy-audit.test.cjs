const test=require('node:test'),assert=require('node:assert/strict');
const B=require('../docs/battle.js'),native=require('../docs/data/catalog.json'),rules=require('../docs/skill-rules.json');
function fixture(units,options={}){
  const base=native.skills.find(s=>s.id===401010);
  const skills=new Map(),passives=new Map();
  const characters=units.map((unit,index)=>{
    const id=index+1;
    const attack={...base,id:910000+id,name:'Attack '+id,criticalHitRate:0,breakDmg:0,cost:0,mag:10,...unit.attack};
    skills.set(attack.id,attack);
    for(const source of unit.skills || []){
      const skill=typeof source==='number'?native.skills.find(s=>s.id===source):source;
      skills.set(skill.id,skill);
    }
    for(const p of unit.passives || [])passives.set(p.id,p);
    return {id,name:'Unit '+id,levelParamId:id,passiveIds:[],baseSkillEquipCost:500,
      stats:{HitPoint:500,MagicPoint:300,Attack:100,Intelligence:100,Mind:10,Defence:10,Agility:unit.agility ?? (1000/(index+1)),...unit.stats}};
  });
  const people=characters.map((c,i)=>({id:c.id,experience:0,joinStatus:'Join',usable:true,baseParameters:[],
    activeSkillIds:[910000+c.id,...(units[i].skills || []).map(s=>s.id || s)],equippedSkillIds:Array(8).fill(-1),equipment:{weaponId:-1,armorId:-1,accessoryIds:[],visionId:-1}}));
  const catalog={...native,skillRules:rules,characters,skills:[...skills.values()],passives:[...passives.values()],equipment:[],visions:[],masterSkills:[],artifacts:[],
    statGrowth:Object.fromEntries(characters.map((c,i)=>[c.id,{rows:[{level:1,requiredExperience:0,adds:{},skillIds:(units[i].passives || []).map(p=>p.id)}]}]))};
  const snapshot={characters:people,inventory:[],resonances:[],party:people.map(s=>s.id),player:{difficulty:'Normal'}};
  const enemy={id:77,name:'Target',level:1,stats:{MaxHitPoint:100000,MaxBreakPoint:1e9,Defence:1,Mind:1,Agility:0},resistances:{},passiveIds:[]};
  const model=B.createModel(catalog,snapshot,enemy,{partySize:people.length,rounds:4,goals:['damage'],...options});
  const input=i=>({characterId:i+1,visionId:-1,equipment:people[i].equipment});
  const members=people.map((person,i)=>({...input(i),evaluation:model.evaluate(input(i))}));
  return {model,input,members};
}
test('full joint search reserves a bounded opportunity for Focus after refining ordinary attacks on a developed kit',()=>{
  const base=native.passives.find(p=>p.id===1004);
  const passives=Array.from({length:15},(_,i)=>({...base,id:930000+i,name:'Idle '+i,effects:[],effectBundles:[],equipCost:0}));
  const f=fixture([{skills:[400460],passives,attack:{cost:30,mag:100},stats:{MagicPoint:60}}],{partySize:4,jointOptimization:true});
  const result=f.members[0].evaluation;
  assert.ok(result.turn.rotationTurns?.some(turn=>turn.leaves.some(l=>l.skillId===400460)));
});
test('quick action verification compares four scored finalists on full fight samples when the deadline permits',()=>{
  const base=native.skills.find(s=>s.id===401010);
  const skills=[1,2,3,4].map(n=>({...base,id:940000+n,mag:n*25,cost:0}));
  const f=fixture([{skills}],{jointOptimization:true});
  const result=f.model.evaluate({...f.input(0),quickSearch:true,jointAbilityBudget:8});
  assert.equal(result.quickVerifiedCandidates,4);
});
test('different party members can combine paid group protection and healing in the same fight',()=>{
  const heal={...native.skills.find(s=>s.id===210010),id:950010,target:'Group',mag:200,calcType:'Fixed'};
  const guard={...native.skills.find(s=>s.id===230040),id:950020,target:'Group'};
  const f=fixture([{skills:[heal]},{skills:[guard]},{attack:{mag:100}}],{goals:['durability'],incomingDamage:150});
  const result=f.model.evaluateParty(f.members);
  assert.ok(result.resourceEvents[1].some(e=>e.kind==='ally-heal'));
  assert.ok(result.resourceEvents[2].some(e=>e.kind==='ally-protection'));
});
test('a slower Bravery caster pays once for the buff and a faster attacker retains it in the next round',()=>{
  const f=fixture([{skills:[230100],agility:1,attack:{mag:1}},{agility:990,attack:{mag:300}}],{goals:['damage'],rounds:3});
  const result=f.model.evaluateParty(f.members);
  assert.ok(result.supportUsed);
  const paid=result.resourceEvents[1].filter(e=>e.skillId===230100);
  assert.equal(paid.length,1);assert.equal(paid[0].mpCost,6);
  const attacks=result.resourceEvents[2].filter(e=>e.skillId===910002 && e.phase==='normal');
  assert.equal(attacks.length,3);
  assert.ok(attacks[1].damage>attacks[0].damage*1.4);
  assert.equal(attacks[2].damage,attacks[1].damage);
});
test('a legal self heal can save its caster and one point of chip does not displace a normal attack',()=>{
  const heal={...native.skills.find(s=>s.id===210010),id:950010,calcType:'Fixed',mag:200};
  const f=fixture([{skills:[heal],stats:{HitPoint:101}},{stats:{HitPoint:600}}],{goals:['durability'],incomingDamage:60,rounds:2});
  const result=f.model.evaluateParty(f.members);
  assert.ok(result.resourceEvents[1].some(e=>e.kind==='ally-heal' && e.targets.some(t=>t.characterId===1 && t.healed>0)));
  const chip=fixture([{skills:[heal]},{stats:{HitPoint:600}}],{goals:['durability'],incomingDamage:1,rounds:2});
  assert.equal(chip.model.evaluateParty(chip.members).resourceEvents[1].filter(e=>e.kind==='ally-heal').length,0);
});
test('a lasting party buff also raises a faster recipient’s round-two Limit Burst',()=>{
  const base=native.skills.find(s=>s.id===401010);
  const burst={...base,id:950101,name:'Physical burst',attr:'LimitBurst',hasUnit:'Unit 2',cost:10,mag:500,criticalHitRate:0,breakDmg:0};
  const f=fixture([{skills:[230100],agility:1,attack:{mag:1}},{agility:990,attack:{mag:50},skills:[burst]}],
    {goals:['damage'],rounds:2,incomingDamage:100});
  const supported=f.model.evaluateParty(f.members),plain=f.model.evaluateParty(f.members,{compareSupportPolicies:false});
  const lb=result=>result.resourceEvents[2].find(e=>e.kind==='limit' && e.skillId===burst.id);
  assert.equal(lb(supported).round,2);
  assert.equal(lb(plain).round,2);
  assert.ok(lb(supported).damage>lb(plain).damage*1.4);
});
test('a single dual-role caster can protect its party once and spend a later normal command healing',()=>{
  const heal={...native.skills.find(s=>s.id===210010),id:950030,target:'Group',mag:180,calcType:'Fixed'};
  const guard={...native.skills.find(s=>s.id===230040),id:950040,target:'Group'};
  const f=fixture([{skills:[heal,guard]},{attack:{mag:100}}],{goals:['durability'],incomingDamage:150});
  const result=f.model.evaluateParty(f.members),casts=result.resourceEvents[1].filter(e=>['ally-heal','ally-protection'].includes(e.kind));
  assert.equal(new Set(casts.map(e=>e.kind)).size,2);
  assert.equal(new Set(casts.map(e=>e.round)).size,casts.length);
});
test('a caller and a healer can act on the same team and the recipient still pays for Additional',()=>{
  const heal={...native.skills.find(s=>s.id===210010),id:950030,target:'Group',mag:200,calcType:'Fixed'};
  const f=fixture([{skills:[401140],attack:{mag:1}},{skills:[heal],attack:{mag:1}},{attack:{mag:300,cost:3}}],
    {goals:['damage','durability'],incomingDamage:120});
  const result=f.model.evaluateParty(f.members);
  assert.ok(result.supportPolicies.some(p=>p.kind==='bonusPhase' && p.targetIds.includes(3)));
  assert.ok(result.supportPolicies.some(p=>p.kind==='healer' && p.characterId===2));
  assert.ok(result.resourceEvents[2].some(e=>e.kind==='ally-heal' && e.mpCost>0));
  assert.ok(result.resourceEvents[3].some(e=>e.phase==='additional' && e.mpCost===3));
});
test('bounded assignment and party support comparison report real work without changing their scores',()=>{
  const f=fixture([{skills:[230100],attack:{mag:1}},{attack:{mag:300}}],{goals:['damage'],jointOptimization:true});
  const before=f.model.evaluate(f.input(0)),party=f.model.evaluateParty(f.members);
  const now=Date.now,memberProgress=[],partyProgress=[];let clock=0;
  try{
    Date.now=()=>clock+=300;
    const checked=f.model.evaluate({...f.input(0),onSearchProgress:p=>memberProgress.push(p)});
    assert.equal(checked.score,before.score);assert.deepEqual(checked.equippedSkillIds,before.equippedSkillIds);
    const full=f.model.evaluateParty(f.members,{onSearchProgress:p=>partyProgress.push(p)});
    assert.equal(full.score,party.score);assert.deepEqual(full.supportPolicies,party.supportPolicies);
  }finally{Date.now=now;}
  assert.ok(memberProgress.some(p=>p.stage==='ability packages'));
  assert.ok(memberProgress.some(p=>p.stage==='fight samples' && p.total>=1 && p.round>=1 && p.round<=p.totalRounds));
  assert.ok(partyProgress.some(p=>p.stage==='support policies' && p.total>=1));
  assert.ok(partyProgress.some(p=>p.stage==='fight samples' && p.checked<p.total && p.round>=1));
  assert.ok([...memberProgress,...partyProgress].every(p=>p.checked>=0 && (p.total===null || p.checked<=p.total)));
});
