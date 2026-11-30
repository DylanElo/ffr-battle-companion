const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const core = require('../docs/core.js');
const source = fs.readFileSync(path.join(__dirname, '../docs/app.js'), 'utf8');

function fixture() {
  const handlers = {}, workers = [], timers = new Map();
  const context = vm.createContext({
    structuredClone, URL,
    setTimeout: (fn, ms) => {const id = timers.size + 1; timers.set(id, {fn, ms}); return id;},
    clearTimeout: id => timers.delete(id),
    C: {...core, checkLocks: () => '', validPlan: () => '', stock: () => new Map()},
    document: {getElementById: () => null, addEventListener: (event, handler) => { handlers[event] = handler; }},
    catalog: {}, snapshot: {characters: [],source:{sha256:'fixture'}}, plans: {}, view:'characters',
    ui: {charId: 1, deep: null, reserve: false},
    draft: {weaponId: 10, armorId: 20, accessoryIds: [30], visionId: 100, equippedSkillIds: [],
      locks: {vision: true, weapon: true, armor: true, accessories: [true], skillIds: []}},
    render() {}, storePlans() {}, setDraft() {}, closePicker() {}, toast() {}, name: () => 'Fixture', takenVisions: () => [],
    validateAbilities: () => '', canEquip: () => '', learnedFor: () => ({maxSkillSlots: 8}), index: {},
    goalFor: () => ({goals: ['damage'], enemyId: 'general', incomingDamage: 0, incomingType: 'Physic'}),
    setGoal() {}, optimizerController: {setAgainst() {},getFixedBuild(){return null;},heldGear(){return {};},teamScenario(){return {enemyId:'general'};},isBusy(){return false;}},
    Worker: class { constructor() { workers.push(this); } postMessage(message) { this.message = message; } terminate() { this.terminated = true; } },
  });
  const deep = source.slice(source.indexOf('let deepWorker = null'), source.indexOf('function gearPriorities()'))
    .replaceAll('import.meta.url', "'http://example.test/'");
  vm.runInContext(deep, context);
  vm.runInContext(source.slice(source.indexOf("document.addEventListener('change', e =>"), source.indexOf('const ready =')), context);
  vm.runInContext(source.slice(source.indexOf("document.addEventListener('click', e =>"), source.indexOf("document.addEventListener('keydown'")), context);
  const start = () => { vm.runInContext('deepSearch()', context); return workers.at(-1); };
  const change = target => handlers.change({target: {matches: () => false, ...target}});
  const click = data => {
    const target = {dataset: {}, id: '', hasAttribute: () => false, ...data};
    target.closest = selector => selector === '[data-copy-path]' ? null : target;
    handlers.click({target});
  };
  return {context, workers, timers, start, change, click};
}

test('an explicitly selected 30-second limit also stops a silent worker', () => {
  const {context, timers, start, change} = fixture(), before = JSON.stringify(context.draft);
  change({id:'deep-search-limit',value:'30000'});
  const worker=start();
  assert.equal(worker.message.options.characterSearchMs,30000);
  assert.equal(worker.message.options.maxEvaluations,5000);
  assert.equal(worker.terminated,undefined);
  assert.equal(context.ui.deep.busy,true);
  assert.equal(JSON.stringify(context.draft), before);
  [...timers.values()].find(timer=>timer.ms===30000).fn();
  assert.equal(JSON.stringify(context.draft), before);
  assert.match(context.ui.deep.note,/30 seconds/);
  assert.equal(timers.size,0);
  assert.equal(worker.terminated,true);
});

test('the time limit keeps a completed legal build and ignores a late result for the terminated run', () => {
  const {context,timers,start,change}=fixture();
  change({id:'deep-search-limit',value:'30000'});
  context.applyBuildResult=(before,result)=>({draft:{...before,...result.equipment},dropped:[]});
  const worker=start(),deadline=[...timers.values()].find(timer=>timer.ms===30000);
  worker.onmessage({data:{id:worker.message.id,type:'checkpoint',result:{results:[{equipment:{weaponId:90},evaluation:{score:12}}]}}});
  deadline.fn();
  assert.equal(worker.terminated,true);
  assert.equal(context.draft.weaponId,90);
  assert.equal(context.ui.deep.status,'limited');
  assert.match(context.ui.deep.note,/30 seconds/);
  worker.onmessage({data:{id:worker.message.id,type:'result',result:{results:[]}}});
  assert.equal(context.draft.weaponId,90);
});

test('Build defaults to the full evaluation budget without a clock deadline and updates progress in place', () => {
  const {context,timers,start}=fixture(),line={textContent:''};
  const worker=start();
  assert.equal(worker.message.options.characterSearchMs,0);
  assert.equal(worker.message.options.maxEvaluations,5000);
  assert.equal(timers.size,1);
  assert.ok([...timers.values()].every(timer=>timer.ms===1000));
  context.document.getElementById=id=>id==='deep-progress'?line:null;
  context.render=()=>assert.fail('a work counter should not rebuild the whole character editor');
  worker.onmessage({data:{id:worker.message.id,type:'progress',message:'Noctis · 127 gear builds checked'}});
  assert.match(line.textContent,/127 gear builds/);
});

