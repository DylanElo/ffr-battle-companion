(function(root) {
  'use strict';
  // Hot in the optimizer: native enum strings repeat, so memoize.
  const cleaned=new Map(),clean=x=>{const s=String(x??'');let v=cleaned.get(s);if(v===undefined){v=s.split('::').pop();if(cleaned.size<50000)cleaned.set(s,v);}return v;};
  const joined = c => clean(c.joinStatus) === 'Join' && c.usable === true;
  const unavailableHolder = c => clean(c.joinStatus)==='Leave' || (clean(c.joinStatus)==='Join' && !joined(c));
  const equipId = n => Number.isSafeInteger(n) && (n===-1 || n>0);
  const goals = {
    physical: {label:'Physical damage', weights:{PhysicalAttack:1}},
    magic: {label:'Magic damage', weights:{MagicalAttack:1}},
    divine: {label:'Divine stat', weights:{Divine:1}},
    support: {label:'MP / magic defense', weights:{MagicalDefense:1,MagicPoint:0.2}},
    physicalTank: {label:'Physical durability', weights:{PhysicalDefense:1,HitPoint:0.02}},
    magicTank: {label:'Magic durability', weights:{MagicalDefense:1,HitPoint:0.02}},
    speed: {label:'Speed', weights:{Agility:1}}
  };
  const statLabels = {PhysicalAttack:'ATK',MagicalAttack:'MAG',PhysicalDefense:'DEF',MagicalDefense:'MDEF',HitPoint:'HP',MagicPoint:'MP',MaxHitPoint:'HP',MaxMagicPoint:'MP',Attack:'ATK',Defence:'DEF',Intelligence:'MAG',Mind:'MDEF',Agility:'SPD',Divine:'Divine'};
  function stats(items) {
    const total = {};
    for (const item of items.filter(Boolean)) for (const [key,value] of Object.entries(item.stats || {})) total[key] = (total[key] || 0) + Number(value);
    return total;
  }
  function score(item, goal) {
    // goal is a preset key ('physical') or a custom {weights} object from priorityGoal.
    const weights = goal && typeof goal === 'object' ? goal.weights : (goals[goal] || goals.physical).weights;
    return Object.entries(weights).reduce((sum,[key,weight])=>sum+(Number(item?.stats?.[key])||0)*weight,0);
  }
  const priorityStats = ['PhysicalAttack','MagicalAttack','PhysicalDefense','MagicalDefense','HitPoint','Agility','Divine','MagicPoint'];
  // Combine several stats fairly: each is scaled by the best single bonus any equipment gives,
  // so "+60 ATK" and "+60 DEF" only tie when both are equally close to their own maximum.
  function priorityGoal(catalog, keys, ratios = []) {
    const weights = {};
    keys.forEach((key, index) => {
      const top = Math.max(1, ...(catalog.equipment || []).map(e => Number(e.stats?.[key]) || 0));
      const ratio = Number(ratios[index]);
      weights[key] = (100 / top) * (Number.isFinite(ratio) && ratio > 0 ? ratio : 1);
    });
    return {weights};
  }
  function kitSkill(s){
    const mag=Number(s.mag),calc=clean(s.calcType),dir=clean(s.parameterVariationType);
    if(!Number.isFinite(mag) || mag<=0 || clean(s.parameterType)!=='HitPoint')return null;
    if(s.relation==='Friendlies' && dir==='Increase' && ['Magic','Fixed','TargetMaxHPRatio'].includes(calc))
      return {heal:true,key:calc==='Magic'?'Divine':null,power:mag};
    if(s.relation!=='Enemies' || dir!=='Decrease' || !['Physic','Magic'].includes(calc))return null;
    const ratios=(s.ratios || []).slice(0,Math.max(1,Number(s.hits)||1)).filter(r=>Number.isFinite(r) && r>0);
    return {heal:false,key:calc==='Physic'?'PhysicalAttack':clean(s.element)==='Light'?'Divine':'MagicalAttack',
      power:mag*(ratios.reduce((sum,r)=>sum+r,0)||1)};
  }
  function kitProfile(skills, nativeCharacter) {
    const roles = (nativeCharacter?.roles || []).map(clean), healer = roles.includes('Healer');
    const power = {PhysicalAttack:0,MagicalAttack:0,Divine:0}, counts = {damage:0, heal:0};
    for (const s of skills || []) {
      const skill=kitSkill(s);
      if(!skill)continue;
      counts[skill.heal?'heal':'damage']++;
      if(skill.key && (!skill.heal || healer))power[skill.key]+=skill.power;
    }
    const total=power.PhysicalAttack+power.MagicalAttack+power.Divine,base=nativeCharacter?.stats || {};
    const keys = [];
    if (total > 0) {
      for(const [key,value] of Object.entries(power))if(value>=total*.3)keys.push(key);
    } else keys.push(Number(base.Intelligence) > Number(base.Attack) ? 'MagicalAttack' : 'PhysicalAttack');
    if (roles.includes('Defender')) keys.push('PhysicalDefense', 'MagicalDefense');
    if (healer) keys.push('MagicalDefense', 'HitPoint');
    return {keys:[...new Set(keys)], physicalShare: total ? power.PhysicalAttack / total : null, damageSkills: counts.damage, healSkills: counts.heal, roles};
  }
  // How much a Resonance's unlocked skills add in the attack stats being geared for.
  // `skills` are only what the Resonance adds (the character's own abilities don't change).
  function resonanceFit(skills, keys, healer) {
    let fit = 0, attacks = 0;
    for (const s of skills || []) {
      const skill=kitSkill(s);
      if(!skill || !skill.key || !keys.includes(skill.key) || (skill.heal && !healer))continue;
      if(!skill.heal)attacks++;
      fit+=skill.power;
    }
    return {fit, attacks};
  }
  function isOrdinaryAttack(skill) {
    if(!skill)return false;
    const accuracy=Number(skill.accuracy),mag=Number(skill.mag);
    return skill.relation==='Enemies' && clean(skill.parameterVariationType)==='Decrease' && clean(skill.parameterType)==='HitPoint' &&
      skill.accuracy!==null && skill.accuracy!==undefined && Number.isFinite(accuracy) && accuracy>=0 && Number.isFinite(mag) && mag>0 &&
      ['Physic','Magic','EscapeNum','SameLevel','GoodLuck'].includes(clean(skill.calcType)) && !['FinishBlow','LimitBurst','Summon','ThrowMoney'].includes(clean(skill.attr));
  }
  function eligible(item, character, slot) {
    if (!item || !character) return false;
    const sex = clean(item.sexLimit);
    if (sex && sex !== 'None' && sex !== clean(character.sex)) return false;
    if (slot === 'weapon') return item.type === 'Weapon' && clean(item.detailType) === clean(character.weaponType);
    if (slot === 'armor') return item.type === 'Armor' && (character.armorTypes || []).map(clean).includes(clean(item.detailType));
    return slot === 'accessory' && item.type === 'Accessory';
  }
  function equipmentIds(equipment) { return [equipment?.weaponId,equipment?.armorId,...(equipment?.accessoryIds || [])].filter(id=>Number(id)>0); }
  function ownedStock(snapshot) {
    const counts=new Map(),recorded=new Set();
    for(const item of snapshot.inventory || []){
      const id=Number(item.id),quantity=Number(item.quantity);
      if(!Number.isInteger(id) || id<=0)continue;
      recorded.add(id);
      if(Number.isFinite(quantity) && quantity>0)counts.set(id,(counts.get(id)||0)+Math.floor(quantity));
    }
    // Equipped-only items are owned too; inventory rows already count total copies, including equipped gear.
    for(const person of snapshot.characters || [])if(joined(person) || unavailableHolder(person))for(const id of equipmentIds(person.equipment).map(Number))
      if(!recorded.has(id))counts.set(id,(counts.get(id)||0)+1);
    return counts;
  }
  function heldEquipment(person,plans,reserve){
    if(unavailableHolder(person))return person.equipment;
    return joined(person)?plans[person.id] || (reserve?person.equipment:null):null;
  }
  function takenVisions(snapshot,selectedId,plans={},reserve=true){
    return new Set((snapshot.characters || []).filter(c=>Number(c.id)!==Number(selectedId))
      .map(c=>Number(heldEquipment(c,plans,reserve)?.visionId)).filter(id=>id>0));
  }
  function stock(snapshot, selectedId, plans={}, reserve=true) {
    const available = ownedStock(snapshot);
    for (const character of snapshot.characters || []) {
      if (Number(character.id) === Number(selectedId)) continue;
      for (const id of equipmentIds(heldEquipment(character,plans,reserve)).map(Number))
        available.set(id,Math.max(0,(available.get(id)||0)-1));
    }
    return available;
  }
  function stockForSlot(available, build, slot, slotIndex=0) {
    const remaining=new Map(available);
    const ids=[slot==='weapon'?-1:build.weaponId,slot==='armor'?-1:build.armorId,
      ...(build.accessoryIds || []).filter((_,i)=>slot!=='accessory' || i!==slotIndex)];
    for(const id of ids.filter(id=>Number(id)>0))remaining.set(Number(id),Math.max(0,(remaining.get(Number(id))||0)-1));
    return remaining;
  }
  function candidates(catalog, character, available, slot, goal) {
    return (catalog.equipment || []).filter(item=>(available.get(item.id)||0)>0 && eligible(item,character,slot)).sort((a,b)=>score(b,goal)-score(a,goal)||a.name.localeCompare(b.name));
  }
  function recommend(catalog,snapshot,characterId,goal,plans={},reserve=true) {
    const character = catalog.characters.find(c=>c.id===Number(characterId));
    const saved = snapshot.characters.find(c=>c.id===Number(characterId));
    if (!character || !saved || !joined(saved)) throw new Error('Choose a recruited, available character.');
    const available = stock(snapshot,characterId,plans,reserve);
    const weapons = candidates(catalog,character,available,'weapon',goal);
    const armors = candidates(catalog,character,available,'armor',goal);
    const accessories = candidates(catalog,character,available,'accessory',goal);
    // Slots use disjoint native equipment categories, so independent maxima are exact for this additive objective.
    function bestItem(items,currentId) {
      const best=items[0];
      if(!best || score(best,goal)<0)return null;
      // Keep existing gear on equal scores instead of making arbitrary sidegrades.
      return items.find(item=>item.id===currentId && score(item,goal)===score(best,goal)) || best;
    }
    const vision=Number(saved.equipment.visionId);
    const keepVision=vision>0 && !takenVisions(snapshot,characterId,plans,reserve).has(vision) &&
      (snapshot.resonances || []).some(v=>Number(v.id)===vision) && (!Array.isArray(catalog.visions)||catalog.visions.some(v=>Number(v.id)===vision));
    const picks = {weaponId:bestItem(weapons,saved.equipment.weaponId)?.id || -1,armorId:bestItem(armors,saved.equipment.armorId)?.id || -1,accessoryIds:[],visionId:keepVision?vision:-1};
    for (let i=0;i<(saved.equipment.accessoryIds || []).length;i++) {
      const best = bestItem(accessories.filter(item=>(available.get(item.id)||0)>0),saved.equipment.accessoryIds[i]);
      picks.accessoryIds.push(best?.id || -1);
      if(best) available.set(best.id,available.get(best.id)-1);
    }
    return picks;
  }
  function validPlan(catalog,snapshot,id,plan,plans={},reserve=true) {
    const character = catalog.characters.find(c=>c.id===Number(id));
    const saved = snapshot.characters.find(c=>c.id===Number(id));
    if(!character || !saved || !joined(saved)) return 'Character is not available.';
    if(!plan || !Array.isArray(plan.accessoryIds) || ![plan.weaponId,plan.armorId,plan.visionId,...plan.accessoryIds].every(equipId))
      return 'Plan has invalid equipment or Resonance IDs.';
    if(plan.accessoryIds.length !== saved.equipment.accessoryIds.length) return 'Accessory slot count changed.';
    const available = stock(snapshot,id,plans,reserve);
    const slots = [['weapon',plan.weaponId],['armor',plan.armorId],...plan.accessoryIds.map(x=>['accessory',x])];
    for(const [slot,itemId] of slots) {
      if(Number(itemId)<=0) continue;
      const item = catalog.equipment.find(e=>e.id===Number(itemId));
      if(!eligible(item,character,slot)) return `Item ${itemId} is not compatible.`;
      if((available.get(Number(itemId))||0)<1) return `No unreserved copy of ${item.name}.`;
      available.set(Number(itemId),available.get(Number(itemId))-1);
    }
    if(Number(plan.visionId)>0 && !(snapshot.resonances || []).some(v=>Number(v.id)===Number(plan.visionId))) return 'Resonance is not owned.';
    if(Number(plan.visionId)>0 && Array.isArray(catalog.visions) && !catalog.visions.some(v=>Number(v.id)===Number(plan.visionId))) return 'This Resonance is missing from the active catalog. Load the installed catalog to build with it.';
    // Conservative plan rule: reserve one resonance per character; simultaneous sharing is not verified.
    if(Number(plan.visionId)>0 && takenVisions(snapshot,id,plans,reserve).has(plan.visionId)) return 'Resonance is reserved on another character.';
    return '';
  }
  function emptyLocks(accessorySlots) { return {vision:false,weapon:false,armor:false,accessories:Array(accessorySlots).fill(false),skillIds:[]}; }
  /** The build with its pins, unpinned when it has none, so builds with and without locks compare alike. */
  function withLocks(build,accessorySlots) { return {...build,locks:build.locks ?? emptyLocks(accessorySlots)}; }
  const pinned=(on,id)=>on && Number(id)>0 ? Number(id) : null;
  function lockedPieces(plan) {
    const locks=plan.locks || emptyLocks(0), equipped=new Set(plan.equippedSkillIds || []);
    return {
      visionId:pinned(locks.vision,plan.visionId),weaponId:pinned(locks.weapon,plan.weaponId),armorId:pinned(locks.armor,plan.armorId),
      accessoryIds:(plan.accessoryIds || []).filter((id,i)=>pinned(locks.accessories?.[i],id)),
      skillIds:(locks.skillIds || []).filter(id=>id>0 && equipped.has(id)),
    };
  }
  /** What the build search gets from a plan's pins: the pieces to keep, and the one Resonance to build around (null = search all owned). */
  function searchOptionsFor(plan) {
    const locks=lockedPieces(plan);
    return {locks,visionIds:locks.visionId?[locks.visionId]:null};
  }
  /** '' when the pinned pieces alone could be worn together; otherwise validPlan's reason. */
  function checkLocks(catalog,snapshot,characterId,plan,plans={},reserve=true) {
    const locks=plan.locks || emptyLocks(0), keep=(on,id)=>pinned(on,id) ?? -1;
    return validPlan(catalog,snapshot,characterId,{
      weaponId:keep(locks.weapon,plan.weaponId),armorId:keep(locks.armor,plan.armorId),visionId:keep(locks.vision,plan.visionId),
      accessoryIds:plan.accessoryIds.map((id,i)=>keep(locks.accessories?.[i],id)),
    },plans,reserve);
  }
  function mastery(vision,owned,characterId) {
    const awake = Number(owned?.awakeningPoints || 0);
    const sync = Number((owned?.sync || []).find(x=>x.characterId===Number(characterId))?.points || 0);
    const rows=[];
    for(const [kind,stages,points] of [['Awakening',vision.awakening || [],awake],['Sync',vision.synchro || [],sync]]) {
      for(const stage of stages) for(const grant of stage.grants || []) {
        const required = Number(stage.requiredPoints ?? stage.masteryPoint);
        rows.push({...grant,kind,level:stage.level,required,reached:!!owned && points>=required});
      }
    }
    return {awake,sync,rows};
  }
  function accessibleSkills(vision,owned,characterId,catalog) {
    if(!owned) return [];
    const ids = new Set(mastery(vision,owned,characterId).rows.filter(r=>r.reached && r.type==='ActiveSkill').map(r=>r.id));
    // Command/mimic membership is not proof a skill is learned; do not add baseSkillIds.
    return catalog.skills.filter(s=>ids.has(s.id));
  }
  // ---------- what each Resonance skill/passive does, for the Resonances filters ----------
  // Native effect rows name their status (AttackDown, Haste, Poison…) or carry a typed effect (Revival, Counter…).
  const STATUS_TAGS = {AttackDown:'down:ATK',IntelligenceDown:'down:MAG',DeffenceDown:'down:DEF',MindDown:'down:SPR',Slow:'down:SPD',
    AttackUp:'up:ATK',IntelligenceUp:'up:MAG',DeffenceUp:'up:DEF',MindUp:'up:SPR',Haste:'up:SPD',
    Poison:'status:Poison',Blind:'status:Blind',Sleep:'status:Sleep',Silence:'status:Silence',Paralyzation:'status:Paralysis',
    Confusion:'status:Confusion',Berserk:'status:Berserk',
    Regene:'regen',Reraise:'reraise',Reflect:'reflect',Cover:'cover',CoverAll:'cover',RoyalGuard:'cover',Taunt:'taunt'};
  const TYPE_TAGS = {Revival:'revive',CureStatusCondition:'cure',Steal:'steal',StealStatus:'steal',Counter:'counter',HateTarget:'taunt',
    BreakDamageVariation:'stagger-up',CriticalRateVariation:'crit-up',AddElementWhenNoneElement:'imbue',AddElement:'imbue'};
  // Who an effect lands on: SkillTarget follows the skill; Self/Group/Random are explicit on the effect.
  function targetsOf(target, relation) {
    const t = clean(target), enemies = clean(relation) !== 'Friendlies';
    if (enemies) return t === 'Single' ? ['enemy'] : t === 'Random' ? ['random'] : t === 'SingleAndGroup' ? ['enemy','enemies'] : t === 'Self' ? ['self'] : ['enemies'];
    return t === 'Self' ? ['self'] : t === 'Single' ? ['ally'] : ['allies'];
  }
  function skillFacts(item, effectsById, passive) {
    const facts = [], calc = clean(item.calcType), element = clean(item.element);
    const skillTargets = passive ? ['self'] : targetsOf(item.target, item.relation);
    const add = (tag, targets) => { for (const target of targets) facts.push({tag, target, calc: calc in {Physic:1,Magic:1} ? calc : null, element: element !== 'None' && element ? element : null, id: item.id, passive}); };
    if (!passive && Number(item.mag) > 0 && clean(item.parameterType) === 'HitPoint') {
      const dir = clean(item.parameterVariationType);
      if (item.relation === 'Enemies' && dir === 'Decrease') add('damage', skillTargets);
      if (item.relation === 'Friendlies' && dir === 'Increase') add('heal', skillTargets);
    }
    for (const bundle of item.effectBundles || []) {
      const effect = effectsById.get(Number(bundle.effectId));
      if (!effect) continue;
      let tag = STATUS_TAGS[clean(effect.status)] || TYPE_TAGS[clean(effect.type)];
      if (!tag) continue;
      const kind = clean(bundle.TargetType);
      // Passive effect rows all say Self; passive debuffs/statuses ("Deprotect Opener", "Add Slow") land on enemies.
      const hostile = tag.startsWith('down:') || tag.startsWith('status:');
      const targets = passive ? [hostile ? 'enemy' : 'self'] : kind === 'SkillTarget' ? skillTargets : kind === 'Self' ? ['self']
        : targetsOf(kind === 'Group' ? 'Group' : kind, bundle.targetRelation);
      // Curing an enemy removes its buffs: that's Dispel, not a cure.
      if (tag === 'cure' && targets.every(t => ['enemy', 'enemies', 'random'].includes(t))) tag = 'dispel';
      add(tag, targets);
    }
    return facts;
  }
  const factsCache = new WeakMap();
  // Every fact a Resonance offers, with where it unlocks: {kind:'Awakening'|'Sync', required} or null (finisher/base kit).
  function resonanceFacts(catalog, vision) {
    let entry = factsCache.get(catalog);
    if (!entry) {
      entry = {
        facts: new Map(),
        effects: new Map((catalog.effects || []).map(e => [e.id, e])),
        skills: new Map((catalog.skills || []).map(s => [s.id, s])),
        passives: new Map((catalog.passives || []).map(p => [p.id, p])),
      };
      factsCache.set(catalog, entry);
    }
    if (entry.facts.has(vision.id)) return entry.facts.get(vision.id);
    const { effects, skills, passives } = entry;
    const unlock = new Map();
    for (const [kind, stages] of [['Awakening', vision.awakening || []], ['Sync', vision.synchro || []]])
      for (const stage of stages) for (const g of stage.grants || []) if (!unlock.has(g.id)) unlock.set(g.id, {kind, required: Number(stage.requiredPoints ?? stage.masteryPoint)});
    const ids = new Set([vision.finishBlow, ...(vision.skillIds || []), ...(vision.passiveIds || []), ...unlock.keys()]);
    const facts = [];
    for (const id of ids) {
      const item = skills.get(id) || passives.get(id);
      if (!item) continue;
      for (const f of skillFacts(item, effects, !skills.has(id))) facts.push({...f, finisher: id === vision.finishBlow, unlock: unlock.get(id) || null});
    }
    entry.facts.set(vision.id, facts);
    return facts;
  }
  // A Resonance matches when every chosen effect is offered by some fact that also fits the chosen targets,
  // damage types and elements. With no effects chosen, those other filters apply to its damage skills.
  function matchFacts(facts, filter) {
    const fits = f => (!filter.targets?.length || filter.targets.includes(f.target))
      && (!filter.calcs?.length || filter.calcs.includes(f.calc))
      && (!filter.elements?.length || filter.elements.includes(f.element));
    const wanted = filter.tags?.length ? filter.tags : (filter.targets?.length || filter.calcs?.length || filter.elements?.length ? ['damage'] : []);
    const hits = [];
    for (const tag of wanted) {
      const found = facts.filter(f => f.tag === tag && fits(f));
      if (!found.length) return null;
      hits.push(...found);
    }
    return hits;
  }

  function encounterOptions(catalog,snapshot,enemy,characterId) {
    const weaknesses = Object.entries(enemy.resistances || {}).filter(([,r])=>clean(r)==='Weakness').map(([e])=>clean(e));
    const bad = Object.entries(enemy.resistances || {}).filter(([,r])=>/Resist|Absorb|Null|Invalid|Halved/.test(clean(r))).map(([e])=>clean(e));
    return catalog.visions.filter(v=>snapshot.resonances.some(o=>o.id===v.id)).map(v=>{
      const owned=snapshot.resonances.find(o=>o.id===v.id);
      const skills=accessibleSkills(v,owned,characterId,catalog);
      const matches=skills.filter(s=>weaknesses.includes(clean(s.element)) && Number(s.mag)>0 && s.relation==='Enemies');
      const risky=skills.filter(s=>bad.includes(clean(s.element)) && Number(s.mag)>0);
      return {vision:v,skills,matches,risky,weaknesses};
    }).sort((a,b)=>b.matches.length-a.matches.length || a.vision.name.localeCompare(b.vision.name));
  }
  const GOAL_IDS=['damage','stagger','limit','durability','healing','protection'];
  function normalizeGoal(raw,bossIds=[]) {
    const goals=GOAL_IDS.filter(g=>Array.isArray(raw?.goals)&&raw.goals.includes(g));
    const dmg=Math.trunc(Number(raw?.incomingDamage));
    const actionId=Number(raw?.actionId),minHp=Math.trunc(Number(raw?.requirements?.minHp));
    const element=raw?.requirements?.element;
    return {goals:goals.length?goals:['damage'],enemyId:raw?.enemyId!=='general'&&bossIds.includes(Number(raw?.enemyId))?Number(raw.enemyId):'general',
      assumedEffects:[...new Set((Array.isArray(raw?.assumedEffects)?raw.assumedEffects:[]).filter(key=>typeof key==='string' && /^[A-Za-z][A-Za-z0-9_]*$/.test(key)))],
      debuffOutcome:raw?.debuffOutcome==='landed'?'landed':'guaranteed',
      incomingMode:raw?.incomingMode==='fixed' || (raw?.incomingMode!=='boss' && dmg>0)?'fixed':'boss',
      incomingDamage:Number.isFinite(dmg)?Math.max(0,Math.min(99999999,dmg)):0,incomingType:raw?.incomingType==='Magic'?'Magic':'Physic',
      actionId:Number.isSafeInteger(actionId)&&actionId>0?actionId:0,
      requirements:{minHp:Number.isFinite(minHp)?Math.max(0,Math.min(99999999,minHp)):0,survive:raw?.requirements?.survive===true,
        element:['None','Fire','Ice','Thunder','Water','Wind','Earth','Light','Dark'].includes(element)?element:''}};
  }
  const api={normalizeGoal,isOrdinaryAttack,clean,joined,unavailableHolder,equipId,takenVisions,goals,statLabels,stats,score,priorityStats,priorityGoal,kitProfile,resonanceFit,skillFacts,resonanceFacts,matchFacts,eligible,equipmentIds,ownedStock,stock,stockForSlot,candidates,recommend,validPlan,emptyLocks,withLocks,lockedPieces,searchOptionsFor,checkLocks,mastery,accessibleSkills,encounterOptions};
  if(typeof module!=='undefined') module.exports=api;
  else root.Companion=api;
})(typeof globalThis!=='undefined'?globalThis:this);
