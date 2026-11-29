const test=require('node:test');
const assert=require('node:assert/strict');
const Battle=require('../docs/battle.js');
const Threat=require('../docs/boss-threat.js');
const source=require('../docs/data/catalog.json');
const hydra=source.enemies.find(enemy=>enemy.id===206);
const skills=new Map(source.skills.map(s=>[s.id,s]));
const attack=401010,earrings=12006;

function forecast(enemy,accessories=[],options={}){
  const equipment={weaponId:-1,armorId:-1,accessoryIds:accessories,visionId:-1};
  const character=source.characters.find(c=>c.id===1001);
  const growth=source.statGrowth[character.levelParamId].rows.filter(row=>row.level<=(options.characterLevel ?? 55));
  const snapshot={player:{difficulty:'Normal'},party:[1001],resonances:[],inventory:[{id:earrings,quantity:1}],
    characters:[{id:1001,usable:true,joinStatus:'Join',experience:growth.reduce((sum,row)=>sum+row.requiredExperience,0),
      baseParameters:[],activeSkillIds:[attack],equippedSkillIds:[],equipment}]};
  const catalog={...source,skills:[...new Set([attack,...enemy.skillIds])].map(id=>skills.get(id)).filter(Boolean)};
  const model=Battle.createModel(catalog,snapshot,enemy,{actionId:attack,goals:['durability'],rounds:4,includeSupportOptions:false,...options});
  const result=model.evaluate({characterId:1001,visionId:-1,equipment,equippedSkillIds:[]});
  assert.equal(result.valid,true,result.reason);
  return {result,scenario:model.scenario};
}

test('Fire Hydra alternates the two authored weight pools; named moves removed from the encounter stay removed',()=>{
  const profile=Threat.profile(hydra,skills);
  assert.deepEqual(profile.pools,[
    [{id:500020,share:.6},{id:501050,share:.25},{id:500340,share:.15}],
    [{id:500020,share:.3},{id:250020,share:.4},{id:500340,share:.3}],
  ]);
  for(let sample=0;sample<16;sample++){
    assert.notEqual(Threat.choose(profile,1,sample).id,250020);
    assert.notEqual(Threat.choose(profile,2,sample).id,501050);
  }
  assert.deepEqual(Threat.profile({...hydra,aiId:-1,skillIds:[]},skills).skills,[]);
});

test('stock Resist Fire gear improves survival against real Fire Hydra and has no advantage against its physical-only moves',()=>{
  const plain=forecast(hydra),resisted=forecast(hydra,[earrings]);
  assert.equal(plain.scenario.incomingMode,'boss');
  assert.ok(resisted.result.remainingHp>plain.result.remainingHp);
  assert.ok(resisted.result.score>plain.result.score);
  const physical={...hydra,skillIds:[500020,501050]};
  assert.equal(forecast(physical,[earrings]).result.remainingHp,forecast(physical).result.remainingHp);
  const stripped=forecast({...hydra,aiId:-1,skillIds:[]});
  assert.equal(stripped.result.remainingHp,stripped.result.stats.MaxHitPoint);
  assert.ok(stripped.result.remainingHp>plain.result.remainingHp);
  assert.ok(plain.result.resourceEvents.some(e=>e.kind==='incoming' && hydra.skillIds.includes(e.bossSkillId)));
});

test('explicit fixed hits preserve the configured post-defense amount against alternate bosses and gear',()=>{
  for(const boss of [hydra,{...hydra,aiId:-1,skillIds:[]}]){
    const f=forecast(boss,[earrings],{incomingDamage:40,incomingType:'Magic',rounds:2});
    assert.equal(f.scenario.incomingMode,'fixed');
    assert.equal(f.result.remainingHp,f.result.stats.MaxHitPoint-80);
  }
});

test('two certain first-round defeats rank by the fraction of the lethal hit survived',()=>{
  const nuke={...hydra,level:99,stats:{...hydra.stats,Intelligence:99999},skillIds:[250020]};
  const low={rounds:1,characterLevel:12};
  const bare=forecast(nuke,[],low).result,protectedMember=forecast(nuke,[earrings],low).result;
  assert.equal(bare.remainingHp,0);
  assert.equal(protectedMember.remainingHp,0);
  assert.ok(protectedMember.survivalProgress>bare.survivalProgress);
  assert.ok(protectedMember.score>bare.score);
});
const indexes=Object.fromEntries(['skills','effects','passives'].map(key=>[key,new Map(source[key].map(row=>[row.id,row]))]));
test('all 234 stock boss flags resolve to native pools and permanent extra selections',()=>{
  const profiles=source.enemies.filter(e=>e.isBoss).map(e=>Threat.profile(e,skills,indexes));
  assert.equal(profiles.length,234);
  assert.ok(profiles.every(p=>p.aiSource==='unit' && p.skills.length>0));
  assert.deepEqual([1,2,3,5].map(n=>profiles.filter(p=>p.selections===n).length),[88,116,28,2]);
  assert.equal(profiles.filter(p=>p.statusThreats.length>0).length,192);
  assert.equal(Threat.profile({...hydra,passiveIds:[]},skills,indexes).selections,1);
  assert.ok(profiles.some(p=>p.statusThreats.some(t=>t.skillName==='Sandstorm' && t.status==='Blind' && t.baseChance===30)));
  const maybeAttack=forecast(hydra,[],{rounds:1}).result.resourceEvents.filter(e=>e.kind==='incoming');
  assert.deepEqual(maybeAttack.map(e=>e.bossSelection),[1,2]);
});