test('exhaustive Build bypasses standard budgets, keeps accessory pin positions, and retains an interrupted incumbent without claiming completion', () => {
  const {context,timers,start,change,click}=fixture();
  context.applyBuildResult=(before,result)=>({draft:{...before,...result.equipment},dropped:[]});
  change({id:'deep-search-limit',value:'30000'});
  change({id:'deep-search-method',value:'exhaustive'});
  const worker=start(),id=worker.message.id;
  assert.equal(worker.message.options.exhaustive,true);
  assert.equal(worker.message.options.characterSearchMs,0);
  assert.equal(worker.message.options.maxEvaluations,undefined);
  assert.deepEqual([...worker.message.options.locks.accessorySlots],[30]);
  assert.deepEqual([...timers.values()].map(t=>t.ms),[1000]);
  worker.onmessage({data:{id,type:'checkpoint',result:{results:[{equipment:{weaponId:90},score:3,evaluation:{score:3}}]}}});
  worker.onmessage({data:{id,type:'progress',message:'Comparing abilities',exhaustive:{loadoutEvaluations:'9007199254740993',completed:false}}});
  click({id:'deep-cancel'});
  assert.equal(context.draft.weaponId,90);
  assert.equal(context.ui.deep.status,'stopped');
  assert.equal(context.ui.deep.exhaustive.completed,false);
  assert.equal(context.ui.deep.exhaustive.loadoutEvaluations,'9007199254740993');
  worker.onmessage({data:{id,type:'result',result:{results:[],exhaustive:{completed:true}}}});
  assert.equal(context.ui.deep.status,'stopped');
});

test('stopped coverage distinguishes completed assignments from policies scored inside the current assignment', () => {
  const {context}=fixture();
  const html=context.exhaustiveCoverageHtml({completed:false,gearEvaluations:'1',totalGearLayouts:'50',
    loadoutEvaluations:'0',actionEvaluations:'0',detail:{checked:'452'}});
  assert.match(html,/1 of 50 gear and Resonance layouts started/);
  assert.match(html,/0 command sequences checked in finished loadouts/);
  assert.match(html,/current loadout reached 452 command sequences/);
  const immediate=context.exhaustiveCoverageHtml({completed:false,detail:{checked:'1'}});
  assert.match(immediate,/current loadout reached 1 command sequence\./);
});

test('switching methods clears old results and offers a matching prior route as a hint', () => {
  const {context,start,change}=fixture();
  context.draft.equippedSkillIds=[8,9];
  context.applyBuildResult=(before)=>({draft:before,dropped:[]});
  const worker=start();
  worker.onmessage({data:{id:worker.message.id,type:'result',result:{results:[{visionId:100,equipment:{...context.draft},
    evaluation:{skillId:7,equippedSkillIds:[8,9],turn:{recipeLabel:'Completed sequence'}}}]}}});
  change({id:'deep-search-method',value:'exhaustive'});
  assert.equal(context.ui.deep,null);
  const route=start().message.baselineRoute;
  assert.equal(route.skillId,7);assert.equal(route.actionSearch,undefined);
  context.draft.equippedSkillIds=[9,8];
  assert.equal(start().message.baselineRoute,undefined);
  context.draft.equippedSkillIds=[8,9];context.goalFor=()=>({goals:['damage'],enemyId:999});
  assert.equal(start().message.baselineRoute,undefined);
});

test('only a naturally completed exhaustive result earns completed status', () => {
  const {context,start,change}=fixture();
  change({id:'deep-search-method',value:'exhaustive'});
  let worker=start();
  worker.onmessage({data:{id:worker.message.id,type:'result',result:{results:[],exhaustive:{completed:false}}}});
  assert.equal(context.ui.deep.status,'limited');
  worker=start();
  worker.onmessage({data:{id:worker.message.id,type:'result',result:{results:[],exhaustive:{completed:true,gearEvaluations:'3',loadoutEvaluations:'9'}}}});
  assert.equal(context.ui.deep.status,'exhaustive');
  assert.equal(context.ui.deep.exhaustive.loadoutEvaluations,'9');
});

