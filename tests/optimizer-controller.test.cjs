const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('../docs/optimizer-controller.js'),'utf8')
  .replace(/^import .*\r?\n/,'').replace('export function','function').replaceAll('import.meta.url',"'http://example.test/'")+'\nglobalThis.create=createOptimizerController;';
function fixture(overrides={}){
  const handlers={},workers=[],timers=new Map(),snapshot={source:{sha256:'save1'}};
  let catalog={enemies:[]};
  const context=vm.createContext({URL,structuredClone,renderOptimizer:args=>args,
    partyStepText:stage=>stage?`${stage.key} ${stage.done}/${stage.total}`:'preparing',partyStepPercent:stage=>stage?.total?Math.round(100*stage.done/stage.total):null,
    partyTimeText:state=>state.startedAt?'clock':'',document:{getElementById:()=>null,querySelector:()=>null,addEventListener:(name,fn)=>handlers[name]=fn},
    setTimeout:(fn,ms)=>{const id=timers.size+1;timers.set(id,{fn,ms});return id;},clearTimeout:id=>timers.delete(id),
    Worker:class{constructor(){workers.push(this);}postMessage(data){this.message=data;}terminate(){this.terminated=true;}}});
  vm.runInContext(source,context);
  const controller=context.create({getCatalog:()=>catalog,getSnapshot:()=>snapshot,rerender:()=>{},stageParty:()=>{},equipParty:()=>{},shareParty:()=>{},...overrides});
  controller.render();
  const click=attribute=>handlers.click({target:{closest:()=>({hasAttribute:name=>name===attribute})}});
  const start=()=>{click('data-solve-party');return workers.at(-1);};
  const completed={results:[{score:10,members:[1,2,3,4].map(characterId=>({characterId}))}]};
  const checkpoint=worker=>worker.onmessage({data:{id:worker.message.id,type:'checkpoint',result:completed}});
  return {context,controller,workers,timers,snapshot,handlers,click,start,completed,checkpoint,replaceCatalog:()=>{catalog={enemies:[]};}};
}
test('MP is finite and bounded, preserves genuine zero and restores the previous value for blanks',()=>{
  const f=fixture();
  const change=value=>{f.handlers.change({target:{id:'optimizer-mp',value,dataset:{}}});return f.controller.render().state.mpPercent;};
  assert.equal(change('32.5'),32.5);assert.equal(change(''),32.5);assert.equal(change('NaN'),32.5);
  assert.equal(change('160'),100);assert.equal(change('-1'),0);assert.equal(change('0'),0);
});
test('party progress patches its step, bar, clock and detail in place and background checkpoints leave the active page alone',()=>{
  let calls=0,visible=true;
  const f=fixture({rerender:()=>calls++,isVisible:()=>visible}), w=f.start();
  const els={'party-step':{},'party-bar':{removeAttribute(name){this.removed=name;}},'party-time':{},'party-progress':{}};
  f.context.document.getElementById=id=>els[id];
  w.onmessage({data:{id:w.message.id,type:'progress',message:'stage one'}});
  assert.equal(els['party-progress'].textContent,'stage one');assert.equal(els['party-step'].textContent,'preparing');assert.equal(els['party-bar'].removed,'value');
  w.onmessage({data:{id:w.message.id,type:'progress',message:'Building Rain’s options',stage:{key:'options',step:1,steps:3,done:2,total:8}}});
  assert.equal(els['party-step'].textContent,'options 2/8');assert.equal(els['party-bar'].value,25);assert.equal(els['party-time'].textContent,'clock');
  const {startedAt,doneAt}=f.controller.render().state.stage;
  w.onmessage({data:{id:w.message.id,type:'progress',message:'same character',stage:{key:'options',step:1,steps:3,done:2,total:8}}});
  assert.equal(f.controller.render().state.stage.doneAt,doneAt,'progress within an item keeps its finish time');
  w.onmessage({data:{id:w.message.id,type:'progress',message:'next',stage:{key:'options',step:1,steps:3,done:3,total:8}}});
  assert.equal(f.controller.render().state.stage.startedAt,startedAt,'the step keeps its start time while it lasts');
  assert.ok(f.controller.render().state.stage.doneAt>=doneAt);
  assert.equal(calls,1);
  visible=false;f.checkpoint(w);
  assert.equal(calls,1);assert.equal(f.controller.render().result.results.length,1);
});
test('a rejected party equip is reported after the async operation',async()=>{
  const f=fixture({equipParty:async()=>{throw Error('Unable to write this copy.');}}), w=f.start();
  w.onmessage({data:{id:w.message.id,type:'result',result:f.completed}});
  await f.handlers.click({target:{closest:()=>({hasAttribute:name=>name==='data-equip-party-index',dataset:{equipPartyIndex:'0'}})}});
  assert.match(f.controller.render().error,/Unable to write/);
});
test('lineup buttons open a single member, toggle it closed and reset when changing the displayed party',async()=>{
  const f=fixture(),worker=f.start();
  worker.onmessage({data:{id:worker.message.id,type:'result',result:f.completed}});
  const select=(attr,dataset)=>f.handlers.click({target:{closest:()=>({hasAttribute:name=>name===attr,dataset})}});
  await select('data-party-loadout',{partyLoadout:'3'});assert.equal(f.controller.render().expandedMemberId,3);
  await select('data-party-loadout',{partyLoadout:'2'});assert.equal(f.controller.render().expandedMemberId,2);
  await select('data-party-loadout',{partyLoadout:'2'});assert.equal(f.controller.render().expandedMemberId,null);
  await select('data-party-loadout',{partyLoadout:'4'});
  await select('data-party-tab',{partyTab:'0'});assert.equal(f.controller.render().expandedMemberId,null);
});
test('changing the active catalog clears party estimates even when the same save is loaded',()=>{
  const f=fixture(),worker=f.start();
  f.checkpoint(worker);
  assert.equal(f.controller.render().result.results[0].score,10);
  f.replaceCatalog();
  assert.equal(f.controller.render().result,null);
  assert.equal(worker.terminated,true);
});
test('party search has no watchdog and Stop keeps a completed party while ignoring a late result',()=>{
  const f=fixture(),worker=f.start();
  assert.equal(worker.message.options.timeMs,undefined);assert.equal(worker.message.options.partyTimeMs,undefined);
  // The only timer is the progress clock: it never stops or limits the search.
  assert.ok([...f.timers.values()].every(timer=>timer.ms===1000));
  for(const [id,timer] of [...f.timers]){f.timers.delete(id);timer.fn();}
  assert.equal(worker.terminated,undefined);f.checkpoint(worker);
  assert.equal(f.controller.render().busy,true);assert.equal(worker.terminated,undefined);
  f.click('data-cancel-party');
  const view=f.controller.render();assert.equal(view.busy,false);assert.equal(view.result.results[0].score,10);
  assert.match(view.result.reasons.at(-1),/stopped early.*best completed party/);assert.equal(worker.terminated,true);assert.equal(f.timers.size,0);
  worker.onmessage({data:{id:worker.message.id,type:'result',result:{results:[]}}});assert.equal(f.controller.render().result.results[0].score,10);
});
test('party Stop without a checkpoint stops cleanly without fabricating results',()=>{
  const f=fixture(),worker=f.start();f.click('data-cancel-party');const view=f.controller.render();
  assert.equal(view.busy,false);assert.equal(view.result,null);assert.match(view.error,/No legal party completed/);assert.equal(worker.terminated,true);
});
test('Stop and worker failure retain completed parties',()=>{
  for(const kind of ['stop','message','runtime','empty']){
    const f=fixture(),worker=f.start();f.checkpoint(worker);
    if(kind==='stop')f.click('data-cancel-party');else if(kind==='message')worker.onmessage({data:{id:worker.message.id,type:'error',message:'Failed.'}});else if(kind==='empty')worker.onmessage({data:{id:worker.message.id,type:'result',result:{results:[]}}});else worker.onerror({message:'Failed.'});
    assert.equal(f.controller.render().result.results[0].score,10);assert.equal(f.controller.render().busy,false);assert.equal(worker.terminated,true);
  }
});
test('changing party requirements cancels old work and prevents stale application',()=>{
  const f=fixture(),worker=f.start();f.checkpoint(worker);
  f.handlers.change({target:{id:'optimizer-healer',type:'checkbox',checked:true,dataset:{}}});
  assert.equal(worker.terminated,true);assert.equal(f.timers.size,0);assert.equal(f.controller.render().result,null);
  worker.onmessage({data:{id:worker.message.id,type:'result',result:f.completed}});assert.equal(f.controller.render().result,null);
});

