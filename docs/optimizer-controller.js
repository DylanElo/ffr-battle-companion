import {renderOptimizer, partyTimeText, partyStepText, partyStepPercent} from './optimizer-ui.js?v=59';

export function createOptimizerController({getCatalog,getSnapshot,getFaces=()=>({}),getEffectPlans=()=>({}),getHeldPlans=()=>({}),getReserveOthers=()=>true,rerender,isVisible=()=>true,stageParty,canEquip=()=>false,equipParty,shareParty,workbenchUi=null,getPlans=()=>getHeldPlans()||{},saveWorkbenchPlans=null,equipWorkbenchSave=null,optimizeMember=null,cancelSolo=null,getSoloBusy=()=>false,getSoloProgress=()=>'',getSoloNote=()=>'',previewUnlocks=null,getUnlocksState=()=>null,toggleRequestedEffect=null,getSuggestedBossId=()=>0,getPartyLevel=()=>1,getConstraintsHtml=()=>'',onToast=()=>{},isDesktopPicker=()=>typeof matchMedia!=='function'||matchMedia('(min-width: 900px)').matches}){
  const state={enemyQ:'',bossOnly:true,enemyId:0,against:'enemy',goals:['damage','durability'],minHealers:0,minProtectors:0,difficulty:'save',broken:false,critical:false,mpPercent:100,incomingMode:'boss',incomingDamage:0,incomingType:'Physic',manualPartyIds:[0,0,0,0],benchIds:[],progress:'',partyIndex:0,searchBudget:'fast',workbenchCharId:0,workbenchTab:'summary',diffMode:'saved-vs-draft',workbenchOpenSlot:null,slotQuery:'',slotSort:'default',abilityFilters:{q:'',kind:'all',affordable:false},preferDraftInspector:false,draftBuilds:{}};
  let result=null,busy=false,error='',worker=null,warmWorker=null,warmToken=null,nextCatalogToken=1,run=0,sourceHash='',checkpoint=null,clock=null,equipBusy=false;
  let draftEval=null,slotDeltas=null,draftEvalRun=0,slotScoreRun=0,warmCatalogObj=null;
  // One sequence for every request on the shared warm worker, so a draft, slot sweep and party
  // search can never carry the same id. warmJobs holds the draft/slot requests still in flight.
  let nextRequestId=0;const warmJobs=new Set(),slotJobs=new Set();
  // A newer sweep supersedes the older one in the worker, which then never reports it done.
  const newRequestId=()=>++nextRequestId;
  const catalogTokens=new WeakMap(),indexesCache=new WeakMap();
  const tokenFor=cat=>{
    if(!cat || typeof cat!=='object')return null;
    if(!catalogTokens.has(cat))catalogTokens.set(cat,nextCatalogToken++);
    return catalogTokens.get(cat);
  };
  const indexesFor=cat=>{
    let idx=indexesCache.get(cat);
    if(!idx){
      idx=Object.fromEntries(['characters','visions','equipment','skills','passives','masterSkills','effects','enemies'].map(k=>[k,new Map((cat?.[k] || []).map(row=>[Number(row.id),row]))]));
      if(cat && typeof cat==='object')indexesCache.set(cat,idx);
    }
    return idx;
  };
  let sourceCatalog,sourceSnapshot,heldSignature='',expandedMemberId=null,teamOwnsScenario=false,availableIds=new Set();
  const scenarioDefaults={difficulty:'save',mpPercent:100,critical:false,broken:false,debuffOutcome:'guaranteed',incomingMode:'boss',incomingDamage:0,incomingType:'Physic'};
  state.fixedBuilds={};
  state.debuffOutcome='guaranteed';
  const refresh=()=>{if(isVisible())rerender();};
  function attachWarmHandlers(w){
    if(!w)return;
    w.onmessage=event=>{
      const msg=event.data || {};
      if(msg.type==='draft-evaluated' || msg.type==='error' || msg.type==='slot-deltas' && msg.done)warmJobs.delete(msg.id);
      if(busy)return;
      if(msg.type==='draft-evaluated' && msg.id===draftEvalRun){
        draftEval={...(draftEval || {}),...msg.result,pending:false};
        refresh();
        return;
      }
      if(msg.type==='slot-deltas' && msg.id===slotScoreRun){
        const prev=slotDeltas || {key:'',characterId:0,slotKey:'',loading:true,done:false,scored:0,total:0,deltas:{}};
        const merged={...prev.deltas,...(msg.deltas || {})};
        slotDeltas={...prev,deltas:merged,scored:Object.keys(merged).length,done:!!msg.done,loading:!msg.done};
        if(workbenchUi){
          if(state.slotSort!=='default' && msg.done && state.workbenchOpenSlot)patchWorkbenchPicker();
          else workbenchUi.patchSlotDeltasDOM?.(slotDeltas);
          if(!isDesktopPicker() && typeof document!=='undefined' && document.getElementById?.('slot-picker')){
            if(state.slotSort!=='default' && msg.done)refresh();
          }
        }
        return;
      }
      if(msg.type==='error'){
        if(msg.id===draftEvalRun){draftEval={valid:false,pending:false,signature:draftEval?.signature || '',reason:msg.message || 'Evaluation failed.'};refresh();}
        else if(msg.id===slotScoreRun){slotDeltas={...(slotDeltas || {}),loading:false,done:true,error:msg.message || ''};workbenchUi?.patchSlotDeltasDOM?.(slotDeltas);}
      }
    };
    w.onerror=()=>{if(!busy && w===warmWorker){warmWorker=null;warmToken=null;warmJobs.clear();}};
  }
  function getWarmWorker(){
    if(typeof Worker==='undefined')return null;
    if(warmWorker && warmWorker instanceof Worker)return warmWorker;
    warmWorker=new Worker(new URL('./optimizer-worker.js?v=87',import.meta.url));
    warmToken=null;
    attachWarmHandlers(warmWorker);
    return warmWorker;
  }
  function finishWorker(){busy=false;checkpoint=null;clearTimeout(clock);clock=null;worker=null;if(warmWorker)attachWarmHandlers(warmWorker);}
  function cancel(){run=newRequestId();draftEvalRun=newRequestId();slotScoreRun=newRequestId();const active=worker || warmWorker;if(busy && worker){worker.terminate();if(worker===warmWorker){warmWorker=null;warmToken=null;}}else if(!busy && !worker && active===warmWorker){/* keep idle warm worker */}worker=null;busy=false;checkpoint=null;clearTimeout(clock);clock=null;}
  // The search's step, bar and clock change in place; rebuilding the page every second would disturb the player.
  function showProgress(){
    if(!isVisible())return;
    const step=document.getElementById('party-step'),bar=document.getElementById('party-bar');
    const time=document.getElementById('party-time'),detail=document.getElementById('party-progress');
    if(step)step.textContent=partyStepText(state.stage);
    if(bar){const value=partyStepPercent(state.stage);if(value==null)bar.removeAttribute('value');else bar.value=value;bar.textContent=value==null?'':value+'%';}
    if(time)time.textContent=partyTimeText(state);
    if(detail)detail.textContent=state.progress;
  }
  function tick(){if(!busy)return;showProgress();clock=setTimeout(tick,1000);}
  function keepCompleted(message){
    const completed=checkpoint;cancel();
    if(completed){result={...completed,approximate:true,stopMessage:message,reasons:[...(completed.reasons || []),message+' The best completed party was kept.']};error='';}
    else error=message+' No legal party completed; try fewer requirements.';
    refresh();
  }
  function outsidePlans(){
    const selected=new Set([...state.manualPartyIds,...state.benchIds]);
    return Object.fromEntries(Object.entries(getHeldPlans() || {}).filter(([id,build])=>build && !selected.has(Number(id)))
      .map(([id,build])=>[id,{weaponId:build.weaponId,armorId:build.armorId,accessoryIds:[...(build.accessoryIds || [])],visionId:build.visionId}]));
  }
  function syncSource(){
    const snapshot=getSnapshot(),hash=snapshot.source?.sha256 || '',catalog=getCatalog();
    if(snapshot!==sourceSnapshot || hash!==sourceHash || catalog!==sourceCatalog){
      const known=new Set((catalog?.characters || []).map(c=>c.id));
      availableIds=new Set((snapshot.characters || []).filter(c=>known.has(c.id) && globalThis.Companion.joined(c)).map(c=>c.id));
      if(snapshot!==sourceSnapshot || hash!==sourceHash || !sourceCatalog?.characters?.length){
        const active=[...new Set(snapshot.party || [])].filter(id=>availableIds.has(id)).slice(0,4);
        state.manualPartyIds=[...active,...Array(4-active.length).fill(0)];
        state.benchIds=[];teamOwnsScenario=false;
        state.draftBuilds={};state.workbenchOpenSlot=null;state.workbenchCharId=0;state.preferDraftInspector=false;draftEval=null;slotDeltas=null;
        Object.assign(state,scenarioDefaults,{against:'enemy',enemyId:0});
      }else{
        state.manualPartyIds=state.manualPartyIds.map(id=>availableIds.has(id)?id:0);
        state.benchIds=state.benchIds.filter(id=>availableIds.has(id));
      }
      state.fixedBuilds={};
      if(catalog!==sourceCatalog){draftEval=null;slotDeltas=null;}
      invalidate();sourceHash=hash;sourceCatalog=catalog;sourceSnapshot=snapshot;
    }
    const signature=JSON.stringify([Boolean(getReserveOthers?.()),outsidePlans(),getEffectPlans?.() || {}]);
    if(signature!==heldSignature){invalidate();heldSignature=signature;}
  }
  // Saved plans overlaid with every unsaved Workbench draft: what each character currently holds.
  // Stock checks skip the selected character, so this is safe to pass for any of them.
  // Every way of closing the slot picker (button, Escape, re-pick) drops its pending slot sweep.
  function closeSlotPicker(){state.workbenchOpenSlot=null;slotScoreRun=newRequestId();slotDeltas=null;}
  function stockPlans(){return {...(getPlans() || {}),...state.draftBuilds};}
  function slotDeltasFor(charId,slotKey){return slotDeltas?.key===`${Number(charId)}:${slotKey}`?slotDeltas:null;}
  function draftFor(charId){
    syncSource();
    const id=Number(charId);
    if(!(id>0) || !availableIds.has(id))return null;
    const saved=getSnapshot()?.characters?.find(c=>c.id===id);
    if(!Object.hasOwn(state.draftBuilds,id)){
      const seed=state.fixedBuilds[id] || getPlans()?.[id] || saved?.equipment;
      if(!seed)return null;
      const cloned=globalThis.Companion.withLocks({...structuredClone(seed),equippedSkillIds:[...(seed.equippedSkillIds ?? saved?.equippedSkillIds ?? [])].filter(x=>x>0)},(seed.accessoryIds || []).length);
      state.draftBuilds[id]=cloned;
    }
    return state.draftBuilds[id];
  }
  function selectedWorkbenchChar(){
    syncSource();
    const active=state.manualPartyIds.filter(Boolean);
    const id=Number(state.workbenchCharId);
    if(id>0 && (active.includes(id) || state.benchIds.includes(id)))return id;
    return active[0] || state.benchIds[0] || 0;
  }
  function clearDraftEval(edited=false){
    draftEvalRun=newRequestId();
    draftEval=draftEval?{...draftEval,pending:false,signature:'',editedSinceSearch:edited || !!draftEval.editedSinceSearch}:null;
    if(edited)state.preferDraftInspector=true;
  }
  function currentOptionsForWorker(){
    const {manualPartyIds,benchIds}=roster();
    const plans=getEffectPlans();
    const effectRequests=Object.fromEntries(manualPartyIds.filter(id=>plans[id]?.length).map(id=>[id,[...plans[id]]]));
    // Only search parameters go to the worker: its model cache is keyed on these options, so
    // Workbench view state (open slot, tab, drafts…) must not be in them or every click rebuilds it.
    const {enemyQ,bossOnly,progress,partyIndex,searchBudget,workbenchCharId,workbenchTab,diffMode,workbenchOpenSlot,slotQuery,slotSort,abilityFilters,preferDraftInspector,draftBuilds,startedAt,stage,fixedBuilds,...params}=state;
    // The model reads only a Kept build's command; sending whole builds would change the key on every edit.
    const keptCommands=Object.fromEntries(Object.entries(fixedBuilds || {}).map(([id,b])=>[id,{actionRoute:b?.actionRoute,actionId:b?.actionId}]));
    return {...params,fixedBuilds:keptCommands,reserveNonParty:Boolean(getReserveOthers?.()),manualPartyIds,benchIds,effectRequests,partySize:manualPartyIds.length};
  }
  function evaluateDraft(){
    syncSource();
    if(!workbenchUi || busy || getSoloBusy() || typeof Worker==='undefined')return;
    const {manualPartyIds}=roster();
    if(!manualPartyIds.length){draftEval=null;return;}
    const catalog=getCatalog(),snapshot=getSnapshot();
    if(!catalog?.characters?.length || !snapshot?.characters?.length)return;
    const partyMembers=manualPartyIds.map(cid=>{
      const d=draftFor(cid) || {};
      return {characterId:cid,visionId:Number(d.visionId ?? -1),equipment:{visionId:Number(d.visionId ?? -1),weaponId:Number(d.weaponId ?? -1),armorId:Number(d.armorId ?? -1),accessoryIds:[...(d.accessoryIds || [])]},
        equippedSkillIds:[...(d.equippedSkillIds || [])],lockedSkillIds:[...(d.locks?.skillIds || [])],fixedActionId:d.recommendedActionId || d.actionId || undefined};
    });
    const opts=currentOptionsForWorker();
    const enemyId=state.against==='general'?'general':state.enemyId;
    const sig=JSON.stringify([tokenFor(catalog),snapshot.source?.sha256,enemyId,opts.goals,opts.minHealers,opts.minProtectors,opts.difficulty,opts.mpPercent,opts.broken,opts.critical,opts.debuffOutcome,opts.incomingMode,opts.incomingDamage,opts.incomingType,opts.effectRequests,partyMembers]);
    if(draftEval?.signature===sig && !draftEval.error)return;
    const w=getWarmWorker();if(!w)return;
    const id=(draftEvalRun=newRequestId());
    draftEval={...(draftEval || {}),pending:true,signature:sig};
    try{
      const tok=tokenFor(catalog),sendCat=warmToken!==tok;
      warmJobs.add(id);w.postMessage({id,mode:'evaluate-draft',catalogToken:tok,...(sendCat?{catalog}:{}),snapshot,enemyId,options:opts,partyMembers});
      warmToken=tok;
    }catch(e){draftEval={valid:false,pending:false,signature:sig,reason:e.message||'Could not start draft evaluation.'};}
  }
  function scoreSlotChoices(charId,slotKey){
    syncSource();
    if(!workbenchUi || busy || getSoloBusy() || typeof Worker==='undefined')return;
    const catalog=getCatalog(),snapshot=getSnapshot();
    const indexes=indexesFor(catalog);
    const build=draftFor(charId);
    if(!catalog || !snapshot || !build || !slotKey)return;
    const pickerModel=workbenchUi.buildWorkbenchPickerChoices({
      catalog,snapshot,indexes,charId,draftBuild:build,plans:stockPlans(),reserve:Boolean(getReserveOthers?.()),
      slotKey:slotKey.startsWith('accessory:')?slotKey:slotKey,slotQuery:'',slotSort:'default',abilityFilters:state.abilityFilters,
    });
    const candidateIds=pickerModel.choices.map(c=>Number(c.id));
    const workerSlotKey=slotKey==='vision'?'visionId':slotKey==='weapon'?'weaponId':slotKey==='armor'?'armorId':
      slotKey.startsWith('accessory:')?'accessory'+slotKey.slice(10):slotKey;
    const {manualPartyIds}=roster();
    const partyMembers=manualPartyIds.map(cid=>{
      const d=draftFor(cid) || {};
      return {characterId:cid,visionId:Number(d.visionId ?? -1),equipment:{visionId:Number(d.visionId ?? -1),weaponId:Number(d.weaponId ?? -1),armorId:Number(d.armorId ?? -1),accessoryIds:[...(d.accessoryIds || [])]},equippedSkillIds:[...(d.equippedSkillIds || [])]};
    });
    const w=getWarmWorker();if(!w)return;
    const id=(slotScoreRun=newRequestId());
    slotDeltas={key:`${charId}:${slotKey}`,characterId:charId,slotKey,loading:true,done:false,scored:0,total:candidateIds.length,deltas:{}};
    try{
      const tok=tokenFor(catalog),sendCat=warmToken!==tok;
      for(const job of [...warmJobs])if(slotJobs.has(job)){warmJobs.delete(job);slotJobs.delete(job);}warmJobs.add(id);slotJobs.add(id);w.postMessage({id,mode:'score-slot-choices',catalogToken:tok,...(sendCat?{catalog}:{}),snapshot,
        enemyId:state.against==='general'?'general':state.enemyId,options:currentOptionsForWorker(),
        characterId:charId,baseBuild:build,partyMembers,slotKey:workerSlotKey,candidateIds,chunkSize:8});
      warmToken=tok;
    }catch{slotDeltas={...slotDeltas,loading:false,done:true};}
  }
  function patchWorkbenchPicker(){
    if(!workbenchUi || !isDesktopPicker() || !state.workbenchOpenSlot)return false;
    const cid=selectedWorkbenchChar(),build=draftFor(cid);
    if(!cid || !build)return false;
    return workbenchUi.patchWorkbenchPickerInPlace({
      catalog:getCatalog(),snapshot:getSnapshot(),indexes:indexesFor(getCatalog()),charId:cid,draftBuild:build,
      plans:stockPlans(),reserve:Boolean(getReserveOthers?.()),slotKey:state.workbenchOpenSlot,
      slotQuery:state.slotQuery,slotSort:state.slotSort,abilityFilters:state.abilityFilters,slotDeltas,
    });
  }
  function setDraftSlot(charId,slotKey,rawChoiceId,{silent=false}={}){
    const d=draftFor(charId);if(!d)return false;
    const id=Number(rawChoiceId),catalog=getCatalog(),snapshot=getSnapshot(),indexes=indexesFor(catalog);
    const C=globalThis.Companion;
    if(slotKey.startsWith('skill:')){
      const slotIndex=Number(slotKey.slice(6));
      const nextSkills=[...(d.equippedSkillIds || [])];
      const prev=Number(nextSkills[slotIndex] ?? -1);
      if(id===prev){state.workbenchOpenSlot=null;rerender();return true;}
      if(id>0 && workbenchUi?.canEquipAbility){
        // Same rule as the Builder: the ability must be learned and fit the AP and slot budget
        // once this slot's current ability (and any other copy of it) is taken out.
        let learned=null;
        try{learned=workbenchUi.learnedForBuild?.(globalThis.CompanionStats,catalog,snapshot,charId,d);}catch{}
        const remaining=nextSkills.filter((x,n)=>n!==slotIndex && x>0 && x!==id);
        const why=learned?workbenchUi.canEquipAbility(id,remaining,learned,indexes):'Abilities could not be validated for this build.';
        if(why){onToast(why);return false;}
      }
      if(id>0){
        const dup=nextSkills.indexOf(id);
        if(dup>=0 && dup!==slotIndex)nextSkills[dup]=-1;
      }
      while(nextSkills.length<=slotIndex)nextSkills.push(-1);
      nextSkills[slotIndex]=id;
      d.equippedSkillIds=nextSkills.filter(x=>x>0);
      d.locks.skillIds=[...new Set((d.locks?.skillIds || []).map(x=>x===prev?id:x).filter(x=>x>0))];
    }else{
      const prevId=Number(slotKey.startsWith('accessory:')?d.accessoryIds[Number(slotKey.slice(10))]:d[slotKey+'Id']);
      if(id===prevId){state.workbenchOpenSlot=null;rerender();return true;}
      if(slotKey==='vision'){
        d.visionId=id;
        try{
          const learned=workbenchUi?.learnedForBuild?.(globalThis.CompanionStats,catalog,snapshot,charId,d) || globalThis.CompanionStats?.learned?.(catalog,snapshot,charId,id);
          if(learned && workbenchUi?.dropUnavailable){
            const {kept,dropped}=workbenchUi.dropUnavailable((d.equippedSkillIds || []).filter(x=>x>0),learned);
            d.equippedSkillIds=kept;d.locks.skillIds=(d.locks?.skillIds || []).filter(x=>kept.includes(x));
            if(dropped.length)onToast(`Removed ${dropped.length} Resonance-only abilit${dropped.length===1?'y':'ies'}.`);
          }
        }catch{}
      }else if(slotKey.startsWith('accessory:'))d.accessoryIds[Number(slotKey.slice(10))]=id;
      else d[slotKey+'Id']=id;
      if(!(id>0)){
        if(slotKey.startsWith('accessory:'))d.locks.accessories[Number(slotKey.slice(10))]=false;
        else d.locks[slotKey]=false;
      }
    }
    // An edit drops the optimizer's command suggestion as well as its route (as clearDraftCommand does).
    delete d.actionRoute;delete d.recommendedActionId;
    if(state.fixedBuilds[charId])state.fixedBuilds={...state.fixedBuilds,[charId]:structuredClone(d)};
    state.workbenchOpenSlot=null;slotScoreRun=newRequestId();slotDeltas=null;
    // A silent edit is part of a larger change; its caller scores and renders once at the end.
    if(!silent){clearDraftEval(true);evaluateDraft();rerender();}
    return true;
  }
  // An optimized member's whole build, with its chosen command, replaces that character's draft.
  function applyOptimizedMember(m){
    const cid=Number(m.characterId),prev=draftFor(cid);
    const nextEq=structuredClone(m.equipment || {});
    delete nextEq.recommendedActionId;delete nextEq.actionRoute;delete nextEq.actionId;
    nextEq.visionId=Number(m.visionId ?? nextEq.visionId ?? -1);
    nextEq.equippedSkillIds=[...(m.selectedSkillSlots ?? m.evaluation?.equippedSkillIds ?? prev?.equippedSkillIds ?? [])].map(Number).filter(x=>x>0);
    if(Number(m.evaluation?.skillId)>0)nextEq.recommendedActionId=Number(m.evaluation.skillId);
    const route=m.evaluation && workbenchUi?.candidateActionRoute?.(m.evaluation);
    if(route)nextEq.actionRoute=route;
    nextEq.locks=prev?.locks?{...prev.locks,accessories:[...prev.locks.accessories],skillIds:[...(prev.locks.skillIds || [])]}:globalThis.Companion.emptyLocks((nextEq.accessoryIds || []).length);
    state.draftBuilds[cid]=nextEq;
    if(state.fixedBuilds[cid])state.fixedBuilds[cid]=structuredClone(nextEq);
  }
  // Applying one Optimized member or slot can hand a character a copy (or the Resonance) that a
  // teammate's draft still wears: the optimizer may have moved it between them. Take each
  // over-subscribed copy off an unpinned teammate in the Workbench roster. Returns the moves made,
  // or {blocked} naming a piece no teammate can give up (the caller then undoes the apply).
  function releaseContested(cid){
    const C=globalThis.Companion,snapshot=getSnapshot(),catalog=getCatalog(),indexes=indexesFor(catalog);
    const reserve=Boolean(getReserveOthers?.()),d=state.draftBuilds[cid],moves=[];
    if(!d || !snapshot)return {moves};
    const roster=new Set([...state.manualPartyIds,...state.benchIds].map(Number).filter(id=>id>0 && id!==cid));
    const charName=id=>indexes.characters.get(Number(id))?.name || `#${id}`;
    const itemName=id=>(catalog.equipment || []).find(e=>e.id===Number(id))?.name || `#${id}`;
    // A Kept teammate keeps every piece; otherwise only its pinned pieces stay.
    const kept=hid=>Boolean(state.fixedBuilds[hid]);
    // Taking a piece away can cost a teammate a Resonance ability or the AP an item gave:
    // keep the abilities that still fit, in order.
    const refit=(hid,hd)=>{
      try{
        const learned=workbenchUi?.learnedForBuild?.(globalThis.CompanionStats,catalog,snapshot,hid,hd);
        if(!learned)return;
        let ids=(hd.equippedSkillIds || []).filter(x=>x>0);
        if(workbenchUi?.dropUnavailable)ids=workbenchUi.dropUnavailable(ids,learned).kept;
        if(workbenchUi?.canEquipAbility){
          const fit=[];
          for(const x of ids)if(!workbenchUi.canEquipAbility(x,fit,learned,indexes))fit.push(x);
          ids=fit;
        }
        hd.equippedSkillIds=ids;hd.locks.skillIds=(hd.locks?.skillIds || []).filter(x=>ids.includes(x));
      }catch{}
    };
    const vid=Number(d.visionId);
    if(vid>0 && C.takenVisions(snapshot,cid,stockPlans(),reserve).has(vid)){
      const holder=[...roster].map(id=>[id,draftFor(id)]).find(([hid,hd])=>Number(hd?.visionId)===vid && !hd.locks?.vision && !kept(hid));
      if(!holder)return {moves,blocked:indexes.visions?.get?.(vid)?.name || 'That Resonance'};
      const [hid,hd]=holder;
      hd.visionId=-1;refit(hid,hd);
      delete hd.actionRoute;delete hd.recommendedActionId;
      moves.push([indexes.visions?.get?.(vid)?.name || 'Resonance',hid]);
    }
    const worn=new Map();
    for(const id of C.equipmentIds(d).map(Number).filter(id=>id>0))worn.set(id,(worn.get(id) || 0)+1);
    for(const [id,count] of worn){
      let short=count-(C.stock(snapshot,cid,stockPlans(),reserve).get(id) || 0);
      for(const hid of roster){
        if(short<=0)break;
        const hd=draftFor(hid);if(!hd || kept(hid))continue;
        const slots=[['weapon',hd.weaponId,hd.locks?.weapon],['armor',hd.armorId,hd.locks?.armor],
          ...(hd.accessoryIds || []).map((x,i)=>[i,x,hd.locks?.accessories?.[i]])];
        for(const [slot,x,locked] of slots){
          if(short<=0 || Number(x)!==id || locked)continue;
          if(typeof slot==='number')hd.accessoryIds[slot]=-1;else hd[slot+'Id']=-1;
          refit(hid,hd);delete hd.actionRoute;delete hd.recommendedActionId;
          moves.push([itemName(id),hid]);short--;
        }
      }
      if(short>0)return {moves,blocked:itemName(id)};
    }
    return {moves,toast:moves.length?moves.map(([what,hid])=>`Moved ${what} from ${charName(hid)} to ${charName(cid)}.`).join(' '):''};
  }
  // Runs an apply for one character; undoes it when a contested piece cannot be freed.
  // `apply` must not score or render: the draft is scored and rendered once, after the release.
  // Returns the release's toast text ('' when nothing moved), or null when the apply was undone.
  function applyWithRelease(cid,apply){
    // Every roster seat needs its draft before stock is counted: without one (and without
    // reserving others' gear) a teammate's worn copy would not count as held.
    for(const id of [...state.manualPartyIds,...state.benchIds])if(Number(id)>0)draftFor(id);
    const before=structuredClone(state.draftBuilds),fixedBefore=structuredClone(state.fixedBuilds);
    if(apply()===false){rerender();return null;}
    const r=releaseContested(Number(cid));
    if(r.blocked){
      state.draftBuilds=before;state.fixedBuilds=fixedBefore;
      onToast(`${r.blocked} is worn by a Kept, pinned or non-Workbench character; apply the whole party instead.`);
      clearDraftEval(true);evaluateDraft();rerender();
      return null;
    }
    clearDraftEval(true);evaluateDraft();rerender();
    return r.toast || '';
  }
  // The optimized member the Diff Inspector is comparing against (the selected option).
  function optimizedMember(cid){
    const party=result?.results?.[Math.min(state.partyIndex || 0,Math.max(0,(result?.results?.length || 1)-1))];
    return party && [...(party.members || []),...(party.benchMembers || [])].find(m=>Number(m.characterId)===Number(cid)) || null;
  }
  function acceptSingleBuild(charId,nextBuild){
    syncSource();
    if(!nextBuild)return false;
    state.draftBuilds[Number(charId)]=structuredClone(nextBuild);
    if(state.fixedBuilds[charId])state.fixedBuilds={...state.fixedBuilds,[charId]:structuredClone(nextBuild)};
    state.workbenchCharId=Number(charId);
    state.workbenchOpenSlot=null;
    clearDraftEval(true);evaluateDraft();rerender();
    return true;
  }
  function invalidate(){cancel();result=null;error='';state.partyIndex=0;expandedMemberId=null;clearDraftEval(false);}
  function roster(){
    syncSource();
    return {manualPartyIds:state.manualPartyIds.filter(Boolean),benchIds:state.benchIds.slice()};
  }
  function setRosterSeat(group,index,id){
    syncSource();
    if(busy || !['active','bench'].includes(group) || !Number.isInteger(index) || index<0 ||
      index>=4 || group==='bench' && index>state.benchIds.length || id!==0 && !availableIds.has(id))return false;
    const active=state.manualPartyIds.slice(),bench=state.benchIds.slice(),target=group==='active'?active:bench;
    const old=target[index] || 0;
    if(old===id)return true;
    // Selecting a member already in either row exchanges the two visible positions.
    const previous=id && (active.includes(id)?active:bench.includes(id)?bench:null);
    if(previous)previous[previous.indexOf(id)]=old;
    target[index]=id;
    invalidate();state.manualPartyIds=active;state.benchIds=bench.filter(Boolean);
    if(old && !active.includes(old) && !state.benchIds.includes(old))delete state.fixedBuilds[old];
    return true;
  }
  function moveRosterSeat(group,index,direction){
    syncSource();
    const seats=group==='active'?state.manualPartyIds:group==='bench'?state.benchIds:[];
    if(![-1,1].includes(direction) || !seats[index] || index+direction<0 || index+direction>=seats.length)return false;
    return setRosterSeat(group,index+direction,seats[index]);
  }
  function includeCharacter(id,build,scenario){
    syncSource();
    if(busy || !availableIds.has(id))return false;
    const included=state.manualPartyIds.includes(id) || state.benchIds.includes(id);
    if(!included && !setRosterSeat('active',state.manualPartyIds.indexOf(0),id))return false;
    if(included && !build)return true;
    invalidate();
    if(build)state.fixedBuilds={...state.fixedBuilds,[id]:structuredClone(build)};
    if(build)state.draftBuilds[id]=globalThis.Companion.withLocks({...structuredClone(build),equippedSkillIds:[...(build.equippedSkillIds || [])].filter(x=>x>0)},(build.accessoryIds || []).length);
    if(scenario && !teamOwnsScenario){
      for(const key of Object.keys(scenarioDefaults))state[key]=scenario[key] ?? scenarioDefaults[key];
      if(scenario.enemyId!==undefined){
        state.against=scenario.enemyId==='general'?'general':'enemy';
        if(state.against==='enemy')setEnemy(scenario.enemyId);
      }
      teamOwnsScenario=true;
    }
    return true;
  }
  function teamScenario(){
    syncSource();
    return teamOwnsScenario?{...Object.fromEntries(Object.keys(scenarioDefaults).map(key=>[key,state[key]])),
      enemyId:state.against==='general'?'general':state.enemyId}:null;
  }
  function getFixedBuild(id){
    syncSource();
    return state.fixedBuilds[id]?structuredClone(state.fixedBuilds[id]):null;
  }
  function heldGear(){
    syncSource();
    return Object.fromEntries(Object.entries(state.fixedBuilds).map(([id,build])=>[id,{
      weaponId:build.weaponId,armorId:build.armorId,accessoryIds:[...build.accessoryIds],visionId:build.visionId}]));
  }
  function render(view={}){
    syncSource();
    const catalog=getCatalog(),snapshot=getSnapshot(),busyNow=busy;
    if(view.workbench && workbenchUi && snapshot && snapshot.characters?.length){
      const {manualPartyIds}=roster();
      // evaluateDraft returns at once when its signature (enemy, scenario, lineup, drafts) is unchanged,
      // so a new boss, lineup or cleared constraint re-scores the draft instead of showing the old fight.
      if(manualPartyIds.length && !busyNow && !getSoloBusy() && typeof Worker!=='undefined'){
        Promise.resolve().then(()=>evaluateDraft());
      }
      return workbenchUi.renderWorkbench({
        catalog,snapshot,indexes:indexesFor(catalog),state,effectPlans:getEffectPlans(),plans:getPlans(),
        reserve:Boolean(getReserveOthers?.()),result:busyNow?checkpoint:result,busy:busyNow,
        soloBusy:getSoloBusy(),soloProgress:getSoloProgress(),soloNote:getSoloNote(),error,faces:getFaces(),canEquip:canEquip(),
        draftBuilds:state.draftBuilds,draftEval,slotDeltas,
        suggestedBossId:getSuggestedBossId(manualPartyIds),partyLevelNum:getPartyLevel(manualPartyIds),
        unlocksState:getUnlocksState(),constraintsStripHtml:getConstraintsHtml('party'),
        desktopPicker:isDesktopPicker(),
      });
    }
    return renderOptimizer({catalog,snapshot,state,effectPlans:getEffectPlans(),result:busyNow?checkpoint:result,busy:busyNow,error,faces:getFaces(),canEquip:canEquip(),expandedMemberId,...view});
  }
  // Opened from a boss page: search that encounter, and show it even if it isn't a boss.
  function setEnemy(id){syncSource();if(Number(id)===state.enemyId)return;invalidate();state.enemyId=Number(id);state.enemyQ='';state.bossOnly=!!getCatalog().enemies.find(e=>e.id===Number(id))?.isBoss;}
  function setAgainst(value){syncSource();teamOwnsScenario=true;if(value===state.against)return;invalidate();state.against=value;}
  const matchesLineup=(party,active,bench)=>{
    const same=(members,ids)=>Array.isArray(members) && members.length===ids.length && members.every((m,i)=>m.characterId===ids[i]);
    return same(party?.members,active) && same(party.benchMembers || [],bench);
  };
  function start(){
    syncSource();
    if(busy)return;
    const {manualPartyIds,benchIds}=roster();
    if(!manualPartyIds.length){error='Choose at least one active party member.';refresh();return;}
    teamOwnsScenario=true;
    const catalog=getCatalog(),snapshot=getSnapshot();
    const selected=document.getElementById('optimizer-enemy');
    if(selected && Number(selected.value)>0)state.enemyId=Number(selected.value);
    cancel();const id=run,hash=snapshot.source?.sha256;
    busy=true;error='';result=null;state.partyIndex=0;expandedMemberId=null;state.progress='Preparing progression, passive packages and legal equipment…';
    state.startedAt=Date.now();state.stage=null;
    const plans=getEffectPlans();
    const effectRequests=Object.fromEntries(manualPartyIds.filter(id=>plans[id]?.length).map(id=>[id,[...plans[id]]]));
    const selectedIds=new Set([...manualPartyIds,...benchIds]);
    const fixedBuilds=Object.fromEntries(Object.entries(state.fixedBuilds).filter(([id])=>selectedIds.has(Number(id))));
    const heldPlans=outsidePlans();
    const wallClockBudgetMs=state.searchBudget==='full'?0:state.searchBudget==='deep'?25000:8000;
    const options={...state,reserveNonParty:Boolean(getReserveOthers?.()),manualPartyIds,benchIds,effectRequests,fixedBuilds,heldPlans,partySize:manualPartyIds.length,maxResults:3,beamWidth:40,candidatesPerVision:4,maxEvaluations:12000,perLoadoutBudget:120,wallClockBudgetMs};
    const failed=message=>{
      const wasBusy=busy;
      syncSource();
      if(id!==run || getSnapshot()!==snapshot || getSnapshot().source?.sha256!==hash || getCatalog()!==catalog){
        if(wasBusy && !busy)refresh();
        return;
      }
      if(checkpoint){keepCompleted(message);return;}
      error=message;if(worker===warmWorker){warmWorker=null;warmToken=null;}cancel();refresh();
    };
    // A worker still sweeping slot deltas or scoring a draft would hold the party search in its
    // queue: retire it and start the search on a fresh worker instead.
    if(warmJobs.size && warmWorker){try{warmWorker.terminate();}catch{}warmWorker=null;warmToken=null;}
    warmJobs.clear();slotJobs.clear();
    try{
      if(warmWorker && warmWorker instanceof Worker){worker=warmWorker;}
      else {worker=new Worker(new URL('./optimizer-worker.js?v=87',import.meta.url));warmWorker=worker;warmToken=null;}
    }
    catch(e){failed(e.message || 'The search worker could not start.');return;}
    worker.onmessage=event=>{
      const wasBusy=busy;
      syncSource();
      if(event.data.id!==run || getSnapshot()!==snapshot || getSnapshot().source?.sha256!==hash || getCatalog()!==catalog){
        if(wasBusy && !busy)refresh();
        return;
      }
      if(event.data.type==='progress'){
        state.progress=event.data.message;
        const stage=event.data.stage;
        if(stage){
          const same=stage.key===state.stage?.key,now=Date.now();
          state.stage={...stage,startedAt:same?state.stage.startedAt:now,doneAt:same && stage.done===state.stage.done?state.stage.doneAt:now};
        }
        showProgress();
        return;
      }
      else if(event.data.type==='checkpoint' || event.data.type==='result'){
        const report=event.data.result,results=(report.results || []).filter(p=>matchesLineup(p,manualPartyIds,benchIds));
        if(event.data.type==='checkpoint'){
          if(!results.length)return;
          checkpoint={...report,results};state.progress='A build is ready for your lineup. Comparing gear and abilities…';
        }else{
          if(!results.length && report.results?.length){
            finishWorker();
            error='The worker returned a different lineup. Run the analysis again.';
            refresh();
            return;
          }
          if(!results.length && checkpoint){keepCompleted('Search ended without a stronger party.');return;}
          result={...report,results};
          state.preferDraftInspector=false;
          if(draftEval)draftEval.editedSinceSearch=false;
          finishWorker();
        }
      }
      else if(event.data.type==='error'){if(checkpoint){keepCompleted(event.data.message);return;}error=event.data.message;if(worker===warmWorker){warmWorker=null;warmToken=null;}cancel();}
      refresh();
    };
    worker.onerror=event=>{if(worker===warmWorker){warmWorker=null;warmToken=null;}failed(event.message || 'The search worker could not start.');};
    try{
      const token=tokenFor(catalog);
      const sendCatalog=warmToken!==token;
      worker.postMessage({id,catalogToken:token,...(sendCatalog?{catalog}:{}),snapshot,enemyId:state.against==='general'?'general':state.enemyId,options});
      warmToken=token;
    }
    catch(e){if(worker===warmWorker){warmWorker=null;warmToken=null;}failed(e.message || 'The search could not be sent to the worker.');return;}
    refresh();
    clock=setTimeout(tick,1000);
  }
  function selectedParty(index){
    syncSource();
    const party=result?.results?.[Number(index)];
    if(busy || !party)return null;
    const {manualPartyIds,benchIds}=roster();
    return matchesLineup(party,manualPartyIds,benchIds)?party:null;
  }
  function focusSeat(group,index){
    document.querySelector(`[data-key="party-${group==='active'?'seat':'bench'}-${index}"]`)?.focus();
  }
  document.addEventListener('click',async event=>{
    const button=event.target.closest('button');if(!button)return;
    if(button.hasAttribute('data-solve-party'))start();
    else if(button.hasAttribute('data-party-tab')){state.partyIndex=Number(button.dataset.partyTab);expandedMemberId=null;
      // Picking an option means "show me that option", even while the live draft was in view.
      state.preferDraftInspector=false;if(draftEval)draftEval.editedSinceSearch=false;rerender();}
    else if(button.hasAttribute('data-party-loadout')){
      const id=Number(button.dataset.partyLoadout);
      expandedMemberId=expandedMemberId===id?null:id;
      rerender();
    }
    else if(button.hasAttribute('data-cancel-party')){if(busy)keepCompleted('Search stopped early.');}
    else if(button.hasAttribute('data-clear-party-seat') || button.hasAttribute('data-clear-party-bench')){
      const active=button.hasAttribute('data-clear-party-seat'),group=active?'active':'bench';
      const index=Number(active?button.dataset.clearPartySeat:button.dataset.clearPartyBench);
      if(setRosterSeat(group,index,0)){rerender();focusSeat(group,index);}
    }
    else if(button.hasAttribute('data-party-move')){
      const {partyMove:group,partyIndex,direction}=button.dataset,index=Number(partyIndex),step=Number(direction);
      if(moveRosterSeat(group,index,step)){rerender();focusSeat(group,index+step);}
    }
    else if(button.hasAttribute('data-release-party-build')){
      if(busy)return;
      const id=Number(button.dataset.releasePartyBuild);
      if(!state.fixedBuilds[id])return;
      invalidate();delete state.fixedBuilds[id];rerender();
      const active=state.manualPartyIds.includes(id),group=active?'active':'bench';
      focusSeat(group,(active?state.manualPartyIds:state.benchIds).indexOf(id));
    }
    else if(button.hasAttribute('data-apply-party-index')){
      const party=selectedParty(button.dataset.applyPartyIndex);
      if(party){try{stageParty([...party.members,...(party.benchMembers || [])],roster().manualPartyIds);error='';}catch(e){error=e.message;}rerender();}
    }else if(button.hasAttribute('data-equip-party-index')){
      if(equipBusy)return;
      const party=selectedParty(button.dataset.equipPartyIndex);
      if(party){
        const id=run;equipBusy=true;
        try{error='';await equipParty([...party.members,...(party.benchMembers || [])],roster().manualPartyIds);}catch(e){if(id===run)error=e.message;}
        finally{equipBusy=false;}
        if(id===run)refresh();
      }
    }else if(button.hasAttribute('data-share-party-index')){
      const party=selectedParty(button.dataset.sharePartyIndex) || (draftEval?.valid?draftEval:null);
      if(party)shareParty(party,{enemyId:state.enemyId,against:state.against,current:result?.current});
    }else if(workbenchUi && isVisible() && button.dataset){
      const ds=button.dataset;
      if(ds.wbSelectChar){
        state.workbenchCharId=Number(ds.wbSelectChar);state.workbenchOpenSlot=null;slotScoreRun=newRequestId();slotDeltas=null;rerender();
      }else if(ds.wbTab){
        state.workbenchTab=ds.wbTab;if(['summary','ledger'].includes(ds.wbTab))evaluateDraft();rerender();
      }else if(ds.wbDiffMode){
        state.diffMode=ds.wbDiffMode;rerender();
      }else if(ds.wbKeepSeat){
        if(busy || getSoloBusy())return;
        const cid=Number(ds.wbKeepSeat);
        if(state.fixedBuilds[cid]){delete state.fixedBuilds[cid];}
        else{const d=draftFor(cid);if(d)state.fixedBuilds={...state.fixedBuilds,[cid]:structuredClone(d)};}
        invalidate();rerender();
      }else if(ds.openSlot && !button.closest('#slot-picker')){
        if(busy || getSoloBusy())return;
        const cid=selectedWorkbenchChar();if(!cid)return;
        state.workbenchOpenSlot=ds.openSlot;state.slotQuery='';scoreSlotChoices(cid,ds.openSlot);rerender();
      }else if(ds.lock && !button.closest('#slot-picker')){
        if(busy || getSoloBusy())return;
        const cid=selectedWorkbenchChar(),d=draftFor(cid);if(!d)return;
        const key=ds.lock,lk=d.locks;
        if(key.startsWith('skill:')){const sid=Number(key.slice(6));lk.skillIds=lk.skillIds.includes(sid)?lk.skillIds.filter(x=>x!==sid):[...lk.skillIds,sid];}
        else if(key.startsWith('accessory:'))lk.accessories[Number(key.slice(10))]=!lk.accessories[Number(key.slice(10))];
        else if(Number(d[key+'Id'])>0)lk[key]=!lk[key];
        if(state.fixedBuilds[cid])state.fixedBuilds={...state.fixedBuilds,[cid]:structuredClone(d)};
        rerender();
      }else if(button.hasAttribute('data-wb-close-picker')){
        closeSlotPicker();rerender();
      }else if(ds.wbPickChoice!==undefined){
        if(busy || getSoloBusy())return;
        const cid=selectedWorkbenchChar();
        if(cid && state.workbenchOpenSlot)setDraftSlot(cid,state.workbenchOpenSlot,ds.wbPickChoice);
      }else if(button.hasAttribute('data-wb-cancel-solo')){
        cancelSolo?.();rerender();
      }else if(button.hasAttribute('data-wb-eval-draft')){
        clearDraftEval(false);evaluateDraft();rerender();
      }else if(ds.wbApplyOptimized!==undefined){
        if(busy || getSoloBusy())return;
        const party=result?.results?.[Number(ds.wbApplyOptimized)];
        if(party?.members){
          // Bench members are part of the optimized lineup too; keep each member's chosen command.
          for(const m of [...party.members,...(party.benchMembers || [])])applyOptimizedMember(m);
          state.preferDraftInspector=true;clearDraftEval(false);evaluateDraft();onToast('Applied optimized party into draft.');rerender();
        }
      }else if(button.hasAttribute('data-wb-view-optimized')){
        state.preferDraftInspector=false;if(draftEval)draftEval.editedSinceSearch=false;rerender();
      }else if(ds.wbRevertChar){
        if(busy || getSoloBusy())return;
        const cid=Number(ds.wbRevertChar),s=getSnapshot()?.characters?.find(c=>c.id===cid);
        if(s?.equipment){
          state.draftBuilds[cid]=globalThis.Companion.withLocks({...structuredClone(s.equipment),equippedSkillIds:[...(s.equippedSkillIds || [])].filter(x=>x>0)},(s.equipment.accessoryIds || []).length);
          if(state.fixedBuilds[cid])state.fixedBuilds[cid]=structuredClone(state.draftBuilds[cid]);
          clearDraftEval(true);evaluateDraft();rerender();
        }
      }else if(button.hasAttribute('data-wb-revert-all')){
        if(busy || getSoloBusy())return;
        state.draftBuilds={};
        for(const id of Object.keys(state.fixedBuilds)){
          const cid=Number(id),d=draftFor(cid);
          if(d)state.fixedBuilds[cid]=structuredClone(d);
        }
        clearDraftEval(true);evaluateDraft();onToast('Reverted workbench draft to saved gear.');rerender();
      }else if(ds.diffApplyChar){
        if(busy || getSoloBusy())return;
        const m=optimizedMember(ds.diffApplyChar);
        if(m){
          const cname=indexesFor(getCatalog()).characters.get(Number(m.characterId))?.name || `#${m.characterId}`;
          const moved=applyWithRelease(m.characterId,()=>applyOptimizedMember(m));
          if(moved!==null)onToast(`Applied the optimized ${cname} to the draft.${moved?' '+moved:''}`);
        }
      }else if(ds.diffApplySlot){
        if(busy || getSoloBusy())return;
        const [cidStr,slotKey]=ds.diffApplySlot.split(':'),cid=Number(cidStr),m=optimizedMember(cid),d=draftFor(cid);
        if(m && d){
          const eq={...(m.equipment || {}),visionId:Number(m.visionId ?? m.equipment?.visionId ?? -1)};
          if(slotKey==='equippedSkillIds'){
            const ids=[...(m.selectedSkillSlots ?? m.evaluation?.equippedSkillIds ?? [])].map(Number).filter(x=>x>0);
            // The optimized set may rely on its own Resonance or AP gear: check it against this draft.
            if(workbenchUi?.canEquipAbility){
              let learned=null;
              try{learned=workbenchUi.learnedForBuild?.(globalThis.CompanionStats,getCatalog(),getSnapshot(),cid,d);}catch{}
              const indexes=indexesFor(getCatalog());let why=learned?'':'Abilities could not be validated for this build.';
              for(let n=0;!why && n<ids.length;n++)why=workbenchUi.canEquipAbility(ids[n],ids.slice(0,n),learned,indexes);
              if(why){onToast(`${why} Apply the optimized Resonance and gear first.`);return;}
            }
            d.equippedSkillIds=ids;d.locks.skillIds=(d.locks?.skillIds || []).filter(x=>ids.includes(x));
            delete d.actionRoute;delete d.recommendedActionId;
            if(state.fixedBuilds[cid])state.fixedBuilds[cid]=structuredClone(d);
            clearDraftEval(true);evaluateDraft();rerender();
          }else{
            // Gear and Resonance go through the picker's own path (ability drops, lock and command rules).
            const pickerSlot=slotKey==='visionId'?'vision':slotKey==='weaponId'?'weapon':slotKey==='armorId'?'armor':
              slotKey.startsWith('accessory')?`accessory:${Number(slotKey.slice(9))}`:null;
            const value=slotKey.startsWith('accessory')?eq.accessoryIds?.[Number(slotKey.slice(9))]:eq[slotKey];
            if(pickerSlot && value!==undefined){
              const moved=applyWithRelease(cid,()=>setDraftSlot(cid,pickerSlot,Number(value),{silent:true}));
              if(moved)onToast(moved);
            }
          }
        }
      }else if(ds.diffRevertChar){
        if(busy || getSoloBusy())return;
        const cid=Number(ds.diffRevertChar),s=getSnapshot()?.characters?.find(c=>c.id===cid);
        const cname=indexesFor(getCatalog()).characters.get(cid)?.name || `#${cid}`;
        if(s?.equipment){
          state.draftBuilds[cid]=globalThis.Companion.withLocks({...structuredClone(s.equipment),equippedSkillIds:[...(s.equippedSkillIds || [])].filter(x=>x>0)},(s.equipment.accessoryIds || []).length);
          if(state.fixedBuilds[cid])state.fixedBuilds[cid]=structuredClone(state.draftBuilds[cid]);
          clearDraftEval(true);evaluateDraft();onToast(`Reverted ${cname} to saved.`);rerender();
        }
      }else if(ds.diffRevertSlot){
        if(busy || getSoloBusy())return;
        const [cidStr,slotKey]=ds.diffRevertSlot.split(':'),cid=Number(cidStr),d=draftFor(cid),s=getSnapshot()?.characters?.find(c=>c.id===cid);
        if(d && s?.equipment){
          if(slotKey==='visionId')d.visionId=s.equipment.visionId;
          else if(slotKey==='weaponId')d.weaponId=s.equipment.weaponId;
          else if(slotKey==='armorId')d.armorId=s.equipment.armorId;
          else if(slotKey.startsWith('accessory'))d.accessoryIds[Number(slotKey.slice(9))]=s.equipment.accessoryIds?.[Number(slotKey.slice(9))] ?? -1;
          else if(slotKey==='equippedSkillIds')d.equippedSkillIds=[...(s.equippedSkillIds || [])].filter(x=>x>0);
          delete d.actionRoute;delete d.recommendedActionId;
          if(state.fixedBuilds[cid])state.fixedBuilds[cid]=structuredClone(d);
          clearDraftEval(true);evaluateDraft();rerender();
        }
      }else if(button.hasAttribute('data-wb-save-plans')){
        if(busy || getSoloBusy())return;
        const {manualPartyIds,benchIds}=roster();
        const batch=Object.fromEntries([...manualPartyIds,...benchIds].map(id=>[id,draftFor(id)]).filter(([,v])=>v));
        saveWorkbenchPlans?.(batch);rerender();
      }else if(button.hasAttribute('data-wb-equip-save')){
        if(busy || getSoloBusy())return;
        const {manualPartyIds,benchIds}=roster();
        const members=[...manualPartyIds,...benchIds].map(cid=>{
          const d=draftFor(cid);return {characterId:cid,visionId:d.visionId,equipment:d,evaluation:{equippedSkillIds:d.equippedSkillIds,skillId:d.recommendedActionId}};
        });
        equipWorkbenchSave?.(members,manualPartyIds);
      }else if(ds.wbOptimizeChar){
        if(busy || getSoloBusy())return;
        const cid=Number(ds.wbOptimizeChar),d=draftFor(cid);
        if(cid && d)optimizeMember?.(cid,d,{...Object.fromEntries(Object.keys(scenarioDefaults).map(k=>[k,state[k]])),enemyId:state.against==='general'?'general':state.enemyId});
      }else if(ds.wbFindUnlocks){
        const cid=Number(ds.wbFindUnlocks),d=draftFor(cid);
        if(cid && d)previewUnlocks?.(cid,d,{...Object.fromEntries(Object.keys(scenarioDefaults).map(k=>[k,state[k]])),enemyId:state.against==='general'?'general':state.enemyId});
      }
    }
  });
  document.addEventListener('input',event=>{
    const input=event.target;
    if(workbenchUi && input.id==='wb-slot-q'){state.slotQuery=input.value;if(!patchWorkbenchPicker())refresh();return;}
    if(input.id==='optimizer-enemy-q'){cancel();state.enemyQ=input.value;result=null;error='';state.partyIndex=0;expandedMemberId=null;rerender();return;}
    if((input.id==='optimizer-mp' || input.id==='optimizer-incoming-damage') && input.dataset){
      syncSource();cancel();
      const raw=String(input.value);
      input.dataset.committedValue=raw;
      if(input.id==='optimizer-mp'){
        const value=Number(raw);
        if(raw.trim() && Number.isFinite(value))state.mpPercent=Math.max(0,Math.min(100,value));
      }else{
        state.incomingDamage=Math.max(0,Math.min(99999999,Math.trunc(Number(raw)||0)));
      }
      result=null;error='';state.partyIndex=0;expandedMemberId=null;
      if(workbenchUi){clearDraftEval(false);evaluateDraft();}
      rerender();
      const field=document.getElementById?.(input.id);
      if(field && field.dataset){field.value=raw;field.dataset.committedValue=raw;}
    }
  });
  document.addEventListener('change',event=>{
    const input=event.target;
    if(input.id==='optimizer-budget'){state.searchBudget=['deep','full'].includes(input.value)?input.value:'fast';rerender();return;}
    if(workbenchUi && input.id==='wb-slot-sort'){state.slotSort=input.value;if(!patchWorkbenchPicker())refresh();return;}
    if(workbenchUi && (input.id==='wb-ability-kind' || input.id==='wb-ability-affordable')){
      state.abilityFilters[input.id==='wb-ability-kind'?'kind':'affordable']=input.id==='wb-ability-kind'?input.value:input.checked;
      if(!patchWorkbenchPicker())refresh();return;
    }
    if(workbenchUi && input.dataset?.wbReqEffect){
      const [cidStr,status]=input.dataset.wbReqEffect.split(':');
      toggleRequestedEffect?.(Number(cidStr),status,input.checked);
      invalidate();clearDraftEval(false);evaluateDraft();refresh();return;
    }
    if((input.id==='optimizer-mp' || input.id==='optimizer-incoming-damage') && input.dataset?.committedValue===String(input.value)){
      input.value=input.id==='optimizer-mp'?String(state.mpPercent):String(state.incomingDamage);
      return;
    }
    if(input.dataset?.partySeat!==undefined || input.dataset?.partyBenchSeat!==undefined){
      const active=input.dataset.partySeat!==undefined,group=active?'active':'bench';
      const index=Number(active?input.dataset.partySeat:input.dataset.partyBenchSeat);
      if(setRosterSeat(group,index,Number(input.value))){rerender();focusSeat(group,index);}return;
    }
    const fields={'optimizer-enemy':'enemyId','optimizer-against':'against','optimizer-boss-only':'bossOnly',
      'optimizer-healer':'minHealers','optimizer-protector':'minProtectors','optimizer-difficulty':'difficulty',
      'optimizer-incoming-mode':'incomingMode','optimizer-incoming-damage':'incomingDamage','optimizer-incoming-type':'incomingType','optimizer-broken':'broken','optimizer-critical':'critical','optimizer-mp':'mpPercent','optimizer-debuff-landed':'debuffOutcome'};
    if(fields[input.id]){
      syncSource();cancel();
      const key=fields[input.id];
      if(Object.hasOwn(scenarioDefaults,key) || ['enemyId','against'].includes(key))teamOwnsScenario=true;
      if(key==='mpPercent'){
        const value=Number(input.value);
        if(String(input.value).trim() && Number.isFinite(value))state.mpPercent=Math.max(0,Math.min(100,value));
      }else if(key==='debuffOutcome')state.debuffOutcome=input.checked?'landed':'guaranteed';
      else state[key]=input.type==='checkbox'?(key.startsWith('min')?Number(input.checked):input.checked):
        key==='incomingDamage'?Math.max(0,Math.min(99999999,Math.trunc(Number(input.value)||0))):key==='enemyId'?Number(input.value):key==='incomingType'?(input.value==='Magic'?'Magic':'Physic'):input.value;
      result=null;error='';state.partyIndex=0;expandedMemberId=null;if(workbenchUi){clearDraftEval(false);evaluateDraft();}rerender();
    }else if(input.dataset?.partyGoal){
      syncSource();cancel();
      const goal=input.dataset.partyGoal;
      state.goals=input.checked?[...new Set([...state.goals,goal])]:state.goals.filter(g=>g!==goal);
      if(!state.goals.length)state.goals=[goal];
      result=null;error='';state.partyIndex=0;expandedMemberId=null;if(workbenchUi){clearDraftEval(false);evaluateDraft();}rerender();
    }
  });
  function clearConstraint(kind){
    if(busy)return false;
    syncSource();cancel();
    if(kind==='roles'){state.minHealers=0;state.minProtectors=0;}
    else if(kind==='scenario'){Object.assign(state,{difficulty:'save',mpPercent:100,incomingMode:state.enemyId?'boss':'fixed',incomingDamage:0,incomingType:'Physic',broken:false,critical:false,debuffOutcome:'guaranteed'});}
    else if(kind==='kept'){state.fixedBuilds={};}
    result=null;error='';state.partyIndex=0;expandedMemberId=null;clearDraftEval(false);evaluateDraft();rerender();
    return true;
  }
  function clearFixedBuild(characterId){
    if(busy || !state.fixedBuilds[characterId])return false;
    invalidate();delete state.fixedBuilds[characterId];rerender();
    return true;
  }
  return {render,cancel,invalidate,includeCharacter,getFixedBuild,clearFixedBuild,clearConstraint,heldGear,roster,setRosterSeat,moveRosterSeat,setEnemy,setAgainst,teamScenario,against:()=>state.against,isBusy:()=>busy,draftFor,stockPlans,slotDeltasFor,closeSlotPicker,setDraftSlot,acceptSingleBuild,evaluateDraft,selectedWorkbenchChar,scoreSlotChoices,state};
}