test('two-minute search keeps a stronger completed preview when finalization returns a weaker build', () => {
  const {context,timers,start,change}=fixture();
  context.applyBuildResult=(before,result)=>({draft:{...before,...result.equipment},dropped:[]});
  change({id:'deep-search-limit',value:'120000'});
  const worker=start(),id=worker.message.id;
  assert.equal(worker.message.options.characterSearchMs,120000);
  assert.ok([...timers.values()].some(timer=>timer.ms===120000));
  const build=(weaponId,score)=>({equipment:{weaponId},score,evaluation:{score}});
  worker.onmessage({data:{id,type:'checkpoint',result:{results:[build(90,140)]}}});
  worker.onmessage({data:{id,type:'result',result:{results:[build(50,120)],timeLimited:true,reasons:['ability search bound'],
    gearEvaluations:100,visionsSeeded:20,visionsCompared:17,totalVisions:20}}});
  assert.equal(context.draft.weaponId,90);
  assert.equal(context.ui.deep.status,'limited');
  assert.equal(context.ui.deep.gearEvaluations,100);
  assert.equal(context.ui.deep.visionsCompared,17);
  assert.deepEqual([...context.ui.deep.searchReasons],['ability search bound']);
  assert.equal(timers.size,0);
});

test('Build keeps its completed checkpoint as preview until explicitly stopped', () => {
  const {context, timers, start} = fixture();
  context.applyBuildResult = (before, result) => ({draft: {...structuredClone(before), ...result.equipment}, dropped: []});
  const worker = start();
  worker.onmessage({data: {id: worker.message.id, type: 'checkpoint', result: {results: [{equipment: {weaponId: 90}, evaluation: {warnings: []}}]}}});
  assert.equal(context.ui.deep.busy, true); assert.equal(context.draft.weaponId, 10);
  assert.equal(context.ui.deep.results[0].equipment.weaponId,90);
  assert.equal(worker.terminated,undefined);
  assert.deepEqual([...timers.values()].map(timer=>timer.ms),[1000]);
});

test('Stop keeps the completed preview, original restore draft, and ignores a late worker result', () => {
  const {context,timers,start,click}=fixture();
  context.applyBuildResult=(before,result)=>({draft:{...structuredClone(before),...result.equipment},dropped:[]});
  const before=JSON.stringify(context.draft),worker=start();
  worker.onmessage({data:{id:worker.message.id,type:'checkpoint',result:{results:[{equipment:{weaponId:90},evaluation:{score:12,warnings:[]}}]}}});
  assert.equal(context.ui.deep.results[0].evaluation.score,12,'The completed build is available for preview');
  assert.equal(JSON.stringify(context.draft),before,'Preview does not overwrite the draft');
  click({id:'deep-cancel'});
  assert.equal(context.draft.weaponId,90);
  assert.equal(context.ui.deep.status,'stopped');
  assert.equal(context.ui.deep.results[0].evaluation.searchTruncated,true);
  assert.equal(JSON.stringify(context.ui.deep.before),before);
  assert.equal(worker.terminated,true);assert.equal(timers.size,0);
  worker.onmessage({data:{id:worker.message.id,type:'result',result:{results:[]}}});
  assert.equal(context.ui.deep.status,'stopped');assert.equal(context.draft.weaponId,90);
});

test('Stop without a checkpoint preserves the draft and reports a normal stop', () => {
  const {context,start,click}=fixture(),before=JSON.stringify(context.draft),worker=start();
  click({id:'deep-cancel'});
  assert.equal(JSON.stringify(context.draft),before);
  assert.equal(context.ui.deep.error,undefined);
  assert.match(context.ui.deep.note,/draft is unchanged/);
  assert.equal(worker.terminated,true);
});

test('selected action and requirements are passed to Build and editing them cancels old work', () => {
  const {context,start,change}=fixture();
  const request={goals:['limit'],enemyId:'general',actionId:42,requirements:{minHp:6000,survive:true,element:'Water'}};
  context.goalFor=()=>request;
  const worker=start();
  assert.equal(worker.message.options.actionId,42);
  assert.deepEqual(worker.message.options.requirements,request.requirements);
  let patch;
  context.setGoal=(id,value)=>{patch=value;};
  change({id:'deep-min-hp',value:'7000'});
  assert.equal(worker.terminated,true);
  assert.equal(context.ui.deep,null);
  assert.deepEqual({...patch.requirements},{minHp:'7000',survive:true,element:'Water'});
});

test('fully pinned equipment still searches unlocked abilities', () => {
  const {context, workers, start} = fixture();
  const worker = start();
  assert.equal(workers.length, 1);
  assert.equal(context.ui.deep.busy, true);
  assert.equal(worker.message.options.locks.weaponId, 10);
  assert.equal(worker.message.options.locks.skillIds.length, 0);
});

for (const kind of ['gear', 'abilities']) test(`an invalid ${kind} baseline stays restorable but is not scored`, () => {
  const {context, start} = fixture(), reason = kind === 'gear' ? 'Resonance is reserved.' : 'Not enough AP.';
  if (kind === 'gear') context.C.validPlan = () => reason;
  else context.validateAbilities = () => reason;
  const before = JSON.stringify(context.draft), worker = start();
  assert.equal(worker.message.baseline, null);
  assert.equal(context.ui.deep.busy, true);
  worker.onmessage({data: {id: worker.message.id, type: 'result', result: {results: [], before: null}}});
  assert.equal(context.ui.deep.beforeReason, reason);
  assert.equal(JSON.stringify(context.ui.deep.before), before);
});

