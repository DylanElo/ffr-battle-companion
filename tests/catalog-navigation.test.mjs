import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {description, h} from '../docs/build-details.js';
import {encounterSummary, statusName} from '../docs/encounter-ui.js';
import {buildFinderIndex} from '../docs/catalog-finder.js';

const require = createRequire(import.meta.url);
const catalog = require('../docs/data/catalog.json');
const core = require('../docs/core.js');
const index = Object.fromEntries(['characters','visions','enemies','skills','passives','effects','masterSkills']
  .map(key => [key,new Map(catalog[key].map(row => [row.id,row]))]));
const app = readFileSync(new URL('../docs/app.js',import.meta.url),'utf8');
function browserState() {
  const owned = {id:13027,awakeningPoints:0,sync:[{characterId:1008,points:0}]};
  const ui = {perspective:1008,ownedOnly:true,kitQ:''};
  const ctx = vm.createContext({C:core,catalog,index,ui,h,description,view:'finder',scrollTo(){},hasSave:()=>true,
    owned:id=>id===owned.id ? owned : null, name:(key,id)=>index[key].get(id)?.name,
    visionFace:()=>'',kit:()=>''});
  for (const [start,end] of [['function inspectBoss','const enemyRes'],['// Everything a Resonance can grant','function resonances()'],
    ['function resonances()','function kit(v)']]) vm.runInContext(app.slice(app.indexOf(start),app.indexOf(end)),ctx);
  return {ui, owned, run:code=>vm.runInContext(code,ctx)};
}

test('Resonance search covers every unlock, and Only mine limits membership',()=>{
  const {ui,run}=browserState();
  const matches=()=>Array.from(run('resonances()').matchAll(/data-kit="(\d+)"/g),m=>Number(m[1]));
  assert.deepEqual(matches(),[13027]);
  // Locked Awakening and Sync rewards still match: the search answers which Resonance offers an ability.
  for (const q of ['blizzard','meteor','Arcane Reclamation']) { ui.kitQ=q; assert.deepEqual(matches(),[13027],q); }
  ui.ownedOnly=false; ui.kitQ='meteor'; assert.ok(matches().length>1);
  assert.match(run('resonances()'),/data-find-effects/);
});

test('deep links clear conflicting filters and preserve filters that include the destination',()=>{
  const {ui,run}=browserState();
  ui.enemyQ='Fire Hydra'; ui.bossOnly=true;run('inspectBoss(4023)');
  assert.equal(ui.bossId,4023); assert.equal(ui.enemyQ,''); assert.equal(ui.bossOnly,true);
  ui.enemyQ='omega';run('inspectBoss(4023)'); assert.equal(ui.enemyQ,'omega');
  run(`inspectBoss(${catalog.enemies.find(e=>!e.isBoss).id})`); assert.equal(ui.bossOnly,false);
  ui.kitQ='Victoria'; ui.ownedOnly=true; run('showResonance(13120)');
  assert.equal(ui.kitId,13120); assert.equal(ui.kitQ,''); assert.equal(ui.ownedOnly,false);
  ui.kitQ='tidus'; run('showResonance(13120)'); assert.equal(ui.kitQ,'tidus');
});

test('boss status threats, protective gear, and resistance use the same player-facing status names',()=>{
  const bossThreat = {statusThreats:[{skillName:'Incineration Sphere',status:'AttackDown'}],
    statusGear:[{name:'Protective gear',statuses:['Paralyzation','Charme']}]};
  const html=encounterSummary({enemyName:'Omega',incomingMode:'boss',bossThreat,resistedDebuffs:{MindDown:30}});
  assert.match(html,/Incineration Sphere \(Debrave\)/); assert.match(html,/Protective gear \(Paralysis, Charm\)/);
  assert.match(html,/Deshell 30/); assert.equal(statusName('DeffenceDown'),'Deprotect');
  assert.equal(statusName('Stoned'),'Petrify'); assert.equal(statusName('Gravide'),'Gravity');
  assert.equal(statusName('Poison'),'Poison');
});

test('Finder shows and searches the player-facing basis for ratio, resource and gil abilities',()=>{
  const {entries}=buildFinderIndex(catalog,core);
  for(const [name,basis] of [['First Aid','Percentage of target’s max HP'],['Gravity','Percentage of target’s current HP'],
    ['Gil Toss','Gil spent'],['Glücksschmied','Good Luck'],['Syphon','MP drain']]){
    const entry=entries.find(row=>row.kind==='ability' && row.name===name);
    assert.equal(entry.subLabel,'Ability · '+basis);
    assert.ok(entry.searchText.includes(basis.toLowerCase()));
  }
});

test('every Awakening and Sync reward reads as an ability, a Spirit or a permanent stat gain',async()=>{
  const {parameterReward}=await import('../docs/unlock-ui.js');
  const ctx=vm.createContext({index,description,parameterReward,globalThis:{CompanionStats:require('../docs/stats.js')},
    name:(key,id)=>index[key].get(Number(id))?.name ?? `Unknown #${id}`});
  vm.runInContext(app.slice(app.indexOf('const GRANT_TABLES'),app.indexOf('const perspectivePicker'))+';this.grantName=grantName;this.grantDesc=grantDesc;',ctx);
  const rows=catalog.visions.flatMap(v=>core.mastery(v,null,1001).rows);
  for(const row of rows)assert.doesNotMatch(ctx.grantName(row),/BaseParameter|MasterSkill|#\d/,JSON.stringify(row));
  assert.equal(ctx.grantName({type:'BaseParameter',id:8,value:10}),'+10 MDEF (permanent)');
  assert.equal(ctx.grantName({type:'BaseParameter',id:11,value:8}),'+8 AP budget (permanent)');
  const spirit=rows.find(row=>row.type==='MasterSkill');
  assert.match(ctx.grantName(spirit),/^Spirit of /); assert.ok(ctx.grantDesc(spirit).length>0);
  assert.equal(ctx.grantDesc({type:'BaseParameter',id:8,value:10}),'');
});
