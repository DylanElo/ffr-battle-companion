// Full single-character search. All growing domains are traversed depth first.
(function(root) {
  'use strict';
  const C=typeof module!=='undefined'?require('./core.js'):root.Companion;
  const P=typeof module!=='undefined'?require('./passives.js'):root.CompanionPassives;
  const S=typeof module!=='undefined'?require('./stats.js'):root.CompanionStats;
  const Search=typeof module!=='undefined'?require('./search.js'):root.CompanionSearch;
  const positive=id=>Number.isSafeInteger(Number(id)) && Number(id)>0;
  const ids=values=>[...new Set((values || []).filter(positive).map(Number))];
  const first=(pool,preferred)=>pool.includes(preferred)?[preferred,...pool.filter(id=>id!==preferred)]:pool;
  function exactCount(value) {
    if(typeof value==='bigint' && value>=0n || typeof value==='number' && Number.isSafeInteger(value) && value>=0 ||
        typeof value==='string' && /^\d+$/.test(value))return BigInt(value);
    throw new Error('The action evaluator supplied an inexact policy count.');
  }

  // accessoryIds are a multiset in older worker messages. accessorySlots pins positions as well.
  function gearDomain(catalog,character,available,locks,preferred,slots) {
    const items=new Map((catalog.equipment || []).map(row=>[Number(row.id),row]));
    const legal=(id,slot)=>id===-1 || positive(id) && available.get(id)>0 && C.eligible(items.get(id),character,slot);
    function choices(slot,pin) {
      if(positive(pin))return legal(Number(pin),slot)?[Number(pin)]:[];
      return [-1,...[...items.keys()].filter(id=>id>0 && legal(id,slot))];
    }
    const weapons=first(choices('weapon',locks.weaponId),Number(preferred.weaponId));
    const armors=first(choices('armor',locks.armorId),Number(preferred.armorId));
    const accessories=choices('accessory');
    const pins=(locks.accessoryIds || []).filter(positive).map(Number);
    if(pins.length>slots || pins.some(id=>!legal(id,'accessory')))return;
    const positional=locks.accessorySlots || [];
    if(positional.some((id,i)=>positive(id) && (i>=slots || !legal(Number(id),'accessory'))))return;
    const minimum=new Map(),fixed=new Map();
    for(const id of pins)minimum.set(id,(minimum.get(id)||0)+1);
    for(const value of positional.filter(positive)){
      const id=Number(value);
      fixed.set(id,(fixed.get(id)||0)+1);
      minimum.set(id,Math.max(minimum.get(id)||0,fixed.get(id)));
    }
    if([...minimum].some(([id,n])=>available.get(id)<n) || [...minimum.values()].reduce((a,b)=>a+b,0)>slots)return;
    const perSlot=Array.from({length:slots},(_,i)=>positive(positional[i])?[Number(positional[i])]:
      first(accessories,Number(preferred.accessoryIds?.[i])));
    const used=new Map(),path=[];
    // Keep order: passive effects on two physical sources can depend on which source occurs first.
    function* visitSlot(i) {
      if(i===slots){yield path.slice();return;}
      for(const id of perSlot[i]){
        const count=used.get(id)||0;
        if(id>0 && count>=available.get(id))continue;
        if(id>0)used.set(id,count+1);
        let missing=0;
        for(const [pin,n] of minimum)missing+=Math.max(0,n-(used.get(pin)||0));
        if(missing<=slots-i-1){
          path.push(id);
          yield* visitSlot(i+1);
          path.pop();
        }
        if(id>0)used.set(id,count);
      }
    }
    function* layouts() {
      for(const weaponId of weapons)for(const armorId of armors)for(const accessoryIds of visitSlot(0))
        yield {weaponId,armorId,accessoryIds};
    }
    function count() {
      const freeSlots=slots-positional.filter(positive).length;
      // DP over the still-unfilled labeled slots. For k more copies of an item,
      // choose which k of the remaining positions it occupies. Empty is an unlimited item.
      let ways=Array(freeSlots+1).fill(0n);ways[0]=1n;
      for(const id of accessories){
        const already=fixed.get(id)||0;
        const min=Math.max(0,(minimum.get(id)||0)-already);
        const limit=id===-1?freeSlots:Math.min(freeSlots,available.get(id)-already);
        const next=Array(freeSlots+1).fill(0n);
        for(let n=0;n<=freeSlots;n++)if(ways[n]){
          let choose=1n;
          for(let k=0;k<=Math.min(limit,freeSlots-n);k++){
            if(k>=min)next[n+k]+=ways[n]*choose;
            choose=choose*BigInt(freeSlots-n-k)/BigInt(k+1);
          }
        }
        ways=next;
      }
      return BigInt(weapons.length)*BigInt(armors.length)*ways[freeSlots];
    }
    return {layouts,count};
  }

  function* orders(values) {
    const taken=new Set(),path=[];
    function* next() {
      if(path.length===values.length){yield path.slice();return;}
      for(const value of values)if(!taken.has(value)){
        path.push(value);taken.add(value);
        yield* next();
        path.pop();taken.delete(value);
      }
    }
    yield* next();
  }

  function* abilityAssignments(pool,pins,preferred,savedSkills,budget,slots,progress,budgetFor=null) {
    const byId=new Map(pool.map(row=>[row.id,row]));
    if(pins.some(id=>!byId.has(id)) || pins.length>slots)return;
    // Physical active command positions are read as membership/count. Passive-bearing source order
    // reaches the combat model. With nonstandard AP costs preserve *all* orders and check each prefix
    // exactly like validateAbilities/canEquip in the editor, including a negative-cost first ability.
    const simpleCosts=pool.every(row=>Number.isSafeInteger(row.cost) && row.cost>=0 &&
      row.cost<=Number.MAX_SAFE_INTEGER/Math.max(1,slots));
    const cost=id=>byId.get(id).cost;
    function fits(order) {
      if(order.length>slots || new Set(order).size!==order.length || pins.some(id=>!order.includes(id)))return false;
      const limit=budgetFor?budgetFor(order):budget;
      let used=0;
      for(const id of order){if(!byId.has(id))return false;used+=cost(id);if(used>limit)return false;}
      return true;
    }
    const orderKey=order=>simpleCosts?order.slice().sort((a,b)=>a-b).join(',')+'|'+
      order.filter(id=>byId.get(id).source).join(','):order.join(',');
    const seed=preferred.filter(positive).map(Number);
    const seedKey=fits(seed)?orderKey(seed):null;
    const saved=savedSkills.filter(positive).map(Number),savedKey=fits(saved)?orderKey(saved):null;
    if(seedKey!==null)yield {ids:seed,matchesSavedSkills:seedKey===savedKey};
    const pinned=new Set(pins),optional=pool.filter(row=>!pinned.has(row.id)),selected=pins.slice();
    function* visit(start,spent) {
      progress();
      if(simpleCosts && spent>budget)return;
      if(!simpleCosts || !budgetFor || spent<=budgetFor(selected)){
        const variable=simpleCosts?selected.filter(id=>byId.get(id).source):selected;
        for(const permutation of orders(variable)){
          if(!simpleCosts)progress();
          let index=0;
          const order=simpleCosts?selected.map(id=>byId.get(id).source?permutation[index++]:id):permutation;
          if(!simpleCosts && !fits(order))continue;
          const key=orderKey(order);
          if(key!==seedKey)yield {ids:order,matchesSavedSkills:key===savedKey};
        }
      }
      if(selected.length===slots)return;
      for(let i=start;i<optional.length;i++){
        const row=optional[i];
        selected.push(row.id);
        yield* visit(i+1,spent+row.cost);
        selected.pop();
      }
    }
    yield* visit(0,pins.reduce((sum,id)=>sum+cost(id),0));
  }

  function search(catalog,snapshot,options) {
    const {evaluateFixed,progress,onBest}=options;
    if(typeof evaluateFixed!=='function')throw new Error('A fixed-loadout evaluator is required.');
    const characterId=Number(options.characterId),locks=options.locks || {};
    const character=(catalog.characters || []).find(row=>Number(row.id)===characterId);
    const saved=(snapshot.characters || []).find(row=>Number(row.id)===characterId);
    const preferred=options.baseline || saved?.equipment || {};
    const preferredSkills=preferred.equippedSkillIds ?? saved?.equippedSkillIds ?? [];
    const available=options.available==null?C.stock(snapshot,characterId,{},true):new Map(options.available);
    if(options.available!=null){
      const protectedItems=(snapshot.characters || []).filter(C.unavailableHolder).flatMap(c=>C.equipmentIds(c.equipment)).map(Number);
      if(protectedItems.length){
        const accessible=C.stock(snapshot,characterId,{},false);
        for(const id of protectedItems)if(available.has(id))available.set(id,Math.min(available.get(id),accessible.get(id)||0));
      }
    }
    const taken=C.takenVisions(snapshot,characterId,{},options.taken==null);
    for(const id of ids([...(options.taken || [])]))taken.add(id);
    const knownVisions=new Set(ids((catalog.visions || []).map(row=>row.id)));
    const owned=ids((snapshot.resonances || []).map(row=>row.id));
    const requested=options.visionIds==null?null:new Set([...options.visionIds].map(Number));
    const permitted=id=>(!requested || requested.has(id)) && (!positive(locks.visionId) || id===Number(locks.visionId)) && !taken.has(id);
    const usable=saved && character && C.joined(saved);
    const visions=usable?first([-1,...owned.filter(id=>knownVisions.has(id))].filter(permitted),Number(preferred.visionId)):[];
    const knownItems=new Set(ids((catalog.equipment || []).map(row=>row.id)));
    const savedEquipment=(snapshot.characters || []).flatMap(row=>C.equipmentIds(row.equipment));
    const knownEquipment=ids([...[...savedEquipment,...C.equipmentIds(preferred)].filter(id=>available.get(Number(id))>0),
      ...C.equipmentIds(locks),...(locks.accessorySlots || [])]);
    const missingEquipmentIds=knownEquipment.filter(id=>!knownItems.has(id));
    const otherItemIds=new Set([...knownVisions,...ids((catalog.artifacts || []).map(row=>row.id)),
      ...ids((catalog.awakeningUpgradeItems || []).map(row=>row.ItemId))]);
    const unknownStock=ids([...available].filter(([,n])=>n>0).map(([id])=>id))
      .filter(id=>!knownItems.has(id) && !otherItemIds.has(id) && !missingEquipmentIds.includes(id));
    const missingVisionIds=owned.filter(id=>!knownVisions.has(id) && permitted(id));
    const missingSyncVisionIds=owned.filter(id=>!knownVisions.has(id) && !permitted(id));
    const abilities=new Map();
    // describeAbility() resolves a cross-table collision active, passive, then Spirit; keep its cost.
    const passiveIds=new Set((catalog.passives || []).map(row=>Number(row.id)));
    const spirits=new Map((catalog.masterSkills || []).map(row=>[Number(row.id),row]));
    for(const row of [...(catalog.skills || []),...(catalog.passives || []),...spirits.values()]){
      const id=Number(row.id);
      if(!abilities.has(id))abilities.set(id,{id,cost:Number(row.equipCost)||0,source:passiveIds.has(id) ||
        !!spirits.get(id)?.grants?.passiveIds?.length});
    }
    const missingAbilities=new Set(),pins=ids(locks.skillIds);
    const checkIds=values=>{for(const id of ids(values))if(!abilities.has(id))missingAbilities.add(id);};
    if(positive(options.actionId) && !(catalog.skills || []).some(skill=>Number(skill.id)===Number(options.actionId)))missingAbilities.add(Number(options.actionId));
    checkIds([...pins,...preferredSkills,...(saved?.equippedSkillIds || []),...(saved?.activeSkillIds || []),...(character?.passiveIds || [])]);
    if(usable)checkIds(S.growth(catalog,character,saved.experience).skillIds);
    for(const item of catalog.equipment || [])if(available.get(Number(item.id))>0 &&
      ['weapon','armor','accessory'].some(slot=>C.eligible(item,character,slot)))checkIds(item.passiveIds);
    let gear=0n,assignments=0n,valid=0n,actions=0n,legalActions=0n,visionsCompleted=0,visionId=null,best=null,lastReport=-Infinity;
    let totalGearLayouts=null;
    const started=Date.now();
    function status(stage,detail=null) {
      return {stage,detail,visionId,visionsCompleted,totalVisions:visions.length,totalGearLayouts,gearEvaluations:String(gear),
        missingVisionIds,missingSyncVisionIds,missingEquipmentIds,missingAbilityIds:[...missingAbilities],unclassifiedInventoryIds:unknownStock,
        loadoutEvaluations:String(assignments),validEvaluations:String(valid),actionEvaluations:String(actions),legalActionEvaluations:String(legalActions)};
    }
    function report(stage,detail=null,force=false) {
      if(!progress)return;
      const now=Date.now();
      if(force || now-lastReport>=250){lastReport=now;progress(status(stage,detail));}
    }
    function visit() {
      if(!usable)return;
      const domain=gearDomain(catalog,character,available,locks,preferred,saved.equipment?.accessoryIds?.length || 0);
      const learnedByVision=new Map();
      function domainFor(id) {
        if(learnedByVision.has(id))return learnedByVision.get(id);
        const learned=S.learned(catalog,snapshot,characterId,id);
        const learnedIds=ids([...learned.learnedActiveIds,...learned.learnedPassiveIds,...learned.masterSkillIds]);
        const pool=learnedIds.map(skillId=>abilities.get(skillId)).filter(Boolean);
        const holdsPins=pins.every(pin=>learnedIds.includes(pin) && abilities.has(pin)) && pins.length<=learned.maxSkillSlots;
        const context={learned,learnedIds,pool,holdsPins};
        learnedByVision.set(id,context);
        return context;
      }
      function countGear() {
        if(totalGearLayouts===null)totalGearLayouts=String((domain?.count() ?? 0n)*BigInt(visions.filter(id=>domainFor(id).holdsPins).length));
      }
      // characterStats memoizes gear by snapshot identity. Retire that cache in bounded batches.
      let statSnapshot={...snapshot},statsLookups=0;
      const isEquipCostTerm=term=>['statFlat','statPercent','statScale'].includes(term.kind) && S.normalize(term.parameter)==='EquipCost';
      const equipCostTermsFor=occ=>P && occ.length?P.analyze(catalog,ids(occ),{passiveIdOccurrences:occ}).terms.filter(isEquipCostTerm):[];
      const dynamicEquipCostIds=new Set();
      if(P)for(const row of [...(catalog.passives || []),...spirits.values()]){
        const occ=row.grants?.passiveIds || (passiveIds.has(Number(row.id))?[Number(row.id)]:[]);
        if(equipCostTermsFor(occ).length)dynamicEquipCostIds.add(Number(row.id));
      }
      for(const id of visions){
        visionId=id;
        const {learned,learnedIds,pool,holdsPins}=domainFor(id);
        const poolDynamic=pool.map(row=>row.id).filter(skillId=>dynamicEquipCostIds.has(skillId));
        checkIds([...learnedIds,...learned.freeActiveIds,...learned.alwaysPassiveIds]);
        for(const spirit of learned.masterSkillIds){
          const grants=spirits.get(spirit)?.grants;
          checkIds([...(grants?.activeIds || []),...(grants?.passiveIds || [])]);
        }
        report('Resonance',null,true);
        if(domain && holdsPins){
          for(const pieces of domain.layouts()){
            const equipment={...pieces,visionId};
            if(++statsLookups>128){statSnapshot={...snapshot};statsLookups=1;}
            const baseOcc=S.passiveIdOccurrences(catalog,learned.alwaysPassiveIds,equipment,[]);
            const baseTerms=equipCostTermsFor(baseOcc);
            const {skillBudget:baseBudget,maxSkillSlots}=S.characterStats(catalog,statSnapshot,characterId,equipment,baseTerms);
            let upperBudget=baseBudget,budgetFor=null;
            if(poolDynamic.length){
              const upperOcc=S.passiveIdOccurrences(catalog,learned.alwaysPassiveIds,equipment,poolDynamic);
              const upperTerms=equipCostTermsFor(upperOcc).filter(t=>Number(t.value)>0 || baseTerms.some(b=>b.effectId===t.effectId));
              upperBudget=Math.max(baseBudget,S.characterStats(catalog,statSnapshot,characterId,equipment,upperTerms).skillBudget);
              const budgetCache=new Map([['',baseBudget]]);
              budgetFor=order=>{
                const key=order.filter(skillId=>dynamicEquipCostIds.has(skillId)).sort((a,b)=>a-b).join(',');
                if(!budgetCache.has(key)){
                  const occ=S.passiveIdOccurrences(catalog,learned.alwaysPassiveIds,equipment,order);
                  budgetCache.set(key,S.characterStats(catalog,statSnapshot,characterId,equipment,equipCostTermsFor(occ)).skillBudget);
                }
                return budgetCache.get(key);
              };
            }
            gear++;
            for(const {ids:assignment,matchesSavedSkills} of abilityAssignments(pool,pins,preferredSkills,saved.equippedSkillIds || [],upperBudget,maxSkillSlots,()=>report('Ability assignments'),budgetFor)){
              const evaluation=evaluateFixed({characterId,visionId,equipment,equippedSkillIds:assignment,matchesSavedSkills,lockedSkillIds:pins,exhaustiveActions:true,
                assignmentProgress:detail=>status('Action policies',detail),
                onSearchProgress:part=>{
                  // A first fixed assignment can itself take hours. Establish the gear denominator
                  // during that traversal too, without delaying the initial scored policy.
                  if(totalGearLayouts===null && Date.now()-started>=250)countGear();
                  report('Action policies',part);
                }});
              if(evaluation?.actionSearch?.complete!==true || evaluation.searchTruncated || evaluation.jointSearchTruncated)
                throw new Error('The fixed-loadout action search did not finish. Exhaustive coverage is incomplete.');
              const checked=exactCount(evaluation.actionSearch.checked),legal=exactCount(evaluation.actionSearch.legal);
              if(legal>checked || evaluation.valid && !Number.isFinite(evaluation.score))
                throw new Error('The action evaluator supplied inconsistent results.');
              assignments++;
              actions+=checked;
              legalActions+=legal;
              if(evaluation.valid){
                valid++;
                const candidate={characterId,visionId,equipment,score:evaluation.score,evaluation:{...evaluation,equippedSkillIds:assignment},
                  key:[characterId,visionId,equipment.weaponId,equipment.armorId,...equipment.accessoryIds,'skills',...assignment].join(':')};
                if(!best || Search.compareCandidates(candidate,best)<0){
                  best=candidate;
                  onBest?.(candidate,status('Best build'));
                }
              }
              // A legal seed can be published before calculating any search-wide denominator.
              countGear();
              report('Ability assignments');
            }
            countGear();
          }
        }
        visionsCompleted++;
      }
    }
    visit();
    if(totalGearLayouts===null)totalGearLayouts=String(gear);
    report('Complete',null,true);
    return {results:best?[best]:[],complete:true,...status('Complete'),missingVisionIds,missingSyncVisionIds,missingEquipmentIds,
      missingAbilityIds:[...missingAbilities].sort((a,b)=>a-b),unclassifiedInventoryIds:unknownStock};
  }
  const api={search};
  if(typeof module!=='undefined')module.exports=api;else root.CompanionExhaustive=api;
})(typeof globalThis!=='undefined'?globalThis:this);
