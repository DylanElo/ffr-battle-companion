(function(root) {
  'use strict';
  const C = typeof module !== 'undefined' ? require('./core.js') : root.Companion;
  const positive = value => Number.isInteger(Number(value)) && Number(value) > 0;
  const sameIds = (a,b) => Array.isArray(a) && Array.isArray(b) && a.length===b.length && a.every((id,i)=>id===b[i]);
  const keyOf = equipment => [equipment.weaponId, equipment.armorId, ...equipment.accessoryIds].join(',');
  // Completed builds use the same tie rule in search, previews and final results.
  const compareCandidates = (a,b) => b.score-a.score ||
    (Number(b.evaluation?.tieBreakDamage)||0)-(Number(a.evaluation?.tieBreakDamage)||0) ||
    (Number(a.evaluation?.skillCost)||0)-(Number(b.evaluation?.skillCost)||0) ||
    C.equipmentIds(b.equipment || {}).length-C.equipmentIds(a.equipment || {}).length ||
    (Number(b.evaluation?.durability)||0)-(Number(a.evaluation?.durability)||0) ||
    String(a.key || '').localeCompare(String(b.key || ''));
  const countsOf = ids => {
    const counts = new Map();
    for (const id of ids.filter(positive).map(Number)) counts.set(id,(counts.get(id)||0)+1);
    return counts;
  };
  function inventory(snapshot) {
    return C.stock(snapshot,0,{},false);
  }
  function fits(equipment, available) {
    return [...countsOf(C.equipmentIds(equipment))].every(([id,n])=>(available.get(id)||0)>=n);
  }
  function reserveOutside(snapshot, selected, available) {
    const result = new Map(available);
    for (const person of snapshot.characters || []) if (C.joined(person) && !selected.includes(person.id))
      for (const id of C.equipmentIds(person.equipment)) result.set(id,Math.max(0,(result.get(id)||0)-1));
    return result;
  }
  function rolesOf(evaluation) {
    const roles = new Set(evaluation.roles || []);
    if (evaluation.canHeal) roles.add('healer');
    if (evaluation.canProtect) roles.add('protector');
    if (Number(evaluation.breakDamage)>0) roles.add('breaker');
    if (evaluation.canSupport || Number(evaluation.supportScore)>0) roles.add('support');
    return [...roles];
  }
  const assignmentKey=m=>[m.characterId,m.visionId,m.equipment.weaponId,m.equipment.armorId,...m.equipment.accessoryIds,
    'paid',...(m.evaluation.equippedSkillIds || []),'roles',...m.roles.slice().sort(),'action',m.evaluation.skillId].join(':');
  const comparePartyScores=(a,b)=>(b.coverage || 0)-(a.coverage || 0) || b.score-a.score ||
    (b.evaluation?.tieBreakDamage || 0)-(a.evaluation?.tieBreakDamage || 0);
  function requestedStatusKeys(requests,characterId,evaluation) {
    const keys=[];
    for(const [id,statuses] of requests){
      for(const status of statuses){
        if((evaluation.effectProviders || []).some(source=>source.status===status && !source.blockedReason &&
          (source.rootTarget!=='Self' || Number(id)===characterId)))keys.push(id+'/'+status);
      }
    }
    return keys;
  }
  function defaults(options) {
    return {partySize:4,maxResults:3,maxEvaluations:120000,perLoadoutBudget:2500,
      candidatesPerVision:6,beamWidth:120,minHealers:0,minProtectors:0,
      reserveNonParty:false,...options};
  }
  // Party simulations while searching use the first few of their reproducible paths; every party shown is re-scored on all of them.
  const QUICK_SAMPLES = 4;
  function stateFor(options) {
    return {evaluations:0,partyEvaluations:0,cache:new Map(),routeCaches:new WeakMap(),truncated:false,reasons:new Set(),
      started:Date.now(),options};
  }
  function stopped(state) {
    const {options} = state;
    const partyCap = Math.max(64, Math.floor(options.maxEvaluations / 2));
    const reason = state.evaluations>=options.maxEvaluations?'evaluation budget':
      (state.partyEvaluations||0)>=partyCap?'party evaluation budget':
      state.expired?.()?'time budget':'';
    if (reason) { state.truncated=true;state.reasons.add(reason);return true; }
    return false;
  }
  function evaluateOne(state, callbacks, characterId, visionId, equipment, baseline=false, abilitySeed, evalOptions=state.options) {
    const locks=evalOptions.locks?.skillIds?.length?evalOptions.locks.skillIds.join(','):'';
    const key = `${characterId}:${visionId}:${keyOf(equipment)}`;
    if(abilitySeed && !state.routeCaches.has(abilitySeed))state.routeCaches.set(abilitySeed,new Map());
    const cache=abilitySeed?state.routeCaches.get(abilitySeed):state.cache;
    const mode=evalOptions.jointOptimization?(baseline?':seed':':scored'):':fixed';
    const cacheKey=`${key}${mode}${callbacks.quickSearch?':quick':''}${locks?`:pins=${locks}`:''}`;
    const cached=cache.get(cacheKey);
    if (cache.has(cacheKey)) return cached;
    if (stopped(state) && !(baseline && state.evaluations===0 && evalOptions.maxEvaluations>0)) return cached || null;
    state.evaluations++;
    const args={characterId,visionId,equipment,enemy:callbacks.enemy,options:evalOptions,
      // Establish a legal incumbent with a finite seed allowance before the full combination passes.
      ...(baseline?{jointAbilityBudget:4}:{}),
      ...(locks?{lockedSkillIds:evalOptions.locks.skillIds}:{})};
    const evaluation=abilitySeed?callbacks.evaluateGear(args,abilitySeed):callbacks.evaluate(args);
    callbacks.evaluationDone?.(state.evaluations,visionId);
    if (!evaluation || evaluation.valid===false || !Number.isFinite(Number(evaluation.score))) {
      cache.set(cacheKey,null);return null;
    }
    const candidate={characterId,visionId,equipment:{...equipment,accessoryIds:equipment.accessoryIds.slice()},
      score:Number(evaluation.score),evaluation,roles:rolesOf(evaluation),key};
    cache.set(cacheKey,candidate);
    callbacks.candidate?.(candidate);
    return candidate;
  }
  // Prune only exact combat equivalents. Stat tradeoffs and every distinct passive signature stay in the pool.
  function accessoryPool(ids,equipment,available,protectedIds,slots,partySize){
    const groups=new Map(),keep=new Set(),protectedSet=new Set(protectedIds);
    for(const id of ids){
      const item=equipment.get(id),stats=Object.entries(item.stats || {}).sort(([a],[b])=>a.localeCompare(b));
      const passives=item.passiveIds || [];
      const comparable=stats.every(([,value])=>typeof value==='number' && Number.isFinite(value)) && Array.isArray(passives) && passives.every(id=>Number.isInteger(id) && id>0);
      const key=comparable?JSON.stringify([item.type,item.detailType,item.sexLimit,stats,passives.slice().sort((a,b)=>a-b)]):`unknown:${id}`;
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push(id);
    }
    const needed=slots*Math.max(1,partySize);
    for(const group of groups.values()){
      group.sort((a,b)=>Number(protectedSet.has(b))-Number(protectedSet.has(a)) || b-a);
      let copies=0;
      for(const id of group)if(protectedSet.has(id) || copies<needed){keep.add(id);copies+=available.get(id)||0;}
    }
    return [...keep];
  }
  // Canonical free-slot order prevents mirrored permutations; locked copies are removed before descending.
  function* accessorySets(items,slots,available,locked,stop){
    const remaining=new Map(available),chosen=locked.slice();
    for(const id of locked)remaining.set(id,(remaining.get(id)||0)-1);
    function* visit(start){
      if(stop())return;
      if(chosen.length===slots){yield [...locked,...chosen.slice(locked.length).sort((a,b)=>a-b)];return;}
      for(let i=start;i<items.length;i++){
        if(stop())return;
        const id=items[i];
        if(id>0 && !(remaining.get(id)>0))continue;
        chosen.push(id);if(id>0)remaining.set(id,remaining.get(id)-1);
        yield* visit(i);
        chosen.pop();if(id>0)remaining.set(id,remaining.get(id)+1);
      }
    }
    yield* visit(0);
  }
  function equipmentOrdering(catalog,native,visionId,options){
    const action=(catalog.skills || []).find(skill=>skill.id===Number(options.actionId));
    const keys=new Set(),addAttack=type=>{
      if(C.clean(type)==='Magic'){keys.add('Intelligence');keys.add('MagicalAttack');}
      else if(C.clean(type)==='Physic'){keys.add('Attack');keys.add('PhysicalAttack');}
      else if(C.clean(type)==='Divine')keys.add('Divine');
    };
    if(action && C.clean(action.calcType)==='Magic' && C.clean(action.element)==='Light'){keys.add('Mind');keys.add('Divine');}
    else if(action)addAttack(action.calcType);
    if(!keys.size){
      addAttack((catalog.visions || []).find(vision=>vision.id===visionId)?.attackType);
      for(const key of C.kitProfile([],native).keys)if(['PhysicalAttack','MagicalAttack'].includes(key)){
        keys.add(key);keys.add(key==='MagicalAttack'?'Intelligence':'Attack');
      }
    }
    const requirements=options.requirements || {},survival=requirements.survive || (options.goals || []).includes('durability');
    const offense=[...keys],defensive=new Set();
    if(survival)for(const key of ['HitPoint','MaxHitPoint','PhysicalDefense','MagicalDefense','Defence','Mind'])defensive.add(key);
    if(Number(requirements.minHp)>0){defensive.add('HitPoint');defensive.add('MaxHitPoint');}
    // Each stat any equipment carries is one 0-100 bucket. Durability spans three of them (HP and both
    // defences) against one attack stat, so share one offense's weight across the survival buckets.
    const carried=key=>(catalog.equipment || []).some(item=>Number(item.stats?.[key])>0);
    const offenseBuckets=offense.filter(carried).length,defenseBuckets=[...defensive].filter(key=>!keys.has(key) && carried(key)).length;
    const share=offenseBuckets && defenseBuckets?offenseBuckets/defenseBuckets:1;
    const ordered=[...offense,...[...defensive].filter(key=>!keys.has(key))];
    // Ordering is a search hint only: inverse scales, conditions and all distinct passive sources remain searchable.
    const goal=C.priorityGoal(catalog,ordered,ordered.map(key=>keys.has(key)?1:share));
    if(action && Number(action.cost)>0){
      const mp=C.priorityGoal(catalog,['MagicPoint','MaxMagicPoint']);
      for(const [key,weight] of Object.entries(mp.weights))goal.weights[key]=weight*.1;
    }
    return item=>C.score(item,goal);
  }
  function buildCandidates(catalog,snapshot,characterId,callbacks,options={},availableArg,stateArg) {
    options=defaults(options);
    if (typeof callbacks.evaluate!=='function') throw new Error('A native-mechanics evaluator is required.');
    const state=stateArg || stateFor(options),available=availableArg || inventory(snapshot);
    if(callbacks.searchExpired)state.expired=callbacks.searchExpired;
    const native=catalog.characters.find(c=>c.id===Number(characterId));
    const saved=snapshot.characters.find(c=>c.id===Number(characterId));
    if (!native || !saved || !C.joined(saved)) return [];
    const equipment=new Map(catalog.equipment.map(e=>[e.id,e]));
    const legal=(id,slot)=>Number(id)>0 && (available.get(Number(id))||0)>0 && C.eligible(equipment.get(Number(id)),native,slot);
    // Pinned pieces (options.locks, from lockedPieces) are fixed; one that can't be satisfied leaves nothing to search.
    const locks=options.locks || {};
    const lockedAcc=(locks.accessoryIds || []).filter(positive).map(Number);
    const lockedCounts=countsOf(lockedAcc);
    const positions=locks.accessorySlots || [];
    const slots=(saved.equipment.accessoryIds || []).length;
    if(positions.some((id,i)=>positive(id) && (i>=slots || !legal(id,'accessory'))))return [];
    for(const [id,n] of countsOf(positions))while((lockedCounts.get(id)||0)<n){
      lockedAcc.push(id);lockedCounts.set(id,(lockedCounts.get(id)||0)+1);
    }
    function placePins(ids){
      if(positions.every((id,i)=>!positive(id) || ids[i]===Number(id)))return ids;
      const remaining=ids.slice();
      for(const pin of positions.filter(positive)){
        const index=remaining.indexOf(Number(pin));if(index<0)return null;
        remaining.splice(index,1);
      }
      return ids.map((id,i)=>positive(positions[i])?Number(positions[i]):remaining.shift());
    }
    if ((positive(locks.weaponId) && !legal(locks.weaponId,'weapon')) || (positive(locks.armorId) && !legal(locks.armorId,'armor')) ||
      lockedAcc.some(id=>!legal(id,'accessory')) || [...lockedCounts].some(([id,n])=>n>(available.get(id)||0))) return [];
    const weaponIds=positive(locks.weaponId)?[Number(locks.weaponId)]:[-1,...catalog.equipment.filter(e=>legal(e.id,'weapon')).map(e=>e.id)];
    const armorIds=positive(locks.armorId)?[Number(locks.armorId)]:[-1,...catalog.equipment.filter(e=>legal(e.id,'armor')).map(e=>e.id)];
    const accessoryIds=catalog.equipment.filter(e=>legal(e.id,'accessory')).map(e=>e.id);
    if (slots>4) throw new Error('Unsupported accessory slot count.');
    if (lockedAcc.length>slots) return [];
    const holdsLocks=set=>{const have=countsOf(set);return [...lockedCounts].every(([id,n])=>(have.get(id)||0)>=n);};
    const base={weaponId:positive(locks.weaponId)?Number(locks.weaponId):legal(saved.equipment.weaponId,'weapon')?saved.equipment.weaponId:-1,
      armorId:positive(locks.armorId)?Number(locks.armorId):legal(saved.equipment.armorId,'armor')?saved.equipment.armorId:-1,
      accessoryIds:(saved.equipment.accessoryIds || []).map(id=>legal(id,'accessory')?id:-1)};
    if (lockedAcc.length) {
      // Pinned accessories first, then the saved ones that aren't already covering a pin.
      const spare=new Map(lockedCounts);
      const rest=base.accessoryIds.filter(id=>!(spare.get(id)>0 && spare.set(id,spare.get(id)-1)));
      base.accessoryIds=[...lockedAcc,...rest].slice(0,slots);
      while (base.accessoryIds.length<slots) base.accessoryIds.push(-1);
    }
    if (!fits(base,available)) base.accessoryIds=[...lockedAcc,...Array(slots-lockedAcc.length).fill(-1)];
    base.accessoryIds=placePins(base.accessoryIds);
    const accessoryCandidates=accessoryPool(accessoryIds,equipment,available,[...lockedAcc,...base.accessoryIds],slots,options.partySize);
    const emptyGear={weaponId:positive(locks.weaponId)?Number(locks.weaponId):-1,armorId:positive(locks.armorId)?Number(locks.armorId):-1,
      accessoryIds:placePins([...lockedAcc,...Array(slots-lockedAcc.length).fill(-1)])};
    const owned=new Set((snapshot.resonances || []).map(v=>v.id));
    const held=C.takenVisions(snapshot,saved.id,{},false);
    // Seed owned Resonances before walking loadouts; the saved Resonance retains its first comparison.
    if (positive(locks.visionId) && !owned.has(Number(locks.visionId))) return [];
    const pool=[...(positive(locks.visionId)?[Number(locks.visionId)]:options.visionIds || [-1,...catalog.visions.filter(v=>owned.has(v.id)).map(v=>v.id)])]
      .filter(id=>!held.has(id) && (id===-1 || owned.has(id) && catalog.visions.some(v=>v.id===id)))
      .sort((a,b)=>(b===saved.equipment.visionId)-(a===saved.equipment.visionId));
    if(options.fixedEquipment){
      const g=options.fixedEquipment;
      if(!pool.includes(g.visionId) || !weaponIds.includes(g.weaponId) || !armorIds.includes(g.armorId) ||
        !Array.isArray(g.accessoryIds) || g.accessoryIds.length!==slots || !holdsLocks(g.accessoryIds) ||
        positions.some((id,i)=>positive(id) && g.accessoryIds[i]!==Number(id)) ||
        g.accessoryIds.some(id=>id!==-1 && !legal(id,'accessory')) || !fits(g,available))return [];
      const finalist=evaluateOne(state,callbacks,saved.id,g.visionId,g);
      return finalist?[finalist]:[];
    }
    const seeds=new Map();
    // A lower solo score can buy a healer or protector on the exact same equipment.
    // Keep a finite number for each role profile and Resonance, independent of the damage leader.
    const specialists=new Map();
    const requests=Object.entries(options.effectRequests || {}).filter(([,statuses])=>Array.isArray(statuses) && statuses.length);
    const evaluateLayout=(gear,seed=false,policy)=>{
      const member=evaluateOne(state,callbacks,saved.id,gear.visionId,gear,seed,policy,options);
      if(!member || options.partySize===1)return member;
      const alternatives=member.evaluation.roleAlternatives || [];
      for(const evaluation of requests.length?[member.evaluation,...alternatives]:alternatives){
        if(!evaluation.valid || !Number.isFinite(evaluation.score) || !Array.isArray(evaluation.equippedSkillIds))continue;
        const roles=rolesOf(evaluation),provides=requestedStatusKeys(requests,saved.id,evaluation);
        const profile=[...(evaluation===member.evaluation?[]:roles.filter(r=>r==='healer' || r==='protector')), ...provides].sort().join(',');
        if(!profile)continue;
        const candidate={...member,score:evaluation.score,evaluation,roles};
        candidate.key=assignmentKey(candidate);
        const group=gear.visionId+':'+profile;
        if(!specialists.has(group))specialists.set(group,[]);
        const ranked=specialists.get(group),index=ranked.findIndex(c=>c.key===candidate.key);
        if(index>=0 && compareCandidates(candidate,ranked[index])>=0)continue;
        if(index>=0)ranked.splice(index,1);
        ranked.push(candidate);ranked.sort(compareCandidates);
        const limit=Math.max(2,options.candidatesPerVision);
        if(ranked.length>limit){
          // A quicker provider can cover the opening cast even when its gear loses damage.
          const fastest=provides.length?ranked.reduce((best,m)=>Number(m.evaluation.stats?.Agility || 0)>Number(best.evaluation.stats?.Agility || 0)?m:best):null;
          ranked.splice(ranked.at(-1)===fastest?ranked.length-2:ranked.length-1,1);
        }
      }
      return member;
    };
    for(const [index,id] of pool.entries()){
      if(stopped(state))break;
      callbacks.visionProgress?.('Checking starting gear',id,index+1,pool.length,state.evaluations);
      if(!options.jointOptimization){seeds.set(id,evaluateLayout({...base,visionId:id},true));continue;}
      const complete={...base,accessoryIds:base.accessoryIds.slice(),visionId:id},remaining=new Map(available);
      for(const usedId of C.equipmentIds(complete))remaining.set(usedId,(remaining.get(usedId)||0)-1);
      const priority=equipmentOrdering(catalog,native,id,options);
      const defense=C.priorityGoal(catalog,['HitPoint','MaxHitPoint','PhysicalDefense','MagicalDefense','Defence','Mind']);
      const fill=slot=>catalog.equipment.filter(item=>C.eligible(item,native,slot) && (remaining.get(item.id)||0)>0)
        .sort((a,b)=>priority(b)-priority(a) || C.score(b,defense)-C.score(a,defense) ||
          (a.passiveIds || []).length-(b.passiveIds || []).length || a.id-b.id)[0];
      for(const slot of ['weapon','armor'])if(!(complete[slot+'Id']>0)){
        const item=fill(slot);if(item){complete[slot+'Id']=item.id;remaining.set(item.id,remaining.get(item.id)-1);}
      }
      for(let n=0;n<slots;n++)if(!(complete.accessoryIds[n]>0)){
        const item=fill('accessory');if(item){complete.accessoryIds[n]=item.id;remaining.set(item.id,remaining.get(item.id)-1);}
      }
      // Publish scored gear before the expensive walk; never append unscored filler.
      const seed=evaluateLayout(complete,true) || evaluateLayout({...base,visionId:id},true);
      seeds.set(id,seed);
    }
    const visions=[...seeds.keys()].sort((a,b)=>(b===saved.equipment.visionId)-(a===saved.equipment.visionId) || (seeds.get(b)?.score ?? -Infinity)-(seeds.get(a)?.score ?? -Infinity));
    const all=new Map([...seeds.values()].filter(Boolean).map(c=>[c.key,c]));
    // Explore the requested recipient's paid abilities on a real gear seed. Only its
    // separately rescored, unassisted evaluation enters the party simulator.
    const effectLayouts=new Set();
    const tryEffectLoadouts=member=>{
      if(!member || !(requests.length || callbacks.supportAssignments) || options.partySize<2 ||
        !options.jointOptimization || effectLayouts.has(member.key) || stopped(state))return;
      effectLayouts.add(member.key);
      const retain=(evaluation,preparedScore)=>{
        if(!evaluation?.valid || !Number.isFinite(evaluation.score))return;
        const candidate={...member,score:evaluation.score,evaluation,roles:rolesOf(evaluation)};
        if(Number.isFinite(preparedScore))candidate.preparedScore=preparedScore;
        candidate.key=assignmentKey(candidate);
        const other=all.get(candidate.key);
        if(!other || compareCandidates(candidate,other)<0)all.set(candidate.key,candidate);
        if(Number.isFinite(preparedScore) || Number.isFinite(other?.preparedScore))
          all.get(candidate.key).preparedScore=Math.max(preparedScore ?? -Infinity,other?.preparedScore ?? -Infinity);
      };
      if(options.effectRequests?.[saved.id]?.length && callbacks.requestedLoadout && state.evaluations+2<=options.maxEvaluations){
        state.evaluations+=2;
        const result=callbacks.requestedLoadout(member);
        if(result)retain(result.evaluation,result.preparedScore);
      }
      const packages=[...(requests.length?callbacks.providerAssignments?.(member) || []:[]),...(callbacks.supportAssignments?.(member) || [])];
      const tested=new Set();
      for(const ids of packages){
        if(stopped(state))break;
        const key=[...ids].sort((a,b)=>a-b).join(',');
        if(tested.has(key))continue;tested.add(key);
        state.evaluations++;
        const evaluation=callbacks.evaluate({characterId:saved.id,visionId:member.visionId,equipment:member.equipment,
          lockedSkillIds:[...new Set([...(options.locks?.skillIds || []),...ids])],jointAbilityBudget:8});
        if(evaluation?.valid)retain(evaluation);
      }
    };
    let leadingGear=null;
    for (const [visionIndex,visionId] of visions.entries()) {
      if(stopped(state))break;
      callbacks.visionProgress?.('Comparing gear and abilities',visionId,visionIndex+1,visions.length,state.evaluations);
      const gearSeed=seeds.get(visionId);
      if(gearSeed && options.partySize>1 && options.jointOptimization)for(const id of callbacks.supportGearIds?.(saved.id,visionId) || []){
        if(stopped(state))break;
        const gear={...gearSeed.equipment,accessoryIds:gearSeed.equipment.accessoryIds.slice()};
        if(!positive(locks.weaponId) && legal(id,'weapon'))gear.weaponId=id;
        else if(!positive(locks.armorId) && legal(id,'armor'))gear.armorId=id;
        else if(legal(id,'accessory')){
          const freeLocked = new Map(lockedCounts);
          for (let i = 0; i < gear.accessoryIds.length; i++) {
            const p = positive(positions[i]) ? positions[i] : 0;
            if (p) freeLocked.set(p, Math.max(0, (freeLocked.get(p) || 0) - 1));
          }
          const index = gear.accessoryIds.findIndex((old, i) => {
            if (positive(positions[i])) return false;
            if (old > 0 && (freeLocked.get(old) || 0) > 0) { freeLocked.set(old, freeLocked.get(old) - 1); return false; }
            return true;
          });
          if(index<0)continue;gear.accessoryIds[index]=id;
        }else continue;
        if(!fits(gear,available))continue;
        const member=evaluateLayout(gear,true);
        if(member){all.set(member.key,member);tryEffectLoadouts(member);}
      }
      tryEffectLoadouts(gearSeed);
      // Every owned option gets a share beyond its initial seed. Unused
      // work from a small or invalid pool remains available to the following Visions.
      let allowance=options.jointOptimization || stateArg && options.partySize>1
        ? Math.min(options.perLoadoutBudget,Math.ceil((options.maxEvaluations-state.evaluations)/(visions.length-visionIndex)))
        : options.perLoadoutBudget;
      if(callbacks.gearBudget)allowance=callbacks.gearBudget(allowance,visions.length-visionIndex,visionIndex,visions.length);
      const local=new Map();
      const visitedLayouts=new Set();
      // Swapping an empty or stat-only slot can leave all ordered passive sources unchanged.
      // Prune that trial while retaining the exact physical layout on every score we store.
      const trialKey=gear=>[gear.weaponId,gear.armorId,...gear.accessoryIds.slice().sort((a,b)=>a-b),
        'sources',...gear.accessoryIds.filter(id=>equipment.get(id)?.passiveIds?.length)].join(',');
      // Retain the completed seed when the evaluation count is exhausted.
      if(seeds.get(visionId)){
        const seed=seeds.get(visionId);
        local.set(keyOf(seed.equipment),seed);
        visitedLayouts.add(trialKey(seed.equipment));
      }
      let attempts=0;
      let best=seeds.get(visionId);
      // Hold the legal ability loadout fixed for cheap comparisons across actual gear.
      // Reopen the joint ability search on the leading gear before it enters the party pool.
      const abilitySeed=callbacks.evaluateGear && options.jointOptimization && Array.isArray(best?.evaluation.equippedSkillIds) &&
        (options.partySize===1 || allowance>2)?best.evaluation:null;
      const recheckGear=Boolean(abilitySeed);
      const jointTrials=abilitySeed && allowance>2?Math.min(5,Math.floor(allowance/3)):
        !abilitySeed && options.jointOptimization && best && allowance>0?1:0;
      const perLoadoutBudget=allowance-jointTrials;
      const consider=(weaponId,armorId,accessoryIds)=>{
        accessoryIds=placePins(accessoryIds);
        if(!accessoryIds)return true;
        if ((positive(locks.weaponId) && weaponId!==weaponIds[0]) || (positive(locks.armorId) && armorId!==armorIds[0]) || !holdsLocks(accessoryIds)) return true;
        const equip={weaponId,armorId,accessoryIds,visionId},key=keyOf(equip);
        if (local.has(key)) return true;
        const trial=trialKey(equip);
        if(visitedLayouts.has(trial))return true;
        if (attempts>=perLoadoutBudget || stopped(state) || callbacks.visionExpired?.()) return false;
        if (!fits(equip,available)) return true;
        visitedLayouts.add(trial);
        attempts++;
        let candidate=evaluateLayout(equip,false,abilitySeed);
        if(!candidate && recheckGear && !stopped(state) && !callbacks.visionExpired?.())
          candidate=evaluateLayout(equip,options.partySize===1);
        local.set(key,candidate);
        if (candidate && (!best || compareCandidates(candidate,best)<0)) best=candidate;
        return true;
      };
      // Seed the saved loadout before pruning so a search budget never hides its comparison.
      if(options.jointOptimization && best)consider(best.equipment.weaponId,best.equipment.armorId,best.equipment.accessoryIds);
      if(abilitySeed && options.partySize===1 && leadingGear){
        const g=leadingGear.equipment;
        consider(g.weaponId,g.armorId,g.accessoryIds);
      }
      consider(base.weaponId,base.armorId,base.accessoryIds);
      consider(emptyGear.weaponId,emptyGear.armorId,emptyGear.accessoryIds);
      const priority=equipmentOrdering(catalog,native,visionId,options),priorityOf=id=>priority(equipment.get(id));
      const order=(ids,preferred)=>ids.slice().sort((a,b)=>Number(b===preferred && b>0)-Number(a===preferred && a>0) ||
        Number(b>0)-Number(a>0) || priorityOf(b)-priorityOf(a) || b-a);
      // Whole-build weapon/armor probes seed the joint walk, without eliminating any stat tradeoff.
      const probeLimit=Math.min(perLoadoutBudget,attempts+Math.floor(perLoadoutBudget/4));
      const weapons=order(weaponIds,base.weaponId).filter(positive);
      let armor=order(armorIds,base.armorId).filter(positive);
      // The UI sends no rounds: the battle model then fights five, so read the same default here.
      if(options.incomingMode==='boss' && Math.round(Number(options.rounds ?? 5))>1 && armor.length>1){
        // Acting earlier or living through another attack can beat raw offense over several rounds.
        const defense=C.priorityGoal(catalog,['PhysicalDefense','MagicalDefense','HitPoint','Agility']);
        const survival=armor.slice().sort((a,b)=>C.score(equipment.get(b),defense)-C.score(equipment.get(a),defense));
        armor=[...new Set(survival.flatMap((id,i)=>[id,armor[i]]))];
      }
      for(let i=0;attempts<probeLimit && i<Math.max(armor.length,weapons.length);i++){
        // Alternate the slots so the length of a character's weapon list cannot exclude every armor.
        let current=best?.equipment || base;
        if(i<armor.length && !consider(current.weaponId,armor[i],current.accessoryIds))break;
        if(attempts>=probeLimit)break;
        current=best?.equipment || base;
        if(i<weapons.length && !consider(weapons[i],current.armorId,current.accessoryIds))break;
      }
      // Probe replacements in each free slot before enumerating pairs. Walking one saved
      // accessory's entire branch first can exhaust the budget while still wearing it.
      let probeOrder=null;
      if(options.jointOptimization && slots>1 && best){
        const locked=new Map(lockedCounts),initial=best.equipment.accessoryIds;
        for(let i=0;i<initial.length;i++)if(positive(positions[i]))locked.set(positions[i],Math.max(0,(locked.get(positions[i])||0)-1));
        const free=initial.map((id,i)=>{
          if(positive(positions[i]))return -1;
          if(!(locked.get(id)>0))return i;
          locked.set(id,locked.get(id)-1);return -1;
        }).filter(i=>i>=0);
        let rankedIds=order(accessoryCandidates);
        if(options.partySize>1 || perLoadoutBudget<100){
          // A party usually has only a few trials per slot. Give both raw stats and
          // distinct passive effects a chance to become the anchor for the second slot.
          const passives=rankedIds.filter(id=>equipment.get(id).passiveIds?.length);
          rankedIds=[...new Set(rankedIds.flatMap((id,i)=>i<passives.length?[id,passives[i]]:[id]))];
        }
        const swapLimit=Math.floor(perLoadoutBudget*.85);
        for(const [position,index] of free.entries()){
          const anchor=best.equipment,probes=[];
          // Share the probe budget across the free slots, so the first cannot use it all on a large inventory.
          const slotLimit=attempts+Math.ceil((swapLimit-attempts)/(free.length-position));
          for(const id of rankedIds){
            if(attempts>=slotLimit)break;
            const ids=anchor.accessoryIds.slice();ids[index]=id;
            const placedIds=placePins(ids);
            if(!consider(anchor.weaponId,anchor.armorId,ids))break;
            const candidate=placedIds && local.get(keyOf({...anchor,accessoryIds:placedIds}));
            if(candidate)probes.push([id,candidate]);
          }
          if(probes.length){
            probes.sort((a,b)=>compareCandidates(a[1],b[1]));
            rankedIds=[...new Set([...probes.map(([id])=>id),...rankedIds])];
            probeOrder=rankedIds;
          }
        }
      }
      const start=best?.equipment || base,preferredAccessories=new Set(start.accessoryIds);
      // The pair walk tries accessories in the order the probes measured, when they ran.
      const probeRank=new Map((probeOrder || []).map((id,i)=>[id,i]));
      const measured=id=>probeRank.has(id)?probeRank.get(id):Infinity;
      const jointAccessories=accessoryCandidates.slice().sort((a,b)=>Number(preferredAccessories.has(b))-Number(preferredAccessories.has(a)) ||
        (measured(a)-measured(b) || 0) || Number((equipment.get(b)?.passiveIds || []).length>0)-Number((equipment.get(a)?.passiveIds || []).length>0) || priorityOf(b)-priorityOf(a) || b-a);
      jointAccessories.push(-1);
      let interrupted=false;
      const stop=()=>{
        if(attempts>=perLoadoutBudget || stopped(state) || callbacks.visionExpired?.()){interrupted=true;return true;}
        return false;
      };
      traverse:for(const weapon of order(weaponIds,start.weaponId))for(const armor of order(armorIds,start.armorId)){
        for(const set of accessorySets(jointAccessories,slots,available,lockedAcc,stop)){
          if(!consider(weapon,armor,set)){interrupted=true;break traverse;}
        }
        if(interrupted)break traverse;
      }
      if(interrupted){state.truncated=true;state.reasons.add('loadout budget');}
      if(abilitySeed && attempts && options.partySize===1){
        state.truncated=true;state.reasons.add('fixed route during gear comparisons');
      }
      callbacks.visionDone?.(interrupted);
      if(abilitySeed && jointTrials){
        if(attempts){state.truncated=true;state.reasons.add('ability loadout during gear comparisons');}
        // Strongest first, so ties in casts, resources or AP go to the better-scoring layout.
        const seen=new Set(),seed=seeds.get(visionId).equipment,alternatives=[...local.values()].filter(Boolean).sort(compareCandidates);
        let efficient=null,mostCasts=0;
        if(callbacks.castsFromGear)for(const candidate of alternatives){
          if(stopped(state) || callbacks.visionExpired?.())break;
          const casts=callbacks.castsFromGear(candidate);
          if(casts>mostCasts || casts===mostCasts && efficient && compareCandidates(candidate,efficient)<0){
            efficient=candidate;mostCasts=casts;
          }
        }
        const resourceGear=names=>{
          let high=0,pick=null;
          for(const c of alternatives){
            const value=C.equipmentIds(c.equipment).reduce((sum,id)=>sum+names.reduce((s,name)=>s+Number(equipment.get(id)?.stats?.[name]||0),0),0);
            if(value>high){high=value;pick=c.equipment;}
          }
          return pick;
        };
        // The shipped catalog gives AP only through EquipCost passives, which no item stat shows: take the
        // layout whose evaluated ability budget is largest (an EquipCost item stat remains the fallback).
        const apGear=()=>{
          let high=Number(abilitySeed.skillBudget)||0,pick=null;
          for(const c of alternatives)if(Number(c.evaluation?.skillBudget)>high){high=Number(c.evaluation.skillBudget);pick=c.equipment;}
          return pick || resourceGear(['EquipCost','SkillEquipCost']);
        };
        for(const g of [best.equipment,efficient?.equipment,apGear(),resourceGear(['MagicPoint','MaxMagicPoint']),{...base,visionId},seed]){
          if(!g || seen.has(keyOf(g)))continue;
          if(seen.size>=jointTrials || stopped(state) || callbacks.visionExpired?.())break;
          seen.add(keyOf(g));
          const joint=evaluateLayout(g),previous=local.get(keyOf(g));
          if(joint && (!previous || compareCandidates(joint,previous)<0))local.set(keyOf(g),joint);
        }
      }else if(jointTrials && !stopped(state) && !callbacks.visionExpired?.()){
        const seed=seeds.get(visionId),joint=evaluateLayout(seed.equipment);
        if(joint && compareCandidates(joint,seed)<0)local.set(keyOf(joint.equipment),joint);
      }
      const ranked=[...local.values()].filter(Boolean).sort(compareCandidates);
      tryEffectLoadouts(ranked[0]);
      const keep=new Map(ranked.slice(0,options.candidatesPerVision).map(c=>[c.key,c]));
      if(abilitySeed && options.partySize===1 && ranked.length){
        // A changed armor or weapon can alter the best paid abilities. Retain the strongest
        // build with each saved piece for the joint finalist pass.
        for(const slot of ['armorId','weaponId']){
          const original=ranked.find(c=>c.equipment[slot]===base[slot]);
          if(original)keep.set(original.key,original);
        }
        if(!leadingGear || compareCandidates(ranked[0],leadingGear)<0)leadingGear=ranked[0];
      }
      // Keep stock alternatives: giving a scarce best item to one member can change the best team.
      const contested=new Set(ranked.slice(0,options.candidatesPerVision).flatMap(c=>C.equipmentIds(c.equipment)));
      for(const id of contested) {
        const alternate=ranked.find(c=>!C.equipmentIds(c.equipment).includes(id));
        if(alternate)keep.set(alternate.key,alternate);
      }
      // Retain disjoint concrete accessory allocations, so equivalent IDs remain usable across a party.
      const spareAccessories=new Map(available);
      for(let i=0;i<options.partySize;i++){
        const alternate=ranked.find(c=>c.equipment.accessoryIds.some(positive) &&
          [...countsOf(c.equipment.accessoryIds)].every(([id,count])=>count<=(spareAccessories.get(id)||0)));
        if(!alternate)break;
        keep.set(alternate.key,alternate);
        for(const id of alternate.equipment.accessoryIds.filter(positive))spareAccessories.set(id,spareAccessories.get(id)-1);
      }
      // Retain role specialists and the original comparison even if their individual damage is low.
      for (const role of new Set(ranked.flatMap(c=>c.roles))) {
        const candidates=ranked.filter(c=>c.roles.includes(role));
        const metric=c=>role==='healer'?Number(c.evaluation.healing || c.evaluation.heal || 0):
          role==='protector'?Number(c.evaluation.protection || 0):role==='breaker'?Number(c.evaluation.breakDamage || 0):
          role==='support'?Number(c.evaluation.supportScore || 0):c.score;
        candidates.sort((a,b)=>metric(b)-metric(a)||b.score-a.score);
        for (const c of candidates.slice(0,2))keep.set(c.key,c);
      }
      const baseline=local.get(keyOf({...base,visionId}));
      if (baseline)keep.set(baseline.key,baseline);
      const empty=local.get(keyOf({...emptyGear,visionId}));
      if (empty)keep.set(empty.key,empty);
      if (ranked.length>keep.size) {state.truncated=true;state.reasons.add('candidate pruning');}
      for(const c of keep.values())all.set(c.key,c);
      if (stopped(state))break;
    }
    for(const group of specialists.values())for(const member of group)all.set(member.key,member);
    callbacks.searchStats?.({evaluations:state.evaluations,truncated:state.truncated,reasons:[...state.reasons]});
    return [...all.values()];
  }
  function validateParty(catalog,snapshot,members,options={}) {
    options=defaults(options);
    if (members.length!==options.partySize) return 'Wrong party size.';
    const ids=members.map(m=>Number(m.characterId));
    if (new Set(ids).size!==ids.length) return 'Duplicate character.';
    if((options.fixedCharacterIds || []).some(id=>!ids.includes(Number(id))))return 'A fixed character is missing.';
    for(const [id,build] of Object.entries(options.fixedBuilds || {})){
      const member=members.find(m=>m.characterId===Number(id)),equip=member?.equipment;
      if(!equip || !Array.isArray(build?.equippedSkillIds) || equip.visionId!==build.visionId || equip.weaponId!==build.weaponId ||
        equip.armorId!==build.armorId || !sameIds(equip.accessoryIds,build.accessoryIds) || !sameIds(member.evaluation?.equippedSkillIds,build.equippedSkillIds.filter(positive)))
        return 'A selected character build changed.';
      if(build.actionId>0 && member.evaluation.skillId!==build.actionId)return 'A selected action changed.';
    }
    const native=new Map(catalog.characters.map(c=>[c.id,c]));
    const saved=new Map(snapshot.characters.map(c=>[c.id,c]));
    const gear=new Map(catalog.equipment.map(e=>[e.id,e]));
    const knownVisions=new Set(catalog.visions.map(v=>v.id));
    const ownedVisions=new Set((snapshot.resonances || []).map(v=>v.id));
    const visions=C.takenVisions(snapshot,0,{},false),used=new Map();
    if(options.reserveNonParty)for(const person of snapshot.characters || []){
      if(C.joined(person) && !ids.includes(Number(person.id)) && positive(person.equipment?.visionId))visions.add(Number(person.equipment.visionId));
    }
    const available=options.reserveNonParty?reserveOutside(snapshot,ids,inventory(snapshot)):inventory(snapshot);
    for (const member of members) {
      const person=saved.get(Number(member.characterId)),data=native.get(Number(member.characterId));
      if (!person || !data || !C.joined(person)) return 'Character is not recruited and available.';
      if (!member.equipment || member.equipment.accessoryIds.length!==(person.equipment.accessoryIds || []).length) return 'Accessory slot count mismatch.';
      const slots=[['weapon',member.equipment.weaponId],['armor',member.equipment.armorId],...member.equipment.accessoryIds.map(id=>['accessory',id])];
      for (const [slot,id] of slots) if(Number(id)>0) {
        if (!C.eligible(gear.get(Number(id)),data,slot)) return 'Incompatible or unknown equipment.';
        used.set(Number(id),(used.get(Number(id))||0)+1);
        if (used.get(Number(id))>(available.get(Number(id))||0)) return 'Equipment stock exceeded.';
      }
      const visionId=Number(member.visionId);
      if (Number(member.equipment.visionId)!==visionId) return 'Resonance assignment mismatch.';
      if (visionId>0) {
        if(!knownVisions.has(visionId) || !ownedVisions.has(visionId))return 'Resonance is unknown or not owned.';
        if(visions.has(visionId))return 'Resonance assigned twice.';
        visions.add(visionId);
      }
    }
    if(members.length<2 && (options.minHealers>0 || options.minProtectors>0))return 'Ally healing or protection requires a teammate.';
    if (members.filter(m=>(m.roles||[]).includes('healer')).length<options.minHealers) return 'Healer requirement not met.';
    if (members.filter(m=>(m.roles||[]).includes('protector')).length<options.minProtectors) return 'Protector requirement not met.';
    return '';
  }
  function combinations(values,size) {
    const out=[];
    function visit(start,selected) {
      if(selected.length===size){out.push(selected.slice());return;}
      for(let i=start;i<=values.length-(size-selected.length);i++){selected.push(values[i]);visit(i+1,selected);selected.pop();}
    }
    visit(0,[]);return out;
  }
  // Complete returned builds after bounded search. Both single and party results use the same stock checks.
  // explainOnly measures the gear without filling empty slots: a focused (Workbench) search has
  // already filled them in refinePartyGear, but its results still need their gear explanations.
  function finalizeBuilds(catalog,snapshot,members,stock,callbacks,state,{explainOnly=false}={}) {
    const gear=new Map(catalog.equipment.map(e=>[e.id,e]));
    const used=countsOf(members.flatMap(m=>C.equipmentIds(m.equipment)));
    const owned=inventory(snapshot);
    const abilityCost=member=>Number(member.evaluation?.skillCost)||0;
    const worth=id=>Object.values(gear.get(id)?.stats || {}).reduce((a,b)=>a+Number(b||0),0);
    const unmodeled=(evaluation,item)=>[...(evaluation.passiveAnalysis?.unsupported || []),...(evaluation.passiveAnalysis?.deferred || [])]
      .filter(effect=>(item?.passiveIds || []).includes(effect.passiveId));
    const fillState=state || stateFor(defaults(callbacks.options || {}));
    if(callbacks.searchExpired)fillState.expired=callbacks.searchExpired;
    const slotsOf=equipment=>[['weapon',0,e=>e.weaponId,(e,id)=>({...e,weaponId:id})],['armor',0,e=>e.armorId,(e,id)=>({...e,armorId:id})],
      ...equipment.accessoryIds.map((_,i)=>['accessory',i,e=>e.accessoryIds[i],(e,id)=>({...e,accessoryIds:e.accessoryIds.map((x,j)=>j===i?id:x)})])];
    const out=members.slice();
    const probedEmpty=new Map();
    const quickCallbacksFor=seed=>({
      ...callbacks,
      quickSearch:true,
      evaluate:args=>callbacks.evaluate({
        ...args,
        ...(seed?.equippedSkillIds && !args.equippedSkillIds?{equippedSkillIds:seed.equippedSkillIds}:{}),
        ...(seed?{fixedRoute:seed}:{}),
        quickSearch:true,
        shouldStop:()=>stopped(fillState),
      }),
      ...(callbacks.evaluateGear?{evaluateGear:(args,s)=>callbacks.evaluateGear({...args,quickSearch:true,shouldStop:()=>stopped(fillState)},s)}:{}),
    });
    const partyScore=rows=>{
      if(stopped(fillState))return null;
      const result=callbacks.evaluateParty?.(rows,{enemy:callbacks.enemy,options:fillState.options,samples:QUICK_SAMPLES});
      if(!callbacks.evaluateParty)return {score:rows.reduce((sum,m)=>sum+m.score,0)};
      return Number.isFinite(result?.score)?{score:result.score,coverage:result.effectCoverageFraction,evaluation:result}:null;
    };
    for(let memberIndex=0;memberIndex<out.length;memberIndex++){
      if(explainOnly || stopped(fillState))break;
      const member=out[memberIndex];
      if(fillState.options.fixedBuilds?.[member.characterId])continue;
      const native=catalog.characters.find(c=>c.id===member.characterId);
      let best=member;
      for (const [slot,index,get,set] of slotsOf(best.equipment)) {
        if(stopped(fillState))break;
        if (Number(get(best.equipment))>0) continue;
        let pick=null;
        const previousPartyScore=partyScore(out);
        if(!previousPartyScore)continue;
        const priority=equipmentOrdering(catalog,native,member.visionId,{...fillState.options,actionId:best.evaluation?.skillId});
        const candidates=catalog.equipment
          .filter(item=>(stock.get(item.id)||0)-(used.get(item.id)||0)>=1 && C.eligible(item,native,slot))
          .sort((a,b)=>priority(b)-priority(a) || worth(b.id)-worth(a.id) || a.id-b.id)
          .slice(0,6);
        const quickCb=quickCallbacksFor(best.evaluation);
        const probeInfo={supported:false,roleLoss:false,exhausted:false};
        for (const item of candidates) {
          if(stopped(fillState)){probeInfo.exhausted=true;break;}
          const c=evaluateOne(fillState,quickCb,member.characterId,member.visionId,set(best.equipment,item.id),false,
            callbacks.evaluateGear?best.evaluation:undefined);
          if (!c || unmodeled(c.evaluation,item).length) continue;
          probeInfo.supported=true;
          if (!best.roles.every(role=>c.roles.includes(role))){probeInfo.roleLoss=true;continue;}
          if (c.score<best.score) continue;
          const next=out.slice();next[memberIndex]=c;
          const nextPartyScore=partyScore(next);
          if (!nextPartyScore || comparePartyScores(nextPartyScore,previousPartyScore)>0) continue;
          if(comparePartyScores(nextPartyScore,previousPartyScore)===0 && c.score===best.score && abilityCost(c)>abilityCost(best))continue;
          if (!pick || comparePartyScores(nextPartyScore,pick.partyScore)<0 || (comparePartyScores(nextPartyScore,pick.partyScore)===0 && (c.score>pick.c.score || c.score===pick.c.score &&
            (abilityCost(c)<abilityCost(pick.c) || abilityCost(c)===abilityCost(pick.c) && worth(item.id)>worth(pick.id)))))pick={c,id:item.id,partyScore:nextPartyScore};
        }
        probedEmpty.set(`${memberIndex}:${slot}:${index}`,probeInfo);
        if (pick) {best=pick.c;used.set(pick.id,(used.get(pick.id)||0)+1);out[memberIndex]=best;}
      }
    }
    // Explain the final allocation with the same equipped abilities and this slot empty.
    for(const [memberIndex,member] of out.entries()){
      if(fillState.options.fixedBuilds?.[member.characterId])continue;
      const native=catalog.characters.find(c=>c.id===member.characterId);
      // A focused search re-scores with the member's own route and abilities (evaluateGear), the
      // same measure the explanation claims, without re-searching the member's commands.
      const seed=explainOnly && callbacks.evaluateGear?member.evaluation:undefined;
      const gearReasons=slotsOf(member.equipment).map(([slot,index,get,set])=>{
        const itemId=Number(get(member.equipment));
        const base={slot,index,itemId,status:itemId>0?'selected':'empty',unmodeledEffects:unmodeled(member.evaluation,gear.get(itemId))};
        if(stopped(fillState))return {...base,reason:'budget-exhausted'};
        if(itemId>0){
          fillState.evaluations++;
          const withoutArgs={characterId:member.characterId,visionId:member.visionId,equipment:set(member.equipment,-1),
            equippedSkillIds:member.evaluation.equippedSkillIds,fixedRoute:member.evaluation,quickSearch:true,
            shouldStop:()=>stopped(fillState),enemy:callbacks.enemy,options:fillState.options};
          const without=seed?callbacks.evaluateGear(withoutArgs,seed):callbacks.evaluate(withoutArgs);
          if(!without || without.valid===false || !Number.isFinite(Number(without.score)))return {...base,reason:'required-for-evaluation'};
          const metrics=e=>({damage:e.fightDamage ?? e.damage,stagger:e.fightBreakDamage ?? e.breakDamage});
          const current=metrics(member.evaluation),empty=metrics(without);
          const delta=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)?a-b:null;
          const scoreDelta=member.score-without.score;
          return {...base,reason:scoreDelta>0?'improves-model':scoreDelta<0?'tradeoff-model':'neutral-model',scoreDelta,
            damageDelta:delta(current.damage,empty.damage),staggerDelta:delta(current.stagger,empty.stagger),
            hpDelta:delta(member.evaluation.remainingHp,without.remainingHp),healingDelta:delta(member.evaluation.healing,without.healing),
            protectionDelta:delta(member.evaluation.protection,without.protection),evaluationMode:'same-abilities-without-item'};
        }
        const compatible=catalog.equipment.filter(item=>C.eligible(item,native,slot) && (owned.get(item.id)||0)>0);
        if(!compatible.length)return {...base,reason:'no-owned-compatible'};
        const remaining=compatible.filter(item=>(stock.get(item.id)||0)-(used.get(item.id)||0)>0);
        if(!remaining.length)return {...base,reason:'reserved-or-used'};
        const probed=probedEmpty.get(`${memberIndex}:${slot}:${index}`);
        if(probed){
          if(probed.exhausted && !probed.supported)return {...base,reason:'budget-exhausted'};
          return {...base,reason:!probed.supported?'unsupported':probed.roleLoss?'preserves-role':'lowers-model'};
        }
        let supported=false,roleLoss=false;
        const priority=equipmentOrdering(catalog,native,member.visionId,{...fillState.options,actionId:member.evaluation?.skillId});
        const topRemaining=remaining.slice().sort((a,b)=>priority(b)-priority(a) || worth(b.id)-worth(a.id) || a.id-b.id).slice(0,6);
        const quickCb=quickCallbacksFor(member.evaluation);
        for(const item of topRemaining){
          if(stopped(fillState))return {...base,reason:'budget-exhausted'};
          const candidate=evaluateOne(fillState,quickCb,member.characterId,member.visionId,set(member.equipment,item.id),false,
            seed || (callbacks.evaluateGear?member.evaluation:undefined));
          if(!candidate || unmodeled(candidate.evaluation,item).length)continue;
          supported=true;
          if(!member.roles.every(role=>candidate.roles.includes(role)))roleLoss=true;
        }
        return {...base,reason:!supported?'unsupported':roleLoss?'preserves-role':'lowers-model'};
      });
      out[memberIndex]={...member,gearReasons};
    }
    if(state)state.evaluations=fillState.evaluations;
    return out;
  }
  // Recheck accessories and fill empty slots on the actual winning party. Its support Vision can
  // come from a stat-ordered seed even when other Visions won the ordinary solo gear search.
  function refinePartyGear(catalog,snapshot,result,callbacks,state,optionsFor,scoreParty){
    const {options}=state,items=new Map(catalog.equipment.map(item=>[item.id,item]));
    const members=result.members.slice();
    const open=members.filter(m=>!options.fixedBuilds?.[m.characterId] && m.evaluation?.turn);
    const replay={...callbacks,evaluateGear:(args,seed)=>callbacks.evaluateGear({...args,quickSearch:true,shouldStop:()=>stopped(state)},seed)};
    const value=(e,k)=>Number(e?.[k]) || 0;
    const memberMetrics=m=>[m.score,value(m.evaluation,'tieBreakDamage'),value(m.evaluation,'minimumRemainingHp'),
      value(m.evaluation,'remainingMp'),value(m.evaluation.stats,'Agility')];
    const resourceTotals=e=>['survivalProgress','remainingHp','remainingMp'].map(k=>Object.values(e?.[k] || {}).reduce((sum,n)=>sum+Number(n || 0),0));
    const compare=(a,b)=>{for(let i=0;i<a.length;i++)if(a[i]!==b[i])return b[i]-a[i];return 0;};
    const placed=(g,slot,id)=>typeof slot==='number'?{...g,accessoryIds:g.accessoryIds.map((old,i)=>i===slot?id:old)}:{...g,[slot]:id};
    const itemAt=(g,slot)=>typeof slot==='number'?g.accessoryIds[slot]:g[slot];
    const slotsOf=g=>['weaponId','armorId',...g.accessoryIds.keys()];
    const probe=(member,equipment)=>{
      const seed=member.evaluation,candidate=evaluateOne(state,replay,member.characterId,member.visionId,equipment,false,seed);
      if(!candidate || candidate.evaluation.skillId!==seed.skillId || !sameIds(candidate.evaluation.equippedSkillIds,seed.equippedSkillIds))return null;
      const analysis=candidate.evaluation.passiveAnalysis;
      for(const slot of slotsOf(equipment)){
        if(itemAt(member.equipment,slot)===itemAt(equipment,slot) || !positive(itemAt(equipment,slot)))continue;
        const ids=items.get(itemAt(equipment,slot))?.passiveIds || [];
        if(ids.length && (!analysis || [...(analysis.unsupported || []),...(analysis.deferred || [])].some(row=>ids.includes(row.passiveId))))return null;
      }
      return {...candidate,key:assignmentKey(candidate)};
    };
    const holdsObjectives=scored=>scored && scored.score>=result.score && (scored.coverage || 0)>=(result.coverage || 0) &&
      comparePartyScores(scored,result)<=0 && !(result.evaluation.effectCoverage || []).some(old=>((scored.evaluation.effectCoverage || []).find(row=>
        row.characterId===old.characterId && row.status===old.status)?.coveredActions ?? 0)<old.coveredActions);
    for(const [n,member] of open.entries()){
      if(stopped(state))break;
      const position=members.indexOf(member),native=catalog.characters.find(c=>c.id===member.characterId);
      const gear=member.equipment,seed=member.evaluation;
      const protectedItems=(options.locks?.accessoryIds || []).filter(positive);
      const slots=[];
      for(const [i,id] of gear.accessoryIds.entries()){
        if(options.locks?.accessorySlots?.[i]>0){
          const pin=protectedItems.indexOf(id);if(pin>=0)protectedItems.splice(pin,1);
        }else slots.push(i);
      }
      for(const id of protectedItems){
        const pin=slots.findIndex(i=>gear.accessoryIds[i]===id);if(pin>=0)slots.splice(pin,1);
      }
      if(!positive(options.locks?.weaponId))slots.push('weaponId');
      if(!positive(options.locks?.armorId))slots.push('armorId');
      if(!slots.length)continue;
      const free=new Map(result.stock);
      for(const id of members.flatMap(m=>C.equipmentIds(m.equipment)))free.set(id,(free.get(id)||0)-1);
      const ordinary=optionsFor(member.characterId,result.stock).slice().sort(compareCandidates).slice(0,12);
      const priority=equipmentOrdering(catalog,native,member.visionId,{...options,actionId:seed.skillId});
      const allowance=Math.min(96,Math.floor((options.maxEvaluations-state.evaluations)/(open.length-n)));
      if(allowance<2)continue;
      const perSlot=Math.max(1,Math.floor((allowance-1)/slots.length)),trials=[],choices=[];
      for(const i of slots){
        const type=typeof i==='number'?'accessory':i==='weaponId'?'weapon':'armor';
        const eligible=[...free].filter(([id,count])=>count>0 && C.eligible(items.get(id),native,type)).map(([id])=>id);
        if(!eligible.length)continue;
        const observed=ordinary.flatMap(m=>type==='accessory'?m.equipment.accessoryIds:[m.equipment[i]]);
        const statLeaders=['MagicPoint','Agility','HitPoint','PhysicalDefense','MagicalDefense'].map(stat=>
          eligible.reduce((best,id)=>value(items.get(id).stats,stat)>value(items.get(best).stats,stat)?id:best));
        const ids=type==='accessory'?accessoryPool(eligible,items,free,[],1,1):eligible;
        const ordered=ids.slice().sort((a,b)=>priority(items.get(b))-priority(items.get(a)));
        const pool=[...new Set([...observed,...ordered.slice(0,4),...statLeaders,...ids.filter(id=>items.get(id).passiveIds?.length),...ordered])]
          .filter(id=>id!==itemAt(gear,i) && eligible.includes(id));
        const row=[];
        for(const id of pool.slice(0,perSlot)){
          if(stopped(state))break;
          const candidate=probe(member,placed(gear,i,id));if(candidate){row.push(candidate);trials.push(candidate);}
        }
        row.sort((a,b)=>compare(memberMetrics(a),memberMetrics(b)));
        const improvements=row.filter(candidate=>compare(memberMetrics(candidate),memberMetrics(member))<0);
        if(improvements.length)choices.push([i,improvements.map(c=>itemAt(c.equipment,i))]);
      }
      if(choices.length>1 && !stopped(state)){
        let combined=gear;const spare=new Map(free);
        for(const [i,ranked] of choices){
          const id=ranked.find(id=>spare.get(id)>0);
          if(id){combined=placed(combined,i,id);spare.set(id,spare.get(id)-1);}
        }
        const candidate=probe(member,combined);if(candidate)trials.push(candidate);
      }
      if(!trials.length)continue;
      // Personal objective, staying alive, MP and initiative nominate at most four full
      // party replays. Only the measured team score and delivered effects can accept a swap.
      const bestBy=measure=>trials.reduce((best,m)=>compare(measure(m),measure(best))<0?m:best);
      const nominees=new Set([bestBy(memberMetrics)]);
      for(const k of [2,3,4])nominees.add(bestBy(m=>[memberMetrics(m)[k],...memberMetrics(m)]));
      for(const candidate of nominees){
        if(stopped(state))break;
        const next=members.slice();next[position]=candidate;
        if(validateParty(catalog,snapshot,next,options))continue;
        const scored=scoreParty(next,undefined,true,true);
        if(!holdsObjectives(scored))continue;
        if(comparePartyScores(scored,result)===0 && compare([...resourceTotals(scored.evaluation),...memberMetrics(candidate)],
          [...resourceTotals(result.evaluation),...memberMetrics(members[position])])>=0)continue;
        members[position]=candidate;Object.assign(result,scored,{members:members.slice(),estimated:false});
      }
    }
    // A team's best improvement can be one accessory on an otherwise empty support kit.
    // Keep that piece and the paid route. Test the remaining slots together before splitting a failed batch.
    const vacancies=[];
    for(const [position,member] of members.entries()){
      if(options.fixedBuilds?.[member.characterId] || !member.evaluation?.turn)continue;
      const native=catalog.characters.find(c=>c.id===member.characterId);
      for(const slot of slotsOf(member.equipment)){
        const pin=typeof slot==='number'?options.locks?.accessorySlots?.[slot]:options.locks?.[slot];
        if(positive(itemAt(member.equipment,slot)) || positive(pin))continue;
        const type=typeof slot==='number'?'accessory':slot==='weaponId'?'weapon':'armor';
        const rank=item=>{
          const s=item.stats || {},power=type==='armor'?value(s,'PhysicalDefense')+value(s,'MagicalDefense'):
            type==='weapon'?value(s,'PhysicalAttack')+value(s,'MagicalAttack'):value(s,'MagicPoint');
          return [Number(!item.passiveIds?.length),Number(!s.Agility),Number(Object.values(s).every(n=>n>=0)),power,
            Object.values(s).reduce((a,n)=>a+(Number(n)||0),0)];
        };
        const pool=catalog.equipment.filter(item=>result.stock.get(item.id)>0 && C.eligible(item,native,type) &&
          (item.passiveIds?.length || Object.values(item.stats || {}).some(n=>n>0)))
          .sort((a,b)=>compare(rank(a),rank(b)) || a.id-b.id);
        if(pool.length)vacancies.push({position,slot,pool});
      }
    }
    function fillVacancies(batch,retrySingle=true){
      if(!batch.length || stopped(state))return;
      const free=new Map(result.stock),next=members.slice(),gearByPosition=new Map();
      for(const id of members.flatMap(m=>C.equipmentIds(m.equipment)))free.set(id,(free.get(id)||0)-1);
      let lastItem;
      for(const {position,slot,pool} of batch){
        const member=members[position];
        for(const item of pool){
          if(stopped(state))break;
          if(!(free.get(item.id)>0))continue;
          const gear=placed(gearByPosition.get(position) || member.equipment,slot,item.id);
          if(item.passiveIds?.length && !probe(member,gear))continue;
          gearByPosition.set(position,gear);lastItem=item.id;
          free.set(item.id,free.get(item.id)-1);break;
        }
      }
      if(!gearByPosition.size || stopped(state))return;
      for(const [position,gear] of gearByPosition)next[position]=probe(members[position],gear);
      const valid=next.every((m,i)=>m && members[i].roles.every(role=>m.roles.includes(role)));
      const scored=valid && !validateParty(catalog,snapshot,next,options) && scoreParty(next,undefined,true,true);
      if(holdsObjectives(scored) && (comparePartyScores(scored,result)<0 ||
        compare(resourceTotals(scored.evaluation),resourceTotals(result.evaluation))<=0)){
        members.splice(0,members.length,...next);Object.assign(result,scored,{members:next,estimated:false});
      }else if(batch.length>1){
        const half=Math.ceil(batch.length/2);
        fillVacancies(batch.slice(0,half));fillVacancies(batch.slice(half));
      }else if(retrySingle){
        const slot=batch[0];
        fillVacancies([{...slot,pool:slot.pool.filter(item=>item.id!==lastItem)}],false);
      }
    }
    fillVacancies(vacancies);
  }
  function rankParties(catalog,snapshot,callbacks) {
    const options=defaults(callbacks.options || {}),state=stateFor(options);
    const nowFn=callbacks.now || (()=>performance.now());
    const phases=callbacks.phaseDeadlines || null;
    let activeDeadline=phases?phases.phase1End:Infinity;
    const phaseExpired=(end=activeDeadline)=>(Number.isFinite(end) && nowFn()>=end) || !!callbacks.searchExpired?.();
    const setDeadline=(end,targetState=state)=>{
      const fn=()=>phaseExpired(end);
      if(targetState===state)activeDeadline=end;
      if(phases || callbacks.searchExpired)targetState.expired=fn;
      if(targetState===state)callbacks.setPhaseExpired?.(phases || callbacks.searchExpired?fn:null);
    };
    if(phases || callbacks.searchExpired)state.expired=()=>phaseExpired();
    if (typeof callbacks.evaluate!=='function') throw new Error('A native-mechanics evaluator is required.');
    if (!Number.isInteger(options.partySize) || options.partySize<1 || options.partySize>8) throw new Error('Party size must be between 1 and 8.');
    const native=new Set(catalog.characters.map(c=>c.id));
    const availablePeople=snapshot.characters.filter(c=>C.joined(c)&&native.has(c.id)).map(c=>c.id);
    const requests=Object.entries(options.effectRequests || {}).filter(([,statuses])=>Array.isArray(statuses) && statuses.length);
    const fixed=(options.fixedCharacterIds || []).map(Number);
    const builds=options.fixedBuilds || {}, chosen=new Map();
    for(const recipient of [...requests.map(([id])=>id),...Object.keys(builds)])if(!fixed.includes(Number(recipient)))fixed.push(Number(recipient));
    options.fixedCharacterIds=fixed;
    if (fixed.some(id=>!availablePeople.includes(id)) || new Set(fixed).size!==fixed.length || fixed.length>options.partySize) throw new Error('Fixed characters must be available, unique, and fit the party.');
    const people=fixed.length===options.partySize?fixed:availablePeople;
    const teams=combinations(people.filter(id=>!fixed.includes(id)),options.partySize-fixed.length).map(ids=>[...fixed,...ids]);
    const results=[],candidateCache=new Map();
    const ownedStock=inventory(snapshot);
    // Preserve one saved setup per character; alternative Resonances belong to the bounded search.
    const seedState=stateFor(options),fallback=new Map();
    setDeadline(phases?phases.phase1End:Infinity,seedState);
    let considered=0,teamCount=0,reported=0;
    // Steps the player sees: each character's options (unless outsiders' gear is reserved), parties, then the finish (and bench if any).
    const stepKeys=[...(options.reserveNonParty?['parties','finish']:['options','parties','finish']),...(options.benchIds?.length?['bench']:[])];
    let stage=null;
    const stageOf=(key,done,total)=>({key,step:stepKeys.indexOf(key)+1,steps:stepKeys.length,...(total==null?{}:{done,total})});
    const progress=(message,force,next)=>{
      if(next)stage=next;
      if(force || Date.now()-reported>=250){reported=Date.now();callbacks.progress?.(message,stage);}
    };
    const nameOf=id=>catalog.characters.find(c=>c.id===id)?.name || `#${id}`;
    // Score the exact paid assignment on the current encounter. The character forecast's
    // damage and assumed statuses are never copied into the party's battle evaluation.
    for(const [key,build] of Object.entries(builds)){
      const id=Number(key),invalid=C.validPlan(catalog,snapshot,id,build,builds,false);
      if(invalid)throw new Error(nameOf(id)+' — '+invalid);
      if(!Array.isArray(build.equippedSkillIds) || !build.equippedSkillIds.every(C.equipId))throw new Error(nameOf(id)+' — invalid selected abilities.');
      const equippedSkillIds=build.equippedSkillIds.filter(positive);
      const {visionId,weaponId,armorId,accessoryIds,actionRoute}=build;
      const equipment={visionId,weaponId,armorId,accessoryIds:accessoryIds.slice()};
      const fixedActionId=build.actionId || actionRoute?.skillId || undefined;
      const evaluation=callbacks.evaluate({characterId:id,visionId,equipment,equippedSkillIds,fixedActionId,fixedRoute:actionRoute,quickSearch:!actionRoute,
        enemy:callbacks.enemy,options});
      seedState.evaluations++;
      if(!evaluation?.valid || !Number.isFinite(evaluation.score) || !sameIds(evaluation.equippedSkillIds,equippedSkillIds) ||
        fixedActionId && evaluation.skillId!==fixedActionId)throw new Error(nameOf(id)+' — '+(evaluation?.reason || 'The selected build could not perform its chosen action.'));
      const member={characterId:id,visionId,equipment,selectedSkillSlots:build.equippedSkillIds.slice(),
        evaluation,score:evaluation.score,roles:rolesOf(evaluation)};
      member.key=assignmentKey(member);
      chosen.set(id,member);
    }
    const reservedGear=countsOf([...chosen.values()].flatMap(m=>C.equipmentIds(m.equipment)));
    const heldVisions=C.takenVisions(snapshot,0,builds,false);
    const openVisions=(options.visionIds || [-1,...(snapshot.resonances || []).map(v=>v.id)]).filter(id=>!heldVisions.has(id));
    const focused=(chosen.size>0 || options.manualPartyIds?.length>0) && typeof callbacks.supportCandidates==='function';
    const forTeammates=stock=>{
      if(!reservedGear.size)return stock;
      const available=new Map(stock);
      for(const [id,n] of reservedGear)available.set(id,Math.max(0,(stock.get(id)||0)-n));
      return available;
    };
    const sumOf=members=>({score:members.reduce((sum,m)=>sum+m.score,0),evaluation:null});
    const partyCap=Math.max(64,Math.floor(options.maxEvaluations/2));
    const partyStopped=()=>{
      const reason=(state.partyEvaluations||0)>=partyCap?'party evaluation budget':state.expired?.()?'time budget':'';
      if(reason){state.truncated=true;state.reasons.add(reason);return true;}
      return false;
    };
    const partyScore=(members,samples,compareSupportPolicies=true,finalist=false,recordTimeline=false,force=false)=>{
      if(!callbacks.evaluateParty)return sumOf(members);
      if(!force && partyStopped())return null;
      state.partyEvaluations=(state.partyEvaluations||0)+(samples && samples<=QUICK_SAMPLES?1:2);
      const detail=callbacks.evaluateParty(members,{enemy:callbacks.enemy,options,...(samples?{samples}:{}),compareSupportPolicies,...(finalist?{finalist:true}:{}),...(recordTimeline?{recordTimeline:true}:{})});
      return detail && Number.isFinite(Number(detail.score))?{score:Number(detail.score),coverage:detail.effectCoverageFraction,evaluation:detail}:null;
    };
    const stockByTeam=new Map(),stockKeys=new WeakMap();
    const stockFor=team=>{
      if(!options.reserveNonParty)return ownedStock;
      const key=team.slice().sort((a,b)=>a-b).join(',');
      if(!stockByTeam.has(key))stockByTeam.set(key,reserveOutside(snapshot,team,ownedStock));
      return stockByTeam.get(key);
    };
    const candidateKey=(id,stock)=>{
      if(!stockKeys.has(stock))stockKeys.set(stock,[...stock].sort((a,b)=>a[0]-b[0]).map(([item,n])=>item+':'+n).join(','));
      return id+':'+stockKeys.get(stock);
    };
    const pending=new Set(teams.flatMap(team=>team.filter(id=>!chosen.has(id)).map(id=>candidateKey(id,stockFor(team)))));
    let checkpointBest=null;
    const partyCost=result=>result.members.reduce((sum,member)=>sum+(Number(member.evaluation?.skillCost)||0),0);
    const partyKey=members=>members.map(assignmentKey).sort().join('|');
    function distinctFinalists(ranked,limit){
      const seen=new Set(),kept=[];
      for(const row of ranked){
        const key=partyKey(row.members);
        if(seen.has(key))continue;
        seen.add(key);kept.push(row);
        if(kept.length>=limit)break;
      }
      return kept;
    }
    const checkpoint=result=>{
      if(!Number.isFinite(result.score) || validateParty(catalog,snapshot,result.members,options) ||
        checkpointBest && (comparePartyScores(result,checkpointBest)>0 || comparePartyScores(result,checkpointBest)===0 && partyCost(result)>=partyCost(checkpointBest)))return;
      checkpointBest={...result,members:result.members.slice()};
      callbacks.checkpoint?.({results:[checkpointBest],...(result.checkpointReason?{reasons:[result.checkpointReason]}:{})});
    };
    const baselineIds=(snapshot.party || []).filter(id=>people.includes(id)).slice(0,options.partySize);
    let baseline=null;
    if(callbacks.savedMember && !options.locks && options.maxEvaluations>=options.partySize*2){
      const active=[...new Set([...fixed,...baselineIds,...people])].slice(0,options.partySize);
      const savedTeam=new Map(active.map(id=>[id,snapshot.characters.find(c=>c.id===id)]));
      if(chosen.size){
        const stock=new Map(forTeammates(stockFor(active))),visions=new Set(heldVisions);
        const claim=id=>{
          if(!(stock.get(id)>0))return -1;
          stock.set(id,stock.get(id)-1);
          return id;
        };
        for(const [id,saved] of savedTeam){
          if(chosen.has(id))continue;
          const gear=saved.equipment,visionId=visions.has(gear.visionId)?-1:gear.visionId;
          if(visionId>0)visions.add(visionId);
          savedTeam.set(id,{...saved,equipment:{visionId,weaponId:claim(gear.weaponId),armorId:claim(gear.armorId),
            accessoryIds:gear.accessoryIds.map(claim)}});
        }
      }
      const trySaved=(id,role)=>{
        if(chosen.has(id))return chosen.get(id);
        if(stopped(seedState))return null;
        const saved=savedTeam.get(id);
        if(!saved?.equipment)return null;
        const {equipment}=saved,visionId=Number(equipment.visionId);
        const evaluate=(equippedSkillIds,fixedActionId)=>{
          if(stopped(seedState))return null;
          seedState.evaluations++;
          const ev=callbacks.evaluate({characterId:id,visionId,equipment,equippedSkillIds,fixedActionId});
          if(!ev?.valid || !Number.isFinite(ev.score))return null;
          return {characterId:id,visionId,equipment,score:ev.score,evaluation:ev,roles:rolesOf(ev),
            key:id+':'+visionId+':'+keyOf(equipment)+':skills:'+equippedSkillIds.join(',')};
        };
        return callbacks.savedMember(saved,role,evaluate);
      };
      const members=active.map(id=>trySaved(id));
      const required=[['healer',options.minHealers],['protector',options.minProtectors]];
      const count=role=>members.filter(m=>m?.roles.includes(role)).length;
      for(const [role,minimum] of required){
        for(let i=0;i<members.length && count(role)<minimum;i++){
          if(members[i]?.roles.includes(role))continue;
          const alt=trySaved(active[i],role);
          if(alt?.roles.includes(role) && required.every(([other,min])=>
            other===role || !members[i]?.roles.includes(other) || alt.roles.includes(other) || count(other)>min))members[i]=alt;
        }
      }
      if(members.length===options.partySize && members.every(Boolean) && !validateParty(catalog,snapshot,members,options)){
        const scored=partyScore(members,undefined,requests.length>0);
        if(scored){const result={members,...scored,stock:stockFor(active),estimated:false,
          checkpointReason:chosen.size?'Starting party with the selected character builds.':requests.length?'Initial party on saved gear with requested effects checked in turn order.':'Initial party on saved gear with one selected action per member. Alternative support policies are being compared.'};
          results.push(result);checkpoint(result);}
      }
    }
    for(const id of people){
      if(chosen.has(id)){fallback.set(id,[chosen.get(id)]);continue;}
      if(focused){fallback.set(id,[]);continue;}
      const person=snapshot.characters.find(c=>c.id===id);
      const vision=Number(person.equipment.visionId);
      const fallbackQuick=args=>({...args,quickSearch:args.quickSearch ?? true,jointAbilityBudget:args.jointAbilityBudget ?? 8,shouldStop:()=>stopped(seedState)});
      const fallbackCallbacks={...callbacks,quickSearch:true,evaluate:args=>callbacks.evaluate(fallbackQuick(args)),
        ...(callbacks.evaluateGear?{evaluateGear:(args,seed)=>callbacks.evaluateGear(fallbackQuick(args),seed)}:{})};
      fallback.set(id,buildCandidates(catalog,snapshot,id,fallbackCallbacks,{...options,jointOptimization:false,perLoadoutBudget:0,
        visionIds:[heldVisions.has(vision)?-1:vision]},forTeammates(ownedStock),seedState));
    }
    state.cache=seedState.cache;state.evaluations=seedState.evaluations;
    // Establish a fully simulated stock-safe incumbent before searching alternative gear and Resonances.
    for(const team of [fixed.length===options.partySize?fixed:baselineIds,...teams]){
      if(team.length!==options.partySize || new Set(team).size!==team.length)continue;
      const members=team.map(id=>(fallback.get(id)||[])[0]),stock=stockFor(team);
      if(!members.every(Boolean) || validateParty(catalog,snapshot,members,options) ||
        [...countsOf(members.flatMap(member=>C.equipmentIds(member.equipment)))].some(([id,count])=>count>(stock.get(id)||0)))continue;
      const scored=partyScore(members);
      if(!scored)break;
      const result={members,...scored,stock,estimated:false};
      results.push(result);checkpoint(result);
      if(team.length===baselineIds.length && team.every(id=>baselineIds.includes(id)))baseline={...result,valid:true,warning:''};
      break;
    }
    const candidatesFor=(id,stock)=>{
      if(chosen.has(id))return [chosen.get(id)];
      const key=candidateKey(id,stock);
      if(candidateCache.has(key))return candidateCache.get(key);
      const reserve=focused && options.manualPartyIds?.length && callbacks.evaluateGear && options.maxEvaluations>=128?
        Math.min(96*(options.partySize-chosen.size),Math.floor(options.maxEvaluations/12)):
        options.jointOptimization && !focused?Math.min(options.partySize*options.maxResults*2,Math.floor(options.maxEvaluations/8)):0;
      const remaining=Math.max(0,options.maxEvaluations-state.evaluations-reserve);
      const remainingSlices=Math.max(1,pending.size);
      const share=Math.ceil(remaining/remainingSlices);
      pending.delete(key);
      const prevDeadline=activeDeadline;
      const phaseCap=phases?(Number.isFinite(prevDeadline)?prevDeadline:phases.phase1End):Infinity;
      const charStart=nowFn();
      const charDeadline=Number.isFinite(phaseCap)?charStart+Math.max(0,phaseCap-charStart)/remainingSlices:Infinity;
      if(focused){
        const available=forTeammates(stock);
        const limit=state.evaluations+share;
        const supportDeadline=Number.isFinite(charDeadline)?charStart+(charDeadline-charStart)*0.5:Infinity;
        setDeadline(supportDeadline,state);
        const allowEvaluation=()=>{
          if(state.evaluations>=limit){state.reasons.add('character gear budget');return false;}
          if(phaseExpired(supportDeadline)){state.truncated=true;state.reasons.add('time budget');return false;}
          state.evaluations++;
          return true;
        };
        state.truncated=true;
        state.reasons.add('support loadout shortlist');
        const portfolio=callbacks.supportCandidates(id,available,heldVisions,allowEvaluation);
        const manual=!!options.manualPartyIds?.length;
        if((manual || !requests.length) && options.jointOptimization && limit-state.evaluations>=4 && !phaseExpired(charDeadline)){
          // A provider packet is only a seed. Compare paid attacks and complete gear sets on
          // the strongest observed Visions, including equipment whose benefits come from passives.
          const ranked=portfolio.slice().sort((a,b)=>b.evaluation.score-a.evaluation.score);
          const saved=snapshot.characters.find(c=>c.id===id);
          const ownedVisions=new Set((snapshot.resonances || []).map(v=>v.id));
          const observed=manual?ranked.map(row=>row.visionId):[ranked[0]?.visionId];
          const visionIds=[...new Set([...observed,Number(saved.equipment.visionId),-1])]
            .filter(vision=>Number.isFinite(vision) && (vision===-1 || ownedVisions.has(vision)) && !heldVisions.has(vision)).slice(0,manual?3:2);
          const perVision=manual?Math.min(120,options.perLoadoutBudget):4;
          const ordinaryOptions={...options,visionIds,perLoadoutBudget:perVision,
            maxEvaluations:Math.min(limit,state.evaluations+(manual?visionIds.length*(perVision+4):12))};
          const ordinaryState={...state,options:ordinaryOptions,cache:new Map(),routeCaches:new WeakMap(),reasons:new Set(),truncated:false};
          setDeadline(charDeadline,ordinaryState);
          callbacks.setPhaseExpired?.(phases || callbacks.searchExpired?()=>phaseExpired(charDeadline):null);
          const quick=args=>({...args,quickSearch:true,jointAbilityBudget:manual?12:4,shouldStop:()=>stopped(ordinaryState)});
          const ordinary={...callbacks,quickSearch:true,evaluate:args=>callbacks.evaluate(quick(args)),
            evaluateGear:callbacks.evaluateGear && ((args,seed)=>callbacks.evaluateGear(quick(args),seed)),supportAssignments:null,supportGearIds:null};
          portfolio.push(...buildCandidates(catalog,snapshot,id,ordinary,
            ordinaryOptions,available,ordinaryState));
          state.evaluations=ordinaryState.evaluations;
          if(ordinaryState.truncated)state.truncated=true;
          for(const reason of ordinaryState.reasons)state.reasons.add(reason);
        }
        setDeadline(prevDeadline,state);
        const unique=new Map();
        for(const row of portfolio){
          if(row.characterId!==id || !row.evaluation?.valid || !Number.isFinite(row.evaluation.score) ||
            heldVisions.has(row.visionId) || !fits(row.equipment,available))continue;
          const member={...row,score:row.evaluation.score,roles:rolesOf(row.evaluation)};
          member.key=assignmentKey(member);
          const previous=unique.get(member.key);
          if(!previous || compareCandidates(member,previous)<0){
            if(Number.isFinite(previous?.preparedScore) && !(Number(member.preparedScore)>=previous.preparedScore))
              member.preparedScore=previous.preparedScore;
            unique.set(member.key,member);
          }else if(Number.isFinite(member.preparedScore) && !(Number(previous.preparedScore)>=member.preparedScore)){
            previous.preparedScore=member.preparedScore;
          }
        }
        candidateCache.set(key,[...unique.values()]);
      }else{
        const memberOptions={...options,...(chosen.size?{visionIds:openVisions}:{}),maxEvaluations:state.evaluations+share};
        const local={...state,options:memberOptions,reasons:new Set(),truncated:false};
        // Check promising member substitutions in a complete party while gear is still being
        // generated. Each character gets a few full-party checks beyond the saved incumbent.
        let incumbentChecks=0;
        const candidate=member=>{
          callbacks.candidate?.(member);
          if(!options.jointOptimization || !checkpointBest || incumbentChecks>=options.partySize*2)return;
          const i=checkpointBest.members.findIndex(c=>c.characterId===id);
          if(i<0 || member.score<=checkpointBest.members[i].score && !requestedStatusKeys(requests,id,member.evaluation).length)return;
          const members=checkpointBest.members.slice();members[i]=member;
          if(validateParty(catalog,snapshot,members,options))return;
          incumbentChecks++;
          const scored=partyScore(members);
          if(scored)checkpoint({members,...scored,stock:stockFor(members.map(m=>m.characterId)),estimated:false});
        };
        const available=forTeammates(stock);
        setDeadline(charDeadline,local);
        callbacks.setPhaseExpired?.(phases || callbacks.searchExpired?()=>phaseExpired(charDeadline):null);
        const quick=args=>({...args,quickSearch:args.quickSearch ?? true,jointAbilityBudget:args.jointAbilityBudget ?? 8,shouldStop:()=>stopped(local)});
        const memberCallbacks={...callbacks,quickSearch:true,candidate,
          evaluate:args=>callbacks.evaluate(quick(args)),
          ...(callbacks.evaluateGear?{evaluateGear:(args,seed)=>callbacks.evaluateGear(quick(args),seed)}:{})};
        const generated=share>0 && !stopped(local)?buildCandidates(catalog,snapshot,id,memberCallbacks,memberOptions,available,local):[];
        setDeadline(prevDeadline,state);
        state.evaluations=local.evaluations;
        if(local.truncated || !share)state.truncated=true;
        for(const reason of local.reasons)state.reasons.add(reason==='evaluation budget'?'character gear budget':reason);
        if(!share)state.reasons.add('character gear budget');
        const combined=new Map();
        for(const candidate of [...generated,...(fallback.get(id)||[]).filter(c=>fits(c.equipment,available))]){
          const key=requests.length || callbacks.supportAssignments?assignmentKey(candidate):candidate.key;
          const previous=combined.get(key);
          if(!previous || compareCandidates(candidate,previous)<0)combined.set(key,candidate.key===key?candidate:{...candidate,key});
          if(requests.length && (Number.isFinite(candidate.preparedScore) || Number.isFinite(previous?.preparedScore))){
            const best=combined.get(key);
            combined.set(key,{...best,preparedScore:Math.max(candidate.preparedScore ?? -Infinity,previous?.preparedScore ?? -Infinity)});
          }
        }
        candidateCache.set(key,[...combined.values()]);
      }
      return candidateCache.get(key);
    };
    if(!options.reserveNonParty) {
      // Generate each character’s bounded options before ranking complete teams.
      for(const [n,id] of people.entries()) {
        progress(`Building ${nameOf(id)}’s options (${n+1} of ${people.length})…`,true,stageOf('options',n,people.length));
        candidatesFor(id,ownedStock);
      }
      // Compare the strongest member-score bounds first.
      const bound=new Map(teams.map(team=>[team,team.reduce((sum,id)=>sum+Math.max(0,...candidatesFor(id,ownedStock).map(c=>c.score)),0)]));
      teams.sort((a,b)=>bound.get(b)-bound.get(a));
    }
    // Teams share many identical ordered prefixes. Only the score is needed while extending
    // the beam; finalists always receive the full simulation with their actual member order.
    const partialScores=new Map();
    const rank=members=>{
      const key=members.map(member=>member.key).join('|');
      if(!partialScores.has(key)){
        if(partialScores.size>=8192)partialScores.clear();
        const {score,coverage,evaluation}=partyScore(members,QUICK_SAMPLES) || sumOf(members);
        partialScores.set(key,{score,coverage,evaluation:{tieBreakDamage:evaluation?.tieBreakDamage}});
      }
      return partialScores.get(key);
    };
    if(!baseline && baselineIds.length===options.partySize) {
      const members=baselineIds.map(id=>{
        const person=snapshot.characters.find(c=>c.id===id);
        return (fallback.get(id)||[]).find(c=>c.visionId===Number(person.equipment.visionId) && keyOf(c.equipment)===keyOf(person.equipment));
      });
      if(members.every(Boolean)) {
        const warning=validateParty(catalog,snapshot,members,options);
        const scored=partyScore(members);
        if(scored){baseline={members,...scored,stock:stockFor(baselineIds),estimated:false,valid:!warning,warning};if(!warning)checkpoint(baseline);}
      }
    }
    // Keep the best route to each required role count through both cheap and simulated pruning.
    const minima=[options.minHealers,options.minProtectors];
    const roleLimit=(ranked,limit)=>{
      if(ranked.length<=limit || !minima.some(Boolean))return ranked.slice(0,limit);
      const groups=new Map();
      for(const entry of ranked){
        const key=entry.healers+','+entry.protectors;
        if(!groups.has(key))groups.set(key,[]);
        groups.get(key).push(entry);
      }
      const buckets=[...groups.values()].sort((a,b)=>(b[0].healers+b[0].protectors)-(a[0].healers+a[0].protectors));
      const kept=[];
      for(let i=0;kept.length<limit;i++)for(const bucket of buckets){
        if(bucket[i])kept.push(bucket[i]);
        if(kept.length===limit)break;
      }
      return kept;
    };
    const trialLimit=focused?Math.min(options.beamWidth,Math.max(5,Math.ceil(options.maxEvaluations/Math.max(1,teams.length*options.partySize)))):options.jointOptimization?Math.min(options.beamWidth*3,Math.max(1,Math.ceil(options.maxEvaluations/Math.max(1,teams.length*options.partySize)))):Infinity;
    const providerKeys=new WeakMap(),supportProfiles=new WeakMap();
    const potentialSources=members=>{
      const keys=new Set();
      for(const member of members){
        if(!providerKeys.has(member))providerKeys.set(member,requestedStatusKeys(requests,member.characterId,member.evaluation));
        for(const key of providerKeys.get(member))keys.add(key);
      }
      return keys.size;
    };
    const openingPotential=members=>{
      if(!callbacks.supportProfile)return 0;
      let opener=0,enablers=0;
      for(const member of members){
        if(builds[member.characterId]?.actionId || builds[member.characterId]?.actionRoute)continue;
        if(!supportProfiles.has(member))supportProfiles.set(member,callbacks.supportProfile(member.evaluation));
        const p=supportProfiles.get(member);
        // Bounded shortlist hint only. Independent damage dealers, command enablers and
        // the best multi-action setup each get a trial; only the actual fight can rank them.
        opener=Math.max(opener,p.group+p.immediate+(p.extra || 0)*p.immediate+(p.single || 0));
        enablers+=p.enabler;
      }
      return opener+(enablers?1+Number(opener>1):0);
    };
    const preferPotential=(a,b)=>b.potentialSources-a.potentialSources || b.preparedGain-a.preparedGain;
    setDeadline(phases?phases.phase2End:Infinity,state);
    for (const team of teams) {
      if(teamCount>0 && stopped(state))break;
      teamCount++;
      progress(`Comparing parties (${teamCount} of ${teams.length})…`,teamCount===1,stageOf('parties',teamCount-1,teams.length));
      const stock=stockFor(team);
      const reservedVisions=new Set(options.reserveNonParty?snapshot.characters.filter(c=>C.joined(c) && !team.includes(c.id)).map(c=>Number(c.equipment?.visionId)).filter(positive):[]);
      const candidates=new Map(team.map(id=>[id,candidatesFor(id,stock).filter(c=>!reservedVisions.has(c.visionId))]));
      const order=team.slice().sort((a,b)=>candidates.get(a).length-candidates.get(b).length);
      const manualSearch=focused && !!options.manualPartyIds?.length;
      const byScore=manualSearch?new Map(order.map(id=>[id,candidates.get(id).slice().sort(compareCandidates)])):null;
      const itemCounts=new WeakMap();
      const countsFor=member=>{
        if(!itemCounts.has(member))itemCounts.set(member,countsOf(C.equipmentIds(member.equipment)));
        return itemCounts.get(member);
      };
      const canAdd=(partial,member)=>{
        if(member.visionId>0 && partial.visions.has(member.visionId))return false;
        for(const [id,n] of countsFor(member))if((partial.used.get(id)||0)+n>(stock.get(id)||0))return false;
        return true;
      };
      const freeAttackers=manualSearch && options.goals?.includes('damage') && callbacks.supportProfile?
        order.filter(id=>!chosen.has(id) && byScore.get(id).length).map(id=>byScore.get(id)[0]).sort(compareCandidates):[];
      const proposedTeams=new Set();
      if(freeAttackers.length>1)for(const attacker of freeAttackers.slice(0,2)){
        if(stopped(state))break;
        // Give a leading attacker first choice of contested gear. Compare the whole roster
        // with a group support opener, an extra-action provider and the best remaining damage.
        const partial={members:[],visions:new Set(),used:new Map()},remaining=new Set(team);
        const take=member=>{
          remaining.delete(member.characterId);partial.members.push(member);
          if(member.visionId>0)partial.visions.add(member.visionId);
          for(const [id,n] of countsFor(member))partial.used.set(id,(partial.used.get(id)||0)+n);
        };
        for(const id of team)if(chosen.has(id))take(chosen.get(id));
        if(!canAdd(partial,attacker))continue;
        take(attacker);
        const takeBest=utility=>{
          let best=null,bestPriority=0;
          for(const id of remaining)for(const member of byScore.get(id)){
            if(!canAdd(partial,member))continue;
            let priority=1;
            if(utility){
              if(!supportProfiles.has(member))supportProfiles.set(member,callbacks.supportProfile(member.evaluation));
              priority=utility(supportProfiles.get(member));
            }
            if(priority>0 && (priority>bestPriority || priority===bestPriority && member.score>best.score)){
              best=member;bestPriority=priority;
            }
            if(!utility)break; // The first compatible assignment has this member's best score.
          }
          if(best)take(best);
          return !!best;
        };
        takeBest(p=>p.group+p.immediate+(p.extra || 0)*p.immediate);
        if(!callbacks.supportProfile(attacker.evaluation).enabler)takeBest(p=>p.enabler);
        while(remaining.size){if(!takeBest())break;}
        if(remaining.size || validateParty(catalog,snapshot,partial.members,options))continue;
        const members=partial.members,key=partyKey(members);
        if(proposedTeams.has(key))continue;proposedTeams.add(key);
        const scored=partyScore(members,QUICK_SAMPLES);considered++;
        if(scored)results.push({members,...scored,stock,estimated:true});
      }
      const capacity=order.map(id=>['healer','protector'].map(role=>Number(candidates.get(id).some(c=>c.roles.includes(role)))));
      let beam=[{members:[],used:new Map(),visions:new Set(),score:0,healers:0,protectors:0,preparedGain:0}];
      for(let depth=0;depth<order.length;depth++) {
        const remainingRoles=capacity.slice(depth+1).reduce((sum,row)=>[sum[0]+row[0],sum[1]+row[1]],[0,0]);
        const next=[];
        for(const partial of beam)for(const candidate of candidates.get(order[depth])) {
          if(!canAdd(partial,candidate))continue;
          const members=[...partial.members,candidate];
          const healers=Math.min(minima[0],partial.healers+Number(candidate.roles.includes('healer')));
          const protectors=Math.min(minima[1],partial.protectors+Number(candidate.roles.includes('protector')));
          if(healers+remainingRoles[0]<minima[0] || protectors+remainingRoles[1]<minima[1])continue;
          const used=new Map(partial.used);for(const [id,n]of countsFor(candidate))used.set(id,(used.get(id)||0)+n);
          const visions=new Set(partial.visions);if(candidate.visionId>0)visions.add(candidate.visionId);
          const entry={members,used,visions,score:partial.score+candidate.score,estimated:true,healers,protectors};
          entry.openingPotential=openingPotential(members);
          if(requests.length){
            entry.potentialSources=potentialSources(members);
            entry.preparedGain=partial.preparedGain+Math.max(0,(candidate.preparedScore ?? candidate.score)-candidate.score);
          }
          next.push(entry);
        }
        let trials=next;
        if(options.jointOptimization && next.length>trialLimit){
          state.truncated=true;state.reasons.add('party simulation shortlist');
          next.sort((a,b)=>(requests.length?preferPotential(a,b):0) || b.score-a.score);
          const chosen=new Set(),profiles=new Set();
          if(callbacks.supportProfile && trialLimit>=2){
            chosen.add(next[0]);
            const supportFirst=next.slice().sort((a,b)=>b.openingPotential-a.openingPotential ||
              (requests.length?preferPotential(a,b):0) || b.score-a.score);
            chosen.add(supportFirst[0]);
            if(trialLimit>=3)chosen.add(next.reduce((best,entry)=>entry.score>best.score?entry:best));
          }
          if(manualSearch && depth+1<order.length){
            // Save a trial for the allocation that leaves the strongest plausible teammates.
            // Claim items and Resonances sequentially across remaining teammates so two slots
            // cannot double-count the same single-copy gear or Vision.
            const remaining=order.slice(depth+1);
            let best=null,bestTotal=-Infinity;
            for(const entry of next){
              let total=entry.score;
              const used=new Map(entry.used),visions=new Set(entry.visions);
              for(const id of remaining){
                const fit=byScore.get(id).find(member=>{
                  if(member.visionId>0 && visions.has(member.visionId))return false;
                  for(const [itemId,n] of countsFor(member))if((used.get(itemId)||0)+n>(stock.get(itemId)||0))return false;
                  return true;
                });
                if(!fit){total=-Infinity;break;}
                total+=fit.score;
                if(fit.visionId>0)visions.add(fit.visionId);
                for(const [itemId,n] of countsFor(fit))used.set(itemId,(used.get(itemId)||0)+n);
              }
              if(total>bestTotal){best=entry;bestTotal=total;}
            }
            if(best)chosen.add(best);
          }
          // Reserve shortlist slots for distinct Resonance and role profiles before roleLimit fills the rest.
          const diversityReserve=trialLimit>=4?Math.max(1,Math.floor(trialLimit/3)):0;
          const roleQuota=Math.max(chosen.size,trialLimit-diversityReserve);
          for(const row of roleLimit(next,Math.min(roleQuota,options.beamWidth))){
            if(chosen.size>=roleQuota)break;chosen.add(row);
          }
          // Prefer distinct role combinations first, then distinct Resonance and role combinations.
          const roleSig=entry=>entry.members.map(m=>m.roles.slice().sort().join(',')).join('|');
          const profile=entry=>entry.members.map(m=>m.visionId+'/'+m.roles.join(',')).join('|');
          const roleSigs=new Set([...chosen].map(roleSig));
          for(const entry of chosen)profiles.add(profile(entry));
          for(const entry of next){
            if(chosen.size>=trialLimit)break;
            const sig=roleSig(entry);
            if(!roleSigs.has(sig)){chosen.add(entry);roleSigs.add(sig);profiles.add(profile(entry));}
          }
          for(const entry of next){
            if(chosen.size>=trialLimit)break;
            const key=profile(entry);
            if(!profiles.has(key)){chosen.add(entry);profiles.add(key);}
          }
          for(const row of roleLimit(next,Math.min(trialLimit,options.beamWidth))){
            if(chosen.size>=trialLimit)break;chosen.add(row);
          }
          for(const entry of next){if(chosen.size>=trialLimit)break;chosen.add(entry);}
          trials=[...chosen];
        }
        let simulated=0;
        for(const entry of trials){
          if(simulated>0 && (callbacks.evaluateParty?partyStopped():state.expired?.()))break;
          progress(`Comparing parties (${teamCount} of ${teams.length}), member ${depth+1} of ${order.length} · ${considered} combinations checked…`);
          Object.assign(entry,rank(entry.members));considered++;simulated++;
        }
        if(simulated<trials.length)trials=trials.slice(0,simulated);
        trials.sort((a,b)=>{
          if(requests.length && depth+1<order.length){
            // A support specialist or conditional recipient can precede the partner
            // who makes their kit valuable. These hints expire once the team is whole.
            return (b.coverage || 0)-(a.coverage || 0) || preferPotential(a,b) || b.score-a.score;
          }
          return comparePartyScores(a,b);
        });
        if(trials.length>options.beamWidth){state.truncated=true;state.reasons.add('party beam');}
        beam=roleLimit(trials,options.beamWidth);
        if(callbacks.supportProfile && depth+1<order.length && trials.length>beam.length && beam.length>=2){
          const opener=trials.reduce((best,row)=>row.openingPotential>best.openingPotential?row:best);
          if(opener.openingPotential && !beam.includes(opener)){
            const index=beam.findLastIndex(entry=>entry.healers===opener.healers && entry.protectors===opener.protectors);
            if(index>0)beam[index]=opener;
          }
        }
        if(!beam.length)break;
      }
      const qualified=beam.filter(result=>!validateParty(catalog,snapshot,result.members,options));
      if(qualified.length){
        const result=qualified[0],scored=partyScore(result.members);
        if(scored){Object.assign(result,scored,{estimated:false});checkpoint({...result,stock});}
      }
      for(const result of qualified)results.push({...result,stock});
      results.sort(comparePartyScores);
      // Spare results: filling empty slots can make near-duplicates identical.
      if(results.length>options.maxResults*5){
        const kept=distinctFinalists(results,options.maxResults*5);
        results.length=0;results.push(...kept);
      }
    }
    if(checkpointBest && !results.some(result=>result.members.every((member,i)=>member.key===checkpointBest.members[i]?.key)))
      results.push(checkpointBest);
    // Compare leading finalists on every sample. The rest are spares for duplicates, and every party shown is fully re-scored.
    results.sort(comparePartyScores);
    const finalistCount=options.maxResults*2;
    for(const [n,result] of distinctFinalists(results,finalistCount).entries())if(result.estimated){
      if(n>0 && (callbacks.evaluateParty?partyStopped():state.expired?.()))break;
      const scored=partyScore(result.members,undefined,true,true,false,n===0);
      if(scored){Object.assign(result,scored,{estimated:false});checkpoint(result);}
    }
    results.sort(comparePartyScores);
    setDeadline(phases?phases.phase3End:Infinity,state);
    const gearFinalists=focused && callbacks.evaluateGear && callbacks.evaluateParty?distinctFinalists(results.filter(row=>!row.estimated),options.maxResults):[];
    const refineFinalists=options.jointOptimization && (!focused || typeof callbacks.refine==='function') && !stopped(state)?distinctFinalists(results.filter(result=>!result.estimated),focused?options.maxResults:finalistCount):[];
    const finishTotal=Math.max(1,gearFinalists.length+refineFinalists.length+Math.min(options.maxResults,results.length));
    let finishDone=0;
    progress('Finishing the top parties…',true,stageOf('finish',0,finishTotal));
    if(gearFinalists.length){
      for(const finalist of gearFinalists){
        if(stopped(state))break;
        refinePartyGear(catalog,snapshot,finalist,callbacks,state,candidatesFor,partyScore);
        checkpoint(finalist);
        finishDone++;
        progress('Finishing the top parties…',true,stageOf('finish',finishDone,finishTotal));
      }
      results.sort(comparePartyScores);
    }
    if(refineFinalists.length){
      const refined=new WeakMap();
      for(const result of refineFinalists){
      if(stopped(state))break;
      const proposals=[],originalMembers=result.members;
      for(let n=0;n<result.members.length;n++){
        const member=result.members[n];
        if(chosen.has(member.characterId) || stopped(state) || !member.evaluation?.turn)continue;
        progress(`Refining ${nameOf(member.characterId)} in a complete party…`);
        const supportRoles=['healer','protector'].filter(role=>{
          const minimum=role==='healer'?options.minHealers:options.minProtectors;
          return result.members.filter((other,index)=>index!==n && other.roles.includes(role)).length<minimum;
        });
        if(!refined.has(member))refined.set(member,new Map());
        const cache=refined.get(member),key=supportRoles.join(',');
        if(!cache.has(key)){
          state.evaluations++;
          cache.set(key,(callbacks.refine || callbacks.evaluate)({characterId:member.characterId,visionId:member.visionId,equipment:member.equipment,
            refineEvaluation:member.evaluation,supportRoles,quickSearch:true,jointAbilityBudget:16,shouldStop:()=>stopped(state),
            ...(options.locks?.skillIds?.length?{lockedSkillIds:options.locks.skillIds}:{})}));
        }
        const evaluation=cache.get(key);
        if(!evaluation || evaluation.valid===false || !Number.isFinite(Number(evaluation.score)))continue;
        const candidate={...member,evaluation,score:Number(evaluation.score),roles:rolesOf(evaluation)};
        proposals.push({n,candidate});
      }
      const quickScore=members=>partyScore(members,QUICK_SAMPLES);
      let members=result.members,quick=proposals.length?quickScore(members):null;
      for(const {n,candidate} of proposals){
        const member=members[n],next=members.slice();next[n]=candidate;
        if(!fits(candidate.equipment,result.stock) || validateParty(catalog,snapshot,next,options))continue;
        const scored=quick?quickScore(next):null;
        if(!scored || comparePartyScores(scored,quick)>0)continue;
        if(comparePartyScores(scored,quick)===0 && (Number(candidate.evaluation.skillCost)||0)>(Number(member.evaluation.skillCost)||0))continue;
        members=next;quick=scored;
      }
      if(members!==originalMembers){
        const scored=partyScore(members);
        if(scored && comparePartyScores(scored,result)<=0){result.members=members;Object.assign(result,scored);checkpoint(result);}
      }
      finishDone++;
      progress('Finishing the top parties…',true,stageOf('finish',finishDone,finishTotal));
      }
      results.sort(comparePartyScores);
    }
    const seen=new Set(),unique=[];
    for(const result of results) {
      if(unique.length>=options.maxResults)break;
      const previousMembers=result.members,previousKey=partyKey(previousMembers);
      if(!stopped(state))result.members=finalizeBuilds(catalog,snapshot,result.members,result.stock,callbacks,state,{explainOnly:focused});
      const key=partyKey(result.members);
      if(seen.has(key)){result.members=previousMembers;continue;}
      let scored;
      if(!result.estimated && key===previousKey){
        scored={score:result.score,coverage:result.coverage,evaluation:result.evaluation};
      }else{
        scored=partyScore(result.members,undefined,true,true,true,!unique.length);
        if(!result.estimated && (!scored || comparePartyScores(scored,result)>0)){
          result.members=previousMembers;scored={score:result.score,coverage:result.coverage,evaluation:result.evaluation};
        }
      }
      if(!scored)continue;
      const finalKey=partyKey(result.members);
      if(seen.has(finalKey))continue;
      seen.add(finalKey);unique.push(Object.assign(result,scored));checkpoint(result);
      finishDone=Math.min(finishTotal,finishDone+1);
      progress('Finishing the top parties…',true,stageOf('finish',finishDone,finishTotal));
    }
    // A sampled finalist may fall below an earlier fully simulated, legal party. Keep the
    // exact incumbent even when the shortlist is nonempty or reuses the same gear.
    if(checkpointBest){
      let cb=checkpointBest;
      if(!stopped(state) && !cb.members.some(m=>m.gearReasons)){
        const prevMembers=cb.members,prevKey=partyKey(prevMembers);
        const finMembers=finalizeBuilds(catalog,snapshot,cb.members,cb.stock,callbacks,state,{explainOnly:focused});
        if(partyKey(finMembers)===prevKey){
          cb={...cb,members:finMembers};
        }else{
          const finScore=partyScore(finMembers,undefined,true,true,true);
          cb=finScore && comparePartyScores(finScore,cb)<=0?{...cb,members:finMembers,...finScore}:{...cb,members:prevMembers};
        }
      }
      const key=partyKey(cb.members),index=unique.findIndex(result=>partyKey(result.members)===key);
      if(index<0)unique.push(cb);
      else if(comparePartyScores(cb,unique[index])<0 ||
        comparePartyScores(cb,unique[index])===0 && partyCost(cb)<partyCost(unique[index]))unique[index]=cb;
    }
    callbacks.setPhaseExpired?.(null);
    unique.sort((a,b)=>comparePartyScores(a,b) || partyCost(a)-partyCost(b));
    results.length=0;results.push(...unique);
    if(results.length>options.maxResults)results.length=options.maxResults;
    return {approximate:state.truncated,considered,evaluations:state.evaluations,truncated:state.truncated,
      reasons:[...state.reasons],teamsConsidered:teamCount,totalTeams:teams.length,
      results:results.map(({members,score,evaluation})=>({members,score,evaluation})),baseline,elapsedMs:Date.now()-state.started};
  }
  const api={rankParties,buildCandidates,finalizeBuilds,validateParty,inventory,compareCandidates};
  if(typeof module!=='undefined')module.exports=api;else root.CompanionSearch=api;
})(typeof globalThis!=='undefined'?globalThis:this);