for (const [label, target] of [
  ['reservations', {id: 'reserve', checked: true}],
  ['enemy', {id: 'deep-enemy', value: '44'}],
  ['goal', {name: 'deep-goal', value: 'stagger', checked: true}],
]) test(`changing ${label} cancels the Build, clears results and ignores a queued response`, () => {
  const {context, start, change} = fixture(), worker = start();
  change(target);
  assert.equal(worker.terminated, true);
  assert.equal(context.ui.deep, null);
  worker.onmessage({data: {id: worker.message.id, type: 'result', result: {results: [], current: null}}});
  assert.equal(context.ui.deep, null);
});

test('removing a plan cancels the Build and clears its old results', () => {
  const {context, start, click} = fixture(), worker = start();
  context.plans[1] = {};
  click({dataset: {release: '1'}});
  assert.equal(worker.terminated, true);
  assert.equal(context.ui.deep, null);
  assert.equal(context.plans[1], undefined);
});

test('changing scenario after a completed Build clears the old result', () => {
  const {context, start, change} = fixture(), worker = start();
  worker.onmessage({data: {id: worker.message.id, type: 'result', result: {results: [], current: null}}});
  assert.ok(context.ui.deep.results);
  change({id: 'deep-enemy', value: '44'});
  assert.equal(context.ui.deep, null);
});

test('empty slots cannot acquire locks through the event handler', () => {
  const {context, click} = fixture();
  context.draft.weaponId = -1;
  context.draft.locks.weapon = false;
  click({dataset: {lock: 'weapon'}});
  assert.equal(context.draft.locks.weapon, false);
});

test('selecting an empty replacement clears an existing slot lock', () => {
  const {context, click} = fixture();
  context.document.querySelectorAll = () => [];
  click({dataset: {pickSlot: 'weapon', id: '-1'}});
  assert.equal(context.draft.weaponId, -1);
  assert.equal(context.draft.locks.weapon, false);
});

test('Build captures the exact draft and restore makes an independent copy including pins and abilities', () => {
  const {context, start, click} = fixture();
  context.draft.equippedSkillIds = [42]; context.draft.locks.skillIds = [42];
  const original = JSON.stringify(context.draft), worker = start();
  assert.equal(JSON.stringify(worker.message.baseline), original);
  context.draft.weaponId = 99;
  worker.onmessage({data: {id: worker.message.id, type: 'result', result: {results: [], before: {valid: false}}}});
  click({id: 'restore-build'});
  assert.equal(JSON.stringify(context.draft), original);
  assert.equal(context.ui.deep.restored, true);
  context.draft.locks.skillIds.push(43);
  assert.equal(JSON.stringify(context.ui.deep.before), original);
});

test('ability filters preserve the running Build and selected draft', () => {
  const {context, start, change} = fixture(), worker = start();
  context.ui.abilityFilters = {q: '', kind: 'all', affordable: false};
  const original = JSON.stringify(context.draft);
  change({id: 'ability-kind', value: 'passive'});
  change({id: 'ability-affordable', checked: true});
  assert.equal(context.ui.abilityFilters.kind, 'passive');
  assert.equal(context.ui.abilityFilters.affordable, true);
  assert.equal(worker.terminated, undefined);
  assert.equal(JSON.stringify(context.draft), original);
});

test('trying alternatives and retrying after restore always starts with the original pins', () => {
  const {context, start, click} = fixture(), inputs = [];
  context.index = {};
  context.applyBuildResult = (before, result) => {
    inputs.push(JSON.stringify(before));
    return {draft: {...structuredClone(before), ...result.equipment}, dropped: []};
  };
  const original = JSON.stringify(context.draft), worker = start();
  worker.onmessage({data: {id: worker.message.id, type: 'result', result: {results: [
    {equipment: {weaponId: 90}}, {equipment: {weaponId: 91}},
  ]}}});
  click({dataset: {deepPick: '1'}});
  assert.equal(context.draft.weaponId, 91);
  click({id: 'restore-build'});
  assert.equal(JSON.stringify(context.draft), original);
  click({id: 'retry-build'});
  assert.equal(context.draft.weaponId, 91);
  assert.equal(context.ui.deep.restored, false);
  assert.deepEqual(inputs, [original, original, original]);
});

