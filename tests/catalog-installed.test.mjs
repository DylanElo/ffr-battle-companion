import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mergeInstalledCatalog } from '../docs/catalog-installed.js';
const require = createRequire(import.meta.url);
const stock = require('../docs/data/catalog.json');
const general = require('../docs/skill-rules.json');
const base = {...stock, skillRules:general};
const slot = 18001, catalogKey = 98001;

function fixture() {
  const vision = {...stock.visions[0], id:slot, portraitAvailable:false, name:'Fixture Vision'};
  const tables = {visions:[vision],skills:[],passives:[],effects:[],masterSkills:[],equipment:[],statGrowth:{},masterSkillGrants:{}};
  const baselineTables = Object.fromEntries(stock.provenance.map(row => [row.table,row.sha256]));
  return {format:'ffr-companion-installed/1',packRevision:'fixture',installedTablesSha256:'1'.repeat(64),baselineTables,
    installedVisionIds:[...stock.visions.map(v=>v.id),slot],installedSlots:{[catalogKey]:slot},tables,skillGeneral:{},warnings:[]};
}

test('a Studio Vision is exposed under its actual save slot with complete mastery', () => {
  const data = fixture();
  const result = mergeInstalledCatalog(base,data);
  assert.equal(result.visions.length, base.visions.length + 1);
  assert.equal(result.visions.find(v=>v.id===slot).portraitAvailable,false);
  assert.equal(result.visions.some(v=>v.id===catalogKey),false);
  assert.deepEqual(result.visions.at(-1).synchro, data.tables.visions[0].synchro);
  assert.equal(result.visions[0],base.visions[0]);
  assert.equal(base.visions.some(v=>v.id===slot),false);
});

test('valid changes to stock definitions and resource rules apply without mutating the base', () => {
  const data = fixture();
  data.tables.skills = [{...stock.skills[0],cost:87}];
  const rule = {SkillId:stock.skills[0].id,costType:'HP',Cost:5};
  data.skillGeneral.additionalCostData = [...general.general.additionalCostData,rule];
  const result = mergeInstalledCatalog(base,data);
  assert.equal(result.skills[0].cost,87);
  assert.notEqual(stock.skills[0].cost,87);
  assert.deepEqual(result.skillRules.general.additionalCostData.at(-1),rule);
  assert.equal(result.skillRules.selectors,base.skillRules.selectors);
});

test('rejects a stale base, missing native slot, duplicate local slot, and duplicate ability', () => {
  for (const mutate of [
    data => {data.baselineTables['Skill/DT_SkillData']='unknown';},
    data => {data.installedVisionIds.shift();},
    data => {data.installedSlots[catalogKey+1]=slot;},
    data => {data.tables.skills=[stock.skills[0],stock.skills[0]];},
  ]) {
    const data=fixture();
    mutate(data);
    assert.throws(()=>mergeInstalledCatalog(base,data),/Invalid installed catalog/);
  }
});

test('rejects a missing effect, broken level unlock, malformed mastery and an unknown battle-rule key', () => {
  for (const mutate of [
    data => {data.tables.skills=[{...stock.skills[0],effects:[999999999]}];},
    data => {const level=structuredClone(Object.values(stock.statGrowth)[0]);level.rows[0].skillIds=[999999999];data.tables.statGrowth[level.id]=level;},
    data => {data.tables.visions[0].awakening=[{level:1,requiredPoints:0,grants:[{type:'PassiveSkill',id:999999999,value:0}]}];},
    data => {data.skillGeneral.fabricatedRule=[];},
  ]) {
    const data=fixture();
    mutate(data);
    assert.throws(()=>mergeInstalledCatalog(base,data),/Invalid installed catalog/);
  }
});
test('checks the executable effect bundles of both skills and passives and accepts native empty slots', () => {
  for(const table of ['skills','passives']){
    const data=fixture(),row=stock[table][0];
    const supplied={...row, effects:[], effectBundles:[{effectId:-1}]};
    data.tables[table]=[supplied];
    assert.doesNotThrow(()=>mergeInstalledCatalog(base,data));
    for(const badId of [0,-2,999999999]){
      supplied.effectBundles=[{effectId:badId}];
      assert.throws(()=>mergeInstalledCatalog(base,data),/Invalid skill\/effect references/);
    }
  }
});
