/* Search runs off the UI thread; cancellation terminates this worker. */
importScripts('core.js?v=32', 'passives.js?v=36', 'damage.js?v=8', 'mp-costs.js?v=2', 'stats.js?v=26', 'boss-threat.js?v=6', 'battle.js?v=66', 'search.js?v=55', 'exhaustive-search.js?v=3', 'unlock-recommendations.js?v=3');
// The setup as saved: its gear, Resonance and equipped abilities, scored by the same model for a before/after.
const savedSetup=(snapshot,id)=>snapshot.characters.find(c=>c.id===id);
function currentOf(model,snapshot,id,onSearchProgress,quickSearch=false,shouldStop=()=>false){
  const saved=savedSetup(snapshot,id);if(!saved?.equipment)return null;
  const evaluation=model.evaluate({characterId:id,visionId:Number(saved.equipment.visionId),equipment:saved.equipment,current:true,quickSearch,shouldStop,onSearchProgress});
  return evaluation.valid?evaluation:null;
}
function describeParties(result,model,explain=false,onExplainProgress,quickSearch=true,shouldStop=()=>false,leadShouldStop=shouldStop){
  const results=(result.results || []).map((party,partyIndex)=>{
    // Every returned option (maxResults is 3) gets a timeline, so the Combat Ledger works for Options 2 and 3.
    if(explain && model.scenario && party.members?.length && party.members.every(m=>m.evaluation?.stats) && party.evaluation && !party.evaluation.timeline){
      const overrides=party.evaluation.actionOverrides || {};
      const replay=model.evaluateParty(party.members.map(m=>({
        characterId:m.characterId,visionId:m.visionId,equipment:m.equipment,
        evaluation:m.evaluation,
      })),{compareSupportPolicies:false,useRequestedPolicies:!party.evaluation.supportSearchTruncated,
        replayActionOverrides:overrides,replayPolicyFlags:party.evaluation.replayPolicyFlags || null,
        replaySample:party.evaluation.representativeSample,samples:1,recordTimeline:true});
      if(replay?.timeline)party={...party,evaluation:{...party.evaluation,timeline:replay.timeline}};
    }
    let sampledParty=null;
    const members=party.members.map(member=>{
      const state={};
      for(const key of ['remainingHp','hpSpent','resourceSkips','stateLeafResults','resourceEvents','remainingGoodLuck','overclockCharges','overclockStates','overheat','demonForm','remainingMp','mpExhaustedRounds','extraActions','expectedExtraActions','phaseEvents','finishUses','expectedFinishUses','remainingGuards']){
        const values=party.evaluation?.[key];
        if(values && Object.hasOwn(values,member.characterId))state[key]=values[member.characterId];
      }
      for(const key of ['gambleSamples','combatSamples','sampleKind','initiativeSamples'])if(Object.hasOwn(party.evaluation || {},key))state[key]=party.evaluation[key];
      if(state.stateLeafResults?.length)state.leafResults=state.stateLeafResults;
      state.limitUses=party.evaluation?.limitUses?.[member.characterId] || [];
      const memberStop=partyIndex===0?leadShouldStop:shouldStop;
      const abilityReasons=explain && !memberStop()?model.explainAbilities(member,{quickSearch,shouldStop:memberStop,onSearchProgress:part=>onExplainProgress?.(member,part)}):[];
      // Every option gets the party-wide check, against a baseline run with the same samples as
      // each "without" run, so sampling noise is not reported as a support gain.
      if(explain && !memberStop() && party.members.length>1 && Number.isFinite(party.evaluation?.damage)){
        const usedSupportIds=new Set([
          ...(party.evaluation.supportPolicies || []).filter(p=>Number(p.characterId)===Number(member.characterId)).map(p=>Number(p.skillId)),
          ...(member.evaluation?.supportProviders || []).filter(p=>!p.blockedReason).map(p=>Number(p.skillId)),
          ...(member.evaluation?.effectProviders || []).filter(p=>!p.blockedReason && p.skillId).map(p=>Number(p.skillId)),
        ]);
        const equipped=member.evaluation?.equippedSkillIds || [];
        for(const reason of abilityReasons){
          if(memberStop())break;
          if((Math.abs(reason.damageDelta ?? 0)>=0.5) || reason.without?.valid===false)continue;
          const sid=Number(reason.id);
          if(!usedSupportIds.has(sid) && !equipped.includes(sid))continue;
          if(!usedSupportIds.has(sid))continue;
          const withoutEval=model.evaluate({
            characterId:member.characterId,visionId:member.visionId,equipment:member.equipment,
            equippedSkillIds:equipped.filter(x=>x!==sid),quickSearch:true,shouldStop:memberStop,
          });
          if(!withoutEval?.valid)continue;
          const withoutParty=model.evaluateParty(party.members.map(other=>Number(other.characterId)===Number(member.characterId)?
            {characterId:other.characterId,visionId:other.visionId,equipment:other.equipment,evaluation:withoutEval}:other),
            {compareSupportPolicies:true,samples:4,shouldStop:memberStop});
          if(!withoutParty || !Number.isFinite(withoutParty.damage))continue;
          sampledParty ??=model.evaluateParty(party.members,{compareSupportPolicies:true,samples:4,shouldStop:memberStop});
          if(!sampledParty || !Number.isFinite(sampledParty.damage))continue;
          const pDmg=sampledParty.damage-withoutParty.damage;
          const pBrk=Number(sampledParty.breakDamage)-Number(withoutParty.breakDamage);
          if(Math.abs(pDmg)>=0.5 || Math.abs(pBrk)>=0.5){
            reason.partySupportDelta=true;
            if(Math.abs(pDmg)>=0.5)reason.damageDelta=pDmg;
            if(Math.abs(pBrk)>=0.5)reason.staggerDelta=pBrk;
          }
        }
      }
      return {...member,abilityReasons,
        explanationEvaluation:{...member.evaluation,...state},
        evaluation:{...member.evaluation,...party.evaluation?.actionOverrides?.[member.characterId],...state}};
    });
    return {...party,members,
      ...(Array.isArray(party.benchMembers)?{benchMembers:party.benchMembers.map(member=>({
        ...member,
        abilityReasons:explain && !shouldStop()?model.explainAbilities(member,{quickSearch,shouldStop,onSearchProgress:part=>onExplainProgress?.(member,part)}):[],
      }))}:{})};
  });
  return {...result,results};
}
// Find the paid sources needed to cast a support sequence. An assigned Resonance can make
// a whole set free; a Spirit can cover several children and the selector with a single slot.
function supportLoadouts(catalog,model,goals=['damage']){
  const sources=new Map([...(catalog.skills || []),...(catalog.masterSkills || [])].map(row=>[row.id,row]));
  const effects=new Map((catalog.effects || []).map(row=>[row.id,row]));
  const values=new Map();
  function effectPriority(row){
    if(!values.has(row.effectId)){
      const effect=effects.get(row.effectId);
      const term=effect && typeof CompanionPassives!=='undefined'?CompanionPassives.decode(effect):null;
      const offense=['damagePercent','critRatePercent','breakPercent','statPercent'].includes(term?.kind);
      const defense=['allReductionPercent','physicalReductionPercent','magicReductionPercent'].includes(term?.kind);
      const relevant=offense && goals.some(goal=>['damage','stagger','break','support'].includes(goal)) ||
        defense && goals.some(goal=>['durability','protection'].includes(goal));
      values.set(row.effectId,relevant?Math.abs(term.value) || 1:0);
    }
    return values.get(row.effectId);
  }
  const selectorIds=Object.values(catalog.skillRules?.selectors || {}).map(rule=>rule.skillId);
  const cache=new Map();
  return (characterId,visionId)=>{
    const key=characterId+'/'+visionId;
    if(cache.has(key))return cache.get(key);
    const prep=model.prep(characterId,visionId);
    const requested=(prep.requestedProviders || []).filter(row=>!row.blockedReason);
    const requestedIds=new Set(requested.map(row=>row.skillId));
    const requestedStatuses=new Set(requested.map(row=>row.status));
    const offensive=new Set((prep.offensiveSupport || []).map(row=>row.skillId));
    const commands=new Map();
    for(const row of [...requested,...(prep.supportProviders || [])]){
      if(row.blockedReason || !requestedIds.has(row.skillId) &&
        !offensive.has(row.skillId) && (row.side!=='ally' || !['Group','All'].includes(row.rootTarget)))continue;
      if(!commands.has(row.skillId))commands.set(row.skillId,{id:row.skillId,statuses:new Set(),group:['Group','All'].includes(row.rootTarget),ally:row.side==='ally',value:0});
      commands.get(row.skillId).statuses.add(row.status);
      commands.get(row.skillId).value=Math.max(commands.get(row.skillId).value,effectPriority(row));
    }
    const learned=[...prep.learn.learnedActiveIds,...prep.learn.masterSkillIds].map(id=>sources.get(id)).filter(Boolean)
      .map(row=>({id:row.id,cost:Number(row.equipCost) || 0,grants:row.grants?.activeIds || [row.id]}));
    function paidFor(ids,preferSlots){
      const missing=new Set(ids.filter(id=>!prep.free.has(id))),paid=[];
      while(missing.size){
        let best=null,bestValue=-Infinity;
        for(const source of learned){
          const covers=source.grants.filter(id=>missing.has(id)).length;
          if(!covers)continue;
          const value=preferSlots?covers:covers/Math.max(1,source.cost);
          if(value>bestValue || value===bestValue && source.cost<best.cost){best=source;bestValue=value;}
        }
        if(!best)return null;
        paid.push(best.id);
        for(const id of best.grants)missing.delete(id);
      }
      return paid;
    }
    const rows=[...commands.values()].sort((a,b)=>Number(requestedIds.has(b.id))-Number(requestedIds.has(a.id)) ||
      Number(b.group)-Number(a.group) || b.statuses.size-a.statuses.size || b.value-a.value || Number(prep.free.has(b.id))-Number(prep.free.has(a.id)) ||
      (sources.get(a.id)?.cost || 0)-(sources.get(b.id)?.cost || 0) || a.id-b.id);
    const plans=[],seen=new Set();
    function add(selectors,ordered,bonus=false,grant=null,limit=4,attackId=null){
      const chosen=[],statuses=new Set();
      for(const row of ordered){
        if(![...row.statuses].some(status=>!statuses.has(status)))continue;
        chosen.push(row.id);for(const status of row.statuses)statuses.add(status);
        if(chosen.length===limit)break;
      }
      if(!chosen.length && !bonus || selectors.length && chosen.length<2 && !attackId)return;
      if(grant && !chosen.some(id=>grant.triggerSkillIds.includes(id)))return;
      const targets=[...selectors,...chosen,...(bonus?[401140]:[]),...(grant?[grant.skillId]:[]),...(attackId?[attackId]:[])];
      // Costly multi-grant Spirits can be the only fit with one open slot. The same
      // commands can sometimes be equipped separately for less AP when slots are free.
      for(const preferSlots of [false,true]){
        const ids=paidFor(targets,preferSlots);
        if(!ids)return;
        const signature=[...ids].sort((a,b)=>a-b).join(',');
        if(seen.has(signature))continue;
        seen.add(signature);
        plans.push({ids,selectors,bonus,grantSkillId:grant?.skillId,attackId,skills:chosen,value:chosen.reduce((sum,id)=>sum+commands.get(id).value,0),
          coverage:[...statuses].filter(s=>requestedStatuses.has(s)).length,
          group:chosen.filter(id=>commands.get(id).group).length,statuses:[...statuses].sort()});
      }
    }
    const wrappers=selectorIds.filter(id=>prep.legal?.has(id));
    const grants=typeof CompanionPassives==='undefined'?[]:CompanionPassives.actionGrantSources?.(catalog,{skillIds:[...(prep.legal || [])]}) || [];
    for(const wrapper of wrappers){
      const fits=rows.filter(row=>model.supportSelectorAllows?.(wrapper,row.id));
      // One variant reserves room for group buffs even when a host also knows many single breaks.
      const preferred=fits.find(row=>requestedIds.has(row.id) && requested.some(s=>s.skillId===row.id && s.side==='ally' && s.rootTarget==='Single')) ||
        fits.find(row=>row.ally && !row.group && offensive.has(row.id)) || fits.find(row=>requestedIds.has(row.id));
      const groupFirst=[...(preferred?[preferred]:[]),...fits.filter(row=>row.group),...fits];
      add([wrapper],groupFirst);
      for(const grant of grants){
        const family=fits.filter(row=>grant.triggerSkillIds.includes(row.id));
        if(family.length){
          const packageRows=[...(preferred?[preferred]:[]),...family];
          add([wrapper],packageRows,false,null,5);
          add([wrapper],packageRows,false,grant,5);
        }
      }
      add([wrapper],fits);
      add([wrapper],fits.filter(row=>offensive.has(row.id)));
      add([wrapper],groupFirst.filter((row,index,all)=>all.findIndex(x=>x.id===row.id)===index).slice(0,2));
      const attacks=(prep.active || []).filter(skill=>model.supportSelectorAllows(wrapper,skill.id))
        .sort((a,b)=>(b.mag || 0)-(a.mag || 0) || (a.cost || 0)-(b.cost || 0));
      if(fits.length)for(const attack of new Set([attacks[0],attacks.find(skill=>prep.free.has(skill.id))])){
        if(attack)add([wrapper],[preferred || fits[0]],false,null,1,attack.id);
      }
      for(const inner of wrappers.filter(inner=>model.supportSelectorAllows?.(wrapper,inner))){
        if(groupFirst.filter(row=>model.supportSelectorAllows?.(inner,row.id,[wrapper])).length>=2)add([wrapper,inner],groupFirst);
      }
    }
    if(prep.legal?.has(401140))add([],[],true);
    add([],rows.filter(row=>requestedIds.has(row.id)));
    for(const row of rows.filter(row=>requestedIds.has(row.id)))add([],[row]);
    add([],rows.filter(row=>row.group));
    for(const grant of grants)add([],rows.filter(row=>row.group),false,grant);
    for(const row of rows.filter(row=>row.group))add([],[row]);
    add([],rows.filter(row=>offensive.has(row.id)));
    cache.set(key,plans);
    return plans;
  };
}
// Match the opening extra-action passive to commands this particular host can learn.
function supportGrantGear(catalog,model){
  const grants=new Map();
  if(typeof CompanionPassives!=='undefined')for(const item of catalog.equipment || []){
    const rows=CompanionPassives.actionGrantSources?.(catalog,{passiveIds:item.passiveIds}) || [];
    if(rows.length)grants.set(item.id,rows);
  }
  return (characterId,visionId)=>{
    const matching=new Set();
    if(!grants.size)return matching;
    const prep=model.prep(characterId,visionId),legal=new Set((prep.supportProviders || []).map(row=>row.skillId));
    for(const [id,rows] of grants)if(rows.some(row=>row.triggerSkillIds.some(skill=>legal.has(skill))))matching.add(id);
    return matching;
  };
}
// A kept recipient needs legal providers across the roster before an expensive damage-gear search.
// Build a small stock-safe portfolio using actual unlocked commands, opening passives and initiative.
function providerCandidates(catalog,snapshot,model,options,evaluate,providerAssignments,commandPlans,grantGear,progressionSnapshot=snapshot) {
  const hosts=new Map(catalog.characters.map(host=>[host.id,host]));
  const items=new Map(catalog.equipment.map(item=>[item.id,item]));
  const paid=new Map([...catalog.skills,...catalog.passives,...catalog.masterSkills].map(source=>[source.id,source]));
  const roster=snapshot.characters.filter(c=>Companion.joined(c) && hosts.has(c.id) && !options.fixedBuilds[c.id]);
  const gearGoal=Companion.priorityGoal(catalog,['Agility','HitPoint','PhysicalDefense','MagicalDefense','MagicPoint','PhysicalAttack','MagicalAttack']);
  const visionAttackType=new Map((catalog.visions || []).map(v=>[v.id,String(v.attackType || '').split('::').pop()]));
  const gearCache=new Map();
  function gearFor(id,stock) {
    const key=JSON.stringify([...stock]);
    if(!gearCache.has(key)){
      const shared=new Map(stock),sharedDamage=new Map(stock),sets=new Map();
      for(const host of roster){
        const native=hosts.get(host.id);
        const magicFirst=(native.stats?.Intelligence || 0)>(native.stats?.Attack || 0);
        const physGoal=Companion.priorityGoal(catalog,['PhysicalAttack','Agility','MagicPoint','MagicalAttack'],[1,0.4,0.25,0.2]);
        const magicGoal=Companion.priorityGoal(catalog,['MagicalAttack','Agility','MagicPoint','PhysicalAttack'],[1,0.4,0.25,0.2]);
        const damageGoal=magicFirst?magicGoal:physGoal;
        const openers=new Map(catalog.equipment.map(item=>[item.id,model.requestedPassives(host.id,item.passiveIds || []).filter(s=>!s.blockedReason)]));
        function chooseGear(available,goal=gearGoal,extra=new Set()) {
          const gear={weaponId:-1,armorId:-1,accessoryIds:[]},covered=new Set();
          function take(slot) {
            const eligible=catalog.equipment.filter(item=>(available.get(item.id) || 0)>0 && Companion.eligible(item,native,slot));
            const newOpeners=item=>openers.get(item.id).filter(source=>!covered.has(source.status)).length;
            eligible.sort((a,b)=>Number(extra.has(b.id))-Number(extra.has(a.id)) || newOpeners(b)-newOpeners(a) ||
              Companion.score(b,goal)-Companion.score(a,goal) || a.id-b.id);
            const item=eligible[0];if(!item)return -1;
            available.set(item.id,available.get(item.id)-1);
            for(const source of openers.get(item.id))covered.add(source.status);
            return item.id;
          }
          gear.weaponId=take('weapon');gear.armorId=take('armor');
          gear.accessoryIds=(host.equipment?.accessoryIds || []).map(()=>take('accessory'));
          return gear;
        }
        // One allocation fits all candidates at once. Each host also tries its preferred contested gear.
        const allocated=chooseGear(shared),preferred=chooseGear(new Map(stock));
        const variants=[allocated];
        if(JSON.stringify(preferred)!==JSON.stringify(allocated))variants.push(preferred);
        const physDamage=chooseGear(new Map(stock),physGoal);
        const magicDamage=chooseGear(new Map(stock),magicGoal);
        const damageGear=magicFirst?magicDamage:physDamage;
        if(!variants.some(gear=>JSON.stringify(gear)===JSON.stringify(damageGear)))variants.push(damageGear);
        const allocatedDamage=chooseGear(sharedDamage,damageGoal);
        if(!variants.some(gear=>JSON.stringify(gear)===JSON.stringify(allocatedDamage)))variants.push(allocatedDamage);
        const damageFor=visionId=>{
          const kind=visionAttackType.get(visionId);
          return kind==='Magic'?magicDamage:kind==='Physic'?physDamage:damageGear;
        };
        sets.set(host.id,{variants,damage:damageGear,physDamage,magicDamage,damageFor,withGrant:ids=>chooseGear(new Map(stock),gearGoal,ids)});
      }
      gearCache.set(key,sets);
    }
    return gearCache.get(key).get(id);
  }
  return (characterId,stock,heldVisions,allowEvaluation=()=>true)=>{
    const optionsByVision=[];
    const saved=snapshot.characters.find(c=>c.id===characterId);
    for(const visionId of new Set([-1,...snapshot.resonances.map(v=>v.id)])){
      if(heldVisions.has(visionId) || visionId>0 && !catalog.visions.some(v=>v.id===visionId))continue;
      const prep=model.prep(characterId,visionId);
      const commands=prep.requestedProviders.filter(s=>!s.blockedReason);
      const free=commands.filter(s=>prep.free.has(s.skillId));
      const packages=providerAssignments({characterId,visionId,evaluation:{effectProviders:free}});
      const sourceIds=[...(packages[0] || [])];
      const opening=model.requestedPassives(characterId,prep.borrowed).filter(s=>!s.blockedReason);
      const opens=new Set(opening.map(s=>s.status));
      for(const id of prep.learn.learnedPassiveIds){
        const adds=model.requestedPassives(characterId,[id]).filter(s=>!s.blockedReason && !opens.has(s.status));
        if(adds.length){sourceIds.push(id);for(const s of adds)opens.add(s.status);}
      }
      if(model.openingInitiative(prep.borrowed)<=0){
        const initiative=prep.learn.learnedPassiveIds.filter(id=>model.openingInitiative([id])>0)
          .sort((a,b)=>paid.get(a).equipCost-paid.get(b).equipCost)[0];
        if(initiative)sourceIds.push(initiative);
      }
      for(const [goal,minimum,skills] of [['healing',options.minHealers,prep.healSkills],['protection',options.minProtectors,prep.protectSkills]]){
        if(!(minimum || options.goals?.includes(goal)) || skills.some(s=>prep.free.has(s.id)))continue;
        const ids=new Set(skills.map(s=>s.id));
        const source=[...prep.learn.learnedActiveIds,...prep.learn.masterSkillIds].filter(id=>ids.has(id) || paid.get(id)?.grants?.activeIds.some(s=>ids.has(s)))
          .sort((a,b)=>(paid.get(a)?.equipCost || 0)-(paid.get(b)?.equipCost || 0))[0];
        if(source)sourceIds.push(source);
      }
      const packets=new Map();
      for(const source of commands){
        if(!packets.has(source.skillId))packets.set(source.skillId,[]);
        packets.get(source.skillId).push(source.status);
      }
      // Preserve distinct one-cast combinations. Two separate breaks consume two normal actions.
      const profiles=[...new Set([...packets.values()].map(group=>group.sort().join('+')))].sort();
      const coverage=new Set([...opens,...commands.map(s=>s.status)]);
      const attack=Math.max(0,...prep.active.filter(s=>prep.free.has(s.id)).map(s=>Number(s.mag) || 0));
      const signature=[...opens].sort().join(',')+'|'+profiles.join(',');
      optionsByVision.push({visionId,sourceIds:[...new Set(sourceIds)],signature,openings:opens.size,coverage:coverage.size,
        multi:Math.max(0,...[...packets.values()].map(group=>group.length)),attack,saved:visionId===saved.equipment?.visionId});
      for(const plan of commandPlans(characterId,visionId)){
        if(!plan.selectors.length && !plan.group && !plan.bonus && !plan.value)continue;
        const cost=plan.ids.reduce((total,id)=>total+(paid.get(id)?.equipCost || 0),0);
        const coverage=new Set([...opens,...plan.statuses.filter(status=>commands.some(source=>source.status===status))]);
        optionsByVision.push({visionId,sourceIds:[...new Set([...plan.ids,...sourceIds])],
          signature:signature+'|'+plan.selectors.join(',')+'|'+plan.statuses.join(',')+'|'+plan.bonus+'|'+(plan.grantSkillId || ''),
          openings:opens.size,coverage:coverage.size,multi:plan.selectors.length?plan.skills.length:1,
          commandPlan:plan,cost,attack,saved:visionId===saved.equipment?.visionId});
      }
    }
    optionsByVision.sort((a,b)=>b.coverage-a.coverage || b.openings-a.openings || b.multi-a.multi || b.attack-a.attack || a.visionId-b.visionId);
    const seen=new Set(),unique=optionsByVision.filter(plan=>{
      if(seen.has(plan.signature))return false;seen.add(plan.signature);return true;
    });
    const commandRank=(a,b)=>b.coverage-a.coverage || b.commandPlan.group-a.commandPlan.group ||
      b.commandPlan.value-a.commandPlan.value || b.multi-a.multi || a.cost-b.cost || b.attack-a.attack || a.visionId-b.visionId;
    const commandOptions=optionsByVision.filter(p=>p.commandPlan).sort(commandRank);
    const classic=unique.filter(p=>!p.commandPlan);
    const attacker=[...optionsByVision].filter(p=>!p.commandPlan).sort((a,b)=>b.attack-a.attack || a.visionId-b.visionId)[0];
    const plans=[...new Set([classic[0],commandOptions.find(p=>p.commandPlan.selectors.length && p.commandPlan.group),
      commandOptions.find(p=>p.commandPlan.selectors.length && p.commandPlan.skills.length<=4),
      commandOptions.find(p=>p.commandPlan.attackId),
      commandOptions.find(p=>p.commandPlan.bonus),commandOptions.find(p=>p.commandPlan.grantSkillId),
      attacker && {...attacker,sourceIds:[]},
      commandOptions.find(p=>p.commandPlan.group && !p.commandPlan.selectors.length),
      commandOptions.find(p=>p.commandPlan.value && !p.commandPlan.group && !p.commandPlan.selectors.length),
      ...classic.slice(0,7),...commandOptions.filter(p=>p.commandPlan.selectors.length).slice(0,3),
      classic.find(p=>p.visionId===-1),optionsByVision.find(p=>p.saved),...classic.slice(0,3)].filter(Boolean))];
    const result=[];
    if(saved.equipment && !heldVisions.has(saved.equipment.visionId) &&
      !Companion.validPlan(catalog,snapshot,characterId,saved.equipment,options.fixedBuilds,false)){
      const used=new Map(),items=Companion.equipmentIds(saved.equipment);
      for(const id of items)used.set(id,(used.get(id) || 0)+1);
      if([...used].every(([id,n])=>(stock.get(id) || 0)>=n)){
        const args={characterId,visionId:saved.equipment.visionId,equipment:saved.equipment};
        if(!allowEvaluation())return result;
        const evaluation=evaluate({...args,equippedSkillIds:(saved.equippedSkillIds || []).filter(id=>id>0),quickSearch:true,jointAbilityBudget:4});
        if(evaluation.valid)result.push({...args,evaluation});
      }
    }
    const gearOptions=gearFor(characterId,stock),tried=new Set();
    for(const plan of plans){
      const extra=grantGear(characterId,plan.visionId);
      const targetDamage=gearOptions.damageFor(plan.visionId);
      const baseVariants=[];
      const seenVariant=new Set();
      for(const v of gearOptions.variants.map(item=>item===gearOptions.damage?targetDamage:item)){
        const sig=JSON.stringify(v);
        if(!seenVariant.has(sig)){seenVariant.add(sig);baseVariants.push(v);}
      }
      const gears=extra.size && plan.commandPlan?[gearOptions.withGrant(extra),...baseVariants]:baseVariants;
      for(const gear of gears){
        const {visionId}=plan,equipment={...gear,visionId};
        const equipOcc=typeof CompanionStats.passiveIdOccurrences==='function'
          ?CompanionStats.passiveIdOccurrences(catalog,model.prep(characterId,visionId).borrowed,equipment,[]):[];
        const equipTerms=typeof CompanionPassives!=='undefined' && equipOcc.length
          ?CompanionPassives.analyze(catalog,[...new Set(equipOcc)],{passiveIdOccurrences:equipOcc}).terms:[];
        const base=CompanionStats.characterStats(catalog,progressionSnapshot,characterId,equipment,equipTerms);
        const gearPassives=new Set(Companion.equipmentIds(equipment).flatMap(id=>items.get(id)?.passiveIds || []));
        const skills=[];let room=base.skillBudget;
        for(const id of plan.sourceIds){
          if(gearPassives.has(id))continue;
          const cost=paid.get(id)?.equipCost;
          if(Number.isFinite(cost) && cost<=room && skills.length<base.maxSkillSlots){skills.push(id);room-=cost;}
        }
        if(plan.commandPlan && !plan.commandPlan.ids.every(id=>skills.includes(id) || gearPassives.has(id)))continue;
        const key=visionId+':'+JSON.stringify(gear)+':'+skills.join(',');
        if(tried.has(key))continue;tried.add(key);
        const args={characterId,visionId,equipment};
        if(!allowEvaluation())return result;
        const evaluation=evaluate({...args,lockedSkillIds:skills,quickSearch:true,jointAbilityBudget:4});
        if(evaluation?.valid)result.push({...args,evaluation});
      }
    }
    // Two Visions with the same buff commands can give the attacker very different native passives.
    // Compare each available Vision on a complete damage loadout before choosing which ones to refine.
    if(options.manualPartyIds?.length){
      for(const plan of optionsByVision.filter(p=>!p.commandPlan)){
        const damageGear=gearOptions.damageFor(plan.visionId);
        const equipment={...damageGear,visionId:plan.visionId};
        const key=plan.visionId+':'+JSON.stringify(damageGear)+':';
        if(tried.has(key))continue;
        if(!allowEvaluation())return result;
        const args={characterId,visionId:plan.visionId,equipment};
        const evaluation=evaluate({...args,quickSearch:true,jointAbilityBudget:4});
        if(evaluation?.valid)result.push({...args,evaluation});
        tried.add(key);
      }
    }
    return result;
  };
}