test('build comparison keeps fractional scores and escapes ability names', () => {
  const context = vm.createContext({
    h: value => String(value).replaceAll('<', '&lt;'), name: (kind, id) => `${kind} ${id}`,
    describeAbility: () => ({name: '<unsafe>'}), index: {},
  });
  vm.runInContext(source.slice(source.indexOf('function buildComparison('), source.indexOf('// One character\'s Build result')), context);
  const before = {weaponId: 1, armorId: -1, visionId: 2, accessoryIds: [], equippedSkillIds: [3]};
  context.d = {before, beforeEvaluation: {valid: true, score: 0.1234}, applied: before};
  context.result = {equipment: before, evaluation: {score: 0.3456}};
  const html = vm.runInContext('buildComparison(d, result)', context);
  assert.match(html, /0\.1234/); assert.match(html, /0\.3456/);
  assert.ok(!html.includes('<unsafe>'));
  context.d.beforeEvaluation=null;context.d.status='stopped';
  assert.match(vm.runInContext('buildComparison(d, result)',context),/ended before it scored/);
  context.d.beforeStatus='outside-search';
  assert.match(vm.runInContext('buildComparison(d, result)',context),/outside the selected search constraints/);
});

test('unlock recommendations stay outside the draft and kept plans', () => {
  const {context, workers, click} = fixture();
  context.goalFor=()=>({goals:['damage'],actionId:42,enemyId:3,requirements:{element:'Fire',minHp:900,survive:true},debuffOutcome:'landed'});
  const before = JSON.stringify({draft: context.draft, plans: context.plans});
  click({id: 'find-unlocks'});
  const worker = workers.at(-1);
  assert.equal(worker.message.mode, 'unlocks');
  assert.equal(worker.message.options.actionId,42);assert.equal(worker.message.options.debuffOutcome,'landed');
  assert.deepEqual(worker.message.options.requirements,{element:'Fire',minHp:900,survive:true});
  assert.equal(JSON.stringify(worker.message.build), JSON.stringify(context.draft));
  worker.onmessage({data: {id: worker.message.id, type: 'result', result: {results: [{required: 95}], checked: 1, total: 1}}});
  assert.equal(context.ui.unlocks.results[0].required, 95);
  assert.equal(JSON.stringify({draft: context.draft, plans: context.plans}), before);
});

test('worker startup and message failures release single and unlock controls and scheduled timers',()=>{
  for(const path of ['single','unlocks'])for(const phase of ['constructor','postMessage']){
    const f=fixture();
    f.context.Worker=class{
      constructor(){if(phase==='constructor')throw Error('Cannot launch');}
      postMessage(){throw Error('Cannot send');}
      terminate(){}
    };
    if(path==='single')f.start();else f.click({id:'find-unlocks'});
    const state=path==='single'?f.context.ui.deep:f.context.ui.unlocks;
    assert.match(state.error,/Cannot (launch|send)/);assert.ok(!state.busy);assert.equal(f.timers.size,0);
  }
});

for (const [label, data] of [
  ['goal change', {change: {name: 'deep-goal', value: 'stagger', checked: true}}],
  ['explicit cancel', {click: {id: 'unlock-cancel'}}],
  ['ability edit', {click: {dataset: {pickAbility: '42'}}}],
]) test(`${label} cancels unlock work and ignores its queued result`, () => {
  const {context, workers, click, change} = fixture();
  context.ui.openSlot = 'skill:0';
  click({id: 'find-unlocks'});
  const worker = workers.at(-1);
  if (data.change) change(data.change); else click(data.click);
  assert.equal(worker.terminated, true);
  assert.equal(context.ui.unlocks, null);
  worker.onmessage({data: {id: worker.message.id, type: 'result', result: {results: [{required: 95}]}}});
  assert.equal(context.ui.unlocks, null);
});

test('ability replacement frees its slot before checking AP and transfers its pin', () => {
  const {context, click} = fixture();
  context.ui.openSlot = 'skill:0';
  context.draft.equippedSkillIds = [10, 20, 30, 40, 50, 60, 70, 80];
  context.draft.locks.skillIds = [10, 20];
  context.canEquip = (id, remaining) => { assert.equal(id, 42); assert.deepEqual([...remaining], [20, 30, 40, 50, 60, 70, 80]); return ''; };
  click({dataset: {pickAbility: '42'}});
  assert.deepEqual([...context.draft.equippedSkillIds], [42, 20, 30, 40, 50, 60, 70, 80]);
  assert.deepEqual([...context.draft.locks.skillIds], [42, 20]);
});

test('emptying and filling a chosen ability slot preserves other positions and clears its pin', () => {
  const {context, click} = fixture();
  context.ui.openSlot = 'skill:0';
  context.draft.equippedSkillIds = [10, 20]; context.draft.locks.skillIds = [10];
  click({dataset: {pickAbility: '-1'}});
  assert.deepEqual([...context.draft.equippedSkillIds], [-1, 20]);
  assert.deepEqual([...context.draft.locks.skillIds], []);
  context.ui.openSlot = 'skill:7';
  click({dataset: {pickAbility: '42'}});
  assert.deepEqual([...context.draft.equippedSkillIds], [-1, 20, -1, -1, -1, -1, -1, 42]);
});