test('building around a character sends only locked recipients’ effect requests to the party worker',()=>{
  const plans={1004:['AttackUp','MindDown'],1005:['MindFocus']};
  const f=fixture({getEffectPlans:()=>plans});
  assert.equal(f.controller.includeCharacter(1004),true);
  const w=f.start();
  assert.deepEqual(JSON.parse(JSON.stringify(w.message.options.effectRequests)),{1004:['AttackUp','MindDown']});
  assert.equal(w.message.options.assumedEffects,undefined);
  f.checkpoint(w);
  f.controller.invalidate();
  assert.equal(f.controller.render().result,null);
  assert.equal(w.terminated,true);
  for(const id of [1005,1006,1007])assert.equal(f.controller.includeCharacter(id),true);
  assert.equal(f.controller.includeCharacter(1008),false);
  assert.equal(f.controller.includeCharacter(1004),true);
});

test('character handoff keeps exact builds while ordinary party locks leave gear open',()=> {
  const f=fixture(), build={visionId:9,weaponId:10,armorId:20,accessoryIds:[30,-1],equippedSkillIds:[77,-1,88],actionId:7};
  const scenario={debuffOutcome:'landed',incomingMode:'fixed',incomingDamage:320,incomingType:'Magic'};
  assert.equal(f.controller.includeCharacter(1003,build,scenario),true);
  build.accessoryIds[0]=999;
  assert.equal(f.controller.includeCharacter(1005),true);
  let worker=f.start();
  for(const [key,value] of Object.entries(scenario))assert.equal(worker.message.options[key],value);
  assert.deepEqual([...worker.message.options.goals],['damage','durability']);
  assert.deepEqual(JSON.parse(JSON.stringify(worker.message.options.fixedBuilds)),{1003:{...build,accessoryIds:[30,-1]}});
  const second={...build,visionId:15};
  f.controller.includeCharacter(1005,second);
  assert.equal(worker.terminated,true);
  f.controller.includeCharacter(1003,{...build,weaponId:11});
  worker=f.start();
  assert.equal(worker.message.options.fixedBuilds[1003].weaponId,11);
  assert.equal(worker.message.options.fixedBuilds[1005].visionId,15);
  f.handlers.change({target:{dataset:{optimizerLock:'1003'},type:'checkbox',checked:false}});
  f.handlers.change({target:{dataset:{optimizerLock:'1003'},type:'checkbox',checked:true}});
  assert.deepEqual(Object.keys(f.start().message.options.fixedBuilds),['1005']);
  f.click('data-cancel-party');
  let focused;
  f.context.document.querySelector=selector=>({focus:()=>{focused=selector;}});
  f.handlers.click({target:{closest:()=>({hasAttribute:k=>k==='data-release-party-build',dataset:{releasePartyBuild:'1005'}})}});
  assert.equal(focused,'[data-key="party-lock-1005"]');
  worker=f.start();
  assert.deepEqual([...worker.message.options.fixedCharacterIds],[1005,1003]);
  assert.deepEqual(Object.keys(worker.message.options.fixedBuilds),[]);
});

