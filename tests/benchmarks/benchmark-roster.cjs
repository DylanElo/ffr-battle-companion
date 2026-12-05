// Opt-in endgame roster benchmark. Run with --help for inputs and examples.
if(process.env.NODE_TEST_CONTEXT)return;
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const crypto=require('node:crypto');
const {pathToFileURL}=require('node:url');
const {parseArgs}=require('node:util');

const {values}=parseArgs({options:{
  mode:{type:'string',default:'auto'},engine:{type:'string',default:path.resolve(__dirname,'../../docs')},
  snapshot:{type:'string'},controls:{type:'string',default:path.join(__dirname,'omega-hand-controls.json')},output:{type:'string'},ids:{type:'string'},
  'limit-ms':{type:'string',default:'120000'},'fail-on-loss':{type:'boolean'},help:{type:'boolean'}
}});
if(values.help || process.argv.length===2){
  console.log('node tests/benchmarks/benchmark-roster.cjs --mode auto --output <directory> [--snapshot file] [--ids 1001,1002] [--limit-ms 120000]');
  console.log('node tests/benchmarks/benchmark-roster.cjs --mode hand --output <directory> [--controls file] [--snapshot file]');
  console.log('Use --mode pool for a fixed-Vision, time-independent comparison on the hand equipment plus three ordinary accessories. Use --mode report after the auto and hand runs to write a Markdown side-by-side. Add --fail-on-loss for a nonzero exit status when a hand build wins.');
  console.log('Hand JSON maps each character ID to {visionId,weaponId,armorId,accessoryIds,equippedSkillIds,actionId?}.');
  console.log('The default fixture uses one of each stock item, all mastered Visions and all level-99 hosts with empty gear. Both modes run five rounds of solo Damage against Expert Omega, boss incoming, debuffs landed, no assumed effects.');
  return;
}
if(!values.output || !['auto','hand','pool','report'].includes(values.mode))throw Error('Supply a supported mode and --output. See --help.');
const docs=path.resolve(values.engine),load=name=>require(path.join(docs,name));
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const catalog={...load('data/catalog.json'),skillRules:load('skill-rules.json')};
const Core=load('core.js'),Battle=load('battle.js'),Stats=load('stats.js'),Search=load('search.js');
const hash=data=>crypto.createHash('sha256').update(data).digest('hex');
function endgameSnapshot(){
  const characters=catalog.characters.map(host=>{
    const native=catalog.skills.find(s=>s.attr==='Fight' && (s.hasUnit===host.name || s.hasUnit?.toLowerCase()===host.levelTable.replace('DT_UnitLevelParameter','').toLowerCase()));
    if(!native)throw Error('No native attack found for '+host.name);
    const experience=catalog.statGrowth[host.levelParamId].rows.filter(r=>r.level<=99).reduce((sum,r)=>sum+r.requiredExperience,0);
    return {id:host.id,experience,usable:true,joinStatus:'Join',activeSkillIds:[native.id],baseParameters:[],
      equippedSkillIds:Array(8).fill(-1),equipment:{visionId:-1,weaponId:-1,armorId:-1,accessoryIds:[-1,-1]}};
  });
  return {characters,inventory:catalog.equipment.map(e=>({id:e.id,quantity:1})),party:characters.slice(0,4).map(c=>c.id),
    resonances:catalog.visions.map(v=>({id:v.id,awakeningPoints:Math.max(0,...v.awakening.map(x=>x.requiredPoints)),
      sync:characters.map(c=>({characterId:c.id,points:Math.max(0,...v.synchro.map(x=>x.requiredPoints))}))})),player:{difficulty:'Expert'}};
}
const snapshot=values.snapshot?read(values.snapshot):endgameSnapshot();
const controls=['hand','pool'].includes(values.mode)?read(values.controls):{};
const options={goals:['damage'],difficulty:'Expert',rounds:5,incomingMode:'boss',debuffOutcome:'landed',
  broken:false,critical:false,mpPercent:100,assumedEffects:[],minHealers:0,minProtectors:0,maxEvaluations:5000,
  perLoadoutBudget:250,candidatesPerVision:4,characterSearchMs:Number(values['limit-ms'])};