function exhaustiveSingle(request,makeModel,start){
  const {id,catalog,snapshot,characterId,baseline,options}=request;
  const saved=savedSetup(snapshot,characterId);
  const taken=new Set(request.taken || []);
  const owned=new Set((snapshot.resonances || []).map(row=>row.id));
  const visionNames=new Map((catalog.visions || []).map(row=>[row.id,row.name]));
  const numberFormat=new Intl.NumberFormat();
  const formatCount=value=>numberFormat.format(BigInt(value));
  const scopes={scope:'known-catalog',actionScope:'Supported action policies under the selected combat model and samples'};
  const catalogGapFields=['missingVisionIds','missingSyncVisionIds','missingAbilityIds','missingEquipmentIds','unclassifiedInventoryIds'];
  const excludedPolicies=new Set();
  const coverage={...scopes,completed:false,excludedPolicies:[],gearEvaluations:'0',loadoutEvaluations:'0',validEvaluations:'0',
    actionEvaluations:'0',legalActionEvaluations:'0',totalGearLayouts:null,visionsCompleted:0,totalVisions:0};
  let before=null,current=null,best=null,bestExhaustive=null,lastProgress=-Infinity,replayed=false;
  let beforeStatus=baseline?'pending':'unavailable';
  // Stats caches are keyed by snapshot identity. Renew that identity along with the model's per-search caches.
  let model=makeModel({...snapshot}),assignmentsOnModel=0;
  const counts=state=>{
    for(const key of ['gearEvaluations','loadoutEvaluations','validEvaluations','actionEvaluations','legalActionEvaluations','totalGearLayouts']){
      if(state[key]!=null)coverage[key]=String(state[key]);
    }
    for(const key of ['visionsCompleted','totalVisions','stage','visionId','detail']){
      if(Object.hasOwn(state,key))coverage[key]=state[key];
    }
    for(const key of catalogGapFields){
      if(Array.isArray(state[key]))coverage[key]=state[key];
    }
  };
  function progress(state,immediate=false){
    counts(state);
    const now=performance.now();
    if(!immediate && now-lastProgress<250)return;
    lastProgress=now;
    const parts=[coverage.stage || 'Starting exhaustive search'];
    if(coverage.visionId!=null)parts.push(visionNames.get(coverage.visionId) || 'No Resonance');
    if(coverage.totalVisions)parts.push(coverage.visionsCompleted+'/'+coverage.totalVisions+' Resonances complete');
    parts.push(formatCount(coverage.gearEvaluations)+(coverage.totalGearLayouts==null?'':' of '+formatCount(coverage.totalGearLayouts))+' gear layouts started',
      formatCount(coverage.loadoutEvaluations)+' ability loadouts finished',
      formatCount(coverage.actionEvaluations)+' command sequences checked in finished loadouts');
    if(coverage.detail?.checked!=null){
      const detail=coverage.detail;
      const noun=String(detail.total ?? detail.checked)==='1'?'command sequence':'command sequences';
      parts.push(formatCount(detail.checked)+(detail.total==null?'':' of '+formatCount(detail.total))+' '+noun+' checked in current loadout');
    }
    self.postMessage({id,type:'progress',message:parts.join(' · '),exhaustive:{...coverage}});
  }
  const payload=(results,exhaustive,approximate)=>({results,before,beforeStatus,current,scenario:model.scenario,modelEvidence:model.evidence,
    gearEvaluations:exhaustive.gearEvaluations,totalVisions:exhaustive.totalVisions,elapsedMs:Math.round(performance.now()-start),
    approximate,timeLimited:false,exhaustive});
  function member(candidate){
    return {...candidate,evaluation:{...candidate.evaluation,
      warnings:[...new Set([...(model.globalWarnings || []),...(candidate.evaluation.warnings || [])])]}};
  }
  function eligibleResult(candidate){
    return candidate?.evaluation?.valid && Number.isFinite(candidate.score) && candidate.characterId===characterId &&
      !taken.has(candidate.visionId) && (candidate.visionId===-1 || owned.has(candidate.visionId));
  }
  function checkpoint(candidate,state,fromReplay=false){
    if(state)counts(state);
    if(!eligibleResult(candidate))return;
    if(!fromReplay && (!bestExhaustive || CompanionSearch.compareCandidates(candidate,bestExhaustive)<0))bestExhaustive=member(candidate);
    if(best && CompanionSearch.compareCandidates(candidate,best)>=0)return;
    if(!best && state)progress(state,true);
    best=member(candidate);
    self.postMessage({id,type:'checkpoint',result:payload([best],{...coverage},true)});
  }
  // Gear and passive-bearing ability order can affect the model. The exhaustive traversal identifies equivalent active command orders.
  const paid=ids=>(ids || []).filter(id=>id>0);
  const sameIds=(a,b)=>a.length===b.length && a.every((id,i)=>id===b[i]);
  function matches(equipment,skillIds,args,equivalentSkills=false){
    return equipment && equipment.visionId===args.visionId && equipment.weaponId===args.equipment.weaponId &&
      equipment.armorId===args.equipment.armorId && sameIds(equipment.accessoryIds || [],args.equipment.accessoryIds || []) &&
      (equivalentSkills || sameIds(paid(skillIds),args.equippedSkillIds));
  }
  function evaluateFixed(args){
    if(assignmentsOnModel===32){
      model=makeModel({...snapshot});
      assignmentsOnModel=0;
    }
    assignmentsOnModel++;
    const {assignmentProgress,matchesSavedSkills,...modelArgs}=args;
    const isDraft=matches(baseline,baseline?.equippedSkillIds,args);
    const isSaved=matches(saved?.equipment,saved?.equippedSkillIds,args,matchesSavedSkills);
    const recordPolicy=(policy,fromReplay=false)=>{
      // One complete, scored policy can be kept even while this assignment's other policies are pending.
      if(!policy?.valid || !Number.isFinite(policy.score))return;
      const betterThan=previous=>!previous || policy.score>previous.score ||
        policy.score===previous.score && (policy.tieBreakDamage || 0)>(previous.tieBreakDamage || 0);
      if(isDraft && betterThan(before)){before=policy;beforeStatus='policy-scored';}
      if(isSaved && betterThan(current))current={...policy,equippedSkillIds:paid(saved.equippedSkillIds)};
      if(!fromReplay && bestExhaustive && policy.score<bestExhaustive.score)return;
      if(fromReplay && best && policy.score<best.score)return;
      const {visionId,equipment,equippedSkillIds}=args;
      const key=[characterId,visionId,equipment.weaponId,equipment.armorId,...equipment.accessoryIds,'skills',...equippedSkillIds].join(':');
      const candidate={characterId,visionId,equipment,score:policy.score,key,evaluation:{...policy,equippedSkillIds}};
      const detail=policy.actionSearch?{stage:'action policies',checked:policy.actionSearch.checked,total:null,legal:policy.actionSearch.legal}:null;
      checkpoint(candidate,assignmentProgress?.(detail),fromReplay);
    };
    const route=request.baselineRoute;
    if(route?.actionSearch?.scope && Number(route.actionSearch.legal)>0 && !replayed && isDraft &&
        sameIds(paid(route.equippedSkillIds),args.equippedSkillIds)){
      replayed=true;
      // Re-score only this supplied command sequence. It does not count towards traversal coverage.
      let seed;
      try{
        seed=model.evaluate({characterId,visionId:args.visionId,equipment:args.equipment,equippedSkillIds:args.equippedSkillIds,
          lockedSkillIds:args.lockedSkillIds,quickSearch:false,fixedRoute:{skillId:route.skillId,equippedSkillIds:route.equippedSkillIds,turn:route.turn}});
      }catch{ /* A stale preview can carry a route the current model cannot replay. */ }
      if(seed && !seed.searchTruncated && !seed.jointSearchTruncated)recordPolicy(seed,true);
    }
    const evaluation=model.evaluate({...modelArgs,exhaustiveActions:true,onActionBest:policy=>recordPolicy(policy,false)});
    if(evaluation?.actionSearch?.complete!==true || evaluation.searchTruncated || evaluation.jointSearchTruncated){
      throw new Error('The action search for a fixed assignment ended without complete coverage.');
    }
    if(evaluation.actionSearch.scope)coverage.actionScope=evaluation.actionSearch.scope;
    for(const message of evaluation.actionSearch.excludedPolicies || []){
      if(!excludedPolicies.has(message)){excludedPolicies.add(message);coverage.excludedPolicies=[...excludedPolicies];}
    }
    if(evaluation.valid){
      if(!Number.isFinite(evaluation.score))throw new Error('The completed action search produced an invalid score.');
      if(isDraft){before=evaluation;beforeStatus='scored';}
      if(isSaved)current={...evaluation,equippedSkillIds:paid(saved.equippedSkillIds)};
    }else if(isDraft && !before){
      beforeStatus='unavailable';
    }
    return evaluation;
  }
  progress({});
  const finished=CompanionExhaustive.search(catalog,snapshot,{characterId,available:request.available,taken,locks:options.locks,
    visionIds:options.visionIds,actionId:options.actionId,baseline,evaluateFixed,progress,onBest:checkpoint});
  if(finished?.complete!==true)throw new Error('The exhaustive search ended before the remaining assignments were checked.');
  if(catalogGapFields.some(key=>!Array.isArray(finished[key])))throw new Error('Catalog coverage is missing from the exhaustive search result.');
  const winner=finished.results[0];
  if(winner && (!eligibleResult(winner) || !winner.evaluation.actionSearch?.complete)){
    throw new Error('The final candidate did not finish scoring an eligible assignment.');
  }
  const ceiling=excludedPolicies.size?bestExhaustive:best;
  if(ceiling && (!winner || winner.score<ceiling.score))throw new Error('An earlier legal checkpoint exceeds the reported final score.');
  counts(finished);
  if(beforeStatus==='pending')beforeStatus='outside-search';
  const unknowns=Object.fromEntries(catalogGapFields.map(key=>[key,finished[key]]));
  const catalogCoverageComplete=!catalogGapFields.some(key=>unknowns[key].length);
  const coverageComplete=catalogCoverageComplete && !excludedPolicies.size;
  const exhaustive={...coverage,...unknowns,stage:'Finished',detail:null,completed:true,catalogCoverageComplete,coverageComplete};
  self.postMessage({id,type:'result',result:payload(winner?[member(winner)]:[],exhaustive,!coverageComplete)});
}
let rulesPromise,workerCatalog=null,workerCatalogToken=null,activeSlotScoreId=null;
const warmModels=new Map(),catalogObjectIds=new WeakMap();
let nextCatalogObjectId=1;
function catalogCacheKey(catalogToken,catalog){
  if(catalogToken!=null)return String(catalogToken);
  if(!catalogObjectIds.has(catalog))catalogObjectIds.set(catalog,nextCatalogObjectId++);
  return 'obj:'+catalogObjectIds.get(catalog);
}
function modelFor(catalogToken,catalog,snapshot,enemy,modelOptions){
  const key=JSON.stringify([
    catalogCacheKey(catalogToken,catalog),
    enemy?.id ?? null,
    enemy?.level ?? null,
    snapshot.party || [],
    snapshot.player || {},
    (snapshot.characters || []).map(c=>[c.id,c.experience,c.joinStatus,c.usable,c.activeSkillIds,c.equippedSkillIds,c.equipment,c.baseParameters]),
    snapshot.resonances || [],
    modelOptions,
  ]);
  if(warmModels.has(key)){
    const cached=warmModels.get(key);
    warmModels.delete(key);warmModels.set(key,cached);
    return cached;
  }
  const model=CompanionBattle.createModel(catalog,snapshot,enemy,modelOptions);
  if(model.requestError)throw new Error(model.requestError);
  if(warmModels.size>=8)warmModels.delete(warmModels.keys().next().value);
  warmModels.set(key,model);
  return model;
}
// Restrict gear search to these characters without changing the battle model's full progression data.
function manualRoster(catalog,snapshot,options) {
  const active=options.manualPartyIds, bench=options.benchIds ?? [];
  const available=new Set(snapshot.characters.filter(Companion.joined).map(c=>c.id));
  if(!Array.isArray(active) || active.length<1 || active.length>4 || !Array.isArray(bench) || bench.length>4)
    throw new Error('Choose one to four active characters and up to four reserves.');
  const ids=[...active,...bench];
  if(new Set(ids).size!==ids.length || ids.some(id=>!available.has(id) || !catalog.characters.some(c=>c.id===id)))
    throw new Error('Every active and reserve slot must contain a different available character.');
  const fixed=options.fixedBuilds || {}, pick=(rows,keys)=>Object.fromEntries(keys.filter(id=>rows[id]).map(id=>[id,rows[id]]));
  const outside={};
  for(const person of snapshot.characters)if(Companion.joined(person) && !ids.includes(person.id)){
    const plan=options.heldPlans?.[person.id] || (options.reserveNonParty?person.equipment:null);
    if(plan)outside[person.id]=plan;
  }
  const benchBuilds=pick(fixed,bench);
  const fixedRoster=pick(fixed,ids);
  function pool(selected,held){
    const stock=Companion.stock(snapshot,0,held,false),visions=Companion.takenVisions(snapshot,0,held,false);
    // A recorded zero also prevents the search from inventing a copy from stale worn gear.
    for(const item of snapshot.inventory)if(!stock.has(item.id))stock.set(item.id,0);
    return {...snapshot,party:selected,characters:selected.map(id=>snapshot.characters.find(c=>c.id===id)),
      inventory:[...stock].map(([id,quantity])=>({id,quantity})),resonances:snapshot.resonances.filter(v=>!visions.has(v.id))};
  }
  // A fixed reserve keeps its exact pieces even while the active party is being built.
  for(const [key,build] of Object.entries(fixedRoster)){
    const id=Number(key),saved=snapshot.characters.find(c=>c.id===id),name=catalog.characters.find(c=>c.id===id).name;
    const why=Companion.validPlan(catalog,snapshot,id,build,{...outside,...fixedRoster},false);
    if(why)throw new Error(`${name}: ${why}`);
    if(!Array.isArray(build.equippedSkillIds) || Array.isArray(saved.equippedSkillIds) && build.equippedSkillIds.slice(saved.equippedSkillIds.length).some(id=>id>0))
      throw new Error(`${name} has a selected ability outside its available slots.`);
  }
  return {active,bench,outside,benchBuilds,pool,searchSnapshot:pool(active,{...outside,...benchBuilds}),
    activeOptions:{fixedCharacterIds:active,partySize:active.length,fixedBuilds:pick(fixed,active),effectRequests:pick(options.effectRequests || {},active),reserveNonParty:false}};
}

