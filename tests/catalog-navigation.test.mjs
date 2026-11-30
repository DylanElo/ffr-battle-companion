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
  const ui = {perspective:1008,rfUnlocked:true,ownedOnly:false,kitQ:'',rf:{tags:[],elements:[],calcs:[],targets:[]}};
  const ctx = vm.createContext({C:core,catalog,index,ui,h,description,view:'finder',scrollTo(){},hasSave:()=>true,
    owned:id=>id===owned.id ? owned : null, name:(key,id)=>index[key].get(id)?.name,
    filterPanel:()=>'',visionFace:()=>'',kit:()=>''});
  for (const [start,end] of [['function inspectBoss','const enemyRes'],['const filterCount','function filterPanel'],
    ['function resonances()','// Which skills give']]) vm.runInContext(app.slice(app.indexOf(start),app.indexOf(end)),ctx);
  return {ui, owned, run:code=>vm.runInContext(code,ctx)};
}

test('only unlocked limits both Resonance membership and the ability text that can match',()=>{
  const {ui,owned,run}=browserState();
  const matches=()=>Array.from(run('resonances()').matchAll(/data-kit="(\d+)"/g),m=>Number(m[1]));
  assert.deepEqual(matches(),[13027]);
  ui.kitQ='meteor'; assert.deepEqual(matches(),[]);
  ui.kitQ='blizzard'; assert.deepEqual(matches(),[13027]);
  owned.awakeningPoints=3; ui.kitQ='meteor'; assert.deepEqual(matches(),[13027]);
  ui.rfUnlocked=false; owned.awakeningPoints=0; assert.ok(matches().includes(13027));
  ui.rfUnlocked=true; ui.kitQ='Arcane Reclamation';
  assert.deepEqual(matches(),[]);
  owned.sync[0].points=10; assert.deepEqual(matches(),[13027]);
  ui.perspective=1001; assert.deepEqual(matches(),[]);
});

test('deep links clear conflicting filters and preserve filters that include the destination',()=>{
  const {ui,run}=browserState();
  ui.enemyQ='Fire Hydra'; ui.bossOnly=true;run('inspectBoss(4023)');
  assert.equal(ui.bossId,4023); assert.equal(ui.enemyQ,''); assert.equal(ui.bossOnly,true);
  ui.enemyQ='omega';run('inspectBoss(4023)'); assert.equal(ui.enemyQ,'omega');
  run(`inspectBoss(${catalog.enemies.find(e=>!e.isBoss).id})`); assert.equal(ui.bossOnly,false);
  ui.kitQ='Victoria'; ui.ownedOnly=true; ui.rf.elements=['Fire']; run('showResonance(13120)');
  assert.equal(ui.kitId,13120); assert.equal(ui.kitQ,''); assert.equal(ui.rfUnlocked,false);
  assert.equal(ui.ownedOnly,false); assert.equal(ui.rf.elements.length,0);
  ui.kitQ='tidus'; ui.rf.elements=['Water'];run('showResonance(13120)');
  assert.equal(ui.kitQ,'tidus'); assert.equal(ui.rf.elements[0],'Water');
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