if(![0,30000,120000].includes(options.characterSearchMs))throw Error('Use a Standard UI time limit: 0, 30000 or 120000 ms.');
const enemy=catalog.enemies.find(e=>e.id===4023);
const worker=fs.readFileSync(path.join(docs,'optimizer-worker.js'),'utf8');
const engineHash=hash(['optimizer-worker.js','battle.js','search.js','stats.js','passives.js','damage.js','core.js','boss-threat.js','mp-costs.js','skill-rules.json','data/catalog.json'].map(f=>hash(fs.readFileSync(path.join(docs,f)))).join(''));
const requested=values.ids?values.ids.split(',').map(Number):catalog.characters.map(c=>c.id);
const output=path.resolve(values.output,values.mode);
const nameIndex=new Map([...catalog.skills,...catalog.passives,...catalog.masterSkills,...catalog.visions,...catalog.equipment].map(row=>[row.id,row.name]));
async function run(host){
  const saved=snapshot.characters.find(c=>c.id===host.id),started=performance.now();
  if(!saved || !Core.joined(saved))throw Error('Unavailable host '+host.id);
  const tag={engineHash,snapshotHash:hash(JSON.stringify(snapshot)),hostId:host.id,name:host.name,mode:values.mode,enemyId:enemy.id,options};
  let equipment,evaluation,search=null;
  if(values.mode!=='hand'){
    let final;
    const context={performance,self:{postMessage(m){if(m.type==='error')throw Error(m.message);if(m.type==='result')final=m.result;}},
      importScripts(){},Companion:Core,CompanionSearch:Search,CompanionStats:Stats,CompanionPassives:load('passives.js'),CompanionBattle:Battle};
    vm.runInNewContext(worker,context);
    const available=Core.stock(snapshot,host.id,{},false);
    let workerOptions=options;
    if(values.mode==='pool'){
      const hand=controls[host.id];if(!hand)throw Error('Missing hand control for '+host.name);
      const allowed=new Set([...Core.equipmentIds(hand),12000,12021,12023]); // HP, physical attack, magical attack alternatives
      for(const id of available.keys())if(!allowed.has(id))available.delete(id);
      workerOptions={...options,visionIds:[hand.visionId],maxEvaluations:150,perLoadoutBudget:100,characterSearchMs:0};
      tag.options=workerOptions;tag.eligibleEquipment=[...available.keys()];
    }
    await context.self.onmessage({data:{id:1,mode:'single',characterId:host.id,catalog,snapshot,enemyId:enemy.id,options:workerOptions,
      available:[...available],taken:[...Core.takenVisions(snapshot,host.id,{},false)],
      baseline:{...saved.equipment,equippedSkillIds:saved.equippedSkillIds}}});
    if(!final?.results.length)throw Error('Standard returned no candidate for '+host.name);
    ({equipment,evaluation}=final.results[0]);
    search={timeLimited:final.timeLimited,approximate:final.approximate,gearEvaluations:final.gearEvaluations,visionsCompared:final.visionsCompared,
      totalVisions:final.totalVisions,reasons:final.reasons};
  }else{
    const hand=controls[host.id];
    if(!hand)throw Error('Missing hand control for '+host.name);
    const {visionId,weaponId,armorId,accessoryIds,equippedSkillIds,actionId}=hand;
    equipment={visionId,weaponId,armorId,accessoryIds};
    const model=Battle.createModel(catalog,snapshot,enemy,{...options,partySize:1,jointOptimization:true,includeSupportOptions:true,fillAbilitySlots:true});
    evaluation=model.evaluate({characterId:host.id,visionId,equipment,equippedSkillIds,fixedActionId:actionId});
    if(evaluation?.valid && (actionId && evaluation.skillId!==actionId ||
      String([...evaluation.equippedSkillIds].sort())!==String(equippedSkillIds.filter(id=>id>0).sort())))throw Error('The declared hand assignment changed.');
  }
  if(!evaluation?.valid)throw Error(evaluation?.reason || 'Invalid build');
  const why=Core.validPlan(catalog,snapshot,host.id,equipment,{},false);
  if(why)throw Error(why);
  const {validateAbilities}=await import(pathToFileURL(path.join(docs,'abilities.js')).href);
  const indexes=Object.fromEntries(['skills','passives','masterSkills'].map(kind=>[kind,new Map(catalog[kind].map(row=>[row.id,row]))]));
  const learned={...Stats.learned(catalog,snapshot,host.id,equipment.visionId),skillBudget:evaluation.skillBudget,maxSkillSlots:evaluation.maxSkillSlots};
  const issue=validateAbilities(evaluation.equippedSkillIds,learned,indexes);
  if(issue)throw Error(issue);
  const ids=Core.equipmentIds(equipment),named=id=>({id,name:nameIndex.get(id)});
  return {...tag,search,elapsedMs:Math.round(performance.now()-started),equipment,gear:ids.map(named),vision:named(equipment.visionId),
    paid:evaluation.equippedSkillIds.map(named),ap:evaluation.skillCost,apBudget:evaluation.skillBudget,action:named(evaluation.skillId),
    route:evaluation.turn?.recipeLabel,damage:evaluation.fightDamage,score:evaluation.score,remainingHp:evaluation.remainingHp,remainingMp:evaluation.remainingMp};
}
function report(){
  const rows=[],readRow=(mode,id)=>read(path.join(values.output,mode,id+'.json'));
  for(const id of requested){
    const auto=readRow('auto',id),hand=readRow('hand',id);
    if(auto.engineHash!==hand.engineHash || auto.snapshotHash!==hand.snapshotHash || auto.enemyId!==hand.enemyId ||
      JSON.stringify(auto.options)!==JSON.stringify(hand.options))throw Error('Mismatched comparison settings for '+id);
    const poolFile=path.join(values.output,'pool',id+'.json');
    const pool=fs.existsSync(poolFile)?read(poolFile):null;
    if(pool && (pool.engineHash!==hand.engineHash || pool.snapshotHash!==hand.snapshotHash || pool.enemyId!==hand.enemyId ||
      pool.options.visionIds?.[0]!==hand.equipment.visionId || !Core.equipmentIds(hand.equipment).every(id=>pool.eligibleEquipment.includes(id))))
      throw Error('Mismatched restricted comparison for '+id);
    rows.push({auto,hand,pool});
  }
  const n=x=>x.toLocaleString('en-US',{maximumFractionDigits:2});
  const lines=['# Endgame solo roster versus Expert Omega','',
    'Five rounds, damage objective, boss incoming attacks, 100% starting MP, no assumed buffs and successful nonimmune debuffs. Each character uses the same stock independently. A negative difference means a legal hand build beat Standard.','',
    '| Character | Standard damage/round | Hand damage/round | Standard minus hand | Restricted pool | Main gear checks | Time-limited search |','|---|---:|---:|---:|---:|---:|---|'];
  for(const {auto,hand,pool} of rows)lines.push('| '+[auto.name,n(auto.damage),n(hand.damage),n(auto.damage-hand.damage),pool?n(pool.damage):'—',auto.search.gearEvaluations,auto.search.timeLimited?'Yes':'No'].join(' | ')+' |');
  lines.push('','## Selected loadouts','','| Character | Build | Vision | Equipment | Paid abilities | AP | Command |','|---|---|---|---|---|---:|---|');
  for(const {auto,hand,pool} of rows)for(const row of [auto,hand,pool].filter(Boolean))lines.push('| '+[row.name,row.mode,row.vision.name || 'None',row.gear.map(x=>x.name).join(', '),
    row.paid.map(x=>x.name).join(', '),row.ap+'/'+row.apBudget,row.route || row.action.name].join(' | ')+' |');
  fs.writeFileSync(path.join(values.output,'comparison.md'),lines.join('\n')+'\n');
  if(values['fail-on-loss'] && rows.some(({auto,hand})=>auto.damage<hand.damage))process.exitCode=1;
}
(async()=>{
  if(values.mode==='report'){report();return;}
  fs.mkdirSync(output,{recursive:true});
  for(const id of requested){
    const host=catalog.characters.find(c=>c.id===id);if(!host)throw Error('Unknown host '+id);
    console.log('Starting '+values.mode+' '+host.name);
    const row=await run(host);fs.writeFileSync(path.join(output,id+'.json'),JSON.stringify(row,null,2));
    console.log(host.name+' '+row.damage+' damage/round, '+row.elapsedMs+' ms');
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