test('a weighted support action or missing skill consumes its native draw',()=>{
  const profile=id=>Threat.profile(source.enemies.find(enemy=>enemy.id===id),skills,indexes);
  const umbra=profile(400),minituar=profile(39);
  assert.deepEqual(umbra.skills.map(move=>[move.name,move.share]),[['Hack',.5]]);
  assert.deepEqual(umbra.otherWeightedSkills.map(move=>[move.name,move.share]),[['Seal of Conviction',.5]]);
  assert.ok(Array.from({length:12},(_,sample)=>Threat.choose(umbra,1,sample)).some(move=>move===null));
  assert.deepEqual(minituar.otherWeightedSkills,[{id:500000,name:'Unknown skill #500000',missing:true,share:.5}]);
  assert.equal(minituar.skills.reduce((sum,move)=>sum+move.share,0),.5);
  assert.equal(source.enemies.every(enemy=>Threat.profile(enemy,skills).aiSource==='unit'),true);
});

test('script-only and support-only units never promote their fallback attack into a weighted draw',()=>{
  const profile=id=>Threat.profile(source.enemies.find(enemy=>enemy.id===id),skills,indexes);
  for(const id of [2002,2088]){
    const scripted=profile(id);
    assert.deepEqual(scripted.skills,[]);assert.deepEqual(scripted.pools,[]);
    assert.ok(scripted.scriptedSkills.length);assert.equal(Threat.choose(scripted,1,0),null);
  }
  const pot=profile(299);
  assert.deepEqual(pot.skills,[]);assert.deepEqual(pot.otherWeightedSkills.map(move=>[move.name,move.share]),[['Gimme an ether!',1]]);
  assert.equal(Threat.choose(pot,1,0),null);
});

test('old catalogs keep their recorded stock pools and custom move-only imports retain their equal-weight estimate',()=>{
  const {ai,...old}=hydra;
  assert.equal(Threat.profile(old,skills).aiSource,'legacy');
  assert.deepEqual(Threat.profile(old,skills).pools,Threat.profile(hydra,skills).pools);
  const custom=Threat.profile({...old,id:999000,skillIds:[500020,250020]},skills);
  assert.equal(custom.aiSource,'listed');
  assert.deepEqual(custom.skills.map(move=>move.share),[.5,.5]);
});

test('an encounter’s native First Strike schedules its opening hit before a faster breaker',()=>{
  const aether=source.enemies.find(enemy=>enemy.id===2063);
  assert.ok(aether.passiveIds.includes(1049));
  const onlyAttack=aether.ai.pools.flat().find(([id,weight])=>weight>0 && skills.get(id)?.calcType==='Physic')[0];
  const slow={...aether,level:1,skillIds:[onlyAttack],stats:{...aether.stats,MaxBreakPoint:1,Agility:0,Attack:5}};
  const attacks=enemy=>forecast(enemy,[],{rounds:2}).result.resourceEvents.filter(event=>event.kind==='incoming');
  assert.deepEqual(attacks(slow).map(event=>event.round),[1]);
  assert.deepEqual(attacks({...slow,passiveIds:[]}),[]);
});

test('Shaula and Vindemiatrix take the native third and fifth selections when they survive unstaggered',()=>{
  for(const [id,skillId,expected] of [[472,502600,[1,2,3]],[491,255110,[1,2,3,4,5]]]){
    const unit=source.enemies.find(enemy=>enemy.id===id);
    const enemy={...unit,level:1,skillIds:[skillId],stats:{...unit.stats,MaxBreakPoint:999999,Attack:1,Intelligence:1,Mind:1,Agility:1200}};
    const events=forecast(enemy,[],{rounds:1}).result.resourceEvents.filter(event=>event.kind==='incoming');
    assert.deepEqual(events.map(event=>event.bossSelection),expected);
  }
});