test('first character seeds a fresh party fight and later characters and edits preserve it',()=>{
  const f=fixture(),gear={weaponId:-1,armorId:-1,accessoryIds:[-1],visionId:-1,equippedSkillIds:[]};
  f.controller.includeCharacter(1008,gear,{enemyId:4023,debuffOutcome:'landed',incomingMode:'fixed',incomingDamage:12345,incomingType:'Magic'});
  f.controller.includeCharacter(1003,gear,{enemyId:'general',debuffOutcome:'guaranteed',incomingMode:'boss'});
  assert.equal(f.start().message.enemyId,4023);
  assert.equal(f.controller.teamScenario().incomingDamage,12345);
  f.controller.setEnemy(401);
  f.controller.setAgainst('enemy');
  f.controller.includeCharacter(1008,gear,{enemyId:4023});
  assert.equal(f.start().message.enemyId,401);
  assert.equal(f.controller.teamScenario().debuffOutcome,'landed');
});

test('explicit team conditions survive the very first handoff and a different save starts fresh',()=>{
  const f=fixture(),change=(id,value,type)=>f.handlers.change({target:{id,value,type,checked:true,dataset:{}}});
  f.controller.setEnemy(451);
  change('optimizer-difficulty','Easy'); change('optimizer-mp','20'); change('optimizer-critical','', 'checkbox'); change('optimizer-broken','','checkbox');
  f.controller.includeCharacter(1003,{}, {enemyId:4023});
  const scenario=f.controller.teamScenario();
  assert.deepEqual([scenario.enemyId,scenario.difficulty,scenario.mpPercent,scenario.critical,scenario.broken],[451,'Easy',20,true,true]);
  f.snapshot.source.sha256='save2';
  assert.equal(f.controller.teamScenario(),null);
  f.controller.includeCharacter(1004,{}, {enemyId:4023});
  assert.equal(f.controller.teamScenario().mpPercent,100);
  assert.equal(f.controller.teamScenario().enemyId,4023);
});
test('changing the save or catalog clears kept builds',()=> {
  const f=fixture(),build={visionId:2,weaponId:3,armorId:-1,accessoryIds:[],equippedSkillIds:[]};
  f.controller.includeCharacter(1004,build);
  f.replaceCatalog();
  let worker=f.start();
  assert.deepEqual(Object.keys(worker.message.options.fixedBuilds),[]);
  f.controller.includeCharacter(1004,build);
  f.snapshot.source.sha256='other-save';
  worker=f.start();
  assert.deepEqual(Object.keys(worker.message.options.fixedBuilds),[]);
  assert.deepEqual([...worker.message.options.fixedCharacterIds],[]);
});