test('blocked or duplicate ability choices leave the draft intact', () => {
  const {context, click} = fixture();
  context.ui.openSlot = 'skill:0'; context.draft.equippedSkillIds = [10, 20];
  const before = JSON.stringify(context.draft);
  click({dataset: {pickAbility: '20'}});
  assert.equal(JSON.stringify(context.draft), before);
  context.canEquip = () => 'Not enough AP.';
  click({dataset: {pickAbility: '42'}});
  assert.equal(JSON.stringify(context.draft), before);
});

test('unlock search refuses a reserved draft and cannot run alongside Build', () => {
  const {context, workers, click, start} = fixture();
  context.C.validPlan = () => 'Resonance is reserved.';
  click({id: 'find-unlocks'});
  assert.equal(workers.length, 0);
  assert.match(context.ui.unlocks.error, /reserved/);
  context.C.validPlan = () => '';
  start(); click({id: 'find-unlocks'});
  assert.equal(workers.length, 1);
  assert.equal(workers[0].message.mode, 'single');
});

test('staging a party cancels unlock work before replacing the draft', () => {
  const {context, workers, click} = fixture();
  let controllerOptions;
  context.createOptimizerController = options => {controllerOptions = options; return {};};
  context.effectPlans = () => ({});
  context.partyPlans = () => ({1: {weaponId: 99}});
  context.applyPlans = () => {}; context.shareParty = () => {}; context.scrollTo = () => {};
  vm.runInContext(source.slice(source.indexOf('const optimizerController = createOptimizerController('), source.indexOf('// Copies a picture')), context);
  click({id: 'find-unlocks'});
  const worker = workers.at(-1);
  controllerOptions.stageParty([{characterId: 2}]);
  assert.equal(worker.terminated, true);
  assert.equal(context.ui.unlocks, null);
  assert.equal(context.ui.deep, null);
  assert.equal(context.ui.charId, 2);
  worker.onmessage({data: {id: worker.message.id, type: 'result', result: {results: [{required: 95}]}}});
  assert.equal(context.ui.unlocks, null);
});

for(const kind of ['message','runtime'])test(`a ${kind} error retains the last completed build and restore draft`,()=>{
  const {context,start}=fixture();
  context.applyBuildResult=(before,result)=>({draft:{...structuredClone(before),...result.equipment},dropped:[]});
  const before=JSON.stringify(context.draft),worker=start();
  worker.onmessage({data:{id:worker.message.id,type:'checkpoint',result:{results:[{equipment:{weaponId:90},evaluation:{score:12,warnings:[]}}]}}});
  if(kind==='message')worker.onmessage({data:{id:worker.message.id,type:'error',message:'Finalization failed.'}});
  else worker.onerror({message:'Finalization failed.'});
  assert.equal(context.ui.deep.error,'Finalization failed.');
  assert.equal(context.ui.deep.status,'limited');assert.equal(context.draft.weaponId,90);
  assert.equal(JSON.stringify(context.ui.deep.before),before);assert.equal(worker.terminated,true);
  assert.match(context.ui.deep.results[0].evaluation.warnings.at(-1),/best completed legal build/);
});

test('handing a picked character build to the party carries the current ordered kit and its matching command route',()=>{
  const {context,start,click}=fixture(), handed=[];
  context.ui.charId=1003;
  context.go=fn=>fn();context.scrollTo=()=>{};
  context.optimizerController.includeCharacter=(id,build)=>{handed.push({id,build});return true;};
  const kit={visionId:120,weaponId:11,armorId:21,accessoryIds:[31,32],equippedSkillIds:[9,8]};
  context.index={skills:new Map([[7,{id:7}], [18,{id:18,parameterVariationType:'Decrease',parameterType:'HitPoint',targetRelation:'Enemies',dmgType:'Magic',mag:25}]]),masterSkills:new Map()};
  context.CompanionPassives={buildSkillEligibility:()=>({eligible:true,reasons:[]})};
  context.C.isOrdinaryAttack=()=>true;
  context.learnedFor=()=>({freeActiveIds:[7,18]});
  context.applyBuildResult=()=>({draft:{...kit,locks:core.emptyLocks(2)},dropped:[]});
  const worker=start();
  const turn={recipeLabel:'Dualcast',recipe:{kind:'leaf',skillId:7}};
  worker.onmessage({data:{id:worker.message.id,type:'result',result:{results:[{visionId:120,equipment:kit,evaluation:{skillId:7,equippedSkillIds:[9,8],turn}}]}}});
  click({dataset:{planEffects:'1003'}});
  assert.equal(handed[0].id,1003);
  assert.deepEqual(JSON.parse(JSON.stringify(handed[0].build)),{...kit,actionId:7,actionRoute:{skillId:7,equippedSkillIds:[9,8],turn}});
  context.draft.equippedSkillIds=[8,-1,9];context.goalFor=()=>({actionId:18,enemyId:'general'});
  click({dataset:{planEffects:'1003'}});
  assert.equal(handed[1].build.actionRoute,undefined);
  assert.equal(handed[1].build.actionId,18);
  assert.deepEqual([...handed[1].build.equippedSkillIds],[8,-1,9]);
  assert.deepEqual(context.plans,{});
});


