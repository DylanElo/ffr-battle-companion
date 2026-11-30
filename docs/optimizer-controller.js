import {renderOptimizer, partyTimeText, partyStepText, partyStepPercent} from './optimizer-ui.js?v=56';

export function createOptimizerController({getCatalog,getSnapshot,getFaces=()=>({}),getEffectPlans=()=>({}),rerender,isVisible=()=>true,stageParty,canEquip=()=>false,equipParty,shareParty}){
  const state={enemyQ:'',bossOnly:true,enemyId:0,against:'enemy',goals:['damage','durability'],minHealers:0,minProtectors:0,difficulty:'save',broken:false,critical:false,mpPercent:100,incomingMode:'boss',incomingDamage:0,incomingType:'Physic',fixedCharacterIds:[],progress:'',partyIndex:0};
  let result=null,busy=false,error='',worker=null,run=0,sourceHash='',checkpoint=null,clock=null;
  let sourceCatalog,sourceSnapshot,expandedMemberId=null,teamOwnsScenario=false;
  const scenarioDefaults={difficulty:'save',mpPercent:100,critical:false,broken:false,debuffOutcome:'guaranteed',incomingMode:'boss',incomingDamage:0,incomingType:'Physic'};
  state.fixedBuilds={};
  state.debuffOutcome='guaranteed';
  const refresh=()=>{if(isVisible())rerender();};
  function cancel(){run++;worker?.terminate();worker=null;busy=false;checkpoint=null;clearTimeout(clock);clock=null;}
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
  function syncSource(){
    const snapshot=getSnapshot(),hash=snapshot.source?.sha256 || '',catalog=getCatalog();
    if(snapshot!==sourceSnapshot || hash!==sourceHash || catalog!==sourceCatalog){
      if(hash!==sourceHash){
        state.fixedCharacterIds=[]; teamOwnsScenario=false;
        Object.assign(state,scenarioDefaults,{against:'enemy',enemyId:0});
      }
      state.fixedBuilds={};
      cancel();sourceHash=hash;sourceCatalog=catalog;sourceSnapshot=snapshot;result=null;error='';
    }
  }
  function invalidate(){cancel();result=null;error='';}
  function includeCharacter(id,build,scenario){
    syncSource();
    const included=state.fixedCharacterIds.includes(id);
    if(!included && state.fixedCharacterIds.length>=4)return false;
    if(included && !build)return true;
    invalidate();
    if(!included)state.fixedCharacterIds=[...state.fixedCharacterIds,id];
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
  function setEnemy(id){if(Number(id)===state.enemyId)return;cancel();state.enemyId=Number(id);state.enemyQ='';state.bossOnly=!!getCatalog().enemies.find(e=>e.id===Number(id))?.isBoss;result=null;error='';}
  function setAgainst(value){teamOwnsScenario=true;if(value===state.against)return;cancel();state.against=value;result=null;error='';}
  function start(){
    syncSource();
    teamOwnsScenario=true;
    const catalog=getCatalog(),snapshot=getSnapshot();
    const selected=document.getElementById('optimizer-enemy');
    if(selected)state.enemyId=Number(selected.value);
    cancel();const id=run,hash=snapshot.source?.sha256;
    busy=true;error='';result=null;state.partyIndex=0;expandedMemberId=null;state.progress='Preparing progression, passive packages and legal equipment…';
    state.startedAt=Date.now();state.stage=null;
    const plans=getEffectPlans();
    const effectRequests=Object.fromEntries(state.fixedCharacterIds.filter(id=>plans[id]?.length).map(id=>[id,plans[id]]));
    const options={...state,effectRequests,partySize:4,maxResults:3,beamWidth:40,candidatesPerVision:4,maxEvaluations:12000,perLoadoutBudget:120};
    const failed=message=>{
      if(id!==run)return;
      if(checkpoint){keepCompleted(message);return;}
      error=message;cancel();refresh();
    };
    try{worker=new Worker(new URL('./optimizer-worker.js?v=80',import.meta.url));}
    catch(e){failed(e.message || 'The search worker could not start.');return;}
    worker.onmessage=event=>{
      if(event.data.id!==run || getSnapshot().source?.sha256!==hash)return;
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
      else if(event.data.type==='checkpoint'){checkpoint=event.data.result;state.progress='A legal party is ready. Refining gear and abilities…';}
      else if(event.data.type==='result'){if(!event.data.result.results?.length && checkpoint){keepCompleted('Search ended without a stronger party.');return;}result=event.data.result;cancel();}
      else if(event.data.type==='error'){if(checkpoint){keepCompleted(event.data.message);return;}error=event.data.message;cancel();}
      refresh();
    };
    worker.onerror=event=>failed(event.message || 'The search worker could not start.');
    try{worker.postMessage({id,catalog,snapshot,enemyId:state.against==='general'?'general':state.enemyId,options});}
    catch(e){failed(e.message || 'The search could not be sent to the worker.');return;}
    refresh();
    clock=setTimeout(tick,1000);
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
    else if(button.hasAttribute('data-cancel-party')){keepCompleted('Search stopped early.');}
    else if(button.hasAttribute('data-release-party-build')){
      const id=Number(button.dataset.releasePartyBuild);
      invalidate();delete state.fixedBuilds[id];rerender();
      document.querySelector(`[data-key="party-lock-${id}"]`)?.focus();
    }
    else if(button.hasAttribute('data-apply-party-index')){
      const party=result?.results?.[Number(button.dataset.applyPartyIndex)];
      if(party){try{stageParty(party.members);error='';}catch(e){error=e.message;}rerender();}
    }else if(button.hasAttribute('data-equip-party-index')){
      const party=result?.results?.[Number(button.dataset.equipPartyIndex)];
      if(party){
        const id=run;
        try{error='';await equipParty(party.members);}catch(e){if(id===run)error=e.message;}
        if(id===run)refresh();
      }
    }else if(button.hasAttribute('data-share-party-index')){
      const party=result?.results?.[Number(button.dataset.sharePartyIndex)];
      if(party)shareParty(party,{enemyId:state.enemyId,against:state.against,current:result.current});
    }
  });
  document.addEventListener('input',event=>{
    if(event.target.id==='optimizer-enemy-q'){cancel();state.enemyQ=event.target.value;result=null;rerender();}
  });
  document.addEventListener('change',event=>{
    const input=event.target;
    const fields={'optimizer-enemy':'enemyId','optimizer-against':'against','optimizer-boss-only':'bossOnly',
      'optimizer-healer':'minHealers','optimizer-protector':'minProtectors','optimizer-difficulty':'difficulty',
      'optimizer-incoming-mode':'incomingMode','optimizer-incoming-damage':'incomingDamage','optimizer-incoming-type':'incomingType','optimizer-broken':'broken','optimizer-critical':'critical','optimizer-mp':'mpPercent','optimizer-debuff-landed':'debuffOutcome'};
    if(fields[input.id]){
      cancel();
      const key=fields[input.id];
      if(Object.hasOwn(scenarioDefaults,key) || ['enemyId','against'].includes(key))teamOwnsScenario=true;
      if(key==='mpPercent'){
        const value=Number(input.value);
        if(String(input.value).trim() && Number.isFinite(value))state.mpPercent=Math.max(0,Math.min(100,value));
      }else if(key==='debuffOutcome')state.debuffOutcome=input.checked?'landed':'guaranteed';
      else state[key]=input.type==='checkbox'?(key.startsWith('min')?Number(input.checked):input.checked):
        key==='incomingDamage'?Math.max(0,Math.min(99999999,Math.trunc(Number(input.value)||0))):key==='enemyId'?Number(input.value):key==='incomingType'?(input.value==='Magic'?'Magic':'Physic'):input.value;
      result=null;error='';rerender();
    }else if(input.dataset.partyGoal){
      cancel();
      const goal=input.dataset.partyGoal;
      state.goals=input.checked?[...new Set([...state.goals,goal])]:state.goals.filter(g=>g!==goal);
      if(!state.goals.length)state.goals=[goal];
      result=null;error='';rerender();
    }else if(input.dataset.optimizerLock){
      cancel();
      const id=Number(input.dataset.optimizerLock);
      state.fixedCharacterIds=input.checked?[...new Set([...state.fixedCharacterIds,id])]:state.fixedCharacterIds.filter(n=>n!==id);
      if(!input.checked)delete state.fixedBuilds[id];
      result=null;rerender();
    }
  });
  return {render,cancel,invalidate,includeCharacter,getFixedBuild,heldGear,setEnemy,setAgainst,teamScenario,against:()=>state.against,isBusy:()=>busy};
}
