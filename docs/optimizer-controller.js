import {renderOptimizer, partyTimeText, partyStepText, partyStepPercent} from './optimizer-ui.js?v=58';

export function createOptimizerController({getCatalog,getSnapshot,getFaces=()=>({}),getEffectPlans=()=>({}),getHeldPlans=()=>({}),getReserveOthers=()=>true,rerender,isVisible=()=>true,stageParty,canEquip=()=>false,equipParty,shareParty}){
  const state={enemyQ:'',bossOnly:true,enemyId:0,against:'enemy',goals:['damage','durability'],minHealers:0,minProtectors:0,difficulty:'save',broken:false,critical:false,mpPercent:100,incomingMode:'boss',incomingDamage:0,incomingType:'Physic',manualPartyIds:[0,0,0,0],benchIds:[],progress:'',partyIndex:0};
  let result=null,busy=false,error='',worker=null,warmWorker=null,warmToken=null,nextCatalogToken=1,run=0,sourceHash='',checkpoint=null,clock=null,equipBusy=false;
  const catalogTokens=new WeakMap();
  const tokenFor=cat=>{
    if(!cat || typeof cat!=='object')return null;
    if(!catalogTokens.has(cat))catalogTokens.set(cat,nextCatalogToken++);
    return catalogTokens.get(cat);
  };
  let sourceCatalog,sourceSnapshot,heldSignature='',expandedMemberId=null,teamOwnsScenario=false,availableIds=new Set();
  const scenarioDefaults={difficulty:'save',mpPercent:100,critical:false,broken:false,debuffOutcome:'guaranteed',incomingMode:'boss',incomingDamage:0,incomingType:'Physic'};
  state.fixedBuilds={};
  state.debuffOutcome='guaranteed';
  const refresh=()=>{if(isVisible())rerender();};
  function finishWorker(){busy=false;checkpoint=null;clearTimeout(clock);clock=null;worker=null;}
  function cancel(){run++;const active=worker || warmWorker;if(busy && worker){worker.terminate();if(worker===warmWorker){warmWorker=null;warmToken=null;}}else if(!busy && !worker && active===warmWorker){/* keep idle warm worker */}worker=null;busy=false;checkpoint=null;clearTimeout(clock);clock=null;}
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
        Object.assign(state,scenarioDefaults,{against:'enemy',enemyId:0});
      }else{
        state.manualPartyIds=state.manualPartyIds.map(id=>availableIds.has(id)?id:0);
        state.benchIds=state.benchIds.filter(id=>availableIds.has(id));
      }
      state.fixedBuilds={};
      invalidate();sourceHash=hash;sourceCatalog=catalog;sourceSnapshot=snapshot;
    }
    const signature=JSON.stringify([Boolean(getReserveOthers?.()),outsidePlans(),getEffectPlans?.() || {}]);
    if(signature!==heldSignature){invalidate();heldSignature=signature;}
  }
  function invalidate(){cancel();result=null;error='';state.partyIndex=0;expandedMemberId=null;}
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
    return renderOptimizer({catalog:getCatalog(),snapshot:getSnapshot(),state,effectPlans:getEffectPlans(),result:busy?checkpoint:result,busy,error,faces:getFaces(),canEquip:canEquip(),expandedMemberId,...view});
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
    const options={...state,reserveNonParty:Boolean(getReserveOthers?.()),manualPartyIds,benchIds,effectRequests,fixedBuilds,heldPlans,partySize:manualPartyIds.length,maxResults:3,beamWidth:40,candidatesPerVision:4,maxEvaluations:12000,perLoadoutBudget:120};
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
    try{
      if(warmWorker && warmWorker instanceof Worker){worker=warmWorker;}
      else {worker=new Worker(new URL('./optimizer-worker.js?v=82',import.meta.url));warmWorker=worker;warmToken=null;}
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
    else if(button.hasAttribute('data-party-tab')){state.partyIndex=Number(button.dataset.partyTab);expandedMemberId=null;rerender();}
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
      const party=selectedParty(button.dataset.sharePartyIndex);
      if(party)shareParty(party,{enemyId:state.enemyId,against:state.against,current:result.current});
    }
  });
  document.addEventListener('input',event=>{
    const input=event.target;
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
      result=null;error='';state.partyIndex=0;expandedMemberId=null;rerender();
      const field=document.getElementById?.(input.id);
      if(field && field.dataset){field.value=raw;field.dataset.committedValue=raw;}
    }
  });
  document.addEventListener('change',event=>{
    const input=event.target;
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
      result=null;error='';state.partyIndex=0;expandedMemberId=null;rerender();
    }else if(input.dataset?.partyGoal){
      syncSource();cancel();
      const goal=input.dataset.partyGoal;
      state.goals=input.checked?[...new Set([...state.goals,goal])]:state.goals.filter(g=>g!==goal);
      if(!state.goals.length)state.goals=[goal];
      result=null;error='';state.partyIndex=0;expandedMemberId=null;rerender();
    }
  });
  function clearConstraint(kind){
    if(busy)return false;
    syncSource();cancel();
    if(kind==='roles'){state.minHealers=0;state.minProtectors=0;}
    else if(kind==='scenario'){Object.assign(state,{difficulty:'save',mpPercent:100,incomingMode:state.enemyId?'boss':'fixed',incomingDamage:0,incomingType:'Physic',broken:false,critical:false,debuffOutcome:'guaranteed'});}
    else if(kind==='kept'){state.fixedBuilds={};}
    result=null;error='';state.partyIndex=0;expandedMemberId=null;rerender();
    return true;
  }
  function clearFixedBuild(characterId){
    if(busy || !state.fixedBuilds[characterId])return false;
    invalidate();delete state.fixedBuilds[characterId];rerender();
    return true;
  }
  return {render,cancel,invalidate,includeCharacter,getFixedBuild,clearFixedBuild,clearConstraint,heldGear,roster,setRosterSeat,moveRosterSeat,setEnemy,setAgainst,teamScenario,against:()=>state.against,isBusy:()=>busy};
}