test('editing a kept setup from Team Builder restores its gear even when the same character has another unsent draft',()=>{
  const {context,change,click}=fixture(),id=1004;
  context.ui.charId=id;context.view='party';
  context.recruited=()=>[{id}];
  context.document.querySelector=()=>null;
  context.retainedLocks=(previous,next)=>core.emptyLocks(next.accessoryIds.length);
  context.go=fn=>fn();context.scrollTo=()=>{};
  const kit={visionId:321,weaponId:654,armorId:-1,accessoryIds:[-1],equippedSkillIds:[19,-1,9]};
  const route={skillId:19,equippedSkillIds:[19,-1,9],turn:{recipeLabel:'Selected sequence'}};
  context.optimizerController.getFixedBuild=()=>structuredClone({...kit,actionId:19,actionRoute:route});
  context.snapshot.characters=[{id,equipment:{weaponId:-1,armorId:-1,accessoryIds:[-1],visionId:-1}}];
  context.index={skills:new Map([[19,{id:19}]]),masterSkills:new Map()};
  context.withAbilities=build=>structuredClone(build);
  vm.runInContext(source.slice(source.indexOf('function setDraft('),source.indexOf('// ---------- shared bits')),context);
  let handoff;
  context.optimizerController.includeCharacter=(_,build)=>{handoff=build;return true;};
  change({id:'edit-character-effects',value:id,dataset:{}});
  assert.equal(context.draft.weaponId,654);
  assert.deepEqual([...context.draft.equippedSkillIds],kit.equippedSkillIds);
  click({dataset:{planEffects:String(id)}});
  assert.deepEqual(JSON.parse(JSON.stringify(handoff.actionRoute)),route);
});
test('an absent character draft cannot hand off a build',()=>{
  const {context,click}=fixture();
  context.draft=null; context.optimizerController.includeCharacter=()=>assert.fail('no selected build');
  click({dataset:{planEffects:'1'}});
  assert.equal(context.view,'characters');
});

test('ordinary roster navigation restores the held build, pins and command; explicit staging selects its supplied build',async()=>{
  const {context,click}=fixture(), abilities=await import('../docs/abilities.js');
  const bare={weaponId:-1,armorId:-1,accessoryIds:[-1,-1],visionId:-1,equippedSkillIds:[]};
  const held={...bare,accessoryIds:[12096,-1],actionId:401010,locks:{...core.emptyLocks(2),accessories:[true,false]}};
  context.snapshot.characters=[1001,1003].map(id=>({id,equipment:bare}));
  context.ui.charId=1001; context.plans[1001]=bare;
  context.optimizerController.getFixedBuild=id=>id===1001?structuredClone(held):null;
  context.withAbilities=abilities.withAbilities; context.retainedLocks=abilities.retainedLocks;
  context.go=fn=>fn();
  vm.runInContext(source.slice(source.indexOf('function setDraft('),source.indexOf('// ---------- shared bits')),context);
  click({dataset:{char:'1003'}}); click({dataset:{char:'1001'}});
  assert.equal(context.draft.accessoryIds[0],12096);
  assert.equal(context.draft.recommendedActionId,401010);
  assert.equal(context.draft.locks.accessories[0],true);
  context.staged={...bare,weaponId:111};
  vm.runInContext('setDraft(staged)',context);
  assert.equal(context.draft.weaponId,111); assert.equal(context.draft.recommendedActionId,undefined);
});

