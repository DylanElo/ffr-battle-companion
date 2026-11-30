const test=require('node:test');
const assert=require('node:assert/strict');
const P=require('../docs/passives.js');
const catalog=require('../docs/data/catalog.json'),rules=require('../docs/skill-rules.json');
const skills=new Map(catalog.skills.map(skill=>[skill.id,skill]));
const arms=400650,dual=400730,double=400710,barrage=400360;
const assail={skillId:405060,targetIds:[1008]},charge={skillId:405070,targetIds:[1008]};
const faith={skillId:230110,targetIds:[1008]},deshell={skillId:230090,side:'enemy',targetIds:[1008]};
const flame={skillId:220010,kind:'attack'},blade={skillId:447400,kind:'attack'};
const routes=(actions,wrappers,options)=>P.supportCommandRoutes(actions,wrappers,skills,rules,options);
const has=(rows,ids)=>rows.find(row=>row.steps.map(s=>s.skillId).join()===ids.join());

test('independent selectors apply native attribute, damage and hierarchy rules to support choices',()=>{
  assert.deepEqual(P.supportWrappersFor(skills.get(405060),skills,rules),[arms]);
  assert.deepEqual(new Set(P.supportWrappersFor(skills.get(230110),skills,rules)),new Set([arms,dual]));
  assert.ok(P.supportSelectorAllows(double,blade.skillId,[],skills,rules));
  assert.equal(P.supportSelectorAllows(double,assail.skillId,[],skills,rules),false);
  assert.equal(P.skillEligibility(skills.get(assail.skillId),{selectorId:double},rules).eligible,false);
  assert.equal(P.supportSelectorAllows(arms,arms,[],skills,rules),false);
  assert.equal(P.supportSelectorAllows(double,406120,[arms],skills,rules),false);
  for(const id of [barrage,400660,400700,400790,401140,405120])assert.equal(P.supportSelectorAllows(id,faith.skillId,[],skills,rules),false);
});
test('a selected build needs its own wrapper and pays each selected formation and Arms once',()=>{
  assert.equal(routes([assail,charge],[]).length,2);
  const nope=routes([assail,charge],[dual,double,barrage]);
  assert.equal(nope.some(r=>r.leaves.length>1),false);
  const selected=has(routes([assail,charge],[arms]),[arms,assail.skillId,charge.skillId]);
  assert.ok(selected);assert.strictEqual(selected.steps[1].action,assail);
  assert.deepEqual(selected.steps.map(s=>s.depth),[0,1,1]);assert.equal(selected.mpCost,52);
  assert.deepEqual(selected.leaves,[assail,charge]);
});
test('ordered support, attack filler and different allies remain independent choices',()=>{
  const rainFaith={...faith,targetIds:[1001]};
  const rows=routes([faith,deshell,rainFaith,flame],[dual],{maxCandidates:32});
  assert.ok(has(rows,[dual,faith.skillId,flame.skillId]));
  assert.ok(has(rows,[dual,flame.skillId,faith.skillId]));
  assert.ok(rows.some(row=>row.leaves[0]===rainFaith && row.leaves[1]===faith));
  assert.equal(has(rows,[dual,faith.skillId,deshell.skillId]).mpCost,12);
});
test('nested native selection preserves branch ordering, cast count and costs without granting bonus turns',()=>{
  const actions=[assail,faith,deshell,flame];
  const rows=routes(actions,[arms,dual],{maxCandidates:100,scoreRoute:leaves=>new Set(leaves).size});
  const nested=rows.find(row=>row.leaves.includes(assail) && row.leaves.length===3 && new Set(row.leaves).size===3);
  assert.ok(nested);assert.equal(nested.wrapperIds.length,2);
  assert.equal(nested.mpCost,40+nested.leaves.reduce((sum,leaf)=>sum+skills.get(leaf.skillId).cost,0));
  assert.ok(rows.some(row=>row.leaves.length===4 && row.steps.filter(s=>s.skillId===dual).length===2));
  assert.ok(rows.every(r=>r.leaves.length<=4 && r.steps.filter(s=>s.skillId===arms).length<=1));
  const bounded=routes(actions,[arms,dual],{maxActions:2,maxCandidates:3});
  assert.ok(bounded.length<=actions.length+3 && bounded.every(r=>r.leaves.length<=2));
  const affordable=routes(actions,[arms,dual],{maxCandidates:1,acceptRoute:r=>r.mpCost<=12});
  assert.deepEqual(affordable.at(-1).wrapperIds,[dual]);
  assert.ok(affordable.at(-1).mpCost<=12);
});

test('an actually equipped trigger opener and a paid tactic admit only their listed formations',()=>{
  const book=catalog.equipment.find(eq=>eq.id===10590);
  const opening=P.actionGrantSources(catalog,{passiveIds:book.passiveIds});
  const [active]=P.actionGrantSources(catalog,{skillIds:[405120]});
  assert.equal(opening.length,1);assert.equal(opening[0].effectId,54225);
  assert.equal(opening[0].opening,true);assert.equal(active.opening,false);assert.equal(active.effectId,54207);
  assert.equal(active.perRound,1);assert.equal(active.duration,3);
  assert.deepEqual(active.triggerSkillIds,[405030,405060,405070,405080,405110]);
  assert.deepEqual(opening[0].triggerSkillIds,active.triggerSkillIds);
  assert.deepEqual(P.actionGrantSources(catalog,{skillIds:[401140,405090,447400]}),[]);
});