self.onmessage = async event => {
  const {id,snapshot,enemyId} = event.data;
  const incomingToken=event.data.catalogToken ?? null;
  if(event.data.catalog){
    if(incomingToken!==workerCatalogToken || event.data.catalog!==workerCatalog)warmModels.clear();
    workerCatalog=event.data.catalog;workerCatalogToken=incomingToken;
  }
  const catalog=event.data.catalog || (incomingToken && incomingToken===workerCatalogToken?workerCatalog:null);
  const options={...event.data.options};
  const wallClockBudgetMs=Number(options.wallClockBudgetMs);
  delete options.wallClockBudgetMs;
  for(const key of ['deadline','timeMs','partyTimeMs','evaluationTimeMs','seedEvaluationTimeMs','visionSlices'])delete options[key];
  try {
    if(!catalog)throw new Error('Worker catalog is unavailable.');
    if(!catalog.skillRules){
      rulesPromise ||= fetch('skill-rules.json?v=1').then(response=>{if(!response.ok)throw new Error('Native skill eligibility rules are unavailable.');return response.json();}).catch(err=>{rulesPromise=null;throw err;});
      catalog.skillRules=await rulesPromise;
    }
    const mode=event.data.mode;
    const manual=mode!=='single' && mode!=='unlocks' && mode!=='evaluate-draft' && mode!=='score-slot-choices' && options.manualPartyIds!==undefined?manualRoster(catalog,snapshot,options):null;
    if(manual)Object.assign(options,manual.activeOptions);
    const battleSnapshot=manual?{...snapshot,party:manual.active}:snapshot;
    // Draft scoring keeps the full snapshot, but an "Any fight" enemy is levelled to the Workbench's
    // active party, as it is for the party search, so Draft and Optimized meet the same enemy.
    const draftParty=(mode==='evaluate-draft' || mode==='score-slot-choices') && Array.isArray(options.manualPartyIds)?options.manualPartyIds.map(Number).filter(id=>id>0):null;
    const enemySnapshot=draftParty?.length?{...battleSnapshot,party:draftParty}:battleSnapshot;
    const enemy=enemyId===CompanionBattle.GENERAL_ENEMY_ID?CompanionBattle.generalEnemy(catalog,enemySnapshot):catalog.enemies.find(row=>row.id===Number(enemyId));
    if(!enemy)throw new Error('Select an enemy from the native catalog.');
    if(mode==='unlocks'){
      const result=CompanionUnlocks.recommend(catalog,snapshot,event.data.characterId,event.data.build,enemy,options,
        {core:Companion,stats:CompanionStats,battle:CompanionBattle},message=>self.postMessage({id,type:'progress',message}));
      self.postMessage({id,type:'result',result});
      return;
    }
    if(mode==='evaluate-draft'){
      const membersInput=Array.isArray(event.data.partyMembers)?event.data.partyMembers:[];
      const draftOptions={...options,jointOptimization:true,includeSupportOptions:true,fillAbilitySlots:false};
      if(membersInput.length>1)delete draftOptions.assumedEffects;
      const draftModel=modelFor(incomingToken,catalog,battleSnapshot,enemy,draftOptions);
      if(!membersInput.length){
        self.postMessage({id,type:'draft-evaluated',result:{valid:true,score:0,members:[],evaluation:null,scenario:draftModel.scenario,modelEvidence:draftModel.evidence}});
        return;
      }
      const evaluated=membersInput.map(row=>{
        const characterId=Number(row.characterId);
        const saved=savedSetup(snapshot,characterId);
        const eq=row.equipment || saved?.equipment || {visionId:-1,weaponId:-1,armorId:-1,accessoryIds:[]};
        const visionId=Number(row.visionId ?? eq.visionId ?? -1);
        const hasSkills=Array.isArray(row.equippedSkillIds);
        const equippedSkillIds=hasSkills?row.equippedSkillIds.filter(n=>Number(n)>0).map(Number):undefined;
        const evaluation=draftModel.evaluate({
          characterId,visionId,equipment:{...eq,visionId},
          ...(equippedSkillIds!==undefined?{equippedSkillIds,current:false}:{current:true}),
          lockedSkillIds:row.lockedSkillIds,fixedActionId:row.fixedActionId,fixedRoute:row.fixedRoute,
        });
        return {characterId,visionId,equipment:{...eq,visionId},evaluation,roles:evaluation.roles || [],score:evaluation.score ?? -Infinity};
      });
      if(evaluated.some(m=>!m.evaluation?.valid)){
        const bad=evaluated.find(m=>!m.evaluation?.valid);
        self.postMessage({id,type:'draft-evaluated',result:{valid:false,reason:bad?.evaluation?.reason || 'Draft loadout could not be evaluated.',members:evaluated,evaluation:null,scenario:draftModel.scenario,modelEvidence:draftModel.evidence}});
        return;
      }
      const partyEval=draftModel.evaluateParty(evaluated,{compareSupportPolicies:options.compareSupportPolicies!==false,recordTimeline:true});
      if(!partyEval || !Number.isFinite(partyEval.score)){
        self.postMessage({id,type:'draft-evaluated',result:{valid:false,reason:partyEval?.reason || 'Party draft could not be evaluated.',members:evaluated,evaluation:partyEval || null,scenario:draftModel.scenario,modelEvidence:draftModel.evidence}});
        return;
      }
      const described=describeParties({results:[{members:evaluated,evaluation:partyEval}]},draftModel,event.data.explain!==false,null,true).results[0];
      self.postMessage({id,type:'draft-evaluated',result:{valid:true,score:partyEval.score,members:described.members,evaluation:partyEval,scenario:draftModel.scenario,modelEvidence:draftModel.evidence}});
      return;
    }
    if(mode==='score-slot-choices'){
      activeSlotScoreId=id;
      const characterId=Number(event.data.characterId);
      const baseBuild=event.data.baseBuild || {};
      const partyMembers=Array.isArray(event.data.partyMembers)?event.data.partyMembers:[];
      const slotKey=String(event.data.slotKey || 'weaponId');
      const candidateIds=Array.isArray(event.data.candidateIds)?event.data.candidateIds:[];
      const chunkSize=Math.max(1,Number(event.data.chunkSize) || 10);
      const saved=savedSetup(snapshot,characterId);
      const slotOptions={...options,jointOptimization:true,includeSupportOptions:true,fillAbilitySlots:false};
      if(partyMembers.length>1)delete slotOptions.assumedEffects;
      const slotModel=modelFor(incomingToken,catalog,battleSnapshot,enemy,slotOptions);
      const baseVision=Number(baseBuild.visionId ?? baseBuild.equipment?.visionId ?? saved?.equipment?.visionId ?? -1);
      const baseEq={visionId:baseVision,weaponId:Number(baseBuild.weaponId ?? baseBuild.equipment?.weaponId ?? -1),
        armorId:Number(baseBuild.armorId ?? baseBuild.equipment?.armorId ?? -1),
        accessoryIds:[...(baseBuild.accessoryIds ?? baseBuild.equipment?.accessoryIds ?? [])].map(Number)};
      const baseSkills=(Array.isArray(baseBuild.equippedSkillIds)?baseBuild.equippedSkillIds:saved?.equippedSkillIds || []).filter(n=>Number(n)>0).map(Number);
      const otherMembers=[];
      // A bench character is not in the active party: score its slot choices on its own,
      // rather than as a fifth combatant beside the four active members.
      const inActiveParty=partyMembers.some(row=>Number(row.characterId)===characterId);
      // Only the player's own pinned command holds across a swap; picking a piece drops the optimizer's suggestion.
      const pinnedActionId=Number(baseBuild.actionId)>0?Number(baseBuild.actionId):undefined;
      if(partyMembers.length>1 && inActiveParty){
        for(const row of partyMembers){
          const oid=Number(row.characterId);
          if(oid===characterId)continue;
          const osaved=savedSetup(snapshot,oid);
          const oeq=row.equipment || osaved?.equipment || {visionId:-1,weaponId:-1,armorId:-1,accessoryIds:[]};
          const ovision=Number(row.visionId ?? oeq.visionId ?? -1);
          const oskills=Array.isArray(row.equippedSkillIds)?row.equippedSkillIds.filter(n=>Number(n)>0).map(Number):undefined;
          const oeval=slotModel.evaluate({characterId:oid,visionId:ovision,equipment:{...oeq,visionId:ovision},
            ...(oskills!==undefined?{equippedSkillIds:oskills,current:false}:{current:true}),fixedActionId:row.fixedActionId});
          if(oeval?.valid)otherMembers.push({characterId:oid,visionId:ovision,equipment:{...oeq,visionId:ovision},evaluation:oeval,roles:oeval.roles || []});
        }
      }
      const evalBuild=(visionId,eq,skills,forVision=false)=>{
        if(forVision){
          const prep=slotModel.prep(characterId,visionId);
          const allowed=new Set([...prep.learn.learnedActiveIds,...prep.learn.learnedPassiveIds,...prep.learn.masterSkillIds,...prep.free]);
          const compatible=baseSkills.filter(sid=>allowed.has(sid));
          // Choosing a Resonance keeps the compatible abilities and drops the rest (setDraftSlot),
          // so score exactly that loadout, not one with freshly optimized passives.
          return slotModel.evaluate({characterId,visionId,equipment:eq,equippedSkillIds:compatible,fixedActionId:pinnedActionId,quickSearch:true});
        }
        return slotModel.evaluate({characterId,visionId,equipment:eq,equippedSkillIds:skills,fixedActionId:pinnedActionId,quickSearch:true});
      };
      const baseEval=evalBuild(baseVision,baseEq,baseSkills,false);
      let teammateRoleMembers=otherMembers,basePartyEval=null;
      if(otherMembers.length && baseEval?.valid){
        basePartyEval=slotModel.evaluateParty([...otherMembers,{characterId,visionId:baseVision,equipment:baseEq,evaluation:baseEval,roles:baseEval.roles || []}],{compareSupportPolicies:true,samples:8});
        if(basePartyEval?.actionOverrides){
          teammateRoleMembers=otherMembers.map(m=>{
            const ov=basePartyEval.actionOverrides[m.characterId];
            return ov?.rolePolicy?{...m,evaluation:{...m.evaluation,rolePolicy:ov.rolePolicy}}:m;
          });
        }
      }
      const rounds=Math.max(1,Number(slotModel.scenario?.rounds || 1));
      const metricsOf=(ev,pEval)=>{
        if(!ev?.valid || (pEval && !Number.isFinite(pEval.score)))return null;
        const damage=pEval?Number(pEval.damage || 0):Number(ev.fightDamage || 0);
        const breakDamage=pEval?Number(pEval.breakDamage || 0):Number(ev.fightBreakDamage || 0);
        const hp=pEval?Number(pEval.remainingHp?.[characterId] ?? ev.remainingHp ?? 0):Number(ev.remainingHp || 0);
        const mp=pEval?Number(pEval.remainingMp?.[characterId] ?? ev.remainingMp ?? 0):Number(ev.remainingMp || 0);
        const firstStagger=pEval?Number(pEval.firstStagger || 0):Number(ev.firstStagger || 0);
        const gauge=pEval?Number(pEval.gauge?.[characterId] ?? ev.gaugePerRound ?? 0):Number(ev.gaugePerRound || 0);
        const exhausted=pEval?(pEval.mpExhaustedRounds?.[characterId] || []):ev.mpExhaustedRounds || [];
        return {damage,breakDamage,hp,mp,firstStagger,gauge,outOfMpRound:exhausted.length?Number(exhausted[0]):null};
      };
      const baseMetrics=metricsOf(baseEval,basePartyEval) || {damage:0,breakDamage:0,hp:0,mp:0,firstStagger:0,gauge:0,outOfMpRound:null};
      const effStagger=r=>r>0?r:rounds+1;
      const round2=v=>Math.round(v*100)/100;
      const accMatch=slotKey.match(/^accessory(\d+)$/),skillMatch=slotKey.match(/^skill:(\d+)$/);
      let chunk={},count=0;
      for(const rawCid of candidateIds){
        if(activeSlotScoreId!==id)return;
        const cid=Number(rawCid);
        let eq=baseEq,vision=baseVision,skills=baseSkills,forVision=false;
        if(slotKey==='visionId'){vision=cid;eq={...baseEq,visionId:cid};forVision=true;}
        else if(slotKey==='weaponId'){eq={...baseEq,weaponId:cid};}
        else if(slotKey==='armorId'){eq={...baseEq,armorId:cid};}
        else if(accMatch){
          const idx=Number(accMatch[1]),next=baseEq.accessoryIds.slice();
          while(next.length<=idx)next.push(-1);
          next[idx]=cid;
          eq={...baseEq,accessoryIds:next};
        }else if(slotKey==='accessoryIds'){
          eq={...baseEq,accessoryIds:Array.isArray(rawCid)?rawCid.map(Number):[cid]};
        }else if(skillMatch || slotKey==='skill'){
          const full=(Array.isArray(baseBuild.equippedSkillIds)?baseBuild.equippedSkillIds:saved?.equippedSkillIds || []).slice().map(n=>Number(n || -1));
          const idx=skillMatch?Number(skillMatch[1]):Math.max(0,full.findIndex(n=>n<=0));
          while(full.length<=idx)full.push(-1);
          if(cid>0){
            const dup=full.indexOf(cid);
            if(dup>=0 && dup!==idx)full[dup]=-1;
          }
          full[idx]=cid;
          skills=full.filter(n=>n>0);
        }
        const candEval=evalBuild(vision,eq,skills,forVision);
        let candParty=null;
        if(candEval?.valid && teammateRoleMembers.length){
          candParty=slotModel.evaluateParty([...teammateRoleMembers,{characterId,visionId:vision,equipment:eq,evaluation:candEval,roles:candEval.roles || []}],{compareSupportPolicies:false,samples:4});
        }
        const m=metricsOf(candEval,candParty);
        chunk[cid]=m?{
          valid:true,
          damageDelta:round2(m.damage-baseMetrics.damage),
          breakDelta:round2(m.breakDamage-baseMetrics.breakDamage),
          hpDelta:round2(m.hp-baseMetrics.hp),
          mpDelta:round2(m.mp-baseMetrics.mp),
          firstStaggerDelta:effStagger(m.firstStagger)-effStagger(baseMetrics.firstStagger),
          firstStagger:m.firstStagger,
          baselineFirstStagger:baseMetrics.firstStagger,
          gaugeDelta:round2(m.gauge-baseMetrics.gauge),
          outOfMpRound:m.outOfMpRound,
        }:{
          valid:false,
          reason:candEval?.reason || 'Incompatible with current loadout.',
          damageDelta:null,breakDelta:null,hpDelta:null,mpDelta:null,firstStaggerDelta:null,gaugeDelta:null,outOfMpRound:null,
        };
        count++;
        if(count<candidateIds.length && count%chunkSize===0){
          self.postMessage({id,type:'slot-deltas',slotKey,deltas:chunk,done:false});
          chunk={};
          await new Promise(resolve=>setTimeout(resolve,0));
        }
      }
      if(activeSlotScoreId===id)self.postMessage({id,type:'slot-deltas',slotKey,deltas:chunk,done:true});
      return;
    }
    options.jointOptimization=true;
    if(mode!=='single')delete options.assumedEffects;
    const makeModel=searchSnapshot=>{
      const m=CompanionBattle.createModel(catalog,searchSnapshot,enemy,{...options,includeSupportOptions:true,fillAbilitySlots:mode==='single'});
      if(m.requestError)throw new Error(m.requestError);
      return m;
    };
    if(event.data.mode==='single' && options.exhaustive===true){
      exhaustiveSingle({...event.data,catalog},makeModel,performance.now());
      return;
    }
    const model=makeModel(battleSnapshot);
    const start=performance.now();
    if(event.data.mode==='single'){
      // One character: Resonance, gear, and the best attack with its abilities/passives, for damage or stagger.
      // `available` is the item stock left after other characters' reservations; `taken` Resonances are in use elsewhere.
      const taken=new Set(event.data.taken || []);
      const owned=new Set((snapshot.resonances || []).map(row=>row.id));
      options.partySize=1;
      options.visionIds=(options.visionIds || [-1,...(catalog.visions || []).map(row=>row.id)])
        .filter(vision=>!taken.has(vision) && (vision===-1 || owned.has(vision)));
      if(Number(options.locks?.visionId)>0)options.visionIds=options.visionIds.filter(vision=>vision===options.locks.visionId);
      const reasons=new Set();
      let gearEvaluations=0;
      const rawLimit=Number(options.characterSearchMs);
      const hasTimeLimit=Number.isFinite(rawLimit) && rawLimit>0;
      const limit=hasTimeLimit?rawLimit:Infinity;
      const searchEnd=start+.72*limit,finishEnd=start+.90*limit,comparisonEnd=start+.96*limit;
      const fullBudget=options.characterSearchMs===0;
      const seeded=new Set(),compared=new Set();
      let searchTimeLimited=false,comparisonTimeLimited=false,lastProgress=-Infinity,stage='',visionLabel='',checked=0,visionEnd=Infinity,probeMs=0,shortened=false;
      const report=(detail='',force=false)=>{
        const now=performance.now();
        if(!force && now-lastProgress<300)return;
        lastProgress=now;
        self.postMessage({id,type:'progress',message:[stage,visionLabel,detail,checked.toLocaleString()+' gear evaluations completed'].filter(Boolean).join(' · ')});
      };
      const expired=(end,forComparison=false)=>{
        if(!hasTimeLimit || performance.now()<end)return false;
        if(forComparison)comparisonTimeLimited=true;
        else {searchTimeLimited=true;reasons.add('time budget');}
        return true;
      };
      const innerProgress=part=>report(part.stage+' '+part.checked+'/'+part.total);
      const quick={quickSearch:true,onSearchProgress:innerProgress};
      const mainExpired=()=>expired(searchEnd,false),finishExpired=()=>expired(finishEnd,false);
      const saved=savedSetup(snapshot,event.data.characterId),locks=options.locks || {};
      const pinned=options.actionId && locks.visionId>0 && locks.weaponId>0 && locks.armorId>0 &&
        (locks.accessoryIds || []).length===(saved?.equipment?.accessoryIds || []).length;
      const prepared=pinned && model.prep?.(event.data.characterId,locks.visionId);
      const simplePinned=prepared && !prepared.learned.length && !prepared.learn.masterSkillIds.length;
      const baseline=event.data.baseline;
      const available=new Map(event.data.available);
      let before=null;
      const selected=ids=>(ids || []).filter(id=>id>0);
      function legalStartingKit(kit,skills) {
        if(!kit || !options.visionIds.includes(kit.visionId) || !catalog.characters?.some(row=>row.id===event.data.characterId))return false;
        if(Companion.validPlan(catalog,snapshot,event.data.characterId,kit,{},false))return false;
        if(['weaponId','armorId'].some(slot=>locks[slot]>0 && locks[slot]!==kit[slot]))return false;
        if((locks.accessorySlots || []).some((id,i)=>id>0 && kit.accessoryIds[i]!==id))return false;
        const spare=kit.accessoryIds.slice();
        for(const pin of selected(locks.accessoryIds)){
          const position=spare.indexOf(pin);
          if(position<0)return false;
          spare.splice(position,1);
        }
        const remaining=new Map(available);
        for(const id of Companion.equipmentIds(kit)){
          if(!(remaining.get(id)>0))return false;
          remaining.set(id,remaining.get(id)-1);
        }
        return (locks.skillIds || []).every(id=>skills.includes(id));
      }
      function startingMember(kit,evaluation){
        if(!evaluation?.valid || !Number.isFinite(evaluation.score) || !Array.isArray(evaluation.equippedSkillIds))return null;
        const paid=selected(kit.equippedSkillIds);
        if(paid.length!==evaluation.equippedSkillIds.length || paid.some((id,i)=>id!==evaluation.equippedSkillIds[i]))return null;
        const {visionId,weaponId,armorId,accessoryIds}=kit;
        return {characterId:event.data.characterId,visionId,equipment:{visionId,weaponId,armorId,accessoryIds},evaluation,roles:evaluation.roles || [],
          score:evaluation.score,key:[visionId,weaponId,armorId,...accessoryIds,...evaluation.equippedSkillIds].join(':')};
      }
      let checkpointBest=null;
      const checkpoint=candidate=>{
        if(taken.has(candidate.visionId) || candidate.visionId>0 && !owned.has(candidate.visionId) || !Number.isFinite(candidate.score))return;
        if(candidate.evaluation.searchTruncated || candidate.evaluation.jointSearchTruncated)reasons.add('ability search bound');
        if(checkpointBest && CompanionSearch.compareCandidates(candidate,checkpointBest)>=0)return;
        checkpointBest=candidate;
        const member={...candidate,evaluation:{...candidate.evaluation,warnings:[...new Set([...(model.globalWarnings || []),...(candidate.evaluation.warnings || [])])]}};
        self.postMessage({id,type:'checkpoint',result:{results:[member],before,beforeStatus:before?'scored':baseline?'pending':'unavailable',current:null,scenario:model.scenario,modelEvidence:model.evidence}});
      };
      self.postMessage({id,type:'progress',message:'Trying your Resonances, gear and ability combinations…'});
      const evaluate=args=>model.evaluate({...args,...quick,quickSearch:!simplePinned,jointAbilityBudget:fullBudget?Math.max(12,args.jointAbilityBudget || 0):args.jointAbilityBudget ?? 8,shouldStop:mainExpired});
      const evaluateGear=(args,seed,stop=mainExpired)=>{
        if(!hasTimeLimit)return model.evaluate({...args,...quick,fixedRoute:seed,equippedSkillIds:seed.equippedSkillIds,shouldStop:stop});
        const before=performance.now();
        const result=model.evaluate({...args,...quick,fixedRoute:seed,equippedSkillIds:seed.equippedSkillIds,shouldStop:stop});
        const elapsed=performance.now()-before;
        probeMs=probeMs>0 ? .8*probeMs+.2*elapsed : elapsed;
        return result;
      };
      const draftSkills=selected(baseline?.equippedSkillIds);
      const draftEligible=legalStartingKit(baseline,draftSkills);
      if(draftEligible){
        stage='Scoring your equipped accessories and abilities';report('',true);
        const args={characterId:event.data.characterId,visionId:baseline.visionId,equipment:baseline,
          equippedSkillIds:draftSkills,lockedSkillIds:locks.skillIds};
        const route=event.data.baselineRoute;
        const seedEnd=start+limit*.12;
        const shouldStop=()=>performance.now()>=seedEnd;
        let incumbent=null;
        if(route?.turn && route.equippedSkillIds?.length===draftSkills.length && route.equippedSkillIds.every((id,i)=>id===draftSkills[i]) &&
          (!options.actionId || options.actionId===route.skillId)){
          incumbent=startingMember(baseline,model.evaluate({...args,fixedRoute:route,shouldStop}));
        }
        if(!shouldStop()){
          const trial=startingMember(baseline,model.evaluate({...args,...quick,current:true,quickSearch:!fullBudget,shouldStop}));
          if(trial && (!incumbent || CompanionSearch.compareCandidates(trial,incumbent)<0))incumbent=trial;
        }
        if(incumbent){before=incumbent.evaluation;checkpoint(incumbent);}
      }
      const searchStats=stats=>{gearEvaluations+=stats.evaluations;for(const reason of stats.reasons)reasons.add(reason);};
      const visionProgress=(name,visionId,position,total,evaluations)=>{
        stage=name;checked=evaluations;
        const vision=(catalog.visions || []).find(row=>row.id===visionId)?.name || 'No Resonance';
        visionLabel=vision+' ('+position+'/'+total+')';report('',true);
      };
      const gearBudget=(allowance,remaining,index,total)=>{
        if(!hasTimeLimit){shortened=false;visionEnd=Infinity;return allowance;}
        const now=performance.now();
        const priorityCount=Math.max(1,Math.ceil(total/5));
        const priorityLeft=Math.max(0,priorityCount-index);
        const weight=index<priorityCount?3:1;
        const share=Math.max(0,(searchEnd-now)*weight/(remaining+2*priorityLeft));
        visionEnd=now+share;
        const budget=probeMs>0?Math.floor(share/probeMs):allowance;
        shortened=budget<allowance;
        return Math.min(allowance,Math.max(1,budget));
      };
      const evaluationDone=(n,vision)=>{
        checked=n;
        (stage==='Checking starting gear'?seeded:compared).add(vision);report();
      };
      const candidates=CompanionSearch.buildCandidates(catalog,snapshot,event.data.characterId,{
        evaluate,evaluateGear,castsFromGear:model.castsFromGear,enemy,options,candidate:checkpoint,searchStats,visionProgress,gearBudget,evaluationDone,
        searchExpired:mainExpired,visionDone:interrupted=>{
          if(interrupted && shortened){searchTimeLimited=true;reasons.add('gear time per Resonance');}
        },visionExpired:()=>{
          if(!hasTimeLimit || performance.now()<visionEnd)return false;
          searchTimeLimited=true;reasons.add('gear time per Resonance');return true;
        }},
        options,available);
      const ordered=candidates.filter(c=>!taken.has(c.visionId)).sort(CompanionSearch.compareCandidates);
      const leader=ordered[0];
      const finalists=[];
      if(leader){
        finalists.push(leader);
        const savedArmor=saved?.equipment?.armorId;
        const savedArmorBuild=ordered.find(c=>c.visionId===leader.visionId && c.equipment.weaponId===leader.equipment.weaponId &&
          savedArmor>0 && c.equipment.armorId===savedArmor && c.equipment.armorId!==leader.equipment.armorId);
        if(savedArmorBuild)finalists.push(savedArmorBuild);
        const other=ordered.find(c=>c.visionId!==leader.visionId);
        if(other)finalists.push(other);
        if(fullBudget){
          for(const c of ordered){
            if(finalists.length>=6)break;
            if(!finalists.includes(c) && !finalists.some(f=>f.visionId===c.visionId && f.equipment.armorId===c.equipment.armorId &&
              f.equipment.weaponId===c.equipment.weaponId))finalists.push(c);
          }
        }
      }
      for(const [i,source] of finalists.entries()){
        if(finishExpired())break;
        stage='Refining finalist abilities';visionLabel=(catalog.visions || []).find(v=>v.id===source.visionId)?.name || 'No Resonance';
        report((i+1)+'/'+finalists.length,true);
        const refinement={...options,maxEvaluations:1,fixedEquipment:{...source.equipment,visionId:source.visionId},
          visionIds:[source.visionId],locks:{...options.locks,visionId:source.visionId,weaponId:source.equipment.weaponId,
            armorId:source.equipment.armorId,accessoryIds:source.equipment.accessoryIds?.filter(id=>id>0) || []}};
        const refineEvaluate=args=>model.evaluate({...args,...quick,quickSearch:!simplePinned,jointAbilityBudget:32,refineEvaluation:source.evaluation,shouldStop:finishExpired});
        candidates.push(...CompanionSearch.buildCandidates(catalog,snapshot,event.data.characterId,
          {evaluate:refineEvaluate,enemy,options:refinement,candidate:checkpoint},refinement,available));
      }
      // shortcut: complete a bounded shortlist; increase candidate budgets for a wider comparison.
      const ranked=candidates.filter(c=>!taken.has(c.visionId)).sort(CompanionSearch.compareCandidates);
      const shortlistSize=Math.max(3,3*(options.candidatesPerVision || 6));
      stage='Checking finalist equipment';visionLabel='';report('',true);
      if(ranked.length>shortlistSize)reasons.add('finalist shortlist');
      const completed=ranked.slice(0,shortlistSize)
        .map((c,index)=>{
          if(finishExpired())return c;
          report((index+1)+'/'+Math.min(ranked.length,shortlistSize));
          const finished=CompanionSearch.finalizeBuilds(catalog,snapshot,[c],available,{
            evaluate:args=>evaluateGear(args,c.evaluation,finishExpired),enemy,
            options:{...options,maxEvaluations:Math.min(options.maxEvaluations ?? 5000,40)},searchExpired:finishExpired})[0] || c;
          return CompanionSearch.compareCandidates(finished,c)>0?c:finished;
        });
      if(checkpointBest && !completed.some(c=>c.visionId===checkpointBest.visionId &&
        c.evaluation.skillId===checkpointBest.evaluation.skillId && CompanionSearch.compareCandidates(c,checkpointBest)<=0))completed.push(checkpointBest);
      const leadingAttacks=rows=>{
        const seen=new Set(),leaders=[];
        for(const candidate of rows.slice().sort(CompanionSearch.compareCandidates)){
          const key=`${candidate.visionId}:${candidate.evaluation.skillId}`;
          if(seen.has(key))continue;
          seen.add(key);leaders.push(candidate);
          if(leaders.length===3)break;
        }
        return leaders;
      };
      let results=leadingAttacks(completed);
      if(fullBudget && results.length){
        stage='Comparing command sequences on the finalists';visionLabel='';
        const buildKey=member=>JSON.stringify([member.characterId,member.visionId,member.equipment.weaponId,member.equipment.armorId,
          member.equipment.accessoryIds,member.evaluation.equippedSkillIds.slice().sort((a,b)=>a-b)]);
        const improved=new Map();
        for(const [index,member] of results.entries()){
          report((index+1)+'/'+results.length,true);
          const key=buildKey(member);
          if(improved.has(key))continue;
          const evaluation=model.evaluate({characterId:member.characterId,visionId:member.visionId,equipment:member.equipment,
            equippedSkillIds:member.evaluation.equippedSkillIds,lockedSkillIds:locks.skillIds});
          if(!evaluation?.valid || !Array.isArray(evaluation.equippedSkillIds) || !Number.isFinite(evaluation.score))continue;
          // Deltas on the previous sequence are stale. Rebuild them for the retained finalists below.
          const candidate={...member,score:evaluation.score,evaluation,gearReasons:undefined};
          if(buildKey(candidate)!==key || CompanionSearch.compareCandidates(candidate,member)>=0)continue;
          improved.set(key,candidate);checkpoint(candidate);
        }
        if(improved.size){
          results=leadingAttacks(completed.map(member=>{
            const candidate=improved.get(buildKey(member));
            return candidate && CompanionSearch.compareCandidates(candidate,member)<0?candidate:member;
          }));
          for(const member of results){
            if(improved.get(buildKey(member))!==member)continue;
            // Limit this pass to the fitted items so empty slots stay empty. The finalizer
            // measures the new sequence with each piece removed, using the same paid abilities.
            const fitted=new Map();
            for(const id of [member.equipment.weaponId,member.equipment.armorId,...member.equipment.accessoryIds]){
              if(id>0)fitted.set(id,(fitted.get(id)||0)+1);
            }
            const explained=CompanionSearch.finalizeBuilds(catalog,snapshot,[member],fitted,{
              evaluate:args=>evaluateGear(args,member.evaluation,finishExpired),enemy,
              options:{...options,maxEvaluations:Math.min(options.maxEvaluations ?? 5000,40)}})[0];
            member.gearReasons=explained?.gearReasons?.filter(row=>row.itemId>0);
          }
        }
      }
      for(const member of results){
        member.evaluation={...member.evaluation,...(reasons.size?{searchTruncated:true}:{}),
          warnings:[...new Set([...(model.globalWarnings || []),...(member.evaluation.warnings || []),
            ...(reasons.size?['The search was bounded. This is the best setup found among the combinations checked.']:[])])]};
        stage='Checking equipped abilities';report();
        member.abilityReasons=finishExpired()?[]:model.explainAbilities(member,{...quick,shouldStop:finishExpired});
      }
      const assignment=(gear,skills)=>gear && JSON.stringify([gear.visionId,gear.weaponId,gear.armorId,gear.accessoryIds || [],selected(skills)]);
      const same=baseline && saved?.equipment && assignment(baseline,baseline.equippedSkillIds)===assignment(saved.equipment,saved.equippedSkillIds);
      const fixed=(equipment,skills,end)=>{
        const shouldStop=()=>expired(end,true);
        if(!equipment || shouldStop())return null;
        const evaluated=model.evaluate({...quick,quickSearch:!fullBudget,characterId:event.data.characterId,visionId:equipment.visionId,equipment,
          current:true,equippedSkillIds:selected(skills),shouldStop});
        return evaluated?.valid?evaluated:null;
      };
      stage='Comparing the draft and saved setup';report('',true);
      // The recommendation and its explanations stop before this reserved comparison window.
      // Different saved and draft assignments each get time; identical assignments share the result.
      const now=hasTimeLimit?performance.now():0;
      const draftEnd=!same && saved?.equipment?now+(comparisonEnd-now)/2:comparisonEnd;
      if(!before)before=fixed(baseline,baseline?.equippedSkillIds,draftEnd);
      // A timed search may first finish scoring the draft in its reserved comparison window.
      const scoredDraft=draftEligible && startingMember(baseline,before);
      if(scoredDraft && (!results.length || CompanionSearch.compareCandidates(scoredDraft,results[0])<0)){
        scoredDraft.abilityReasons=expired(comparisonEnd,true)?[]:model.explainAbilities(scoredDraft,{...quick,shouldStop:()=>expired(comparisonEnd,true)});
        results=leadingAttacks([scoredDraft,...results]);
      }
      const current=same?before:fixed(saved?.equipment,saved?.equippedSkillIds,comparisonEnd);
      const timeLimited=searchTimeLimited;
      if(searchTimeLimited)for(const c of results)c.evaluation.searchTruncated=true;
      const beforeStatus=before?.valid?'scored':(searchTimeLimited || comparisonTimeLimited) && baseline?'pending':'unavailable';
      self.postMessage({id,type:'result',result:{results,before,beforeStatus,current:current?.valid?current:null,scenario:model.scenario,modelEvidence:model.evidence,
        timeLimited,visionsSeeded:seeded.size,visionsCompared:compared.size,totalVisions:options.visionIds.length,
        approximate:reasons.size>0 || results.some(c=>c.evaluation.searchTruncated || c.evaluation.jointSearchTruncated),
        reasons:[...reasons],gearEvaluations,elapsedMs:Math.round(performance.now()-start)}});
      return;
    }
    let phase='Checking starting parties',stage=null,lastActivity=-Infinity,memberChecks=0,partyChecks=0;
    const hostNames=new Map((catalog.characters || []).map(c=>[c.id,c.name || '#'+c.id]));
    const visionNames=new Map((catalog.visions || []).map(v=>[v.id,v.name || '#'+v.id]));
    const announce=(message,step)=>{
      phase=message;if(step)stage=step;lastActivity=performance.now();
      self.postMessage({id,type:'progress',message,stage});
    };
    const activity=(member,part)=>{
      const now=performance.now();
      if(now-lastActivity<400)return;
      lastActivity=now;
      const subject=member?[(hostNames.get(member.characterId) || '#'+member.characterId),
        visionNames.get(member.visionId) || (member.visionId===-1?'No Resonance':'')].filter(Boolean).join(' / '):'';
      const count=part.checked==null?'':String(part.checked)+(part.total==null?'':' of '+part.total);
      const round=part.round==null?'':'round '+part.round+(part.totalRounds==null?'':' of '+part.totalRounds);
      const message=[phase,subject,[part.stage,count].filter(Boolean).join(' '),round,
        memberChecks+' member evaluation'+(memberChecks===1?'':'s')+' and '+partyChecks+' party evaluation'+(partyChecks===1?'':'s')+' finished'].filter(Boolean).join(' · ');
      self.postMessage({id,type:'progress',message,stage});
    };
    const hasTimeLimit=Number.isFinite(wallClockBudgetMs) && wallClockBudgetMs>0;
    const totalLimit=hasTimeLimit?wallClockBudgetMs:Infinity;
    const phase3Share=manual?.bench?.length?0.82:0.86;
    const phase1End=start+totalLimit*0.52,phase2End=start+totalLimit*0.72,phase3End=start+totalLimit*phase3Share,hardDeadline=start+totalLimit;
    const searchExpired=()=>hasTimeLimit && performance.now()>=hardDeadline;
    let phaseExpired=searchExpired;
    const evaluateMember=args=>{
      activity(args,{stage:'Scoring gear and abilities'});
      const stop=()=>phaseExpired();
      const shouldStop=args.shouldStop?()=>stop() || args.shouldStop():stop;
      const result=model.evaluate({
        ...args,
        quickSearch:args.quickSearch ?? true,
        jointAbilityBudget:args.jointAbilityBudget ?? 8,
        shouldStop,
        onSearchProgress:part=>activity(args,part)
      });
      memberChecks++;return result;
    };
    const paidSources=new Map([...(catalog.skills || []),...(catalog.masterSkills || [])].map(row=>[row.id,row]));
    const providerAssignments=member=>{
      const prepared=model.prep(member.characterId,member.visionId);
      const supplied=new Set((member.evaluation.effectProviders || []).filter(row=>!row.blockedReason).map(row=>row.status));
      const missing=(prepared.requestedProviders || []).filter(row=>!row.blockedReason && !supplied.has(row.status));
      if(!missing.length)return [];
      const sources=[];
      for(const id of [...prepared.learn.learnedActiveIds,...prepared.learn.masterSkillIds]){
        const skill=paidSources.get(id);
        if(!skill)continue;
        const grants=skill.grants?.activeIds || [id];
        const statuses=[...new Set(missing.filter(row=>grants.includes(row.skillId)).map(row=>row.status))].sort();
        if(statuses.length)sources.push({id,statuses,cost:Number(skill.equipCost) || 0});
      }
      sources.sort((a,b)=>b.statuses.length-a.statuses.length || a.cost-b.cost || a.id-b.id);
      const considered=new Set(),distinct=[];
      for(const source of sources){
        const key=source.statuses.join(',');
        if(!considered.has(key)){considered.add(key);distinct.push(source);}
      }
      // Try a package covering multiple requests and smaller affordable fallbacks.
      const covered=new Set(),bundle=[];
      for(const source of distinct)if(source.statuses.some(status=>!covered.has(status))){
        bundle.push(source.id);
        for(const status of source.statuses)covered.add(status);
      }
      const trials=distinct.map(source=>[source.id]);
      if(bundle.length>1)trials.unshift(bundle);
      return trials.slice(0,6);
    };
    const commandPlans=supportLoadouts(catalog,model,options.goals || ['damage']);
    const grantGear=supportGrantGear(catalog,model);
    const supportAssignments=member=>{
      if(!model.supportSelectorAllows)return [];
      const plans=commandPlans(member.characterId,member.visionId);
      const known=new Set(member.evaluation.equippedSkillIds || []);
      const missing=plans.filter(p=>p.ids.some(id=>!known.has(id)) &&
        p.ids.length<=(member.evaluation.maxSkillSlots ?? Infinity) &&
        p.ids.reduce((total,id)=>total+(paidSources.get(id)?.equipCost || 0),0)<=(member.evaluation.skillBudget ?? Infinity));
      const ranked=missing.sort((a,b)=>b.coverage-a.coverage || b.group-a.group || b.value-a.value || b.skills.length-a.skills.length);
      return [...new Set([ranked.find(p=>p.selectors.length && p.group),ranked.find(p=>p.bonus),
        ranked.find(p=>p.grantSkillId),ranked.find(p=>p.attackId),
        ranked.find(p=>p.group && !p.selectors.length),ranked.find(p=>p.selectors.length && !p.group),ranked.find(p=>p.selectors.length),...ranked.slice(0,2)]
        .filter(Boolean).map(p=>p.ids))];
    };
    const supportProfile=evaluation=>{
      const sources=(evaluation.supportProviders || []).filter(row=>!row.blockedReason && row.rootTarget!=='Self');
      const groups=new Set(sources.filter(source=>source.side==='ally' && ['Group','All'].includes(source.rootTarget)).map(s=>s.status));
      let immediate=0;
      for(const selector of evaluation.supportSelectorIds || []){
        const compatible=sources.filter(row=>model.supportSelectorAllows(selector,row.skillId));
        if(new Set(compatible.map(row=>row.skillId)).size<2 &&
          !(compatible.length && model.supportSelectorAllows(selector,evaluation.skillId)))continue;
        const statuses=new Set(compatible.map(row=>row.status));
        immediate=Math.max(immediate,Math.min(2,statuses.size));
      }
      const passives=[...(evaluation.alwaysPassiveIds || []),...(evaluation.passiveIds || [])];
      const extra=typeof CompanionPassives!=='undefined' && CompanionPassives.actionGrantSources?.(catalog,{passiveIds:passives})
        .some(grant=>grant.triggerSkillIds.some(id=>sources.some(row=>row.skillId===id)));
      return {group:Math.min(4,groups.size),immediate,extra:Number(!!extra),single:Number((evaluation.supportActions || []).some(a=>
        a.rootTarget==='Single' && ['damagePercent','statPercent'].includes(a.kind))),enabler:Number((evaluation.supportActions || []).some(a=>a.kind==='bonusPhase'))};
    };
    const focused=(manual || Object.keys(options.fixedBuilds || {}).length>0) && typeof model.supportSelectorAllows==='function' &&
      typeof Companion!=='undefined' && typeof CompanionStats!=='undefined';
    const preparedModels=new Map();
    const requestedLoadout=member=>{
      const {characterId,visionId,equipment}=member;
      const assumedEffects=options.effectRequests?.[characterId];
      if(!Array.isArray(assumedEffects) || !assumedEffects.length)return null;
      if(!preparedModels.has(characterId)){
        const previewOptions={...options,partySize:1,assumedEffects};
        delete previewOptions.effectRequests;
        preparedModels.set(characterId,CompanionBattle.createModel(catalog,snapshot,enemy,previewOptions));
      }
      const args={characterId,visionId,equipment};
      const preview=preparedModels.get(characterId).evaluate({...args,jointAbilityBudget:12,quickSearch:true,onSearchProgress:part=>activity(args,part)});
      memberChecks++;
      if(!preview.valid || !Array.isArray(preview.equippedSkillIds))return null;
      // Pass the paid abilities and attack ID only. Every leaf and its damage are
      // rebuilt on the party model with its own actual starting state.
      const evaluation=evaluateMember({...args,equippedSkillIds:preview.equippedSkillIds,fixedActionId:preview.skillId,quickSearch:true});
      return {evaluation,preparedScore:preview.score};
    };
    const ordered=members=>manual?members.slice().sort((a,b)=>manual.active.indexOf(a.characterId)-manual.active.indexOf(b.characterId)):members;
    const scoreParty=(members,context={})=>{
      activity(null,{stage:'Scoring '+members.length+' party members'});
      const result=model.evaluateParty(ordered(members),{...context,shouldStop:context.shouldStop || phaseExpired,onSearchProgress:part=>activity(null,part)});
      partyChecks++;return result;
    };
    const reserveCache=new Map();
    let reserveModel,checkpointBench,completeCheckpoint,missingReserve;
    function withRoster(party,quick){
      if(!manual)return party;
      const members=ordered(party.members),benchMembers=[];
      if(!manual.bench.length)return {...party,members,benchMembers};
      const held={...manual.outside,...manual.benchBuilds};
      const equipmentOf=m=>({...m.equipment,visionId:m.visionId});
      for(const m of members)held[m.characterId]=equipmentOf(m);
      if(quick && checkpointBench){
        const plans={...held,...Object.fromEntries(checkpointBench.map(m=>[m.characterId,equipmentOf(m)]))};
        if(checkpointBench.every(m=>!Companion.validPlan(catalog,snapshot,m.characterId,plans[m.characterId],plans,false)))
          return {...party,members,benchMembers:checkpointBench};
      }
      // A reserve does not fight here: the active party's requirements (survive, HP, element, a
      // forced command) must not make a bench build illegal and throw away a winning party.
      const benchOptions={...options,manualPartyIds:undefined,benchIds:undefined,effectRequests:{},minHealers:0,minProtectors:0,
        requirements:{},actionId:undefined,assumedEffects:undefined,
        partySize:1,maxResults:1,beamWidth:4,jointOptimization:true};
      reserveModel ||= CompanionBattle.createModel(catalog,battleSnapshot,enemy,{...benchOptions,fixedBuilds:manual.benchBuilds,includeSupportOptions:true,fillAbilitySlots:true});
      for(const [i,characterId] of manual.bench.entries()){
        delete held[characterId];
        const available=manual.pool([characterId],held),saved=available.characters[0].equipment;
        const key=JSON.stringify([quick,characterId,available.inventory,available.resonances.map(v=>v.id)]);
        let member=reserveCache.get(key);
        if(!member){
          const benchSteps=(options.reserveNonParty?2:3)+1;
          if(!quick)announce(`Building reserve ${hostNames.get(characterId)} (${i+1} of ${manual.bench.length})…`,{key:'bench',step:benchSteps,steps:benchSteps,done:i,total:manual.bench.length});
          const fixed=manual.benchBuilds[characterId];
          const reserveOptions={...benchOptions,fixedCharacterIds:[characterId],fixedBuilds:fixed?{[characterId]:fixed}:{},
            maxEvaluations:quick?8:Math.min(options.maxEvaluations ?? 12000,128),perLoadoutBudget:quick?0:24,
            ...(quick && !fixed?{visionIds:[...new Set([saved.visionId,-1])]}:{})};
          const evaluate=args=>reserveModel.evaluate({...args,quickSearch:!args.fixedRoute,jointAbilityBudget:quick?4:12,shouldStop:searchExpired});
          const builds=searchExpired()?{results:[]}:CompanionSearch.rankParties(catalog,available,{options:reserveOptions,evaluate,...(hasTimeLimit?{searchExpired}:{}),enemy});
          member=builds.results[0]?.members[0];
          if(!member){
            // Fall back to stripped non-conflicting .sav gear when reserve time runs out.
            const availStock=new Map((available.inventory || []).map(row=>[row.id,row.quantity]));
            const availVisions=new Set((available.resonances || []).map(v=>v.id));
            const take=itemId=>{
              if(!(itemId>0) || !(availStock.get(itemId)>0))return -1;
              availStock.set(itemId,availStock.get(itemId)-1);
              return itemId;
            };
            const fallbackEq=fixed?{visionId:fixed.visionId,weaponId:fixed.weaponId,armorId:fixed.armorId,accessoryIds:(fixed.accessoryIds || []).slice()}:
              {visionId:availVisions.has(saved.visionId)?saved.visionId:-1,weaponId:take(saved.weaponId),armorId:take(saved.armorId),
                accessoryIds:(saved.accessoryIds || []).map(take)};
            const fallbackEval=reserveModel.evaluate({characterId,visionId:fallbackEq.visionId,equipment:fallbackEq,
              ...(fixed?.equippedSkillIds?{equippedSkillIds:fixed.equippedSkillIds.filter(x=>x>0)}:{current:true}),
              quickSearch:true,jointAbilityBudget:4});
            if(fallbackEval?.valid){
              member={characterId,visionId:fallbackEq.visionId,equipment:fallbackEq,evaluation:fallbackEval,roles:fallbackEval.roles || [],score:fallbackEval.score};
            }else{
              missingReserve=hostNames.get(characterId);
              return null;
            }
          }
          reserveCache.set(key,member);
        }
        benchMembers.push(member);held[characterId]=equipmentOf(member);
      }
      if(quick)checkpointBench=benchMembers;
      return {...party,members,benchMembers};
    }
    const searchSnapshot=manual?.searchSnapshot || snapshot;
    announce(phase);
    const result=CompanionSearch.rankParties(catalog,searchSnapshot,{
      savedMember:(saved,role,evaluate)=>{
        const prepared=model.prep(saved.id,saved.equipment.visionId);
        const paid=new Set([...prepared.learn.learnedActiveIds,...prepared.learn.learnedPassiveIds,...prepared.learn.masterSkillIds]);
        const equipped=[...new Set((saved.equippedSkillIds || []).filter(id=>paid.has(id)))];
        const scoreFixed=ids=>{
          const active=model.prep(saved.id,saved.equipment.visionId,false,ids).active;
          const attack=active.find(skill=>skill.attr==='Fight') || active[0];
          return evaluate(ids,attack?.id);
        };
        if(!role)return scoreFixed(equipped);
        const supports=(role==='healer'?prepared.healSkills:prepared.protectSkills).filter(s=>
          !equipped.includes(s.id) && (role!=='healer' || ['Friendlies','Allies'].includes(s.relation)));
        supports.sort((a,b)=>Number(a.equipCost || 0)-Number(b.equipCost || 0) || Number(a.cost || 0)-Number(b.cost || 0));
        const sources=new Set();
        for(const skill of supports){
          if(prepared.free.has(skill.id))sources.add(null);
          if(paid.has(skill.id))sources.add(skill.id);
          for(const spirit of catalog.masterSkills || [])if(paid.has(spirit.id) && spirit.grants?.activeIds?.includes(skill.id))sources.add(spirit.id);
        }
        const tried=new Set();
        for(const source of [...sources].slice(0,4)){
          for(const ids of source?[[...new Set([...equipped,source])],[source]]:[equipped,[]]){
            const key=ids.join(',');if(tried.has(key))continue;tried.add(key);
            const member=scoreFixed(ids);
            if(member?.roles.includes(role))return member;
          }
        }
        return null;
      },
      progress:announce,
      checkpoint:completed=>{
        const rows=completed.results.map(p=>withRoster(p,true)).filter(Boolean);
        if(!rows.length)return;
        if(manual?.bench.length)completeCheckpoint=rows[0];
        self.postMessage({id,type:'checkpoint',result:{...describeParties({...completed,results:rows},model),approximate:true,scenario:model.scenario,modelEvidence:model.evidence,
          reasons:[...(completed.reasons || []),'This legal party was fully scored before the search finished.']}});
      },
      evaluate:evaluateMember,castsFromGear:model.castsFromGear,
      requestedLoadout,
      providerAssignments,
      supportAssignments,supportProfile,
      supportGearIds:grantGear,
      ...(focused?{supportCandidates:providerCandidates(catalog,searchSnapshot,model,options,evaluateMember,providerAssignments,commandPlans,grantGear,battleSnapshot)}:{}),
      evaluateGear:(args,seed)=>evaluateMember({...args,equippedSkillIds:seed.equippedSkillIds,fixedRoute:seed}),
      refine:evaluateMember,evaluateParty:scoreParty,
      ...(hasTimeLimit?{searchExpired,phaseDeadlines:{phase1End,phase2End,phase3End},setPhaseExpired:fn=>{phaseExpired=fn || searchExpired;}}:{}),
      enemy,options
    });
    const party=manual?manual.active:(snapshot.party || []).filter(n=>n>0);
    const known=party.every(id=>!catalog.characters || catalog.characters.some(c=>c.id===id));
    announce('Checking the saved party');
    // The reference score measures what the save actually wore and could cast before this handoff.
    const hasKept=Object.keys(options.fixedBuilds || {}).length>0;
    const savedModel=hasKept && known && party.length===options.partySize?
      CompanionBattle.createModel(catalog,battleSnapshot,enemy,{...options,fixedBuilds:{},includeSupportOptions:true,fillAbilitySlots:false}):model;
    const postPhase3=hasTimeLimit && performance.now()>=phase3End;
    const currentGraceEnd=hasTimeLimit?Math.max(hardDeadline,performance.now())+250:Infinity;
    const currentStop=()=>hasTimeLimit && performance.now()>=currentGraceEnd;
    const members=known?party.map(n=>({characterId:n,evaluation:currentOf(savedModel,snapshot,n,part=>activity({characterId:n},part),true,currentStop)})):[];
    const completeCurrent=members.length===(options?.partySize ?? 4) && members.every(m=>m.evaluation) && new Set(members.map(m=>m.characterId)).size===members.length;
    const scoredCurrent=completeCurrent?savedModel.evaluateParty(members,{
      ...(postPhase3 || searchExpired()?{samples:4,shouldStop:currentStop}:{shouldStop:searchExpired}),
      onSearchProgress:part=>activity(null,part)
    }):null;
    result.current=scoredCurrent?{...scoredCurrent,characterIds:members.map(m=>m.characterId)}:null;
    let reserveFallbackUsed=false;
    if(manual){
      const finalists=result.results.map(p=>withRoster(p,false)).filter(Boolean);
      if(result.results.length && !finalists.length){
        if(completeCheckpoint){finalists.push(completeCheckpoint);reserveFallbackUsed=true;}
        else throw new Error(`No legal reserve build was found for ${missingReserve} with the remaining equipment and Resonances.`);
      }
      result.results=finalists;
    }
    result.elapsedMs=Math.round(performance.now()-start);
    result.approximate=true;
    const searchReason=manual && focused?'Gear and effect sources were shortlisted for the selected active roster, then checked in turn order.':
      focused?'The selected builds were kept. Teammate gear and effect sources were shortlisted, then checked in party turn order.':'Joint gear and ability assignments use bounded complete-build scoring and whole-party refinement.';
    result.reasons=[...new Set([...(result.reasons || []),searchReason,
      ...(reserveFallbackUsed?['Returned the earlier completed checkpoint party because final reserve assignment exhausted compatible remaining stock for the newer finalist.']:[]),
      ...(manual?.bench.length?['Reserves were built in the selected order from the remaining stock. Only active members contribute to the party forecast.']:[])])];
    result.scenario=model.scenario;
    result.modelEvidence=model.evidence;
    announce('Checking the returned party abilities');
    const describeGraceEnd=hasTimeLimit?Math.max(hardDeadline,performance.now())+300:Infinity;
    const leadShouldStop=()=>hasTimeLimit && performance.now()>=describeGraceEnd;
    self.postMessage({id,type:'result',result:describeParties(result,model,true,activity,true,searchExpired,leadShouldStop)});
  } catch(error) {
    self.postMessage({id,type:'error',message:error.message || String(error)});
  }
};