test('a saved command route, a legacy recommendation and an unaffordable requested action use their own fixed loadout',async()=>{
  const {context,click}=fixture(),abilities=await import('../docs/abilities.js'),catalog=require('../docs/data/catalog.json');
  const P=require('../docs/passives.js'),id=1008,meteor=220350,kit={visionId:-1,weaponId:10890,armorId:-1,accessoryIds:[-1,-1],equippedSkillIds:[],locks:core.emptyLocks(2)};
  context.catalog=catalog; context.ui.charId=id;
  context.index=Object.fromEntries(['skills','masterSkills','effects','passives'].map(key=>[key,new Map((catalog[key]||[]).map(row=>[row.id,row]))]));
  context.name=(key,skillId)=>context.index[key].get(skillId)?.name ?? String(skillId);
  context.validateAbilities=abilities.validateAbilities; context.CompanionPassives=P;
  context.learnedFor=()=>({freeActiveIds:[220070,220110],learnedActiveIds:[meteor],skillBudget:0,maxSkillSlots:8});
  const turn={recipeLabel:'Blizzaga',leaves:[{skillId:220070}],steps:[{skillId:220070}],mp:44};
  const result={visionId:-1,equipment:kit,evaluation:{skillId:220070,equippedSkillIds:[],turn}};
  const kept=abilities.applyBuildResult(kit,result,context.learnedFor,context.index).draft;
  assert.equal(abilities.sameDraft(kept,kit),false);
  const submitted=[],errors=[];
  context.go=fn=>fn();context.scrollTo=()=>{};context.toast=message=>errors.push(message);
  context.optimizerController.includeCharacter=(_,build)=>{submitted.push(structuredClone(build));return true;};
  context.draft=JSON.parse(JSON.stringify(kept)); click({dataset:{planEffects:String(id)}});
  assert.equal(submitted.at(-1).actionRoute.turn.leaves[0].skillId,220070);
  delete context.draft.actionRoute; click({dataset:{planEffects:String(id)}});
  assert.equal(submitted.at(-1).actionId,220070); assert.equal(submitted.at(-1).actionRoute,undefined);
  context.goalFor=()=>({actionId:meteor});click({dataset:{planEffects:String(id)}});
  assert.match(errors.at(-1),/grants Meteor/);
  context.draft.equippedSkillIds=[meteor];click({dataset:{planEffects:String(id)}});
  assert.match(errors.at(-1),/Meteor: Not enough AP/);
  assert.equal(submitted.length,2);
});

test('the compact character selector and desktop portraits wait for a running Build, then reset its result and open that character’s draft',()=>{
  const {context,change,click,start}=fixture();
  const switched=[],messages=[];
  context.go=update=>update();
  context.toast=message=>messages.push(message);
  context.setDraft=()=>switched.push(context.ui.charId);
  const worker=start();
  change({id:'build-character',value:'1008'});
  click({dataset:{char:'1005'}});
  assert.equal(worker.terminated,undefined);
  assert.equal(context.ui.deep.busy,true);
  assert.equal(context.ui.charId,1);
  assert.equal(messages.length,2); assert.match(messages[0],/still running/);
  worker.onmessage({data:{id:worker.message.id,type:'result',result:{results:[],current:null}}});
  change({id:'build-character',value:'1008'});
  assert.equal(context.ui.deep,null);
  assert.equal(context.ui.perspective,1008);
  click({dataset:{char:'1005'}});
  assert.equal(context.ui.perspective,1005);
  change({id:'build-character',value:'1005'});
  assert.deepEqual(switched,[1008,1005]);
});

test('loadout edits and outside equip requests wait for a running Build instead of discarding its best result', () => {
  const {context, start, click} = fixture(), messages = [];
  context.toast = message => messages.push(message);
  context.applyBuildResult = (before, result) => ({draft: {...before, ...result.equipment}, dropped: []});
  context.hasSave = () => true; context.recruited = () => [{id: 1}];
  const before = JSON.stringify(context.draft), worker = start();
  worker.onmessage({data: {id: worker.message.id, type: 'checkpoint', result: {results: [{equipment: {weaponId: 90}, evaluation: {score: 5}}]}}});
  for (const dataset of [{lock: 'weapon'}, {openSlot: 'armor'}, {pickSlot: 'weapon', id: '-1'}, {pickAbility: '42'},
    {finderEquip: '77', finderSlot: 'weapon', finderChar: '1'}, {characterFor: '9'}, {plan: '100'}]) click({dataset});
  click({id: 'workspace-transfer'});
  assert.equal(messages.length, 8);
  assert.ok(messages.every(message => /still running/.test(message)));
  assert.equal(worker.terminated, undefined);
  assert.equal(context.ui.deep.busy, true);
  assert.equal(context.ui.openSlot, undefined);
  assert.equal(JSON.stringify(context.draft), before);
  click({id: 'deep-cancel'});
  assert.equal(context.draft.weaponId, 90);
  assert.equal(context.ui.deep.status, 'stopped');
});

test('a running party search keeps its encounter and members until the player stops it', () => {
  const {context, click, change} = fixture(), messages = [];
  context.toast = message => messages.push(message);
  context.go = update => update(); context.scrollTo = () => {};
  let against = 'enemy', included = 0;
  Object.assign(context.optimizerController, {isBusy: () => true, against: () => against, setAgainst: () => assert.fail('search kept'),
    includeCharacter: () => { included++; return true; }});
  context.ui.enemyId = 5; context.view = 'bosses';
  click({dataset: {partyFor: '6'}});
  assert.equal(context.ui.enemyId, 5); assert.equal(context.view, 'party');
  change({id: 'next-enemy', value: '7'});
  assert.equal(context.ui.enemyId, 5);
  click({dataset: {planEffects: '1'}});
  assert.equal(included, 0);
  assert.equal(messages.length, 3);
  assert.ok(messages.every(message => /party search is still running/.test(message)));
});
