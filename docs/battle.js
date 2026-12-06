/* Owned-build evaluator. Native arithmetic lives in damage.js; supported effects in passives.js. */
(function(root){
  'use strict';
  const C=typeof module!=='undefined'?require('./core.js'):root.Companion;
  const P=typeof module!=='undefined'?require('./passives.js'):root.CompanionPassives;
  const D=typeof module!=='undefined'?require('./damage.js'):root.NativeDamage;
  const S=typeof module!=='undefined'?require('./stats.js'):root.CompanionStats;
  const Boss=typeof module!=='undefined'?require('./boss-threat.js'):root.CompanionBossThreat;
  const M=typeof module!=='undefined'?require('./mp-costs.js'):root.CompanionMpCosts;
  const clean=C.clean,unique=values=>[...new Set(values.filter(x=>Number(x)>0).map(Number))];
  const number=(value,fallback=0)=>Number.isFinite(Number(value))?Number(value):fallback;
  const isAttack=C.isOrdinaryAttack;
  // Native damage cap getter: 9999, or 99999 with a DamageLimitBreak effect (FFRS-Win64-Shipping.exe, file offset 0x5147360).
  const DAMAGE_CAP=9999,RAISED_DAMAGE_CAP=99999;
  // Turn modifiers with special command handling. Magic Boost's own damage effect (12911) is native; its 1.5x MP cost is applied here.
  const ARMS_AKIMBO=400650,DUALCAST=400730,MAGIC_BOOST=400660,MAGIC_BOOST_EFFECT=12911;
  // Limit Bursts: the 100-gauge one comes with the character; bigger ones once learned (saved activeSkillIdList).
  // Native skill rows name their owner; Archwitch Fina's rows say Darkfina.
  const LB_OWNER_ALIASES={Darkfina:1006},LB_PARAMETER=4;
  // Installed DT_BtlUnitAIParameter fightSkillId; native initialization copies this to owner+0x508.
  const NORMAL_ATTACK_IDS={1001:401010,1002:402010,1003:403010,1004:404010,1005:405010,1006:408010,1007:406010,1008:407010};
  const LB_CHARGE_IDS=[1000,1031],LB_EXTRA_IDS=[1004,1280,1338];
  const isGambleSkill=skill=>(skill?.effectBundles || []).some(bundle=>Number(bundle.effectId)===13201 && clean(bundle.TargetType)==='Self' && clean(bundle.activeSkillAddTiming)==='BeforeDamageCalculation');
  const allyTarget=target=>['Single','Group','All'].includes(clean(target));
  const isHealing=skill=>skill && skill.relation==='Friendlies' && allyTarget(skill.target) && clean(skill.defaultTargetState)!=='Dead' &&
    ['Increase','RatioIncrease'].includes(clean(skill.parameterVariationType)) && clean(skill.parameterType)==='HitPoint' &&
    ['Magic','Fixed','TargetMaxHPRatio'].includes(clean(skill.calcType)) && number(skill.mag)>0;
  const guaranteed=effect=>number(effect.probability ?? effect.prob,100)===100 && number(effect.activationProbability,100)===100;
  // Capacity of one available ordinary command. It is never credited as healing or mitigation during an attack.
  function roleCapacity(action,targetHps){
    if(!action || !targetHps.length)return 0;
    const values=targetHps.map(hp=>action.role==='healer'?
      Math.min(hp,action.hpPercent?Math.trunc(hp*action.hpPercent/100):action.amount):action.percent);
    return action.group?values.reduce((sum,value)=>sum+value,0):Math.max(...values);
  }
  const defenseSum=(stats,modifiers)=>modifiers?.dominantDefence?2*Math.max(number(stats.PhysicalDefense),number(stats.MagicalDefense)):number(stats.PhysicalDefense)+number(stats.MagicalDefense);
  const combatHits=(normal,broken,count=1)=>Array.from({length:count},(_,actionIndex)=>
    (normal.hits || [{damage:normal.damage,breakDamage:normal.breakDamage}]).map((hit,i)=>({...hit,actionIndex,element:normal.element,brokenElement:broken.element,brokenDamage:broken.hits?.[i]?.damage ?? broken.damage}))).flat();
  function knapsack(entries,budget,slots,shouldStop=()=>false){
    const states=new Map([['0:0',{cost:0,slots:0,score:0,ids:[]}]]);
    let interrupted=false;
    const stop=()=>{if(shouldStop()){interrupted=true;return true;}return false;};
    for(const item of entries){
      if(stop())break;
      if(!(item.value>0) || item.cost>budget)continue;
      const old=[...states.values()];
      for(const [index,state] of old.entries()){
        if((index&63)===0 && stop())break;
        const cost=state.cost+item.cost,count=state.slots+1;
        if(cost>budget || count>slots)continue;
        const score=state.score+item.value,key=`${cost}:${count}`,current=states.get(key);
        if(!current || score>current.score)states.set(key,{cost,slots:count,score,ids:[...state.ids,item.id]});
      }
    }
    let best=states.get('0:0');
    const keep=state=>{if(state.score>best.score || state.score===best.score && state.cost<best.cost)best=state;};
    for(const state of states.values())keep(state);
    // If candidate valuation spent the remaining time, its completed affordable
    // single choices are still available without expanding the DP further.
    if(interrupted && slots>0)for(const item of entries)if(item.value>0 && item.cost<=budget)
      keep({cost:item.cost,score:item.value,ids:[item.id]});
    return best.ids;
  }
  // Do not materialize a progress event on every hot loop iteration. A caller can opt in
  // to a single throttled stream across recipe selection, package scoring and fight sampling.
  function progressReporter(callback){
    if(typeof callback!=='function')return null;
    let last=-Infinity;
    return (stage,checked,total=null,round,totalRounds)=>{
      const now=Date.now();
      if(now-last<200)return;
      last=now;
      callback({stage,checked,total,...(round===undefined?{}:{round,totalRounds})});
    };
  }
  function createModel(catalog,snapshot,enemy,provided={}){
    if(!catalog.statGrowth || !catalog.battleRules)throw new Error('The battle catalog is missing native growth and calculation tables. Refresh game data.');
    const options={objective:'balanced',critical:false,broken:false,mpPercent:100,minHealers:0,minProtectors:0,includeSupportOptions:true,...provided};
    // Goals combine: each is the share of a bar filled per round (enemy HP, enemy stagger bar, own LB gauge),
    // so a breaker that also deals damage scores on both. Durability keeps the old balanced weighting in HP units.
    const LEGACY_GOALS={balanced:['damage','durability'],damage:['damage'],break:['stagger']};
    const goals=new Set(Array.isArray(options.goals) && options.goals.length?options.goals:LEGACY_GOALS[options.objective] || ['damage']);
    const goalKey=[...goals].sort().join('+');
    const goalScore=({damage=0,breakDamage=0,gauge=0,durability=0})=>(goals.has('damage')?damage/enemyHp:0)+(goals.has('stagger')?breakDamage/enemyBreak:0)+
      (goals.has('limit')?gauge/100:0)+(goals.has('durability')?durability/enemyHp:0);
    const indexes=Object.fromEntries(['characters','visions','skills','passives','effects','equipment','masterSkills'].map(kind=>[kind,new Map((catalog[kind]||[]).map(row=>[row.id,row]))]));
    const activeActionGrants=new Map(P.actionGrantSources(catalog,{skillIds:[...indexes.skills.keys()]}).map(source=>[source.skillId,source]));
    const repeatPassives=new Set(),commandPassives=new Set(),reflectPassives=new Set(),piercingPassives=new Set();
    for(const passive of indexes.passives.values())for(const bundle of passive.effectBundles || []){
      const effect=indexes.effects.get(Number(bundle.effectId)),type=clean(effect?.type);
      if(type==='Reflect')reflectPassives.add(passive.id);
      if(type==='ReflectPenetration')piercingPassives.add(passive.id);
      if(type==='RepeatAction')repeatPassives.add(passive.id);
      if(type==='RepeatAction' && effect.params?.[7]>0 || ['AddBaseBreakDmg','BreakDmgByProtect'].includes(type) && effect.params?.[1]>0)
        commandPassives.add(passive.id);
    }
    const debuffOutcome=options.debuffOutcome==='landed'?'landed':'guaranteed';
    const effectOptions=new Map(P.battleEffectOptions(catalog).map(source=>[source.status,source]));
    const assumedKeys=Array.isArray(options.assumedEffects) && !options.effectRequests && options.mode!=='party'?options.assumedEffects:[];
    const selectedEffects=[...new Set(assumedKeys)].map(key=>effectOptions.get(key)).filter(Boolean);
    const openingCache=new Map(),statusResistanceCache=new Map();
    const openingSourceIds=new Set((catalog.passives || []).filter(p=>P.openingBattleEffects(catalog,[p.id]).length).map(p=>p.id));
    const enemyOpenerIds=new Set([...openingSourceIds].filter(id=>P.openingBattleEffects(catalog,[id]).some(source=>source.side==='enemy')));
    function statusAllowed(status,round,assumed){
      const key=status+':'+round;
      if(!statusResistanceCache.has(key)){
        const target=P.analyze(catalog,enemy.passiveIds || [],{round,hpPercent:100,mpPercent:100});
        statusResistanceCache.set(key,Boss.statusResistance(enemy,target.modifiers,status));
      }
      const resistance=statusResistanceCache.get(key);
      return resistance<=0 || (assumed || debuffOutcome==='landed') && resistance<100;
    }
    function openingSources(ids,round){
      const sourceIds=ids.filter(id=>openingSourceIds.has(id));
      if(!sourceIds.length)return [];
      const key=round+':'+sourceIds.join(',');
      if(!openingCache.has(key))openingCache.set(key,P.openingBattleEffects(catalog,sourceIds,round));
      return openingCache.get(key);
    }
    // Count each named status once and apply only the native effect rows for its active source.
    function effectState(ids,context){
      const round=context.round || 1,opening=openingSources(ids,round),incoming=context.battleEffects || [];
      if(!opening.length && !selectedEffects.length && !incoming.length)return context;
      const byStatus=new Map(),active=new Set(context.activeEffectIds || []),enemyEffects=[],targetStatPercents={...context.targetStatPercents};
      const managedOpeningEffectIds=unique(opening.filter(source=>source.side==='ally').flatMap(source=>source.managedEffectIds || source.effectIds));
      const effectStrength=ids=>ids.reduce((best,id)=>Math.max(best,Math.abs(number(indexes.effects.get(id)?.params?.[0]))),0);
      function addSource(source,assumed=false){
        const canonical=effectOptions.get(source.status) || source,side=canonical.side,prior=byStatus.get(source.status);
        if(side==='enemy' && (!source.landed && !statusAllowed(source.status,source.passiveId?1:round,assumed) || source.random && scenario.enemyCount!==1))return;
        const effects=source.targetEffectIds || source.effectIds || [source.effectId];
        if(prior){
          if(effectStrength(effects)<=effectStrength(prior)){
            for(const id of effects)if(!prior.includes(id))active.delete(id);
            return;
          }
          for(const oldId of prior)if(!effects.includes(oldId)){
            active.delete(oldId);
            const idx=enemyEffects.indexOf(oldId);if(idx>=0)enemyEffects.splice(idx,1);
          }
        }
        byStatus.set(source.status,effects);
        for(const id of effects){
          const effect=indexes.effects.get(id);if(!effect)continue;
          if(side==='ally'){active.add(id);continue;}
          active.delete(id);
          const term=P.decode(effect);
          if(term.kind==='statPercent')targetStatPercents[term.parameter]=term.value;
          else if(term.kind==='damagePercent')enemyEffects.push(id);
        }
      }
      for(const source of opening)addSource(source);
      for(const source of incoming)addSource(source);
      for(const source of selectedEffects)addSource(source,true);
      let buffs=0,bad=0,targetBreakFactor=1;
      const targetStatusIds=new Set(context.targetLiveStatusIds || context.targetStatusIds || []);
      for(const [key,effects] of byStatus){
        const source=effectOptions.get(key) || opening.find(s=>s.status===key) || incoming.find(s=>s.status===key);
        if(source?.side==='ally')buffs++;
        if(source?.badStatus){bad++;if(source.statusId)targetStatusIds.add(source.statusId);}
        if(key==='TacticalAssault')for(const id of effects){const e=indexes.effects.get(id);if(clean(e?.type)==='BreakDefence')targetBreakFactor=number(e.params[0])/100;}
      }
      return {...context,activeEffectIds:[...active],managedOpeningEffectIds,targetStatPercents,enemyEffectIds:enemyEffects,targetBreakFactor,
        buffCount:Math.max(number(context.buffCount),buffs),targetBadStatusCount:Math.max(number(context.targetBadStatusCount),bad),
        targetHasActiveBadStatus:!!context.targetHasActiveBadStatus || bad>0,activeBattleStatuses:[...byStatus.keys()],
        targetLiveStatusIds:[...targetStatusIds],targetStatusIds:[...targetStatusIds]};
    }
    const requestedByMember=new Map(Object.entries(options.effectRequests || {}).filter(([id,statuses])=>
      Number(id)>0 && Array.isArray(statuses)).map(([id,statuses])=>[Number(id),[...new Set(statuses.filter(status=>typeof status==='string' && status))]]));
    const requestedStatuses=new Set([...requestedByMember.values()].flat());
    function debuffCanApply(status,skill){
      const resistance=Boss.statusResistance(enemy,skill && targetAnalysisFor(skill,clean(skill.element)).modifiers,clean(status));
      return resistance<=0 || debuffOutcome==='landed' && resistance<100;
    }
    const commandEffectCache=new Map();
    function commandEffects(skillId){
      if(!commandEffectCache.has(skillId)){
        const skill=indexes.skills.get(skillId),packets=P.battleEffectSources(catalog,skillId);
        commandEffectCache.set(skillId,packets.map(source=>{
          const rootTarget=source.self?'Self':clean(skill.target),term=P.decode(indexes.effects.get(source.effectId));
          return {...source,statusKey:source.status,rootTarget,rootRelation:source.side==='enemy'?'Enemies':'Friendlies',
            tests:term.tests,parameter:term.parameter,value:term.value};
        }).filter(source=>['Self','Single','Group','All'].includes(source.rootTarget)));
      }
      return commandEffectCache.get(skillId);
    }
    function requestedCommands(skills,characterId){
      if(!requestedStatuses.size)return [];
      const rows=[];
      for(const skill of skills){
        if(!['Ability','Magic'].includes(clean(skill.attr)))continue;
        for(const source of commandEffects(skill.id)){
          if(!requestedStatuses.has(source.status) || source.rootTarget==='Self' && !requestedByMember.get(characterId)?.includes(source.status))continue;
          const blockedReason=source.side==='enemy' && !canLandDuringFight(source.status)?
            'The target resists this effect under the selected encounter assumptions.':'';
          rows.push({...source,mpCost:number(skill.cost),blockedReason});
        }
      }
      return rows;
    }
    function canLandDuringFight(status){
      for(let round=1;round<=scenario.rounds;round++)if(statusAllowed(status,round,false))return true;
      return false;
    }
    function spellReflected(skill,casterIds,targetIds,round){
      if(!skill || !targetIds?.some(id=>reflectPassives.has(id)) || !Boss.reflectsSpell(skill,{}, {reflect:true}))return false;
      const context={round},target=targetIds===enemy.passiveIds?targetAnalysisFor(skill,clean(skill.element),context):
        analysis(targetIds,skill,context);
      const caster=casterIds?.some(id=>piercingPassives.has(id))?analysis(casterIds,skill,context).modifiers:{};
      return Boss.reflectsSpell(skill,caster,target.modifiers);
    }
    function alwaysReflected(skill,casterIds,targetIds){
      for(let round=1;round<=scenario.rounds;round++)if(!spellReflected(skill,casterIds,targetIds,round))return false;
      return true;
    }
    const reflectReason='Reflect redirects this spell away from its selected target.';
    const actorPassives=actor=>(actor.m.actionPlan || actor.m.fallbackActionPlan)?.passiveIds || actor.m.passiveIds || [];
    function requestedPassives(characterId,passiveIds){
      if(!requestedStatuses.size)return [];
      return P.openingBattleEffects(catalog,passiveIds).filter(source=>source.side==='enemy'?
        requestedStatuses.has(source.status):requestedByMember.get(characterId)?.includes(source.status)).map(source=>({...source,
          rootTarget:source.side==='enemy'?'Group':'Self',mpCost:0,
          blockedReason:source.side==='enemy' && (!statusAllowed(source.status,1,false) || source.random && scenario.enemyCount>1)?
            'The opening effect cannot be guaranteed on the selected target.':''}));
    }
    function usefulOffensiveSupport(action){
      const skill=indexes.skills.get(action.skillId);
      if(!skill || isAttack(skill) || !guaranteed(action) || !allyTarget(action.rootTarget) || clean(action.bundleTarget)!=='SkillTarget' ||
        clean(action.addTiming)!=='AfterDamageCalculation' || !(action.duration>0) || clean(indexes.effects.get(action.effectId)?.proceedTiming)!=='BeginTurn' ||
        (action.tests || []).some(test=>test.key!=='skill.dmgType'))return false;
      if(action.rootRelation==='Friendlies')return action.value>0 && (action.kind==='damagePercent' ||
        action.kind==='statPercent' && ['Attack','Intelligence','Agility','Mind','PhysicalAttack','MagicalAttack','Divine'].includes(action.parameter));
      return action.kind==='statPercent' && action.rootRelation==='Enemies' && action.value<0 &&
        ['Defence','Mind'].includes(action.parameter) && debuffCanApply(action.status,skill);
    }
    const savedById=new Map(snapshot.characters.map(c=>[c.id,c]));
    const referenceAllyHps=new Map(),savedHp=new Map();
    function planningAllyHps(characterId){
      if(referenceAllyHps.has(characterId))return referenceAllyHps.get(characterId);
      const ids=unique([...(options.fixedCharacterIds || []),...(snapshot.party || []),...savedById.keys()])
        .filter(id=>id!==characterId && indexes.characters.has(id) && savedById.has(id) && C.joined(savedById.get(id)))
        .slice(0,Math.max(1,number(options.partySize,4)-(characterId?1:0)));
      const hps=ids.map(id=>{
        if(!savedHp.has(id))savedHp.set(id,number(S.characterStats(catalog,snapshot,id,savedById.get(id).equipment,[]).stats.MaxHitPoint));
        return savedHp.get(id);
      }).filter(hp=>hp>0);
      // An isolated member preview uses a 1000-HP ally. Party evaluation always uses the actual target builds.
      if(!hps.length)hps.push(1000);
      referenceAllyHps.set(characterId,hps);return hps;
    }
    const savedDifficulty=clean(snapshot.player?.gameDifficulty ?? snapshot.player?.GameDifficulty ?? snapshot.player?.difficulty ?? Object.entries(snapshot.player||{}).find(([k])=>/difficulty/i.test(k))?.[1] ?? 'Normal');
    const difficultyName=options.difficulty && options.difficulty!=='save'?options.difficulty:savedDifficulty;
    const difficultyRows=catalog.difficultyRules || {};
    const difficulty=Array.isArray(difficultyRows)?difficultyRows.find(d=>clean(d.id || d.name || d.difficulty)===difficultyName):difficultyRows[difficultyName];
    const difficultyGiven=number(difficulty?.DamageGivenRate,1);
    const difficultyTaken=number(difficulty?.DamageTakenRate,1);
    const enemyParam=(stat,rate,fallback)=>Math.trunc(Math.fround(Math.fround(number(enemy.stats?.[stat],fallback))*Math.fround(number(difficulty?.[rate],1))));
    const enemyHp=Math.max(1,enemyParam('MaxHitPoint','EnemyHpRate',1)),enemyBreak=Math.max(1,enemyParam('MaxBreakPoint','EnemyBreakRate',100));
    const enemyAgility=Math.max(0,enemyParam('Agility','EnemyAgilityRate',0));
    const incomingMode=options.incomingMode ?? (Object.hasOwn(provided,'incomingDamage') || !enemy.isBoss?'fixed':'boss');
    const bossThreat=incomingMode==='boss'?Boss.profile(enemy,indexes.skills,indexes):null;
    const useDamageTieBreak=!goals.has('damage') && !(goals.size===1 && goals.has('durability') && bossThreat?.skills.length);
    if(bossThreat?.statusThreats.length){
      const statuses=[...new Set(bossThreat.statusThreats.map(threat=>threat.status))];
      bossThreat.statusGear=[];
      for(const [id,quantity] of C.stock(snapshot,0,{},false)){
        const item=indexes.equipment.get(id);
        if(!(quantity>0) || !item?.passiveIds?.some(pid=>indexes.passives.get(pid)?.effects?.some(eid=>clean(indexes.effects.get(eid)?.type)==='AddStatusConditionRegist')))continue;
        const {modifiers}=P.analyze(catalog,item.passiveIds,{});
        const matches=statuses.filter(status=>Boss.statusResistance({},modifiers,status)>0);
        if(matches.length)bossThreat.statusGear.push({id,name:item.name,statuses:matches});
      }
    }
    const resistedDebuffs=Object.fromEntries(['DeffenceDown','MindDown'].map(status=>[status,number(enemy.statusResistances?.[status])]).filter(([,value])=>value>0));
    const scenario={incomingMode,bossThreat,debuffOutcome,resistedDebuffs,enemyId:enemy.id,enemyName:enemy.name,difficulty:difficultyName,difficultyGiven,difficultyTaken,enemyHp,enemyBreak,enemyAgility,
      broken:!!options.broken,critical:!!options.critical,mpPercent:Math.max(0,Math.min(100,number(options.mpPercent,100))),
      incomingDamage:Math.max(0,Math.min(99999999,Math.trunc(number(options.incomingDamage)))),incomingType:options.incomingType==='Magic'?'Magic':'Physic',enemyCount:Math.max(1,number(options.enemyCount,1)),rounds:Math.max(1,Math.round(number(options.rounds,5))),
      horizon:'Global-turn planning estimate from full HP, native opening LB effects and the selected MP percentage. Only the listed members contribute stagger. Chosen actions use verified MP cost modifiers and normal ActionBegin Auto MP Restore. Other MP recovery and replacement actions after exhaustion are not modeled. Incoming events follow the selected boss profile or fixed-hit settings. Compatible nested wrappers and mixed attack skills use the selected search mode. Supported setup effects refresh without stacking; only the listed character’s benefit is scored. Initiative uses reproducible samples of native random priority, not guaranteed Agility order.'};
    const hasIncoming=incomingMode==='boss'?bossThreat.skills.length>0:scenario.incomingDamage>0;
    const bossHitCache=new WeakMap();
    // A defeat never earns positive durability. For two defeated builds, the fraction of the horizon reached
    // includes the fraction of the final incoming hit the defender could absorb before running out of HP.
    const bossDurability=(hp,progress)=>hp>0?hp*.5:-(1-number(progress))*enemyHp;
    function bossDefense(characterId,stats,level,effects){
      const native=indexes.characters.get(characterId);
      return {stats,level,analysis:effects,resistances:native?.resistances,statusResistances:native?.statusResistances};
    }
    const defenseCache=new WeakMap();
    const fixedHitSkill={id:'fixed',dmgType:scenario.incomingType,calcType:scenario.incomingType};
    function liveBossDefense(s,plan,round,move){
      const skill=move?indexes.skills.get(Number(move.id ?? move)):fixedHitSkill;
      if(!skill || !plan.equipment)return plan.bossDefense;
      const state=effectState(plan.passiveIdOccurrences || plan.passiveIds || [],liveContext(s,plan));
      const context={skill,element:clean(skill.element),round,hpPercent:state.hpPercent,mpPercent:state.mpPercent,lbPercent:state.lbPercent,
        completedNormalAttackCount:state.completedNormalAttackCount,
        broken:false,extraPhase:false,critical:false,statusIds:[],activeEffectIds:state.activeEffectIds,statusNames:state.statusNames,
        passiveIdOccurrences:plan.passiveIdOccurrences,managedOpeningEffectIds:state.managedOpeningEffectIds};
      let entries=defenseCache.get(plan.bossDefense);
      if(!entries){entries=new Map();defenseCache.set(plan.bossDefense,entries);}
      const key=JSON.stringify([skill.id,round,context.hpPercent,context.mpPercent,context.lbPercent,context.activeEffectIds,context.statusNames,state.targetStatPercents,state.enemyEffectIds]);
      if(entries.has(key))return entries.get(key);
      const effects=P.analyze(catalog,plan.passiveIds || [],context);
      const current=S.characterStats(catalog,snapshot,plan.characterId,plan.equipment,effects.terms);
      const result={...bossDefense(plan.characterId,current.stats,current.level,effects),round,enemyStatPercents:state.targetStatPercents,enemyEffectIds:state.enemyEffectIds};
      if(entries.size<512)entries.set(key,result);
      return result;
    }
    function fixedReductionFactor(analysis,type){
      const kind=type==='Magic'?'magicReductionPercent':'physicalReductionPercent';
      return analysis.terms.filter(term=>term.kind===kind).reduce((product,term)=>
        Math.fround(product*Math.fround(Math.max(0,Math.min(100,100-number(term.value)))*.01+2**-23)),1);
    }
    function threatHit(move,defender){
      let entries=bossHitCache.get(defender);
      if(!entries){entries=new Map();bossHitCache.set(defender,entries);}
      if(!entries.has(move.id)){
        const skill=indexes.skills.get(move.id),element=clean(skill.element),round=defender.round ?? 1;
        const offense=targetAnalysisFor(skill,element,{round,broken:false,extraPhase:false,critical:false,enemyEffectIds:defender.enemyEffectIds});
        entries.set(move.id,Boss.hit(skill,enemy,defender,catalog.battleRules,difficultyTaken,offense));
      }
      return entries.get(move.id);
    }
    function averageThreat(defender,{splitTargets=false}={}){
      const partyShare=splitTargets && number(options.partySize,1)>1?1/Math.max(1,number(options.partySize,1)):1;
      return bossThreat.selections*bossThreat.skills.reduce((sum,move)=>{
        const weight=['Single','Random'].includes(move.target)?partyShare:1;
        return sum+move.share*weight*Boss.expected(threatHit(move,defender));
      },0);
    }
    const actionId=Number(options.actionId ?? 0),rawRequirements=options.requirements ?? {};
    const requirements={minHp:Number(rawRequirements.minHp ?? 0),survive:rawRequirements.survive ?? false,element:clean(rawRequirements.element ?? '')};
    const elements=['None','Fire','Ice','Thunder','Water','Wind','Earth','Light','Dark'];
    const requestError=!Number.isInteger(actionId) || actionId<0?'Requested action ID must be zero or a positive skill ID.':
      !rawRequirements || typeof rawRequirements!=='object' || Array.isArray(rawRequirements)?'Build requirements must be an object.':
      !Number.isFinite(requirements.minHp) || requirements.minHp<0?'Minimum HP must be a finite nonnegative number.':
      typeof requirements.survive!=='boolean'?'The survival requirement must be true or false.':
      requirements.element && !elements.includes(requirements.element)?'The required damage element is unknown.':
      requirements.survive && !hasIncoming?'Configure incoming damage before requiring survival.':'';
    scenario.actionId=actionId;scenario.requirements=requirements;
    scenario.assumedEffects=selectedEffects.filter(source=>source.side==='ally' || statusAllowed(source.status,1,true)).map(source=>source.status);
    const evidence={formula:'Native executable damage helpers; see docs/damage-research.md.',stats:'Native XP/growth/seed/sync/equipment derivation; cross-save HP checks.',
      passives:'Native effect IDs, timing, conditions and additive damage bucket.',
      search:options.exhaustive?'Fixed owned assignments compare ordered native attack commands across normal and Additional phases and the supported setup, state, reaction and ally policies over the selected sample horizon.':options.jointOptimization?'Bounded accessory and ability search; complete ability assignments are scored on their actual gear and full fight.':'Bounded joint search; passive packages use a knapsack surrogate and are then evaluated with native math.',
      calibration:'Damage arithmetic matches independently executed native instruction samples; see docs/combat-verification.md. Battle sequencing remains a model.'};
    const prepCache=new Map(),analysisCache=new Map(),packageCache=new Map(),valueCache=new Map(),referenceRollCache=new Map(),targetCache=new Map(),mpRecoveryCache=new Map(),mpCostCache=new Map();
    const costTypes=new Set(['CostVariation','IgnoreCostChange']);
    const mpCostEffectIds=new Set((catalog.effects || []).filter(effect=>costTypes.has(clean(effect.type))).map(effect=>effect.id));
    const nullifyEffects=new Set((catalog.effects || []).filter(e=>clean(e.type)==='HitAndWay').map(e=>e.id));
    const nullifyPassives=new Set((catalog.passives || []).filter(p=>(p.effects || []).some(id=>nullifyEffects.has(id)) ||
      (p.effectBundles || []).some(b=>nullifyEffects.has(b.effectId))).map(p=>p.id));
    const canNullify=plan=>(plan?.passiveIds || []).some(id=>nullifyPassives.has(id));
    const mpCostPassiveIds=new Set((catalog.passives || []).filter(passive=>(passive.effectBundles || []).some(bundle=>mpCostEffectIds.has(Number(bundle.effectId)))).map(passive=>passive.id));
    const mpStatePassiveIds=new Set((catalog.passives || []).filter(passive=>(passive.effectBundles || []).some(bundle=>{
      const effect=indexes.effects.get(Number(bundle.effectId));
      return effect && (clean(effect.type)==='CostVariation' && Number(effect.params?.[3])>0 && Number(effect.params?.[4])===-1 || P.decode(effect).tests?.some(test=>['mpPercent','mpThresholdPercent'].includes(test.key)));
    })).map(passive=>passive.id));
    const openingPassiveIds=new Set((catalog.passives || []).filter(passive=>(passive.effectBundles || []).some(bundle=>{
      const effect=indexes.effects.get(Number(bundle.effectId));
      return clean(bundle.passiveSkillAddTiming)==='SpawnUnit' && clean(effect?.proceedTiming)==='BeginTurn' && Number(effect?.duration)>0 && !P.decode(effect).unsupported;
    })).map(passive=>passive.id));
    const timedEnemy=(enemy.passiveIds || []).some(id=>openingPassiveIds.has(id));
    function mpCostForStep(skill,occurrences,context={},step={}){
      if(step.paymentSuppressed)return {cost:0,deferred:[]};
      if(Number.isFinite(step.mpCost) && !step.dynamicMpCost)return {cost:step.mpCost,deferred:[]};
      const override=catalog.skillRules?.general?.costOverrideData?.find(row=>Number(row.SkillId)===skill.id);
      if(clean(override?.costType)==='HPRatio')return {cost:0,deferred:[]};
      const costContext={...context,...step.context,boost:!!step.boost,reckless:!!step.reckless};
      // Generated recipes select learned skill IDs directly; they do not request native all-target conversion.
      costContext.areaEffect=costContext.areaEffect ?? false;
      costContext.limitBurstPoints=costContext.lbPercent;
      const costOccurrences=occurrences.filter(id=>mpCostPassiveIds.has(id));
      // A queued child inherits the source's active time-limited MP modifiers.
      const packets=[...(context.battleEffects || []),...(step.context?.battleEffects || [])];
      const active=unique([...(context.activeEffectIds || []),...(step.context?.activeEffectIds || [])]);
      const hasStatusCost=selectedEffects.some(source=>source.effectIds.some(id=>mpCostEffectIds.has(id))) ||
        openingSources(occurrences,costContext.round || 1).some(source=>source.effectIds.some(id=>mpCostEffectIds.has(id))) ||
        packets.some(source=>(source.targetEffectIds || source.effectIds || []).some(id=>mpCostEffectIds.has(id)));
      costContext.activeEffectIds=(hasStatusCost?effectState(occurrences,{...costContext,battleEffects:packets,activeEffectIds:active}).activeEffectIds:active).filter(id=>mpCostEffectIds.has(Number(id)));
      const key=JSON.stringify([skill.id,costOccurrences,costOccurrences.length||hasStatusCost?costContext.round:undefined,costContext.activeEffectIds,costContext.boost,costContext.reckless,costContext.areaEffect,costContext.commandId,costContext.limitBurstPoints,costContext.statusIds]);
      if(!mpCostCache.has(key))mpCostCache.set(key,M.costForSkill(catalog,costOccurrences,skill,costContext));
      return mpCostCache.get(key);
    }
    const nativeActiveCache=new Map();
    function commandTurn(turn,prepared,equipment,packageInfo,skillId){
      const characterId=prepared.saved.id,vision=indexes.visions.get(Number(equipment.visionId));
      const owned=(snapshot.resonances || []).find(row=>row.id===Number(equipment.visionId));
      const awakened=new Set((vision?.awakening || []).filter(stage=>Number(stage.requiredPoints ?? stage.masteryPoint)<=Number(owned?.awakeningPoints ?? -1))
        .flatMap(stage=>(stage.grants || []).filter(grant=>grant.type==='ActiveSkill').map(grant=>grant.id)));
      if(!nativeActiveCache.has(characterId))nativeActiveCache.set(characterId,unique([...(prepared.saved.activeSkillIds || []),
        ...S.growth(catalog,indexes.characters.get(characterId),prepared.saved.experience).skillIds.filter(id=>indexes.skills.has(id))]));
      const physical=prepared.fixed?prepared.equippedIds:unique([...packageInfo.equippedIds,...(packageInfo.reservedIds || turn.reservedIds),
        ...(packageInfo.freeActiveIds.includes(skillId)?[]:[skillId])]);
      const generic=new Set([...nativeActiveCache.get(characterId),...equippedSyncActiveIds(characterId,equipment),
        ...physical.filter(id=>indexes.skills.has(id)),...physical.flatMap(id=>indexes.masterSkills.get(id)?.grants?.activeIds || [])]);
      const menuFor=id=>awakened.has(id)?vision.commandId:generic.has(id) && (indexes.skills.get(id)?.commandIds || []).includes(1)?1:undefined;
      const steps=turn.steps || turn.leaves,root=steps.find(step=>!step.nativeRepeat),initialCommandId=menuFor(root?.skillId);
      const sequential=catalog.skillRules?.general?.sequentialSelectedSkills || [],ancestry=[],contexts=[];
      const projected=steps.map(step=>{
        if(step.nativeRepeat)return step;
        const depth=number(step.depth,step.kind==='wrapper'?0:ancestry.length);ancestry.length=depth;
        // Arms opens another root menu; other selectors retain their immediate wrapper parent.
        const wrapper=ancestry.at(-1),parentActionId=wrapper && wrapper!==ARMS_AKIMBO?wrapper:menuFor(step.skillId);
        const command=vision && (parentActionId===vision.commandId || sequential.includes(parentActionId) && awakened.has(step.skillId))?vision.commandId:initialCommandId;
        const {hierarchySkills,queuedCommandId,commandId,initialCommandId:oldInitial,parentActionId:oldParent,...original}=step.context || {};
        const context={...original,hierarchySkills:ancestry.slice(0,depth),initialCommandId,parentActionId,
          ...(command!==undefined?{queuedCommandId:command,commandId:command}:{})};
        if(step.kind==='wrapper'){ancestry[depth]=step.skillId;return {...step,context};}
        contexts.push(context);return {...step,context};
      });
      let index=0;
      const leaves=turn.leaves.map(leaf=>leaf.nativeRepeat?leaf:{...leaf,context:contexts[index++] || {...leaf.context,hierarchySkills:[]}});
      return {...turn,leaves,steps:projected,nativeCommandName:vision && leaves.some(leaf=>leaf.context?.queuedCommandId===vision.commandId)?vision.name:undefined};
    }
    function repeatedTurn(turn,passiveIds,occurrences,context={}){
      const baseLeaves=turn.leaves.filter(leaf=>!leaf.nativeRepeat),baseSteps=(turn.steps || turn.leaves).filter(step=>!step.nativeRepeat);
      const base={...turn,leaves:baseLeaves,steps:baseSteps,actions:turn.actions-(turn.leaves.length-baseLeaves.length),hasNativeRepeats:false};
      if(turn.roleStandby || !passiveIds.some(id=>repeatPassives.has(id)))return {turn:base};
      const copies=[];
      for(const leaf of baseLeaves){
        const skill=indexes.skills.get(leaf.skillId);if(!skill)continue;
        const modifiers=analysis(passiveIds,skill,{...context,...leaf.context,passiveIdOccurrences:occurrences}).modifiers,repeats=modifiers.automaticRepeats;
        if(!repeats?.length)continue;
        if(!allowsRepeatProjection(turn,leaf))return {unsupported:'Automatic repeats with setup/rotation or temporary command modifiers are not yet modeled.'};
        const sorted=repeats.slice().sort((a,b)=>b.priority-a.priority),repeat=sorted[0];
        const repeatChances=sorted.map(entry=>Math.max(0,Math.min(100,number(entry.chance,100)+number(modifiers.automaticRepeatChanceBonus))));
        for(let n=0;n<repeat.value;n++)copies.push({...leaf,nativeRepeat:true,repeatChances,depth:0,dynamicMpCost:true});
      }
      if(!copies.length)return {turn:base};
      return {turn:{...base,leaves:[...baseLeaves,...copies],steps:[...baseSteps,...copies],actions:base.actions+copies.length,hasNativeRepeats:true,repeatDescription:copies.some(leaf=>leaf.repeatChances.some(chance=>chance<100))?'Automatic repeats are sampled with the native chance check and pay their own costs only when they occur.':undefined}};
    }
    function allowsRepeatProjection(turn,leaf){
      return !(turn.openingTurn || turn.rotationTurns || turn.luckPolicy || leaf.reckless || leaf.boost || leaf.kind==='support' || (turn.wrapperIds || []).includes(400360));
    }
    function priceTurn(turn,occurrences,context){
      const deferred=[];let selectedMp=0;
      const mp=(turn.steps || turn.leaves).reduce((total,step)=>{
        const skill=indexes.skills.get(Number(step.skillId));if(!skill)return total;
        const cost=mpCostForStep(skill,occurrences,context,step);deferred.push(...cost.deferred);if(!step.nativeRepeat)selectedMp+=cost.cost;return total+cost.cost;
      },0);
      return {turn:{...turn,mp,...(turn.selectionMp!==undefined || turn.hasNativeRepeats?{selectionMp:selectedMp+(turn.reactionSkills || []).reduce((sum,id)=>sum+mpCostForStep(indexes.skills.get(id),occurrences,context).cost,0)}:{})},deferred};
    }
    function mpRecoveryEntries(occurrences=[]){
      const key=occurrences.join(',');if(mpRecoveryCache.has(key))return mpRecoveryCache.get(key);
      const gains=[];
      for(const id of occurrences)for(const bundle of indexes.passives.get(id)?.effectBundles || []){
        const effect=indexes.effects.get(Number(bundle.effectId));
        if(!effect || clean(bundle.TargetType)!=='Self' || clean(bundle.passiveSkillAddTiming)!=='SpawnUnit' ||
          clean(bundle.conditionData?.Condition || 'None')!=='None' || clean(effect.condition?.Condition || 'None')!=='None' ||
          clean(effect.applyTiming)!=='ActionBegin' || clean(effect.proceedTiming)!=='ActionBegin' || number(effect.duration)!==-1 ||
          number(effect.prob,100)!==100 || number(effect.activationProbability,100)!==100)continue;
        const term=P.decode(effect);
        if(['mpRecoveryFlat','mpRecoveryPercent'].includes(term.kind))gains.push({passiveId:id,effectId:effect.id,value:term.value,ratio:term.kind==='mpRecoveryPercent'});
      }
      mpRecoveryCache.set(key,gains);return gains;
    }
    const unknownArtifacts=(snapshot.artifactOverrides || []).filter(a=>a.active && !(catalog.artifacts || []).some(row=>row.id===a.id));
    const activeNativeArtifacts=(catalog.artifacts || []).filter(a=>snapshot.inventory.some(i=>i.id===a.id && i.quantity>0) && ((snapshot.artifactOverrides||[]).find(o=>o.id===a.id)?.active ?? a.initialActive));
    const globalWarnings=[];
    if(unknownArtifacts.length)globalWarnings.push(`Unmapped active artifact IDs ${unknownArtifacts.map(a=>a.id).join(', ')}: their battle effects are not inferred.`);
    if(activeNativeArtifacts.length)globalWarnings.push(`Active artifacts ${activeNativeArtifacts.map(a=>a.name || a.id).join(', ')} are listed but their modifiers are not modeled.`);
    globalWarnings.push('Damage arithmetic was checked against the installed executable. Actual encounter stats and battle timing can differ from the five-round model; see combat-verification.md.');
    globalWarnings.push('Ordinary accuracy and matching physical/magic evasion use native hit checks. Misses and conditional combat events use reproducible samples; enemy actions occur only when configured.');
    globalWarnings.push('Five-turn throughput assumes enemies stay alive. Enemy HP depletion and earlier kills are not simulated; actual kills can remove later Finish opportunities.');
    globalWarnings.push('LB starts at zero plus modeled opening effects. Native command expiry and duplicate queue order are applied for normal targeted commands. Received-damage LB and supported counters require explicit incoming-hit settings.');
    function equippedFinishFor(visionId){
      const vision=indexes.visions.get(Number(visionId));
      if(!vision || !(snapshot.resonances || []).some(owned=>Number(owned.id)===Number(visionId)))return null;
      const skill=indexes.skills.get(Number(vision.finishBlow));
      if(!skill || clean(skill.attr)!=='FinishBlow')return {visionId:vision.id,skillId:Number(vision.finishBlow),supported:false,reason:'The equipped Resonance has no mapped native FinishBlow skill.'};
      const offensive=clean(skill.relation)==='Enemies' && clean(skill.parameterType)==='HitPoint' && clean(skill.parameterVariationType)==='Decrease' &&
        ['Physic','Magic'].includes(clean(skill.calcType)) && number(skill.mag)>0;
      const healing=[414100,412510,412600].includes(skill.id) && clean(skill.relation)==='Friendlies' && clean(skill.parameterType)==='HitPoint' &&
        clean(skill.parameterVariationType)==='Increase' && clean(skill.calcType)==='Magic' && number(skill.mag)>0;
      const protectionEffect=indexes.effects.get(16129);
      const protection=skill.id===412620 && clean(skill.relation)==='Friendlies' && clean(skill.target)==='Group' && clean(skill.calcType)==='None' &&
        (skill.effectBundles || []).some(bundle=>Number(bundle.effectId)===16129 && clean(bundle.TargetType)==='SkillTarget' && clean(bundle.targetRelation)==='Friendlies') &&
        clean(protectionEffect?.type)==='Deffence' && Number(protectionEffect?.params?.[0])===0 && Number(protectionEffect?.params?.[1])===70 &&
        number(protectionEffect?.duration)===1 && clean(protectionEffect?.proceedTiming)==='SkillEndReducedDamage';
      const supported=offensive || healing || protection;
      const secondaryEffects=(skill.effectBundles || []).filter(bundle=>number(bundle.effectId)>0 && clean(bundle.activeSkillAddTiming)!=='BeforeDamageCalculation')
        .map(bundle=>indexes.effects.get(Number(bundle.effectId))).filter(Boolean);
      return {visionId:vision.id,skillId:skill.id,name:skill.name,supported,kind:healing?'healing':protection?'protection':offensive?'damage':'utility',mpCost:number(skill.cost),apCost:0,
        ...(supported?{}:{reason:'This finisher supplies protection or other support effects; their combat benefit is not scored.'}),
        secondaryEffects:secondaryEffects.map(effect=>({effectId:effect.id,type:clean(effect.type)})),
        secondaryReasons:[...(healing?['Additional recovery passives are not yet scored.']:[]),...secondaryEffects.filter(effect=>![59000,62000,21200,16100,16129].includes(effect.id)).map(effect=>`${clean(effect.type)} (effect ${effect.id}) is separate from the base finisher effect and needs its own supported state handling.`)]};
    }
    // Fixed loadouts preserve every recorded equipped ability; unrecorded Mastery choices are not inferred.
    function prep(characterId,visionId,current=false,fixedSkillIds,actionPolicy=false){
      const fixed=current || Array.isArray(fixedSkillIds);
      const key=`${characterId}:${visionId}:${current}:${fixed}:${actionPolicy}:${Array.isArray(fixedSkillIds)?fixedSkillIds.join(','):''}`;
      if(prepCache.has(key))return prepCache.get(key);
      const saved=savedById.get(characterId),native=indexes.characters.get(characterId);
      const equipped=new Set(unique(fixedSkillIds ?? saved?.equippedSkillIds ?? [])),keep=id=>!fixed || equipped.has(id);
      const fullLearn=S.learned(catalog,snapshot,characterId,visionId),learn=fixed?{...fullLearn,masterSkillIds:fullLearn.masterSkillIds.filter(keep)}:fullLearn;
      const free=new Set([...(learn.freeActiveIds || []),...(fixed?learn.masterSkillIds.flatMap(id=>indexes.masterSkills.get(id)?.grants?.activeIds || []):[])]);
      const partyRoleSources=options.partySize>1 && (options.minHealers>0 || options.minProtectors>0 || goals.has('healing') || goals.has('protection'));
      const grantCandidates=!fixed && (options.jointOptimization || partyRoleSources)?learn.masterSkillIds.flatMap(id=>indexes.masterSkills.get(id)?.grants?.activeIds || []):[];
      const skills=unique([...free,...(learn.learnedActiveIds || []).filter(keep),...grantCandidates]).map(id=>indexes.skills.get(id)).filter(Boolean);
      const stateContext=P.startingBuildActionState(),policyStates=P.buildActionStates(stateContext,actionPolicy);
      const eligibility=(skill,context=stateContext)=>P.buildSkillEligibility(skill,catalog.skillRules,indexes.effects,context);
      const legalSkills=skills.filter(skill=>policyStates.some(context=>eligibility(skill,context).eligible));
      const active=legalSkills.filter(isAttack);
      const excludedActions=skills.filter(isAttack).filter(skill=>!legalSkills.includes(skill)).map(skill=>({skill,result:eligibility(skill)})).map(row=>`${row.skill.name}: ${[...row.result.reasons,...row.result.deferred].join('; ')}`);
      const borrowed=unique(learn.alwaysPassiveIds || []),learned=unique(learn.learnedPassiveIds || []).filter(keep);
      const initialSkills=legalSkills.filter(skill=>!catalog.skillRules || P.skillEligibility(skill,{...stateContext,resources:{GoodLuck:0,OverClock:0}},catalog.skillRules).eligible);
      const support=P.supportActions(catalog,initialSkills.map(s=>s.id));
      const healSkills=initialSkills.filter(isHealing);
      const threatTypes=scenario.incomingMode==='boss'?new Set(enemy.general?['Physic','Magic']:scenario.bossThreat?.damageTypes || []):
        new Set(scenario.incomingDamage>0?[scenario.incomingType]:['Physic','Magic']);
      const protections=new Map();
      for(const row of support.buffs){
        const type={physicalReductionPercent:'Physic',magicReductionPercent:'Magic',allReductionPercent:'all'}[row.kind];
        if(!type || !(type==='all'?threatTypes.size:threatTypes.has(type)) || !guaranteed(row) || row.tests?.length || !allyTarget(row.rootTarget) ||
          clean(row.bundleTarget)!=='SkillTarget' || clean(row.addTiming)!=='AfterDamageCalculation' || !(row.value>0))continue;
        const effect=indexes.effects.get(row.effectId);
        const timing=clean(effect?.proceedTiming),oneHit=number(effect?.duration)===1 &&
          timing===({all:'SkillEndReducedDamage',Magic:'SkillEndReducedMagicDamage',Physic:'SkillEndReducedPhysicalDamage'}[type]);
        if(!(timing==='BeginTurn' && number(effect.duration)>0 || oneHit))continue;
        const record=protections.get(row.skillId) || {physical:0,magical:0,cover:false,guards:[]};
        const percent=Math.min(100,row.value);
        if(type!=='Magic')record.physical=Math.max(record.physical,percent);
        if(type!=='Physic')record.magical=Math.max(record.magical,percent);
        record.guards.push({type,effectId:row.effectId,percent,duration:effect.duration,oneHit});
        protections.set(row.skillId,record);
      }
      for(const skill of initialSkills){
        if(skill.relation!=='Friendlies' || !allyTarget(skill.target))continue;
        const cover=(skill.effectBundles || []).some(bundle=>{
          const effect=indexes.effects.get(Number(bundle.effectId));
          return clean(bundle.TargetType)==='SkillTarget' && bundle.targetRelation==='Friendlies' && clean(effect?.type)==='Cover' &&
            guaranteed(effect) && clean(bundle.conditionData?.Condition || 'None')==='None' && clean(effect.condition?.Condition || 'None')==='None';
        });
        if(cover && protections.has(skill.id))protections.get(skill.id).cover=true;
      }
      const protectSkills=[...protections.keys()].map(id=>indexes.skills.get(id));
      const offensiveSupport=[...support.buffs,...support.debuffs].filter(usefulOffensiveSupport);
      const requestedProviders=requestedCommands(initialSkills,characterId);
      const supportProviders=initialSkills.filter(skill=>['Ability','Magic'].includes(clean(skill.attr))).flatMap(skill=>commandEffects(skill.id))
        .map(source=>({...source,offensiveSupport:offensiveSupport.some(row=>row.skillId===source.skillId && row.effectId===source.effectId)}));
      const legal=new Set(legalSkills.map(s=>s.id));
      const learnedSpecials=new Set(saved?.activeSkillIds || []);
      const knownLimits=(catalog.skills || []).filter(s=>clean(s.attr)==='LimitBurst' && (LB_OWNER_ALIASES[s.hasUnit] ?? catalog.characters.find(c=>c.name===s.hasUnit)?.id)===characterId &&
        (number(s.cost)<=100 || learnedSpecials.has(s.id)));
      const limits=knownLimits.filter(s=>s.relation==='Enemies' && ['Physic','Magic','GoodLuck'].includes(clean(s.calcType)) && number(s.mag)>0);
      const limitMax=Math.max(0,...knownLimits.map(s=>number(s.cost)));
      const optionalPassives=unique([...learned,...learn.masterSkillIds.flatMap(id=>indexes.masterSkills.get(id)?.grants?.passiveIds || [])]);
      const result={saved,native,learn,free,skills,active,legal,limits,limitMax,finish:equippedFinishFor(visionId),borrowed,learned,optionalPassives,support,healSkills,protectSkills,protections,offensiveSupport,requestedProviders,supportProviders,excludedActions,current,fixed,stateContext,policyStates,equippedIds:[...equipped]};
      prepCache.set(key,result);return result;
    }
    const syncCommandCache=new Map();
    function equippedSyncActiveIds(characterId,equipment){
      const key=`${characterId}:${equipment.visionId}`;
      if(!syncCommandCache.has(key)){
        const vision=indexes.visions.get(Number(equipment.visionId)),owned=(snapshot.resonances || []).find(row=>row.id===Number(equipment.visionId));
        const points=owned?.sync?.find(row=>Number(row.characterId)===Number(characterId))?.points;
        const ids=vision && Number.isFinite(points)?(vision.synchro || []).filter(stage=>Number(stage.requiredPoints ?? stage.masteryPoint)<=points)
          .flatMap(stage=>(stage.grants || []).filter(grant=>grant.type==='ActiveSkill').map(grant=>grant.id)):[];
        syncCommandCache.set(key,unique(ids));
      }
      return syncCommandCache.get(key);
    }
    function equippedCommandActiveCount(characterId,equipment,equippedIds){
      if(!Array.isArray(equippedIds))return undefined;
      return equippedIds.filter(id=>id>=100000 && id<1000000).length+equippedSyncActiveIds(characterId,equipment).length;
    }
    function normalAttack(skillId,characterId){
      return Number(skillId)===NORMAL_ATTACK_IDS[characterId] || (catalog.skillRules?.general?.normalAttackSkills || []).includes(Number(skillId));
    }
    function freshDamageContext(characterId,equipment,equippedIds){
      return {normalAttackSkillId:NORMAL_ATTACK_IDS[characterId],completedNormalAttackCount:0,receivedAttackCountThisRound:0,
        targetPreviouslyAttackedSource:false,targetLiveStatusIds:[],recoveryDamageBonus:0,recoveryBreakBonus:0,sameSideProtectCount:0,
        baseBreakSuppressed:false,successfulSteals:snapshot.player?.StealSuccessNum,equippedCommandActiveCount:equippedCommandActiveCount(characterId,equipment,equippedIds)};
    }
    function targetAnalysisFor(skill,element,state={}){
      const broken=state.broken ?? scenario.broken,extraPhase=state.extraPhase ?? false,critical=state.critical ?? scenario.critical,round=state.round ?? 1;
      const key=`${skill.id}:${element}:${broken}:${extraPhase}:${critical}:${round}:${state.enemyEffectIds || ''}`;
      if(!targetCache.has(key))targetCache.set(key,P.analyze(catalog,enemy.passiveIds || [],{skill,element,hpPercent:100,mpPercent:100,lbPercent:0,broken,extraPhase,critical,round,statusIds:[],targetStatusIds:[],activeEffectIds:state.enemyEffectIds}));
      return targetCache.get(key);
    }
    function resolvedResistance(skill,element,state){
      const original=clean(enemy.resistances?.[element] || 'None'),added=targetAnalysisFor(skill,element,state).modifiers.resistances[element] || 'None';
      const priority={None:0,Weakness:25,Halved:50,Invalid:75,Absorb:100};
      return priority[added]>priority[original]?added:original;
    }
    function analysis(ids,skill,extra={}){
      const key=ids.slice().sort((a,b)=>a-b).join(',')+':'+skill.id+':'+JSON.stringify(extra);
      if(analysisCache.has(key))return analysisCache.get(key);
      const context=effectState(extra.passiveIdOccurrences || ids,{skill,element:clean(skill.element),hpPercent:100,mpPercent:scenario.mpPercent,lbPercent:0,
        broken:scenario.broken,extraPhase:false,critical:scenario.critical,round:1,analyzed:false,notTargeted:false,statusIds:[],targetStatusIds:[],
        accuracyModeled:isAttack(skill),targetCount:scenario.enemyCount,buffCount:0,currentSkillIds:[skill.id],skillHistory:[],...extra});
      context.areaAttack=!!context.areaEffect || ['All','Group','Spread'].includes(clean(skill.target));
      context.weakness ??= resolvedResistance(skill,context.element,context)==='Weakness';
      if(isGambleSkill(skill))context.activeEffectIds=unique([...(context.activeEffectIds || []),13201]);
      let result=P.analyze(catalog,ids,context);
      const resistance=resolvedResistance(skill,result.modifiers.element || clean(skill.element),context),weakness=resistance==='Weakness';
      if(context.weakness!==weakness)result=P.analyze(catalog,ids,{...context,weakness});
      // Prevent an unbounded optimization cache while retaining commonly repeated effect sets.
      if(context.activeBattleStatuses)result.battleState={targetStatPercents:context.targetStatPercents,targetBreakFactor:context.targetBreakFactor,activeStatuses:context.activeBattleStatuses};
      if(analysisCache.size>=4096)analysisCache.delete(analysisCache.keys().next().value);
      analysisCache.set(key,result);
      return result;
    }
    function accuracyOptionsFor(skill,modifiers,target){
      const damageType=clean(skill.dmgType),status=clean(skill.statusCondition || 'None');
      return {reflected:Boss.reflectsSpell(skill,modifiers,target.modifiers),accuracyBonus:number(modifiers.accuracyBonus),evasion:number(target.modifiers[damageType==='Magic'?'magicEvasionPercent':'physicalEvasionPercent']),
        maxEvasion:number(catalog.battleRules.evasionLimit,75),statusResistance:Boss.statusResistance(enemy,target.modifiers,status)};
    }
    function ordinaryHitProbability(skill,options,context){
      if(options.reflected || options.statusResistance>=100)return 0;
      if(context.broken || context.extraPhase)return 1;
      return D.skillHitProbability(number(skill.accuracy),options);
    }
    function ordinaryHitSuccess(skill,options,context,draw){
      if(options.reflected || options.statusResistance>=100)return false;
      if(context.broken || context.extraPhase)return true;
      return D.skillHitSuccess(number(skill.accuracy),draw(),options);
    }
    function rollDamage(stats,skill,passiveAnalysis,context={}){
      const magical=clean(skill.calcType)==='Magic',lightMagic=magical && clean(skill.element)==='Light';
      const attackFor=(values,modifiers)=>lightMagic?number(values.Divine):modifiers.dominantPower?Math.max(number(values.PhysicalAttack),number(values.MagicalAttack)):number(values[magical?'MagicalAttack':'PhysicalAttack']);
      const attack=attackFor(stats,passiveAnalysis.modifiers);
      const element=passiveAnalysis.modifiers.element || clean(skill.element);
      const targetAnalysis=targetAnalysisFor(skill,element,context);
      const adjustment={...context.targetStatPercents,...passiveAnalysis.battleState?.targetStatPercents};
      if(context.targetStatPercent)adjustment[context.targetStatPercent.parameter]=context.targetStatPercent.value;
      const enemyParameter=(key,parent)=>Boss.parameter(enemy,key,targetAnalysis.terms,adjustment,parent);
      const physicalDefense=enemyParameter('PhysicalDefense',enemyParameter('Defence')),magicDefense=enemyParameter('MagicalDefense',enemyParameter('Mind'));
      const defense=number(context.defense,Math.max(1,targetAnalysis.modifiers.dominantDefence?Math.max(physicalDefense,magicDefense):magical?magicDefense:physicalDefense));
      const resistance=resolvedResistance(skill,element,context);
      // Native target Deffence effects multiply individually; they are not one additive percentage bucket.
      const dmgMagical=clean(skill.dmgType)==='Magic';
      const incomingFactor=targetAnalysis.terms.filter(term=>term.kind===(dmgMagical?'magicReductionPercent':'physicalReductionPercent'))
        .reduce((product,term)=>Math.fround(product*Math.fround(Math.max(0,Math.min(100,100-number(term.value)))/100+2**-23)),1);
      const baseElementFactor=number(catalog.battleRules.elementResistanceValues?.[`eResistance::${resistance}`] ?? catalog.battleRules.elementResistanceValues?.[resistance],{None:1,Weakness:1.5,Halved:0.5,Invalid:0,Absorb:-1}[resistance]??1);
      const factor=Math.fround(baseElementFactor+number(passiveAnalysis.modifiers.weaknessFactorAdd));
      const common={attack,defense,effectiveElement:element,attackSource:lightMagic?'Divine':passiveAnalysis.modifiers.dominantPower?'higher of ATK and MAG':magical?'MAG':'ATK',defenseSource:targetAnalysis.modifiers.dominantDefence?'higher of physical and magic':magical?'magic':'physical',level:stats.level || context.level,targetLevel:number(enemy.level,1),skill,elementFactor:factor,
        outgoingFactor:Math.max(0,passiveAnalysis.damageFactor+number(context.additionalDamagePercent)/100)*incomingFactor,
        criticalBonus:number(passiveAnalysis.modifiers.critDamagePercent)/100,broken:context.broken ?? scenario.broken,exPhase:!!context.extraPhase,
        difficultyGiven:scenario.difficultyGiven,rules:catalog.battleRules,ignoreAllDamagePenalty:!!passiveAnalysis.modifiers.ignoreAreaReduction,
        coefficientScale:1+number(passiveAnalysis.modifiers.coefficientPerLevel)*Math.trunc(number(stats.level || context.level,1))+number(passiveAnalysis.modifiers.coefficientScalePercent)/100,coefficientAdd:number(passiveAnalysis.modifiers.coefficientAdd)+number(passiveAnalysis.modifiers.coefficientPerLuck)*number(context.goodLuck),damageCap:passiveAnalysis.modifiers.damageCapRaised?RAISED_DAMAGE_CAP:DAMAGE_CAP,
        successfulEscapes:number(snapshot.player?.escapeCount ?? snapshot.player?.escapeNum ?? snapshot.player?.successfulEscapes,NaN)};
      const ratios=(skill.ratios || []).slice(0,Math.max(1,number(skill.hits,1))).map(Number).filter(v=>v>0);
      const useRatios=ratios.length?ratios:[1];
      let expected=0,min=0,max=0,breakDamage=0;
      const hits=[];
      const critRate=number(skill.criticalHitRate)+number(passiveAnalysis.modifiers.critRatePercent);
      const gamble=!!passiveAnalysis.modifiers.gambleShot;
      const gambleStageProbability=gamble?(common.broken || context.extraPhase?1:D.gambleHitProbability(number(context.goodLuck),number(passiveAnalysis.modifiers.accuracyBonus))):1;
      const accuracyOptions=accuracyOptionsFor(skill,passiveAnalysis.modifiers,targetAnalysis);
      const accuracyProbability=ordinaryHitProbability(skill,accuracyOptions,{...context,broken:common.broken});
      const hitProbability=gambleStageProbability*accuracyProbability;
      const canCritical=!['Halved','Invalid','Absorb'].includes(resistance);
      const criticalChance=gamble?hitProbability:canCritical?(scenario.critical?1:D.criticalProbability(critRate)):0;
      for(const [hitIndex,hitRatio] of useRatios.entries()){
        const accuracyWeight=accuracyOptions.reflected?0:gamble?1:Array.isArray(context.attackHitOutcomes)?(accuracyOptions.statusResistance<100 && (common.broken || context.extraPhase)?1:Number(context.attackHitOutcomes[hitIndex])):accuracyProbability;
        const hitChance=gamble?(accuracyOptions.statusResistance>=100?0:common.broken || context.extraPhase?1:Array.isArray(context.gambleHitOutcomes)?Number(context.gambleHitOutcomes[hitIndex]):hitProbability):!canCritical?0:Array.isArray(context.criticalOutcomes)?Number(context.criticalOutcomes[hitIndex]):criticalChance;
        const critAnalysis=context.criticalAnalysis || passiveAnalysis;
        const criticalInput={...common,elementFactor:Math.fround(baseElementFactor+number(critAnalysis.modifiers.weaknessFactorAdd)),hitRatio,critical:true,
          attack:attackFor(context.criticalStats || stats,critAnalysis.modifiers),
          outgoingFactor:Math.max(0,critAnalysis.damageFactor+number(context.additionalDamagePercent)/100)*incomingFactor,
          criticalBonus:number(critAnalysis.modifiers.critDamagePercent)/100,coefficientScale:1+number(critAnalysis.modifiers.coefficientPerLevel)*Math.trunc(number(stats.level || context.level,1))+number(critAnalysis.modifiers.coefficientScalePercent)/100,coefficientAdd:number(critAnalysis.modifiers.coefficientAdd)+number(critAnalysis.modifiers.coefficientPerLuck)*number(context.goodLuck),damageCap:critAnalysis.modifiers.damageCapRaised?RAISED_DAMAGE_CAP:DAMAGE_CAP};
        const normal=D.damage({...common,hitRatio,critical:false}),critical=D.damage(criticalInput);
        if(!normal.supported)return {...normal,damage:0,damageMin:0,damageMax:0};
        const normalAmount=normal.healsTarget?0:normal.amount,criticalAmount=critical.healsTarget?0:critical.amount;
        const hitDamage=accuracyWeight*((gamble?0:normalAmount*(1-hitChance))+criticalAmount*hitChance);
        expected+=hitDamage;
        min+=normal.healsTarget?0:accuracyWeight===1?(gamble?(hitChance===1?critical.min:0):hitChance===1?critical.min:normal.min):0;
        max+=normal.healsTarget?0:accuracyWeight>0?(gamble?(hitChance>0?critical.max:0):hitChance>0?critical.max:normal.max):0;
        let hitBreak=0,normalBreakAmount=0,criticalBreakAmount=0;
        if(typeof D.breakDamage==='function'){
          const breakFactor=number(catalog.battleRules.breakElementResistanceValues?.[`eResistance::${resistance}`] ?? catalog.battleRules.breakElementResistanceValues?.[resistance],{None:1,Weakness:3,Halved:.5,Invalid:0,Absorb:0}[resistance]??1);
          const input={skill:{...skill,breakDmg:Math.fround(number(skill.breakDmg)*Math.fround(1+number(passiveAnalysis.modifiers.baseBreakScalePercent)/100))},level:common.level,targetLevel:number(enemy.level,1),elementFactor:Math.fround(breakFactor+number(passiveAnalysis.modifiers.weaknessFactorAdd)),outgoingFactor:passiveAnalysis.breakFactor,flatBonus:number(passiveAnalysis.modifiers.baseBreakAdd),rules:catalog.battleRules,hitRatio,ignoreAllDamagePenalty:!!passiveAnalysis.modifiers.ignoreAreaReduction};
          input.targetFactor=passiveAnalysis.battleState?.targetBreakFactor ?? 1;
          const normalBreak=D.breakDamage({...input,critical:false}),criticalBreak=D.breakDamage({...input,skill:{...skill,breakDmg:Math.fround(number(skill.breakDmg)*Math.fround(1+number(critAnalysis.modifiers.baseBreakScalePercent)/100))},elementFactor:Math.fround(breakFactor+number(critAnalysis.modifiers.weaknessFactorAdd)),outgoingFactor:critAnalysis.breakFactor,flatBonus:number(critAnalysis.modifiers.baseBreakAdd),criticalBonus:number(critAnalysis.modifiers.critDamagePercent)/100,critical:true});
          normalBreakAmount=normalBreak.amount;criticalBreakAmount=criticalBreak.amount;
          hitBreak=accuracyWeight*((gamble?0:normalBreak.amount*(1-hitChance))+criticalBreak.amount*hitChance);
          breakDamage+=hitBreak;
        }
        hits.push({damage:hitDamage,breakDamage:hitBreak,normalDamage:normalAmount,criticalDamage:criticalAmount,normalBreakDamage:normalBreakAmount,criticalBreakDamage:criticalBreakAmount});
      }
      return {supported:true,damage:expected,damageMin:min,damageMax:max,element,resistance,reflected:accuracyOptions.reflected,criticalChance,hitProbability,gambleStageProbability,accuracyProbability,gambleOutcome:gamble?context.gambleOutcome:undefined,
        breakDamage,hits,absorbed:resistance==='Absorb',breakVerified:typeof D.breakDamage==='function',common};
    }
    function gearPassives(equipment){return unique(C.equipmentIds(equipment).flatMap(id=>indexes.equipment.get(id)?.passiveIds || []));}
    const intrinsicBundles=new WeakMap();
    function beforeDamageBundles(skill){
      if(!intrinsicBundles.has(skill))intrinsicBundles.set(skill,(skill.effectBundles || []).filter(bundle=>{
        if(clean(bundle.TargetType)!=='Self' || clean(bundle.activeSkillAddTiming)!=='BeforeDamageCalculation')return false;
        const effect=indexes.effects.get(Number(bundle.effectId));
        return effect && number(effect.prob,100)===100 && number(effect.activationProbability,100)===100 && !P.decode(effect).unsupported;
      }));
      return intrinsicBundles.get(skill);
    }
    function intrinsicEffects(skill,context={}){
      return beforeDamageBundles(skill).filter(bundle=>P.condition(bundle.conditionData || {Condition:'None'},{...context,skill}).state==='yes')
        .map(bundle=>Number(bundle.effectId));
    }
    const constantRollTerms=new Set(['statFlat','statPercent','resistance','physicalReductionPercent','magicReductionPercent']);
    const staticRollEffectKinds=new Set([
      'statFlat','statPercent','damagePercent','elementDamagePercent','elementBreakPercent','breakPercent',
      'critRatePercent','critDamagePercent','accuracyBonus','damageCapRaised','dominantPower','dominantDefence',
      'imbue','resistance','statusResistance','allReductionPercent','physicalReductionPercent','magicReductionPercent',
      'physicalEvasionPercent','magicEvasionPercent','weaknessFactorAdd','coefficientAdd','coefficientScalePercent',
      'baseBreakScalePercent','baseBreakAdd','coefficientPerLevel','ignoreAreaReduction','recoveryFactor',
      'reflect','reflectPenetration','utility',
    ]);
    const staticPassives=new Map(),staticEffects=new Map(),liveRollCache=new Map();
    function effectChangesWithCombat(id){
      const key=Number(id);
      if(!staticEffects.has(key)){
        const effect=indexes.effects.get(key);
        if(!effect){staticEffects.set(key,true);}
        else {
          const term=P.decode(effect);
          const isStatic=!term.unsupported && staticRollEffectKinds.has(term.kind) &&
            !term.tests.length && !term.eventTiming && clean(effect.condition?.Condition || 'None')==='None';
          staticEffects.set(key,isStatic);
        }
      }
      return !staticEffects.get(key);
    }
    function changesWithCombat(id){
      if(!staticPassives.has(id)){
        const passive=indexes.passives.get(id);
        const fixed=(passive?.effectBundles || []).every(bundle=>{
          const effect=indexes.effects.get(Number(bundle.effectId));
          if(!effect)return true;
          const term=P.decode(effect);
          if(term.unsupported)return true;
          return constantRollTerms.has(term.kind) && !term.tests.length && !term.eventTiming &&
            clean(bundle.passiveSkillAddTiming)==='SpawnUnit' && Number(effect.duration)<0 &&
            clean(bundle.conditionData?.Condition || 'None')==='None' && clean(effect.condition?.Condition || 'None')==='None';
        });
        staticPassives.set(id,fixed);
      }
      return !staticPassives.get(id);
    }
    function rollState(passiveIds,skill,characterId,equipment,context){
      let key;
      if(context?.round && equipment && !isGambleSkill(skill) && !context.attackHitOutcomes && !context.criticalOutcomes){
        // Permanent unconditional stats, resistance, and static buffs cannot change the player's outgoing roll as HP, MP and turn history change.
        const battleEffectIds=(context.battleEffects || []).flatMap(source=>source.targetEffectIds || source.effectIds || (source.effectId?[source.effectId]:[]));
        const fixed=!beforeDamageBundles(skill).length &&
          !(context.activeEffectIds || []).some(effectChangesWithCombat) &&
          !battleEffectIds.some(effectChangesWithCombat) &&
          !passiveIds.some(changesWithCombat) && !(context.passiveIdOccurrences || []).some(changesWithCombat);
        const inputs=fixed?{broken:context.broken,extraPhase:context.extraPhase,defense:context.defense,round:timedEnemy?context.round:undefined,
          activeEffectIds:context.activeEffectIds,battleEffects:context.battleEffects,
          enemyEffectIds:context.enemyEffectIds,element:context.element,critical:context.critical,areaEffect:context.areaEffect,
          targetStatPercent:context.targetStatPercent,targetStatPercents:context.targetStatPercents,additionalDamagePercent:context.additionalDamagePercent,
          buffCount:context.buffCount,targetBadStatusCount:context.targetBadStatusCount,targetHasActiveBadStatus:context.targetHasActiveBadStatus,
          targetLiveStatusIds:context.targetLiveStatusIds,targetStatusIds:context.targetStatusIds,targetBreakFactor:context.targetBreakFactor,
          passiveIdOccurrences:context.passiveIdOccurrences}:context;
        // Only deterministic templates are reused. Each sample still pays costs, draws hits, and advances its own state.
        key=JSON.stringify([characterId,skill.id,equipment.weaponId,equipment.armorId,equipment.accessoryIds,equipment.visionId,passiveIds,inputs]);
        if(liveRollCache.has(key))return liveRollCache.get(key);
      }
      const activeEffectIds=[...(context?.activeEffectIds || [])];
      for(const id of intrinsicEffects(skill,context))if(!activeEffectIds.includes(id))activeEffectIds.push(id);
      context={...freshDamageContext(characterId,equipment,context?.equippedSkillIds),...context,activeEffectIds};
      const stateAnalysis=analysis(passiveIds,skill,context),criticalAnalysis=analysis(passiveIds,skill,{...context,critical:true});
      const state=S.characterStats(catalog,snapshot,characterId,equipment,stateAnalysis.terms);
      const criticalStats=S.characterStats(catalog,snapshot,characterId,equipment,criticalAnalysis.terms).stats;
      const result=rollDamage({...state.stats,level:state.level},skill,stateAnalysis,{...context,level:state.level,criticalAnalysis,criticalStats});
      if(key){
        if(liveRollCache.size>=4096)liveRollCache.delete(liveRollCache.keys().next().value);
        liveRollCache.set(key,result);
      }
      return result;
    }
    // locked: pinned learned ids (see evaluate); always equipped. Empty means the unpinned search, unchanged.
    function roleProfilesFor(prepared,equipment,allPassives,buildContext,passiveIdOccurrences){
      const characterId=prepared.saved.id;
      const profiles=new Map(),hps=planningAllyHps(characterId);
      for(const heal of prepared.healSkills){
        const action={role:'healer',skillId:heal.id,group:clean(heal.target)!=='Single',amount:0,hpPercent:0};
        if(clean(heal.calcType)==='TargetMaxHPRatio')action.hpPercent=number(heal.mag);
        else if(clean(heal.calcType)==='Fixed'){
          const modifiers=analysis(allPassives,heal,{...buildContext,passiveIdOccurrences}).modifiers;
          action.amount=Math.min(modifiers.damageCapRaised?RAISED_DAMAGE_CAP:DAMAGE_CAP,
            Math.trunc(Math.fround(number(heal.mag)*number(modifiers.recoveryFactor,1))));
        }
        else{
          const passive=analysis(allPassives,heal,{...buildContext,passiveIdOccurrences}),modifiers=passive.modifiers;
          const current=S.characterStats(catalog,snapshot,characterId,equipment,passive.terms);
          const scale=1+number(modifiers.coefficientPerLevel)*current.level+number(modifiers.coefficientScalePercent)/100;
          const coefficient=Math.fround(Math.fround(number(heal.mag)*Math.fround(scale))+number(modifiers.coefficientAdd));
          action.amount=D.recovery({divine:number(current.stats.Divine),coefficient,recoveryFactor:modifiers.recoveryFactor,rules:catalog.battleRules,
            cap:modifiers.damageCapRaised?RAISED_DAMAGE_CAP:DAMAGE_CAP,allDamage:!!heal.isApplyAllMag && !modifiers.ignoreAreaReduction}).amount;
        }
        action.value=roleCapacity(action,hps);profiles.set('healer:'+heal.id,action);
      }
      for(const protect of prepared.protectSkills){
        const data=prepared.protections.get(protect.id);
        const moves=bossThreat?.skills || [],share=moves.reduce((sum,m)=>sum+m.share,0);
        const percent=share?moves.reduce((sum,m)=>sum+m.share*number(m.damageType==='Physic'?data.physical:data.magical),0)/share:
          Math.max(number(data.physical),number(data.magical));
        const conditionalPercent=Math.max(0,...(bossThreat?.scriptedSkills || []).map(m=>number(m.damageType==='Physic'?data.physical:data.magical)));
        const action={role:'protector',skillId:protect.id,group:clean(protect.target)!=='Single',...data,percent,conditionalPercent};
        action.value=roleCapacity(action,hps);profiles.set('protector:'+protect.id,action);
      }
      return profiles;
    }
    function passivePackage(prepared,visionId,skill,equipment,freeIds,turn={reservedIds:[],context:{}},locked=[],shouldStop=()=>false,quick=false,report=null){
      if(prepared.fixed){
        const masterIds=prepared.equippedIds.filter(id=>indexes.masterSkills.has(id));
        const ids=prepared.equippedIds.filter(id=>indexes.passives.has(id));
        const equippedIds=prepared.equippedIds.filter(id=>id!==skill.id && !turn.reservedIds.includes(id));
        const activeEquipped=prepared.equippedIds.includes(skill.id);
        return {ids,masterIds,passiveIds:unique([...ids,...masterIds.flatMap(id=>indexes.masterSkills.get(id)?.grants?.passiveIds || [])]),
          equippedIds,freeActiveIds:activeEquipped?[...prepared.free].filter(id=>id!==skill.id):[...prepared.free],
          cost:equipCostOf(equippedIds)+(activeEquipped?number(skill.equipCost):0),activeCost:activeEquipped?number(skill.equipCost):0,activeSlots:activeEquipped?1:0};
      }
      const freeOccurrences=S.passiveIdOccurrences(catalog,prepared.borrowed,equipment);
      const freeEquipTerms=analysis(freeIds,skill,{normalAttackSkillId:NORMAL_ATTACK_IDS[prepared.saved.id],passiveIdOccurrences:freeOccurrences}).terms;
      const stats0=S.characterStats(catalog,snapshot,prepared.saved.id,equipment,freeEquipTerms);
      const reservedCost=equipCostOf(turn.reservedIds);
      const totalBudget=number(stats0.skillBudget,prepared.learn.skillBudget)-reservedCost,totalSlots=number(stats0.maxSkillSlots,8)-turn.reservedIds.length;
      const possiblePassives=[...freeIds,...prepared.optionalPassives];
      const scoreRepeats=possiblePassives.some(id=>repeatPassives.has(id)) && !turn.scoringLeaves && turn.leaves?.length && turn.leaves.every(leaf=>allowsRepeatProjection(turn,leaf));
      if(turn.leaves?.length && possiblePassives.some(id=>commandPassives.has(id) || scoreRepeats && mpCostPassiveIds.has(id))){
        turn=commandTurn(turn,prepared,equipment,{equippedIds:locked,freeActiveIds:[...prepared.free]},skill.id);
      }
      const effectiveElement=analysis(freeIds,skill,{normalAttackSkillId:NORMAL_ATTACK_IDS[prepared.saved.id],passiveIdOccurrences:freeOccurrences}).modifiers.element;
      const commandHistory=new Set(),paths=[];
      for(const step of turn.steps || []){
        if(step.nativeRepeat)continue;
        commandHistory.add(step.skillId);
        if(step.kind!=='wrapper')paths.push([...commandHistory]);
      }
      const leafContexts=(turn.scoringLeaves || turn.leaves)?.filter(leaf=>!leaf.nativeRepeat).map((leaf,i)=>({skillId:leaf.skillId,
        context:paths[i] && !turn.scoringLeaves?{...leaf.context,currentSkillIds:paths[i]}:leaf.context})) || [{skillId:skill.id,context:turn.context}];
      const contextCounts=new Map();
      for(const leaf of leafContexts){const key=JSON.stringify(leaf),entry=contextCounts.get(key);if(entry)entry.count++;else contextCounts.set(key,{...leaf,count:1});}
      const gcd=(a,b)=>b?gcd(b,a%b):a;
      const divisor=[...contextCounts.values()].reduce((factor,entry)=>gcd(factor,entry.count),0);
      // Sibling order does not change the surrogate, but referenceDamage sums every leaf, so the leaf count stays in the key.
      const projectUptime=scenario.rounds>1 && !turn.stateful && (goals.has('damage') || goals.has('stagger'));
      const contextKey=JSON.stringify([...contextCounts].sort(([a],[b])=>a.localeCompare(b)).map(([key,entry])=>[key,entry.count/divisor]))+
        `:leaves=${leafContexts.length}`+(scoreRepeats || projectUptime?`:mp=${turn.mp}`:'');
      const baselineKey=freeOccurrences.slice().sort((a,b)=>a-b).join(',');
      const gearKey=JSON.stringify([equipment.weaponId,equipment.armorId,equipment.accessoryIds]);
      const key=`${quick}:${prepared.saved.id}:${visionId}:${prepared.current}:${skill.id}:${effectiveElement}:${totalBudget}:${totalSlots}:${goalKey}:${!!turn.stateful}:${turn.mp}:${(turn.wrapperIds || []).join(',')}:${turn.reservedIds.join(',')}:${contextKey}:free=${baselineKey}:gear=${gearKey}${locked.length?`:pins=${locked.join(',')}`:''}`;
      if(packageCache.has(key))return packageCache.get(key);
      const reference=equipment;
      const requiredIds=unique([skill.id,...turn.reservedIds]);
      const freeSkills=ids=>new Set([...prepared.free,...ids.flatMap(id=>indexes.masterSkills.get(id)?.grants?.activeIds || [])]);
      const physical=requiredIds.filter(id=>indexes.skills.has(id) && !prepared.free.has(id) && !locked.includes(id));
      const initialCount=equippedCommandActiveCount(prepared.saved.id,equipment,unique([...locked,...physical]));
      function castCountFor(sources){
        return initialCount-physical.filter(id=>sources.some(source=>indexes.masterSkills.get(source)?.grants?.activeIds?.includes(id))).length;
      }
      const baseIds=unique(freeIds),baseAnalysis=analysis(baseIds,skill,{...turn.context,passiveIdOccurrences:freeOccurrences});
      const baseFinal=S.characterStats(catalog,snapshot,prepared.saved.id,reference,baseAnalysis.terms);
      const checkThreat=!!bossThreat?.skills.length && (projectUptime || goals.has('durability') || requirements.survive);
      const incoming=(state,effects)=>checkThreat?averageThreat(bossDefense(prepared.saved.id,state.stats,state.level,effects),{splitTargets:true}):0;
      const baseThreat=incoming(baseFinal,baseAnalysis);
      // Estimate how many ordinary casts a package can fund and survive. The complete fight
      // still resolves actual boss selections, initiative, stagger, LB and recovery timing.
      const costBySource=new Map();
      function ordinaryRounds(state,occurrences,threat){
        if(!projectUptime)return 1;
        const maxMp=number(state.stats.MaxMagicPoint ?? state.stats.MagicPoint);
        const costSources=occurrences.filter(id=>mpCostPassiveIds.has(id) || openingSourceIds.has(id));
        // Price every round: a timed BeginTurn discount (an opening) expires after its duration,
        // so its round-1 price must not be assumed for the whole fight.
        const costAt=round=>{
          const priceKey=`${costSources.join(',')}@${round}`;
          if(!costBySource.has(priceKey))costBySource.set(priceKey,turn.steps?.length?priceTurn(turn,costSources,{lbPercent:0,round}).turn.mp:number(turn.mp));
          return costBySource.get(priceKey);
        };
        const costs=Array.from({length:scenario.rounds},(_,i)=>costAt(i+1));
        let mp=Math.floor(maxMp*scenario.mpPercent/100),casts=scenario.rounds;
        if(costs.reduce((sum,cost)=>sum+cost,0)>mp){
          const regen=mpRecoveryEntries(occurrences).reduce((sum,g)=>sum+D.mpRecoveryAmount(maxMp,g.value,g.ratio),0);
          casts=0;
          for(let round=0;round<scenario.rounds;round++){
            mp=Math.min(maxMp,mp+regen);
            if(mp>=costs[round]){mp-=costs[round];casts++;}
          }
        }
        const survival=threat>0?Math.max(1,state.stats.MaxHitPoint/threat):scenario.rounds;
        return Math.min(casts,survival)/scenario.rounds;
      }
      const baseUptime=ordinaryRounds(baseFinal,freeOccurrences,baseThreat);
      // Reuse reference rolls only for the same gear, leaf context and passive sources.
      function referenceRoll(ids,leafSkill,context,occurrences){
        context={accuracyModeled:isAttack(leafSkill),...context,passiveIdOccurrences:occurrences};
        const rollKey=`${prepared.saved.id}:${leafSkill.id}:${gearKey}:${JSON.stringify(context)}:${ids.slice().sort((a,b)=>a-b).join(',')}`;
        if(referenceRollCache.has(rollKey))return referenceRollCache.get(rollKey);
        const effects=analysis(ids,leafSkill,context);
        const state=S.characterStats(catalog,snapshot,prepared.saved.id,reference,effects.terms);
        const roll=rollDamage({...state.stats,level:state.level},leafSkill,effects,{level:state.level});
        // An eligible source only adds a clone when all higher-priority sources have failed.
        const failure=effects.modifiers.automaticRepeats.reduce((chance,entry)=>
          chance*(1-Math.max(0,Math.min(100,entry.chance+effects.modifiers.automaticRepeatChanceBonus))/100),1);
        const result={damage:roll.damage,breakDamage:roll.breakDamage,repeatProbability:1-failure,
          repeatCost:failure<1?mpCostForStep(leafSkill,occurrences,context).cost:0,
          availableMp:Math.floor(number(state.stats.MaxMagicPoint ?? state.stats.MagicPoint)*scenario.mpPercent/100)};
        if(referenceRollCache.size<200000)referenceRollCache.set(rollKey,result);
        return result;
      }
      function referenceDamage(ids,occurrences,commandCount,health){
        let cloneMpSpent=0,selectedMp;
        const rolls=[...contextCounts.values()].map(({skillId,context,count})=>{
          const leafSkill=indexes.skills.get(skillId);
          if(turn.leaves?.find(leaf=>leaf.skillId===skillId && leaf.kind==='support'))return {damage:0,breakDamage:0};
          const roll=referenceRoll(ids,leafSkill,{...context,...health,equippedCommandActiveCount:commandCount},occurrences);
          let casts=count;
          if(scoreRepeats && roll.repeatProbability>0){
            selectedMp ??= priceTurn(turn,occurrences,{lbPercent:0}).turn.mp;
            const available=Math.max(0,roll.availableMp-selectedMp-cloneMpSpent);
            const repeats=roll.repeatProbability*Math.min(count,roll.repeatCost?Math.floor(available/roll.repeatCost):count);
            casts+=repeats;cloneMpSpent+=repeats*roll.repeatCost;
          }
          return {damage:roll.damage*casts,breakDamage:roll.breakDamage*casts};
        });
        return {damage:rolls.reduce((sum,roll)=>sum+roll.damage,0),breakDamage:rolls.reduce((sum,roll)=>sum+roll.breakDamage,0)};
      }
      const baseline=referenceDamage(baseIds,freeOccurrences,initialCount);
      const roleGoals=goals.has('healing') || goals.has('protection');
      const supportScoreFor=(sourceIds,occurrences,stats,roll)=>{
        let score=0;
        if(roleGoals){
          const hps=planningAllyHps(prepared.saved.id),hp=hps.reduce((sum,value)=>sum+value,0);
          const profiles=roleProfilesFor(prepared,reference,sourceIds,turn.context,occurrences);
          const mp=Math.floor(number(stats.MaxMagicPoint)*scenario.mpPercent/100);
          const available=[...profiles.values()].filter(action=>mpCostForStep(indexes.skills.get(action.skillId),occurrences,turn.context || {}).cost<=mp);
          if(goals.has('healing'))score+=Math.max(0,...available.filter(a=>a.role==='healer').map(a=>a.value))/hp;
          if(goals.has('protection'))score+=Math.max(0,...available.filter(a=>a.role==='protector').map(a=>a.value))/(100*hps.length);
        }
        if(goals.has('limit') && prepared.limitMax>0){
          // Use the same stagger threshold and charge rules as the final forecast on the reference action.
          const limit=limitInfo(prepared,reference,sourceIds,{passiveIdOccurrences:occurrences});
          const preview=simulateFight([{id:prepared.saved.id,agility:stats.Agility,passiveIds:sourceIds,passiveIdOccurrences:occurrences,
            availableMp:Math.floor(number(stats.MaxMagicPoint)*scenario.mpPercent/100),
            damage:roll.damage,brokenDamage:roll.damage,breakDamage:roll.breakDamage,turnMp:turn.mp,limit}]);
          score+=number(preview.gauge[prepared.saved.id])/100;
        }
        return score;
      };
      const baselineSupport=roleGoals || goals.has('limit')?supportScoreFor(baseIds,freeOccurrences,baseFinal.stats,baseline):0;
      // This is an ordering hint; the joint path keys it by actual gear and scores complete sets below.
      const valuePrefix=`${prepared.saved.id}:${visionId}:${skill.id}:${effectiveElement}:${!!turn.stateful}:${turn.mp}:${(turn.wrapperIds || []).join(',')}:${contextKey}:free=${baselineKey}:gear=${gearKey}:count=${initialCount}:`;
      function valueOf(ids,occurrences,sources){
        const count=castCountFor(sources),valueKey=valuePrefix+count+':'+occurrences.slice().sort((a,b)=>a-b).join(',');
        if(!valueCache.has(valueKey) && valueCache.size<200000)valueCache.set(valueKey,computeValue(ids,occurrences,count));
        return valueCache.get(valueKey) ?? computeValue(ids,occurrences,count);
      }
      function computeValue(ids,occurrences,commandCount){
        const allOccurrences=[...freeOccurrences,...occurrences];
        const candidateAnalysis=analysis(unique([...baseIds,...ids]),skill,{normalAttackSkillId:NORMAL_ATTACK_IDS[prepared.saved.id],element:effectiveElement,...turn.context,passiveIdOccurrences:allOccurrences});
        const final=S.characterStats(catalog,snapshot,prepared.saved.id,reference,candidateAnalysis.terms);
        const calculated=referenceDamage(unique([...baseIds,...ids]),allOccurrences,commandCount);
        const threat=incoming(final,candidateAnalysis),uptime=ordinaryRounds(final,allOccurrences,threat);
        const avoided=Math.max(0,baseThreat-threat)*scenario.rounds;
        const directDefense=bossThreat?.skills.length?0:['PhysicalDefense','MagicalDefense'].reduce((sum,key)=>sum+Math.max(0,
          (candidateAnalysis.modifiers.dominantDefence?defenseSum(final.stats,candidateAnalysis.modifiers)/2:number(final.stats[key]))-
          (baseAnalysis.modifiers.dominantDefence?defenseSum(baseFinal.stats,baseAnalysis.modifiers)/2:number(baseFinal.stats[key])))*2,0);
        const value=goalScore({damage:Math.max(0,calculated.damage*uptime-baseline.damage*baseUptime),
          breakDamage:Math.max(0,calculated.breakDamage*uptime-baseline.breakDamage*baseUptime),
          durability:(bossThreat?.skills.length ? .5 : .05)*(avoided+Math.max(0,number(final.stats.MaxHitPoint)-number(baseFinal.stats.MaxHitPoint)))+directDefense});
        if(!Number.isFinite(value))return 0;
        const hp=number(final.stats.MaxHitPoint),baseHp=number(baseFinal.stats.MaxHitPoint);
        const hpProgress=requirements.minHp?Math.max(0,Math.min(requirements.minHp,hp)-Math.min(requirements.minHp,baseHp))/requirements.minHp:0;
        const survivalProgress=requirements.survive?Math.min(1,(avoided+Math.max(0,hp-baseHp))/Math.max(1,baseHp)):0;
        const matchedElement=requirements.element && candidateAnalysis.modifiers.element===requirements.element && effectiveElement!==requirements.element;
        const improvedSupport=roleGoals || goals.has('limit')?Math.max(0,supportScoreFor(unique([...baseIds,...ids]),allOccurrences,final.stats,calculated)-baselineSupport):0;
        return value+improvedSupport+hpProgress+survivalProgress+Number(!!matchedElement);
      }
      const masters=(prepared.learn.masterSkillIds || []).map(id=>indexes.masterSkills.get(id)).filter(m=>m && m.grants && ((m.grants.passiveIds || []).length || (m.grants.activeIds || []).length));
      const source=id=>indexes.passives.get(id) || indexes.masterSkills.get(id);
      const expanded=ids=>unique(ids.flatMap(id=>indexes.masterSkills.get(id)?.grants?.passiveIds || [id]));
      const expandedOccurrences=ids=>S.passiveIdOccurrences(catalog,[],null,ids);
      const grantors=masters.filter(m=>(m.grants.activeIds || []).some(id=>requiredIds.includes(id)));
      // The seed tries inexpensive Spirits that supply otherwise unavailable required commands first.
      if(quick)grantors.sort((a,b)=>requiredIds.filter(id=>!prepared.free.has(id) && b.grants.activeIds.includes(id)).length-
        requiredIds.filter(id=>!prepared.free.has(id) && a.grants.activeIds.includes(id)).length || a.equipCost-b.equipCost);
      const forced=[null,...(quick?grantors.slice(0,2):grantors)];
      // Pins already reserved by the turn (or the attack itself) are charged there, not twice.
      const pins=locked.filter(id=>id!==skill.id && !turn.reservedIds.includes(id));
      const pinPackage=pins.filter(id=>source(id)),pinActives=pins.filter(id=>!source(id));
      let sourceIds=unique([...prepared.learned,...masters.map(m=>m.id)]);
      if(quick && sourceIds.length>24){
        // Order a bounded seed using each source's native, condition-checked modifiers. The full
        // damage/stat evaluator and AP knapsack still compare every shortlisted source below.
        const leafContext=leafContexts.find(leaf=>leaf.skillId===skill.id)?.context || turn.context;
        const magic=clean(skill.calcType)==='Magic',relevant=[magic?(clean(skill.element)==='Light'?'Divine':'MagicalAttack'):'PhysicalAttack'];
        const STAT_BASIS={
          Attack:['PhysicalAttack','Attack'],PhysicalAttack:['PhysicalAttack','Attack'],
          Intelligence:['MagicalAttack','Intelligence'],MagicalAttack:['MagicalAttack','Intelligence'],
          HitPoint:['MaxHitPoint','HitPoint'],MaxHitPoint:['MaxHitPoint','HitPoint'],
          Defence:['PhysicalDefense','Defence'],PhysicalDefense:['PhysicalDefense','Defence'],
          Mind:['MagicalDefense','Mind'],MagicalDefense:['MagicalDefense','Mind'],
          MagicPoint:['MaxMagicPoint','MagicPoint'],MaxMagicPoint:['MaxMagicPoint','MagicPoint'],
          Divine:['Divine'],Agility:['Agility'],
        };
        const incomingElements=new Set((bossThreat?.skills || []).map(move=>clean(indexes.skills.get(move.id)?.element)));
        const ranks=sourceIds.map(id=>{
          const passiveIds=expanded([id]),m=analysis(passiveIds,skill,{...leafContext,level:baseFinal.level,element:effectiveElement,equippedCommandActiveCount:castCountFor([id]),
            normalAttackSkillId:NORMAL_ATTACK_IDS[prepared.saved.id],lbCapacity:prepared.limitMax}).modifiers;
          const statGain=key=>{
            const [norm,alt]=STAT_BASIS[key] || [key];
            const pct=number(m.statPercent[norm])+(alt?number(m.statPercent[alt]):0);
            const flat=number(m.statFlat[norm])+(alt?number(m.statFlat[alt]):0);
            return pct+flat*100/Math.max(1,number(baseFinal.stats[norm],alt?number(baseFinal.stats[alt]):0));
          };
          let score=relevant.reduce((sum,key)=>sum+statGain(key),0)+m.damagePercent+m.elementDamagePercent+m.coefficientScalePercent+
            100*m.coefficientAdd/Math.max(1,skill.mag)+m.coefficientPerLevel*baseFinal.level*100+
            Math.max(0,m.skillHistoryMultiplier-1)*100+m.critRatePercent/2+m.critDamagePercent/4+
            (m.damageCapRaised?50:0)+(m.dominantPower?30:0)+m.automaticRepeats.reduce((sum,r)=>sum+r.chance,0);
          if(m.element!==effectiveElement && resolvedResistance(skill,m.element)==='Weakness')score+=50;
          if(requirements.element && m.element===requirements.element && effectiveElement!==requirements.element)score+=100;
          if(goals.has('stagger'))score+=m.breakPercent+m.elementBreakPercent+m.baseBreakScalePercent+m.baseBreakAdd;
          if(goals.has('durability') || requirements.survive || requirements.minHp)score+=statGain('HitPoint')+statGain('Defence')+statGain('Mind')+
            m.physicalReductionPercent+m.magicReductionPercent+m.physicalEvasionPercent+m.magicEvasionPercent;
          if(goals.has('healing'))score+=statGain('Divine');
          if(goals.has('limit') && prepared.limitMax>0){
            // Limit Burst sources change no damage modifier, so rank them by their gauge traits (in % of the gauge).
            const lt=limitTraits(passiveIds,prepared.limitMax),gauge=Math.max(1,prepared.limitMax);
            score+=Math.max(0,lt.mult-1)*100+100*(lt.initial+lt.fillOnStagger+lt.recuperate)/gauge;
          }
          // A resistance or resource source may enable another cast without increasing damage per hit.
          const economy=baseUptime<1 && (statGain('MagicPoint')>0 || passiveIds.some(pid=>mpCostPassiveIds.has(pid)) ||
            mpRecoveryEntries(passiveIds).length || [...incomingElements].some(element=>m.resistances[element]));
          const economicValue=economy?valueOf(passiveIds,expandedOccurrences([id]),[id]):0;
          return {id,score,cost:number(source(id)?.equipCost),economicValue};
        }).sort((a,b)=>b.score-a.score || a.cost-b.cost);
        const economy=ranks.filter(row=>row.economicValue>0).sort((a,b)=>b.economicValue-a.economicValue || a.cost-b.cost);
        sourceIds=unique([...ranks.slice(0,20).map(row=>row.id),...economy.slice(0,4).map(row=>row.id),...(prepared.saved.equippedSkillIds || []).filter(id=>source(id))]);
      }
      let result=null,bestValue=-Infinity,packageTruncated=false,valuedSources=0;
      const stopPackage=()=>{if(shouldStop()){packageTruncated=true;return true;}return false;};
      function fundedPackage(equippedIds){
        const masterIds=equippedIds.filter(id=>indexes.masterSkills.has(id)),ids=equippedIds.filter(id=>indexes.passives.has(id));
        const granted=freeSkills(masterIds),activeFree=granted.has(skill.id);
        const activeCost=activeFree?0:number(skill.equipCost),activeSlots=Number(!activeFree);
        const cost=equipCostOf(equippedIds)+activeCost;
        const reservedIds=[...turn.reservedIds.filter(id=>!granted.has(id)),...pinActives.filter(id=>!granted.has(id))];
        if(cost+equipCostOf(reservedIds)>stats0.skillBudget || equippedIds.length+activeSlots+reservedIds.length>stats0.maxSkillSlots)return null;
        return {ids,passiveIds:expanded(equippedIds),masterIds,equippedIds,freeActiveIds:[...granted],cost,activeCost,activeSlots,reservedIds};
      }
      const packageValue=p=>valueOf(p.passiveIds,expandedOccurrences(p.equippedIds),p.equippedIds);
      // If equally costly additions tie on the full-HP opening, compare their outgoing
      // damage after a damaging encounter selection. An absorb on a different selection
      // does not guarantee the caster is at full HP when its next command resolves.
      function valueAfterHit(p){
        if(scenario.rounds<=1 || !hasIncoming)return 0;
        const ids=unique([...baseIds,...p.passiveIds]),occurrences=[...freeOccurrences,...expandedOccurrences(p.equippedIds)];
        const effects=analysis(ids,skill,{...turn.context,passiveIdOccurrences:occurrences});
        const state=S.characterStats(catalog,snapshot,prepared.saved.id,reference,effects.terms);
        const defender=bossDefense(prepared.saved.id,state.stats,state.level,effects);
        const hit=bossThreat?.skills.length?Math.max(0,...bossThreat.skills.map(move=>Boss.expected(threatHit(move,defender)))):
          scenario.incomingDamage*fixedReductionFactor(effects,scenario.incomingType);
        const maxHp=state.stats.MaxHitPoint,currentHp=Math.max(1,maxHp-Math.max(0,hit));
        return goalScore(referenceDamage(ids,occurrences,castCountFor(p.equippedIds),{maxHp,currentHp,hpPercent:100*currentHp/maxHp}));
      }
      for(const fixed of forced){
        if(result && stopPackage())break;
        const fixedIds=unique([...(fixed?[fixed.id]:[]),...pinPackage]),fixedPassives=expanded(fixedIds),activeFree=freeSkills(fixedIds).has(skill.id);
        const reservedIds=turn.reservedIds.filter(id=>!freeSkills(fixedIds).has(id));
        const activeCost=activeFree?0:number(skill.equipCost),activeSlots=activeFree?0:1;
        const pinnedActives=pinActives.filter(id=>!freeSkills(fixedIds).has(id));
        const fixedCost=(fixed?number(fixed.equipCost):0)+pinPackage.filter(id=>id!==fixed?.id).reduce((sum,id)=>sum+number(source(id)?.equipCost),0)+equipCostOf(pinnedActives);
        const budget=number(stats0.skillBudget)-equipCostOf(reservedIds)-activeCost-fixedCost,slots=number(stats0.maxSkillSlots,8)-reservedIds.length-activeSlots-fixedIds.length-pinnedActives.length;
        if(budget<0 || slots<0)continue;
        const fixedValue=valueOf(fixedPassives,expandedOccurrences(fixedIds),fixedIds),entries=[];
        for(const id of sourceIds){
          report?.('ability sources',valuedSources++,sourceIds.length*forced.length);
          if(stopPackage())break;
          // One paid slot per learned source. Gear and Spirits can supply separate instances;
          // the native effect evaluator decides whether the additional occurrence stacks.
          if(fixedIds.includes(id) || turn.reservedIds.includes(id))continue;
          const item=source(id);if(!item)continue;
          const sources=[...fixedIds,id];
          const value=Math.max(0,valueOf(unique([...fixedPassives,...expanded([id])]),expandedOccurrences(sources),sources)-fixedValue);
          if(value>0)entries.push({id,cost:Math.max(0,number(item.equipCost)),value});
        }
        const selected=unique([...fixedIds,...knapsack(entries,budget,slots,stopPackage)]);
        const masterIds=selected.filter(id=>indexes.masterSkills.has(id));
        const covered=new Set(expanded(masterIds));
        const ids=selected.filter(id=>{
          if(!indexes.passives.has(id))return false;
          if(!covered.has(id) || pinPackage.includes(id))return true;
          const without=selected.filter(other=>other!==id);
          return valueOf(expanded(selected),expandedOccurrences(selected),selected)>valueOf(expanded(without),expandedOccurrences(without),without);
        });
        let proposal=fundedPackage([...masterIds,...ids]);
        if(!proposal)continue;
        let value=packageValue(proposal);
        // Singleton estimates can charge two slots for the same resistance or status.
        // Spend any slots recovered above on real marginal gains against the retained sources.
        while(proposal.equippedIds.length<selected.length && !stopPackage()){
          let next=null,nextValue=value,nextAfterHit;
          for(const entry of entries){
            if(stopPackage())break;
            if(proposal.equippedIds.includes(entry.id))continue;
            const trial=fundedPackage([...proposal.equippedIds,entry.id]);
            if(!trial)continue;
            const score=packageValue(trial);
            if(score>nextValue || next && score===nextValue && trial.cost<next.cost){
              next=trial;nextValue=score;nextAfterHit=undefined;
            }else if(next && score===nextValue && trial.cost===next.cost){
              nextAfterHit ??=valueAfterHit(next);
              const afterHit=valueAfterHit(trial);
              if(afterHit>nextAfterHit){next=trial;nextAfterHit=afterHit;}
            }
          }
          if(!next)break;
          proposal=next;value=nextValue;
        }
        if(value>bestValue || value===bestValue && (!result || proposal.cost<result.cost)){bestValue=value;result=proposal;}
      }
      // With pins, no affordable package means this attack cannot be used (evaluate skips a null package).
      if(!result && !locked.length)result={ids:[],passiveIds:[],masterIds:[],equippedIds:[],freeActiveIds:[...prepared.free],cost:prepared.free.has(skill.id)?0:number(skill.equipCost),activeCost:prepared.free.has(skill.id)?0:number(skill.equipCost),activeSlots:prepared.free.has(skill.id)?0:1};
      if(!packageTruncated)packageCache.set(key,result);
      return result;
    }
    const equipCostOf=ids=>ids.reduce((sum,id)=>sum+number((indexes.skills.get(id) || indexes.passives.get(id) || indexes.masterSkills.get(id))?.equipCost),0);
    // LB gauge passives: fill-rate multiplier (IncreaseParameterVariation on LimitBurstPoint; strongest one counts),
    // flat fill when this unit staggers (ParameterVariation at Break) and refund after a Limit Burst (Recuperate).
    function limitTraits(passiveIds,limitMax=100){
      const traits={mult:1,initial:0,fillOnStagger:0,recuperate:0,effectIds:[]};
      for(const id of passiveIds)for(const bundle of indexes.passives.get(id)?.effectBundles || []){
        const effect=indexes.effects.get(Number(bundle.effectId));
        if(!effect || clean(bundle.TargetType)!=='Self' || clean(bundle.targetRelation)!=='Friendlies' ||
          clean(bundle.conditionData?.Condition || 'None')!=='None' || clean(effect.condition?.Condition || 'None')!=='None' ||
          number(effect.prob,100)!==100 || number(effect.activationProbability,100)!==100 || traits.effectIds.includes(effect.id))continue;
        const value=number(effect.params[0]);
        const type=clean(effect.type),timing=clean(bundle.passiveSkillAddTiming);
        if(type==='InitialLimitBurstPoint' && timing==='SpawnUnit')traits.initial+=value;
        else if(Number(effect.params?.[1])!==LB_PARAMETER)continue;
        else if(type==='IncreaseParameterVariation' && timing==='SpawnUnit')traits.mult=Math.max(traits.mult,value/100);
        else{
          const mode=Number(effect.params[2]);
          const amount=mode===2?Math.trunc(number(limitMax,100)*value/100):value;
          if(type==='ParameterVariation' && [0,2].includes(mode) && timing==='SpawnUnit' && clean(effect.applyTiming)==='Break')traits.fillOnStagger+=amount;
          else if(type==='ParameterVariation' && [0,2].includes(mode) && timing==='ActivateLimitBurst')traits.recuperate+=amount;
          else continue;
        }
        traits.effectIds.push(effect.id);
      }
      return traits;
    }
    const limitCache=new Map();
    function limitInfo(prepared,equipment,passiveIds,context={}){
      const key=`${prepared.saved.id}:${C.equipmentIds(equipment).join(',')}:${passiveIds.slice().sort((a,b)=>a-b).join(',')}:${JSON.stringify(context)}`;
      if(!limitCache.has(key))limitCache.set(key,computeLimitInfo(prepared,equipment,passiveIds,context));
      return limitCache.get(key);
    }
    function computeLimitInfo(prepared,equipment,passiveIds,context={}){
      const traits=limitTraits(passiveIds,prepared.limitMax),max=prepared.limitMax;
      const options=prepared.limits.map(skill=>{
        const selfEffects=(skill.effectBundles || []).filter(b=>Number(b.effectId)>0 && clean(b.TargetType)==='Self').map(b=>Number(b.effectId));
        const activeEffectIds=unique([...(context.activeEffectIds || []),...selfEffects]);
        const r=rollState(passiveIds,skill,prepared.saved.id,equipment,{...context,activeEffectIds});
        if(!r.supported)return null;
        const b=scenario.broken?r:rollState(passiveIds,skill,prepared.saved.id,equipment,{...context,activeEffectIds,broken:true});
        return {skillId:skill.id,cost:number(skill.cost),damage:r.damage,brokenDamage:b.damage,breakDamage:number(r.breakDamage),hits:combatHits(r,b)};
      }).filter(Boolean);
      return {...traits,max,baseStaggerGain:number(scenario.enemyCount===1?catalog.battleRules.allBreakLBIncrease:catalog.battleRules.breakLBIncrease,scenario.enemyCount===1?50:25),options};
    }
    const hpCostsFor=skillId=>{
      const general=catalog.skillRules?.general || {};
      return [...(general.costOverrideData || []),...(general.additionalCostData || [])]
        .filter(row=>Number(row.SkillId)===Number(skillId) && clean(row.costType)==='HPRatio');
    };
    const clockTargets=new Set((catalog.skillRules?.general?.overclockTargetSkills || []).map(Number));
    const stateEffect=(s,effectId,round)=>{
      if(effectId===63001){s.goodLuck=Math.min(10,s.goodLuck+1);s._trace?.noteStatus('GoodLuck');}
      else if(effectId===63002)s.goodLuck=0;
      else if(effectId===19003 || effectId===19004){
        if(s.overclocks.some(clock=>clock.effectId===effectId))return;
        if(effectId===19004)s.overclocks=s.overclocks.filter(clock=>clock.effectId!==19003);
        s.overclocks.push({effectId,charges:3});s.overheatUntil=0;
        s._trace?.noteStatus(effectId===19004?'OverClockZero':'OverClock');
      }else if(effectId===19015){s.demonForm=true;s._trace?.noteStatus('DemonForm');}
      else if(effectId===19016)s.demonForm=false;
      else if(effectId===12907){s.focusLife=2;s._trace?.noteStatus('Focus');}
      else if(effectId===1382)s.focusSpeedUntil=round+2;
    };
    function skillStateEffects(s,skill,timing,round,outcome={}){
      if(timing==='AfterDamageCalculation' && outcome.anyHit===false)return;
      if(timing==='BeforeDamageCalculation' && s.phase==='normal' && s.actionGrant && round<s.actionGrant.until &&
        s.grantUsedRound!==round && s.actionGrant.triggerSkillIds.includes(skill.id)){
        s.grantUsedRound=round;s.pendingNormal={effectId:s.actionGrant.effectId,skillId:skill.id};
      }
      if(timing==='AfterDamageCalculation' && activeActionGrants.has(skill.id)){
        const source=activeActionGrants.get(skill.id);
        s.actionGrant={...source,until:Math.max(s.actionGrant?.until || 0,round+source.duration)};
      }
      for(const bundle of skill.effectBundles || []){
        const effect=indexes.effects.get(Number(bundle.effectId));
        if(!effect || clean(bundle.activeSkillAddTiming)!==timing || !(clean(bundle.TargetType)==='Self' || clean(bundle.TargetType)==='SkillTarget' && clean(skill.target)==='Self' && clean(skill.relation)==='Friendlies') ||
          clean(bundle.conditionData?.Condition || 'None')!=='None' || clean(effect.condition?.Condition || 'None')!=='None' ||
          number(effect.prob,100)!==100 || number(effect.activationProbability,100)!==100)continue;
        if(effect.id===65006 && isGambleSkill(skill)){if(outcome.gambleOutcome===true){s.goodLuck=Math.min(10,s.goodLuck+5);s._trace?.noteStatus('GoodLuck');}continue;}
        if(clean(effect.status)==='DeffenceUp')addProtectStatus(s,effect,round);
        stateEffect(s,effect.id,round);
      }
    }
    function liveContext(s,plan,context={}){
      const setups=s.timedSetups?[...s.timedSetups.values()].filter(entry=>s.round<entry.until).map(entry=>entry.context):[];
      const selected=indexes.skills.get((context.currentSkillIds || s.currentSkillIds)?.at(-1));
      const buffs=s.partyBuffs?[...s.partyBuffs.values()].filter(entry=>s.round<entry.until).map(entry=>entry.action):[];
      const inherent=new Set([...(context.activeEffectIds || []),...setups.flatMap(c=>c.activeEffectIds || [])]);
      const applicable=buffs.filter(action=>!inherent.has(action.effectId) && ![...inherent].some(id=>{
        const status=clean(indexes.effects.get(id)?.status);
        return status && status!=='None' && status===clean(action.status);
      }) && !(action.tests || []).some(t=>t.key==='skill.dmgType' && clean(selected?.dmgType)!==clean(t.value)));
      const targetStatPercents=Object.assign({},...setups.filter(c=>c.targetStatPercent).map(c=>({[c.targetStatPercent.parameter]:c.targetStatPercent.value})),
        ...applicable.filter(a=>a.rootRelation==='Enemies' && a.parameter).map(a=>({[a.parameter]:a.value})));
      const partyEffectIds=applicable.filter(action=>action.rootRelation==='Friendlies').map(action=>action.effectId);
      const clock=s.overclocks.flatMap(clock=>clock.effectId===19004?[12914,15114]:[12913,15113]);
      return {commandId:s.commandId,...context,...(setups.length || applicable.length?{targetStatPercents}:{}),
        battleEffects:[...(context.battleEffects || []),...setups.flatMap(c=>c.battleEffects || []),...buffs.filter(a=>a.side || a.rootRelation==='Enemies' || effectOptions.has(clean(a.status)))],
        currentSkillIds:[...(context.currentSkillIds ?? s.currentSkillIds)],skillHistory:s.skillHistory.map(ids=>ids.slice()),passiveIdOccurrences:plan.passiveIdOccurrences ?? context.passiveIdOccurrences,broken:s.targetBroken?.() ?? context.broken,round:s.round,completedNormalAttackCount:s.completedNormalAttackCount,receivedAttackCountThisRound:s.receivedAttackCountThisRound,targetPreviouslyAttackedSource:s.targetPreviouslyAttackedSource,recoveryDamageBonus:s.recoveryDamageBonus,recoveryBreakBonus:s.recoveryBreakBonus,sameSideProtectCount:s.sameSideProtectCount?.() ?? 0,equippedCommandActiveCount:plan.equippedCommandActiveCount,currentHp:s.hp,maxHp:plan.maxHp,normalAttackSkillId:NORMAL_ATTACK_IDS[plan.characterId],hpPercent:s.hp/Math.max(1,plan.maxHp)*100,
        mpPercent:s.mp/Math.max(1,number(plan.maxMp,s.m.availableMp))*100,goodLuck:s.goodLuck,
        activeEffectIds:unique([...(context.activeEffectIds || []),...setups.flatMap(c=>c.activeEffectIds || []),...partyEffectIds,...(s.goodLuck>0?[1195]:[]),...clock,...(s.demonForm?[16603]:[]),...(s.focusLife>0?[12907]:[]),...(s.round<s.focusSpeedUntil?[1382]:[])]),
        resources:{...(context.resources || {}),GoodLuck:s.goodLuck,OverClock:s.overclocks.length?1:0},
        demonForm:!!s.demonForm,extraPhase:s.phase==='additional' || s.phase==='finish',awakeningPower:false,hasEscaped:false,lbPercent:s.gauge,lbCapacity:number(s.m.limit?.max),
        statusNames:[...(context.statusNames || []),...s.overclocks.map(clock=>clock.effectId===19004?'OverClockZero':'OverClock'),...(s.round<s.overheatUntil?['OverHeat']:[])]};
    }
    function freshTurnAvailable(s,plan,round){
      const general=catalog.skillRules?.general || {},steps=plan.turn.steps || plan.turn.leaves;
      if(plan.turn.selectionMp!==undefined && s.mp<number(plan.turn.selectionMp))return {skillId:steps[0]?.skillId || 0,resource:'MP',reason:'Insufficient MP to select the complete reaction command.'};
      let spent=0,required=number(plan.turn.requiredGoodLuck);
      for(const step of steps){
        if(step.paymentSuppressed)continue;
        const id=Number(step.skillId);
        for(const check of general.costCheckData || [])if(Number(check.SkillId)===id && clean(check.costType)==='GoodLuck')required=Math.max(required,spent+Number(check.Cost));
        for(const cost of general.additionalCostData || [])if(Number(cost.SkillId)===id && clean(cost.costType)==='GoodLuck'){required=Math.max(required,spent+Number(cost.Cost));spent+=Number(cost.Cost);}
      }
      if(s.goodLuck<required)return {skillId:steps.find(step=>(general.costCheckData || []).some(check=>Number(check.SkillId)===Number(step.skillId) && clean(check.costType)==='GoodLuck'))?.skillId || 0,reason:`Insufficient GoodLuck for the fresh command (requires ${required}).`};
      let pendingHp=s.hp,pendingMp=s.mp;
      for(const step of steps){
        if(step.nativeRepeat)continue;
        const skill=indexes.skills.get(Number(step.skillId));if(!skill)continue;
        if(step.context?.friendlyTargetId!==undefined && !s.targetAlive?.(Number(step.context.friendlyTargetId)))return {skillId:skill.id,reason:'The selected friendly target is unavailable or has no HP remaining.'};
        if(round<s.overheatUntil && clean(skill.attr)==='Mechabo')return {skillId:skill.id,reason:'Overheat prevents a fresh Mechabo command.'};
        const check=P.skillEligibility(skill,liveContext(s,plan,step.context),catalog.skillRules || {});
        if(!check.eligible)return {skillId:skill.id,reason:check.reasons.concat(check.deferred).join('; ')};
        if(!step.paymentSuppressed){
          for(const cost of hpCostsFor(skill.id)){
            if(!D.canPayHpCost(pendingHp,plan.maxHp,Number(cost.Cost)))return {skillId:skill.id,reason:'Insufficient HP for the fresh command percentage check.'};
            pendingHp=Math.max(0,pendingHp-D.skillHpCost(plan.maxHp,Number(cost.Cost)));
          }
          const mp=mpCostForStep(skill,plan.passiveIdOccurrences || plan.passiveIds || [],liveContext(s,plan,step.context),step).cost;
          if(mp>pendingMp)return {skillId:skill.id,resource:'MP',reason:'Insufficient MP for the fresh command.'};
          pendingMp-=mp;
        }
      }
      return null;
    }
    function payLiveSkill(s,plan,skill,step,round){
      const recordSkip=reason=>{if(s._trace)s._lastSkipReason=reason;return null;};
      // Native ordinary queued children do not rerun the command-menu resource/status gates.
      if(s.hp<=0){const reason='The caster has no HP remaining.';s.resourceSkips.push({round,phase:s.phase || 'normal',skillId:skill.id,reason});return recordSkip(reason);}
      const recheck=s.phase==='finish' || !!(step.nativeRepeat || step.context?.reaction || step.context?.triggered);
      if(recheck){
        const unavailable=round<s.overheatUntil && clean(skill.attr)==='Mechabo'?'Overheat prevents the triggered Mechabo action.':null;
        const check=P.skillEligibility(skill,liveContext(s,plan,step.context),catalog.skillRules || {});
        if(unavailable || !check.eligible){const reason=unavailable || check.reasons.concat(check.deferred).join('; ');s.resourceSkips.push({round,phase:s.phase || 'normal',skillId:skill.id,reason});return recordSkip(reason);}
      }
      const general=catalog.skillRules?.general || {},costs=step.paymentSuppressed?[]:hpCostsFor(skill.id);
      if(recheck && costs.some(cost=>!D.canPayHpCost(s.hp,plan.maxHp,Number(cost.Cost)))){
        const reason='Insufficient HP for the native percentage check.';
        s.resourceSkips.push({round,phase:s.phase || 'normal',skillId:skill.id,reason});return recordSkip(reason);
      }
      const luckCosts=step.paymentSuppressed?[]:(general.additionalCostData || []).filter(row=>Number(row.SkillId)===skill.id && clean(row.costType)==='GoodLuck');
      const luckCost=luckCosts.reduce((sum,cost)=>sum+Number(cost.Cost),0);
      const mpQuote=mpCostForStep(skill,plan.passiveIdOccurrences || plan.passiveIds || [],liveContext(s,plan,step.context),step),mp=mpQuote.cost;
      if(recheck && (mp>s.mp || luckCost>s.goodLuck)){const reason=luckCost>s.goodLuck?'Insufficient Good Luck for the selected action.':'Insufficient MP for the selected child.';s.resourceSkips.push({round,phase:s.phase || 'normal',skillId:skill.id,reason});return recordSkip(reason);}
      const before={hp:s.hp,mp:s.mp,goodLuck:s.goodLuck};
      s.mp=Math.max(0,s.mp-mp);s.goodLuck=Math.max(0,s.goodLuck-luckCost);
      for(const cost of costs){const previous=s.hp;s.hp=Math.max(0,s.hp-D.skillHpCost(plan.maxHp,Number(cost.Cost)));s.hpSpent+=previous-s.hp;}
      if(before.hp>0 && !s.hp){
        const completed=s.phase==='additional' || s.phase==='finish'?1:number(s.bossSelectionsPassed)/Math.max(1,bossThreat?.selections || 1);
        s.survivalProgress=(round-1+completed)/scenario.rounds;
      }
      return {hpBefore:before.hp,hpAfter:s.hp,hpCost:before.hp-s.hp,mpBefore:before.mp,mpAfter:s.mp,mpCost:mp,...(mpQuote.deferred.length?{mpCostDeferred:mpQuote.deferred}:{}),paymentSuppressed:!!step.paymentSuppressed,goodLuckBefore:before.goodLuck,goodLuckAfter:s.goodLuck};
    }
    function addProtectStatus(s,effect,round,opening=false){
      const duration=number(effect.duration,-1),timing=clean(effect.proceedTiming);
      s.protectEffects=s.protectEffects.filter(current=>current.effectId!==effect.id);
      s.protectEffects.push({effectId:effect.id,until:duration<0?Infinity:timing==='BeginTurn'?round+duration+(opening?1:0):Infinity,
        actions:duration<0 || timing!=='ActionBegin'?Infinity:duration});
      s._trace?.noteStatus('DeffenceUp');
    }
    function finishAppend(plan,parent,context){
      const child=parent.id===440210 && indexes.skills.get(440230);
      if(!child)return null;
      // AppendDamage inherits the parent's selected command and does not install child bundles.
      const appendContext={...context,commandId:context.commandId ?? parent.id};
      const roll=rollState(plan.passiveIds || [],child,plan.characterId,plan.equipment,appendContext);
      return roll.supported?{child,appendContext,roll}:null;
    }
    function* liveTurnHits(s,plan,round){
      let leafIndex=0,blockedDepth=null;
      const wrapperStack=[];
      // Native repeat admissions are rolled while the queue is built, before original hit checks.
      const repeats=new Map((plan.turn.leaves || []).filter(leaf=>leaf.nativeRepeat).map(leaf=>[leaf,
        (leaf.repeatChances || [100]).some(chance=>chance>=100 || D.skillHitSuccess(chance,s.combatRng(round)))]));
      for(const step of plan.turn.steps || plan.turn.leaves){
        // The preceding child finishes before this command pays its resources.
        yield {actionBoundary:true,actionIndex:leafIndex};
        const skill=indexes.skills.get(Number(step.skillId));if(!skill)continue;
        const isWrapper=step.kind==='wrapper',depth=number(step.depth,isWrapper?0:1);
        if(blockedDepth!==null && depth>blockedDepth){
          if(!isWrapper){
            s._trace?.pushSkip(s,skill.id,wrapperStack.slice(0,depth).filter(Boolean),'Parent command could not be paid.');
            leafIndex++;
          }
          continue;
        }
        blockedDepth=null;
        let leaf=isWrapper?step:plan.turn.leaves[leafIndex++] || step;
        const actionIndex=leafIndex-1;
        const leafWrappers=isWrapper?[]:(leaf.context?.hierarchySkills?.length?[...leaf.context.hierarchySkills]:wrapperStack.slice(0,depth).filter(Boolean));
        if(leaf.nativeRepeat && !repeats.get(leaf))continue;
        // The static shortlist prices a mixed attack with its preceding setup. Replay gets
        // those effects only from the child that actually paid, resolved and found its target.
        if(leaf.kind!=='support' && s.deliverEffects && plan.turn.setupContext?.battleEffects?.length && leaf.context?.battleEffects?.length){
          const projected=plan.turn.setupContext.battleEffects;
          const ids=new Set(projected.flatMap(source=>source.effectIds));
          const {targetStatPercent,friendlyTargetId,...rest}=leaf.context;
          leaf={...leaf,context:{...rest,activeEffectIds:(rest.activeEffectIds || []).filter(id=>!ids.has(id)),
            battleEffects:rest.battleEffects.filter(source=>!projected.some(entry=>entry.skillId===source.skillId))}};
        }
        if(s._trace)s._lastSkipReason=null;
        const payment=payLiveSkill(s,plan,skill,leaf,round);
        if(!payment){
          if(isWrapper)blockedDepth=depth;
          else s._trace?.pushSkip(s,skill.id,leafWrappers,s._lastSkipReason || 'Insufficient resources for the selected action.');
          continue;
        }
        s.commandId=leaf.context?.commandId;
        s.currentSkillIds.push(skill.id);
        let traceEntry=null;
        if(s._trace && !isWrapper){
          const hostile=clean(skill.relation)==='Enemies';
          const setupFriendlyId=plan.turn.mixed && plan.turn.setupContext?.battleEffects?.some(source=>source.skillId===skill.id)?plan.turn.setupContext?.friendlyTargetId:undefined;
          const baseTargets=hostile?[enemy.id]:leaf.partyChoice?leaf.partyChoice.recipients.map(target=>target.m.id):
            s.friendlyTraceTargets(skill,leaf.context?.friendlyTargetId ?? leaf.timedSetup?.context?.friendlyTargetId ?? setupFriendlyId,round);
          traceEntry={round,phase:s.phase || 'normal',actorId:s.m.id,actorKind:'ally',skillId:skill.id,wrapperIds:leafWrappers,targetIds:baseTargets,
            damage:0,breakDamage:0,staggerGaugeAfter:s._trace.gauge(),triggeredStagger:false,hpBefore:payment.hpBefore,hpAfter:s.hp,mpBefore:payment.mpBefore,mpAfter:s.mp,
            appliedStatuses:[],missed:false,reflected:false,skipReason:null};
          s._trace.activeTrace=traceEntry;
        }
        skillStateEffects(s,skill,'BeforeDamageCalculation',round);
        if(isWrapper){
          wrapperStack.length=depth;
          wrapperStack[depth]=skill.id;
          skillStateEffects(s,skill,'AfterDamageCalculation',round);
          if(plan.supportTrace){
            plan.supportTrace.wrapperIds.push(skill.id);plan.supportTrace.wrappers.push({skillId:skill.id,mpCost:payment.mpCost});
            plan.supportTrace.mpSpent+=payment.mpCost;
          }
          continue;
        }
        s.currentActionNewStagger=false;
        if(['Decrease','RatioDecrease'].includes(clean(skill.parameterVariationType)) && clean(skill.parameterType)==='HitPoint')s.performedAttackThisRound=true;
        const context=liveContext(s,plan,leaf.context),temporary=intrinsicEffects(skill,context);
        context.anyCritical=false;
        if(temporary.length)context.activeEffectIds=unique([...(leaf.context?.activeEffectIds || []),...temporary,...context.activeEffectIds]);
        let accuracyOptions;
        context.mpThresholdPercent=payment.mpBefore/Math.max(1,number(plan.maxMp,s.m.availableMp))*100;
        if(isGambleSkill(skill)){
          const modifiers=analysis(plan.passiveIds || [],skill,context).modifiers;
          const target=targetAnalysisFor(skill,modifiers.element || clean(skill.element),context);
          accuracyOptions=accuracyOptionsFor(skill,modifiers,target);
          context.gambleProbability=context.broken || context.extraPhase?1:D.gambleHitProbability(s.goodLuck,number(modifiers.accuracyBonus));
          context.gambleStageOutcome=!!context.broken || !!context.extraPhase || D.gambleSuccess(s.goodLuck,s.gambleRng(round),number(modifiers.accuracyBonus));
          context.gambleHitOutcomes=Array.from({length:Math.max(1,number(skill.hits,1))},()=>{const hit=ordinaryHitSuccess(skill,accuracyOptions,context,()=>s.gambleRng(round));return context.gambleStageOutcome && hit;});
          context.gambleOutcome=context.gambleHitOutcomes.some(Boolean);context.anyHit=context.gambleOutcome;context.anyCritical=context.gambleOutcome;
        }
        if(leaf.kind!=='support' && !isGambleSkill(skill) && (plan.accuracyModeled || (skill.effects || []).some(id=>[54100,54101].includes(Number(id))))){
          context.accuracyModeled=true;
          const modifiers=analysis(plan.passiveIds || [],skill,context).modifiers;
          const target=targetAnalysisFor(skill,modifiers.element || clean(skill.element),context);
          accuracyOptions=accuracyOptionsFor(skill,modifiers,target);
          const probability=D.criticalProbability(number(skill.criticalHitRate)+number(modifiers.critRatePercent));
          context.attackHitOutcomes=[];context.criticalOutcomes=[];context.criticalProbability=probability;
          context.anyHit=false;context.anyCritical=false;
        }
        let damageEvent={damage:0,breakDamage:0},appendedEvent;
        if(leaf.kind==='support'){
          if(leaf.partyChoice){
            const {action,recipients}=leaf.partyChoice;
            damageEvent={...damageEvent,kind:'ally-buff',status:action.statusKey,
              targets:applySupportToTargets(s,skill,action,recipients,round),guards:action.guards || [],mpAfter:s.mp};
          }
          if(leaf.timedSetup && !(s.deliverEffects && leaf.timedSetup.context.battleEffects?.length)){
            s.timedSetups ??= new Map();
            s.timedSetups.set(skill.id,{context:leaf.timedSetup.context,until:round+leaf.timedSetup.duration});
          }
          context.anyHit=true;
          if(traceEntry){
            const hostile=clean(skill.relation)==='Enemies';
            traceEntry.reflected=hostile?spellReflected(skill,actorPassives(s),enemy.passiveIds,round):!traceEntry.targetIds.length;
          }
          if(round===s.traceTurn)s.stateLeafResults.push({phase:s.phase || 'normal',skillId:skill.id,kind:'support',context,...payment,damage:0,breakDamage:0,common:{}});
        }else{
          const templateContext=context.accuracyModeled?{...context,attackHitOutcomes:undefined,criticalOutcomes:undefined}:context;
          const normal=rollState(plan.passiveIds || [],skill,plan.characterId,plan.equipment,templateContext);
          if(!normal.supported){
            const reason='The live-state damage calculation is unsupported.';
            s.resourceSkips.push({round,phase:s.phase || 'normal',skillId:skill.id,reason});
            if(traceEntry){traceEntry.skipReason=reason;traceEntry.hpAfter=s.hp;traceEntry.mpAfter=s.mp;s._trace.timeline.push(traceEntry);s._trace.activeTrace=null;}
            continue;
          }
          const maxBreakOfSkill=Math.max(number(normal.breakDamage),(normal.hits || []).reduce((sum,h)=>sum+Math.max(number(h.normalBreakDamage,h.breakDamage),number(h.criticalBreakDamage,h.breakDamage)),0));
          const needsBroken=!scenario.broken && (!s.targetCanBreak || s.targetCanBreak(maxBreakOfSkill));
          const broken=needsBroken?rollState(plan.passiveIds || [],skill,plan.characterId,plan.equipment,{...templateContext,broken:true}):normal;
          damageEvent={damage:normal.damage,breakDamage:normal.breakDamage,common:normal.common,context,hitProbability:normal.hitProbability,gambleOutcome:normal.gambleOutcome};
          if(round===s.traceTurn)s.stateLeafResults.push({phase:s.phase || 'normal',skillId:skill.id,kind:leaf.kind || 'attack',context,...payment,damage:normal.damage,breakDamage:normal.breakDamage,common:normal.common});
          let actualDamage=0,actualBreak=0;
          for(const [hitIndex,originalHit] of combatHits(normal,broken).entries()){
            let hit=originalHit;
            if(context.accuracyModeled){
              const staggered=!!s.targetBroken?.(),template=staggered?broken:normal;
              const landed=ordinaryHitSuccess(skill,accuracyOptions,{...context,broken:staggered},()=>s.combatRng(round));
              const resistance=resolvedResistance(skill,template.element,{...context,broken:staggered});
              const critical=landed && !['Halved','Absorb'].includes(resistance) && (scenario.critical || s.combatRng(round)<template.criticalChance*32768);
              context.attackHitOutcomes.push(landed);context.criticalOutcomes.push(critical);
              context.anyHit ||= landed;context.anyCritical ||= critical;
              const part=template.hits[hitIndex],amount=landed?number(critical?part.criticalDamage:part.normalDamage):0;
              hit={...hit,damage:amount,brokenDamage:amount,breakDamage:landed?number(critical?part.criticalBreakDamage:part.normalBreakDamage):0};
              actualDamage+=hit.damage;actualBreak+=hit.breakDamage;
            }
            if(isGambleSkill(skill) && s.targetBroken?.() && ordinaryHitProbability(skill,accuracyOptions,{...context,broken:true})>0){context.gambleOutcome=true;context.anyHit=true;context.anyCritical=true;context.gambleHitOutcomes[hitIndex]=true;}
            yield {...hit,actionIndex,skillId:skill.id};
          }
          if(context.accuracyModeled){
            damageEvent.damage=actualDamage;damageEvent.breakDamage=actualBreak;
            if(round===s.traceTurn)Object.assign(s.stateLeafResults.at(-1),{damage:actualDamage,breakDamage:actualBreak});
          }
          if(traceEntry){
            traceEntry.reflected=!!normal.reflected;
            traceEntry.missed=context.accuracyModeled || isGambleSkill(skill)?context.anyHit===false:normal.hitProbability===0;
          }
        }
        if(leaf.requested)damageEvent.requested=true;
        if(plan.supportTrace){
          const hostile=clean(skill.relation)==='Enemies';
          const targetIds=hostile?[enemy.id]:leaf.partyChoice?leaf.partyChoice.recipients.map(target=>target.m.id):
            s.friendlyTraceTargets(skill,leaf.context?.friendlyTargetId ?? leaf.timedSetup?.context?.friendlyTargetId,round);
          plan.supportTrace.actions.push({skillId:skill.id,side:hostile?'enemy':'ally',targetIds,mpCost:payment.mpCost,
            ...(leaf.partyChoice?.earlyRefresh?{earlyRefresh:true}:{}),
            support:!!leaf.partyChoice || leaf.kind==='support' || !!commandEffects(skill.id).length,landed:context.anyHit!==false && targetIds.length>0});
          plan.supportTrace.mpSpent+=payment.mpCost;
        }
        if(isGambleSkill(skill))damageEvent.gambleOutcome=context.gambleOutcome;
        skillStateEffects(s,skill,'AfterDamageCalculation',round,context);
        if(context.anyHit!==false && s.deliverEffects){
          // Older saved setup recipes kept the selected ally on the setup context.
          const setup=leaf.timedSetup?.context || (plan.turn.mixed && plan.turn.setupContext?.battleEffects?.some(source=>source.skillId===skill.id)?
            plan.turn.setupContext:null);
          s.deliverEffects(skill.id,round,leaf.context?.friendlyTargetId ?? setup?.friendlyTargetId);
        }
        if(s.phase==='finish' && context.anyHit!==false){
          const append=finishAppend(plan,skill,context);
          if(append){
            const {child,appendContext,roll:appended}=append;
            for(const hit of appended.hits || [])yield {...hit,element:appended.element,brokenElement:appended.element,brokenDamage:hit.damage,actionIndex,skillId:child.id};
            appendedEvent={round,phase:'finish',kind:'finish-append',skillId:child.id,parentSkillId:skill.id,visionId:s.m.finish?.visionId,damage:appended.damage,breakDamage:appended.breakDamage,common:appended.common,context:appendContext,paymentSuppressed:true,mpCost:0,hpCost:0,hpAfter:s.hp,mpAfter:s.mp};
            if(round===s.traceTurn)s.stateLeafResults.push({phase:'finish',kind:'append',skillId:child.id,parentSkillId:skill.id,context:appendContext,damage:appended.damage,breakDamage:appended.breakDamage,common:appended.common,mpCost:0,hpCost:0,paymentSuppressed:true});
          }
        }
        s.lastSkillAnyHit=context.anyHit;
        context.causedStagger=!!s.currentActionNewStagger;
        if(context.causedStagger)s.onSourceBreak?.(skill,context);
        if(skill.id===400790 && plan.turn.reactionSkills){s.reactionUntil=round+1;s.reactionSkills=plan.turn.reactionSkills;}
        if(clockTargets.has(skill.id)){
          for(const clock of s.overclocks)clock.charges--;
          if(s.overclocks.some(clock=>clock.charges===0))s.overheatUntil=round+2;
          s.overclocks=s.overclocks.filter(clock=>clock.charges>0);
        }
        const gaugeBeforeSkillEnd=s.gauge;
        s.onSkillEnd?.(skill,context);
        if(normalAttack(skill.id,plan.characterId))s.completedNormalAttackCount++;
        if(traceEntry){
          traceEntry.hpAfter=s.hp;traceEntry.mpAfter=s.mp;traceEntry.staggerGaugeAfter=s._trace.gauge();
          s._trace.timeline.push(traceEntry);
          s._trace.activeTrace=null;
        }
        s.resourceEvents.push({round,phase:s.phase || 'normal',...(s.phase==='finish'?{kind:'finish',visionId:s.m.finish?.visionId,mpAfter:s.mp,gaugeAfter:s.gauge,lbGained:s.gauge-gaugeBeforeSkillEnd}:{}),skillId:skill.id,...payment,...damageEvent,goodLuckAfter:s.goodLuck,overclockCharges:Math.max(0,...s.overclocks.map(clock=>clock.charges)),overclockStates:s.overclocks.map(clock=>({...clock})),overheat:round<s.overheatUntil,demonForm:s.demonForm,focusLife:s.focusLife});
        if(appendedEvent)s.resourceEvents.push(appendedEvent);
      }
    }
    function liveBurst(s,plan,option,round){
      const skill=indexes.skills.get(option.skillId);
      if(!skill)return option;
      const setup=!plan.turn.explicitPolicy && round<s.setupUntil && !(s.deliverEffects && plan.turn.setupContext?.battleEffects?.length)?
        plan.turn.setupContext || {}:{};
      const activeEffectIds=unique([...(setup.activeEffectIds || []),...(skill.effectBundles || [])
        .filter(bundle=>number(bundle.effectId)>0 && clean(bundle.TargetType)==='Self').map(bundle=>Number(bundle.effectId))]);
      const context={...liveContext(s,plan,{...setup,activeEffectIds,currentSkillIds:[...s.currentSkillIds,skill.id]}),lbPercent:Math.max(0,s.gauge-option.cost)};
      const normal=rollState(plan.passiveIds || [],skill,plan.characterId,plan.equipment,context);
      if(!normal.supported)return null;
      const broken=scenario.broken?normal:rollState(plan.passiveIds || [],skill,plan.characterId,plan.equipment,{...context,broken:true});
      return {...option,damage:normal.damage,brokenDamage:broken.damage,breakDamage:normal.breakDamage,hits:combatHits(normal,broken)};
    }
    // HP precedes each hit's BP change. Ordinary break recovers at the next global turn boundary.
    // Base LB belongs to the attacker; active Break/Recuperate effects follow at action end.
    const finishGuards=skill=>(skill?.effects || []).filter(id=>[16100,16129].includes(Number(id))).map(id=>{
      const effect=indexes.effects.get(Number(id));return {effectId:Number(id),status:clean(effect.status),percent:number(effect.params[1])};
    });
    const guardedIncoming=(amount,guards,mirror=false,passiveFactor=1)=>{
      const factorFor=percent=>Math.fround(Math.fround((100-percent)*Math.fround(.01))+2**-23);
      let factor=mirror?Math.fround(passiveFactor*factorFor(50)):passiveFactor;
      for(const guard of guards)factor=Math.fround(factor*factorFor(guard.percent));
      return {factor,amount:Math.trunc(Math.max(1,Math.fround(Math.fround(amount)*factor)))};
    };
    function activeRequestedEffect(target,status,round){
      const key=typeof status==='string'?clean(status):status;
      const applied=target.partyBuffs?.get(status) ?? target.partyBuffs?.get(key);
      return applied && applied.until>round?applied:target.m.openingEffects?.find(entry=>
        clean(entry.status)===clean(key) && (entry.duration<0 || round<=entry.duration));
    }
    function supportNeed(caster,target,status,round,requested){
      if(!activeRequestedEffect(target,status,round))return 1;
      const lastRefund=caster.m.earlyRefresh && caster.actionGrant?.until===round+1 && round<scenario.rounds;
      return requested && lastRefund && !activeRequestedEffect(target,status,round+1) ? .5 : 0;
    }
    function applyPartyStatus(target,action,casterId,round,until=action.duration<0?Infinity:round+action.duration){
      target.partyBuffs ??=new Map();
      const enemySide=action.side==='enemy' || action.rootRelation==='Enemies';
      target.partyBuffs.set(action.statusKey,{action:enemySide?{...action,landed:true}:action,
        characterId:casterId,skillId:action.skillId,passiveId:action.passiveId,until});
      const label=clean(action.status || action.statusKey);
      target._trace?.noteStatus(label && label!=='None'?label:String(action.effectId || action.statusKey));
      const window=target.effectWindows?.get(action.statusKey);
      if(window && window.lastMiss===round && window.lastLate!==round){window.late++;window.lastLate=round;}
    }
    function takePartyRoleAction(caster,plan,state,round){
      const policy=caster.m.rolePolicy;
      if(!policy || !plan || caster.hp<=0)return false;
      const living=state.filter(s=>s.hp>0);
      const maxHp=s=>number((s.m.actionPlan || s.m.fallbackActionPlan)?.maxHp);
      let best=null;
      const choices=[],selectors=caster.m.supportSelectorIds || [];
      for(const action of policy){
        const skill=indexes.skills.get(action.skillId);
        const offensive=action.role==='buff';
        const hostile=clean(skill.relation)==='Enemies';
        if(hostile && (spellReflected(skill,actorPassives(caster),enemy.passiveIds,round) ||
          offensive && action.status && !statusAllowed(clean(action.status),round,false)))continue;
        const candidates=offensive?living.filter(target=>action.targetIds.includes(target.m.id)):
          action.allyOnly && !action.group?living.filter(target=>target!==caster):living;
        const targets=hostile?candidates:candidates.filter(target=>!spellReflected(skill,actorPassives(caster),actorPassives(target),round));
        const sets=offensive || action.group?(targets.length?[targets]:[]):[...targets.filter(s=>s!==caster),...targets.filter(s=>s===caster)].map(target=>[target]);
        for(const recipients of sets){
          const missing=target=>Math.max(0,maxHp(target)-target.hp);
          const potential=target=>action.hpPercent?Math.trunc(maxHp(target)*action.hpPercent/100):number(action.amount);
          const upgrades=target=>(action.guards || []).filter(guard=>!(target.roleGuards || []).some(previous=>
            round<previous.until && previous.type===guard.type && previous.percent>=guard.percent));
          let value=recipients.reduce((sum,target)=>{
            if(offensive){
              if(!hostile && !action.requestedFor && round===scenario.rounds && target.actedRound===round)return sum;
              return sum+(!action.requestedFor || action.requestedFor.includes(target.m.id)?
                supportNeed(caster,target,action.statusKey,round,!!action.requestedFor):0);
            }
            const incoming=bossThreat && (target.m.actionPlan || target.m.fallbackActionPlan)?.bossDefense?
              averageThreat((target.m.actionPlan || target.m.fallbackActionPlan).bossDefense):scenario.incomingDamage;
            if(action.role==='protector')return sum+Math.max(0,...upgrades(target).map(guard=>incoming*guard.percent/100));
            const amount=Math.min(missing(target),potential(target));
            // Preserve the normal turn for a small scratch. Heal earlier when the next modeled
            // incoming selection threatens the target, especially if the cast can avert a KO.
            const urgent=target.hp<=incoming && amount>0;
            if(!urgent && amount<Math.max(1,Math.min(maxHp(target)/4,potential(target)/2)))return sum;
            return sum+amount+(urgent && target.hp+amount>incoming?maxHp(target):0);
          },0);
          const priority=action.requestedFor?1:0;
          if(priority && value){
            // Favor native packets that fulfill several outstanding requests and leave
            // interchangeable spells to other casters when only this actor can fill a gap.
            value=0;
            for(const packet of action.requestPackets){
              const target=state.find(member=>member.m.id===packet.characterId);
              if(!target || !recipients.includes(target) || target.hp<=0 ||
                packet.side==='enemy' && !statusAllowed(packet.status,round,false))continue;
              const need=supportNeed(caster,target,packet.status,round,true);
              if(!need)continue;
              const alreadyActed=target.effectWindows?.get(packet.status)?.lastMiss===round;
              value+=need*(1+1/packet.sourceCount)*(alreadyActed ? 0.5 : 1);
            }
          }
          if(!(value>0))continue;
          const better=!best || priority>best.priority || priority===best.priority &&
            (value>best.value || value===best.value && action.mpCost<best.action.mpCost);
          if(!better && !selectors.length)continue;
          const step={skillId:skill.id,kind:isAttack(skill)?'attack':'support',actionIndex:0,...(priority?{requested:true}:{}),context:{
            ...(action.side==='enemy' || action.rootRelation==='Enemies'?{}:{friendlyTargetId:recipients[0].m.id})}};
          const rolePlan={...plan,turn:{leaves:[step],steps:[step],mp:action.mpCost}};
          if(freshTurnAvailable(caster,rolePlan,round))continue;
          const earlyRefresh=priority && recipients.some(target=>action.requestedFor.includes(target.m.id) &&
            supportNeed(caster,target,action.statusKey,round,true)===.5);
          const choice={action,skill,step,rolePlan,recipients,value,priority,earlyRefresh};
          if(better)best=choice;
          if(offensive)choices.push(choice);
        }
      }
      const grant=caster.m.supportActionGrants?.find(source=>source.skillId);
      if(grant && caster.m.multiSupport!==false && policy.some(action=>grant.triggerSkillIds.includes(action.skillId))){
        const active=caster.actionGrant && round<caster.actionGrant.until;
        const refresh=active && round+1===caster.actionGrant.until && round<scenario.rounds &&
          policy.some(action=>grant.triggerSkillIds.includes(action.skillId) && action.targetIds?.some(id=>{
            const target=state.find(actor=>actor.m.id===id);
            return target && !activeRequestedEffect(target,action.statusKey,round+1);
          }));
        if(!active && choices.some(choice=>grant.triggerSkillIds.includes(choice.skill.id)) || refresh){
          const skill=indexes.skills.get(grant.skillId),context={friendlyTargetId:caster.m.id};
          const step={skillId:skill.id,kind:'support',actionIndex:0,context};
          const action={skillId:skill.id,role:'buff',side:'ally',statusKey:grant.status,grant,mpCost:number(skill.cost)};
          const rolePlan={...plan,turn:{steps:[step],leaves:[step],mp:action.mpCost}};
          if(!freshTurnAvailable(caster,rolePlan,round)){
            const choice={skill,action,step,rolePlan,recipients:[caster],priority:best?.priority || 0,value:(best?.value || 1)*1.25};
            choices.push(choice);
            if(!best && refresh)best=choice;
          }
        }
      }
      if(!best)return false;
      if(choices.length && selectors.length && caster.m.multiSupport!==false && best.action.role==='buff'){
        const multi=wrappedSupportTurn(caster,plan,round,choices,best);
        if(multi)return multi;
      }
      const {action,skill,step,rolePlan,recipients}=best;
      if(action.role==='buff'){
        const leaf={...step,partyChoice:best};
        return {...rolePlan,accuracyModeled:isAttack(skill),turn:{...rolePlan.turn,leaves:[leaf],steps:[leaf]},
          supportTrace:{round,characterId:caster.m.id,wrapperIds:[],wrappers:[],actions:[],mpSpent:0}};
      }
      const payment=payLiveSkill(caster,rolePlan,skill,step,round);
      if(!payment)return false;
      let roleTrace=null;
      if(caster._trace){
        roleTrace={round,phase:'normal',actorId:caster.m.id,actorKind:'ally',skillId:skill.id,wrapperIds:[],targetIds:recipients.map(t=>t.m.id),
          damage:0,breakDamage:0,staggerGaugeAfter:caster._trace.gauge(),triggeredStagger:false,hpBefore:payment.hpBefore,hpAfter:caster.hp,mpBefore:payment.mpBefore,mpAfter:caster.mp,
          appliedStatuses:[],missed:false,reflected:false,skipReason:null};
        caster._trace.activeTrace=roleTrace;
      }
      caster.currentSkillIds.push(skill.id);
      skillStateEffects(caster,skill,'BeforeDamageCalculation',round);
      const changes=applySupportToTargets(caster,skill,action,recipients,round);
      skillStateEffects(caster,skill,'AfterDamageCalculation',round,{anyHit:true});caster.onSkillEnd?.(skill,{anyHit:true,friendlyTargetId:step.context.friendlyTargetId});
      caster.deliverEffects?.(skill.id,round,recipients[0]?.m.id);
      if(roleTrace){
        roleTrace.hpAfter=caster.hp;roleTrace.mpAfter=caster.mp;roleTrace.staggerGaugeAfter=caster._trace.gauge();
        const healed=changes.reduce((sum,row)=>sum+Math.max(0,row.healed),0);
        if(healed>0)roleTrace.healed=healed;
        caster._trace.timeline.push(roleTrace);
        caster._trace.activeTrace=null;
      }
      caster.resourceEvents.push({round,phase:'normal',kind:action.role==='healer'?'ally-heal':action.role==='protector'?'ally-protection':'ally-buff',skillId:skill.id,status:action.statusKey,...(step.requested?{requested:true}:{}),...payment,
        targets:changes,guards:action.guards || [],mpAfter:caster.mp});
      return true;
    }
    function accumulatorConfig(actor,countKey){
      const passiveIds=actor.m.actionPlan?.passiveIds || actor.m.fallbackActionPlan?.passiveIds || actor.m.passiveIds || [];
      let cap=null,scale=null;
      for(const id of passiveIds)for(const bundle of indexes.passives.get(id)?.effectBundles || []){
        const effect=indexes.effects.get(Number(bundle.effectId));
        const term=effect && P.decode(effect);
        if(term?.kind==='recoveryAccumulator' && term.countKey===countKey){
          cap=cap===null?term.cap:Math.min(cap,term.cap);
          scale=scale===null?term.recoveryScale:scale;
        }
      }
      return {cap:cap ?? 50,scale:scale ?? 10};
    }
    function recordRecoveryAccumulators(actor,skill,recipients){
      if(clean(skill.parameterType)!=='HitPoint' || clean(skill.parameterVariationType)!=='Increase')return;
      const f=Math.fround,epsilon=f(2**-23);
      const dmgCfg=accumulatorConfig(actor,'recoveryDamageBonus'),brkCfg=accumulatorConfig(actor,'recoveryBreakBonus');
      const dmgCap=f(f(dmgCfg.cap)*f(.01)+epsilon),brkCap=f(f(brkCfg.cap)*f(.01)+epsilon);
      for(const recipient of recipients){
        if(recipient.healed<0 || !(recipient.maxHp>0))continue;
        const ratio=f(f(recipient.healed)/f(recipient.maxHp));
        const dmgInc=f(f(ratio*f(dmgCfg.scale))*f(.01)),brkInc=f(f(ratio*f(brkCfg.scale))*f(.01));
        actor.recoveryDamageBonus=Math.max(0,Math.min(dmgCap,f(f(dmgInc+epsilon)+actor.recoveryDamageBonus)));
        actor.recoveryBreakBonus=Math.max(0,Math.min(brkCap,f(f(brkInc+epsilon)+actor.recoveryBreakBonus)));
      }
    }
    function applySupportToTargets(caster,skill,action,recipients,round){
      const changes=recipients.map(target=>{
        const hpBefore=target.hp,hp=number((target.m.actionPlan || target.m.fallbackActionPlan)?.maxHp);
        if(action.role==='buff' && !action.grant && !commandEffects(skill.id).some(source=>source.statusKey===action.statusKey)){
          applyPartyStatus(target,action,caster.m.id,round);
        }
        const amount=action.hpPercent?Math.trunc(hp*action.hpPercent/100):number(action.amount);
        if(amount>0)target.hp+=Math.min(Math.max(0,hp-target.hp),amount);
        for(const guard of action.guards || []){
          target.roleGuards=(target.roleGuards || []).filter(previous=>round<previous.until && previous.effectId!==guard.effectId);
          target.roleGuards.push({...guard,until:guard.oneHit?Infinity:round+guard.duration});
          const effect=indexes.effects.get(guard.effectId);
          if(clean(effect?.status)==='DeffenceUp')addProtectStatus(target,effect,round);
        }
        return {characterId:target.m.id,hpBefore,hpAfter:target.hp,healed:target.hp-hpBefore,maxHp:hp};
      });
      if(action.role==='healer')recordRecoveryAccumulators(caster,skill,changes);
      return changes.map(({maxHp,...row})=>row);
    }
    const supportRecipeCache=new Map();
    function wrappedSupportTurn(caster,plan,round,choices,best){
      const candidates=choices.sort((a,b)=>b.priority-a.priority || b.value-a.value || a.action.mpCost-b.action.mpCost)
        .map(choice=>{
          const {action,recipients}=choice,targets=recipients.map(target=>target.m.id);
          const outstanding=action.requestPackets?.filter(packet=>recipients.some(target=>target.m.id===packet.characterId &&
            supportNeed(caster,target,packet.status,round,true)>0 && (packet.side!=='enemy' || statusAllowed(packet.status,round,false))));
          const keys=outstanding?.map(packet=>packet.characterId+'/'+packet.status) || targets.map(id=>id+'/'+action.statusKey);
          return {skillId:action.skillId,kind:choice.step.kind,mpCost:action.mpCost,targetIds:targets,
            keys,weight:choice.value*(choice.priority?100:1)/Math.max(1,keys.length),choice};
        });
      const normal=indexes.skills.get(caster.m.supportAttackId);
      if(normal && isAttack(normal) && !candidates.some(action=>action.skillId===normal.id))
        candidates.push({skillId:normal.id,kind:'attack',mpCost:number(normal.cost),targetIds:[enemy.id],keys:['damage'],weight:.01});
      if(candidates.length<2)return null;
      const routeScore=actions=>{
        const values=new Map(),seen=new Set();
        for(const [index,action] of actions.entries()){
          if(seen.has(action))return -1;
          const grant=action.choice?.action.grant;
          if(grant && !(caster.actionGrant && round<caster.actionGrant.until) &&
            !actions.slice(index+1).some(next=>grant.triggerSkillIds.includes(next.skillId)))return -1;
          seen.add(action);
          for(const key of action.keys)values.set(key,Math.max(values.get(key) || 0,action.weight));
        }
        if(!actions.some(action=>action.choice))return -1;
        return [...values.values()].reduce((sum,v)=>sum+v,0)+(actions.at(-1).choice?0:.0001);
      };
      function buildRecipe(parts){
        const hierarchy=[],steps=[],leaves=[];
        for(const part of parts){
          hierarchy.length=part.depth;
          const candidate=candidates[part.index],choice=candidate?.choice;
          const context={...choice?.step.context,hierarchySkills:hierarchy.slice(),selectorId:hierarchy.at(-1)};
          const step={skillId:part.skillId,kind:part.kind,depth:part.depth,context,actionIndex:leaves.length,
            ...(choice?{partyChoice:choice,requested:!!choice.priority}:{})};
          steps.push(step);
          if(part.kind==='wrapper')hierarchy.push(part.skillId);else leaves.push(step);
        }
        const turn={leaves,steps,mp:0};
        return {...plan,turn:caster.m.projectSupportTurn?.(turn) || turn,
          accuracyModeled:true,supportTrace:{round,characterId:caster.m.id,wrapperIds:[],wrappers:[],actions:[],mpSpent:0}};
      }
      // The menu and its ordering depend on the available choices, not on a sampled actor's HP or MP.
      // Cache only the structure. Targets, accumulated cost and eligibility are checked in the live fight.
      const singleValue=routeScore([candidates.find(action=>action.choice===best)]);
      const key=JSON.stringify([caster.m.supportSelectorIds,singleValue,!!(caster.actionGrant && round<caster.actionGrant.until),
        candidates.map(action=>[action.skillId,action.kind,action.mpCost,action.targetIds,action.keys,action.weight,!!action.choice?.action.grant])]);
      let recipes=supportRecipeCache.get(key);
      if(!recipes){
        const rows=P.supportCommandRoutes(candidates,caster.m.supportSelectorIds,indexes.skills,catalog.skillRules,
          {maxChoices:6,maxCandidates:Infinity,scoreRoute:routeScore,acceptRoute:row=>row.value>singleValue});
        const indices=new Map(candidates.map((action,index)=>[action,index]));
        recipes=rows.filter(row=>row.wrapperIds.length).map(row=>row.steps.map(step=>({
          skillId:step.skillId,kind:step.kind,depth:step.depth,index:indices.get(step.action)})));
        if(supportRecipeCache.size>=96)supportRecipeCache.delete(supportRecipeCache.keys().next().value);
        supportRecipeCache.set(key,recipes);
      }
      for(const parts of recipes){
        const recipe=buildRecipe(parts);
        if(!freshTurnAvailable(caster,recipe,round))return recipe;
      }
      return null;
    }
    function openingInitiative(passiveIds){
      let offset=0;
      for(const id of passiveIds || [])for(const bundle of indexes.passives.get(id)?.effectBundles || []){
        const effect=indexes.effects.get(Number(bundle.effectId));
        if(clean(bundle.passiveSkillAddTiming)!=='BeginBattle' || clean(bundle.TargetType)!=='Self' ||
          !['None',''].includes(clean(bundle.conditionData?.Condition)) || !effect || clean(effect.type)!=='WaitTimeOffset' ||
          Number(effect.params?.[1])!==0 || Number(effect.duration)!==1 || clean(effect.proceedTiming)!=='BeginTurn' ||
          !['None',''].includes(clean(effect.condition?.Condition)) || number(effect.prob,100)!==100)continue;
        offset+=number(effect.params[0]);
      }
      return offset;
    }
    // Score shortlisted parties on the same reproducible paths used during candidate ranking.
    function simulateFight(members,maxSamples=Infinity,checkSearchDeadline=()=>{},report=null,recordTimeline=false,targetSample=null){
      const rounds=scenario.rounds,allStaggered=scenario.enemyCount===1;
      const gain=number(allStaggered?catalog.battleRules.allBreakLBIncrease:catalog.battleRules.breakLBIncrease,allStaggered?50:25);
      const phaseHasGamble=turn=>turn && [...(turn.leaves || []).map(leaf=>leaf.skillId),...(turn.reactionSkills || [])].some(id=>isGambleSkill(indexes.skills.get(Number(id))));
      const gamblePresent=members.some(member=>{const plan=member.actionPlan || member.fallbackActionPlan;return plan && [plan.turn,plan.bonusTurn,plan.openingTurn,...(plan.rotationTurns || []),plan.luckPolicy?.generatorTurn,plan.luckPolicy?.spenderTurn].some(phaseHasGamble);});
      const allPlanTurns=members.flatMap(member=>{const plan=member.actionPlan || member.fallbackActionPlan;return plan?[plan.turn,plan.bonusTurn,plan.openingTurn,...(plan.rotationTurns || []),plan.luckPolicy?.generatorTurn,plan.luckPolicy?.spenderTurn].filter(Boolean):[];});
      // A resolved status may change the next leaf or another actor's damage. Plain turns
      // retain their numeric fast path when none of the commands or openings can deliver one.
      const nativeEffectFight=allPlanTurns.some(turn=>(turn.leaves || []).some(leaf=>commandEffects(leaf.skillId).length) ||
        (turn.reactionSkills || []).some(id=>commandEffects(id).length)) || members.some(member=>
          member.openingEffects?.some(effect=>effect.side==='enemy') || members.length===1 && member.passiveIds?.some(id=>enemyOpenerIds.has(id)) ||
          member.rolePolicy?.some(action=>commandEffects(action.skillId).length) ||
          member.finish?.supported && commandEffects(member.finish.skillId).length);
      if(nativeEffectFight)members=members.map(member=>!member.actionPlan && member.fallbackActionPlan?
        {...member,actionPlan:member.fallbackActionPlan}:member);
      const bonusPresent=members.some(member=>number(member.breakDamage)>0) || allPlanTurns.some(turn=>(turn.leaves || []).some(leaf=>(indexes.skills.get(leaf.skillId)?.effectBundles || []).some(bundle=>[54100,54101,54105].includes(Number(bundle.effectId)))));
      const defenseChancePresent=hasIncoming && members.some(member=>canNullify(member.actionPlan || member.fallbackActionPlan));
      const phaseProcPresent=allPlanTurns.some(turn=>(turn.leaves || []).some(leaf=>(indexes.skills.get(leaf.skillId)?.effects || []).some(id=>[54100,54101].includes(Number(id)))));
      const conditionalRepeatPresent=allPlanTurns.some(turn=>(turn.leaves || []).some(leaf=>leaf.nativeRepeat && (leaf.repeatChances || []).some(chance=>chance<100)));
      const accuracyPresent=members.some(member=>(member.actionPlan || member.fallbackActionPlan)?.accuracyModeled);
      const combatRandom=gamblePresent || phaseProcPresent || defenseChancePresent || conditionalRepeatPresent || accuracyPresent;
      const replaySpecific=Number.isInteger(targetSample) && targetSample>=0;
      const samples=replaySpecific?1:Math.max(1,Math.min(maxSamples,combatRandom?32:members.length>1?16:bossThreat?.skills.length?4:1)),partyOrder=new Map((snapshot.party || []).map((id,i)=>[Number(id),i]));
      const rateAmplitude=number(catalog.battleRules.actionTimeCalcValueWithAgilityRatio,20),flatAmplitude=number(catalog.battleRules.actionTimeCalcValueWithFixValue,5);
      const draw=(sample,round,id,stream)=>{
        let seed=Math.imul(sample+1,0x85ebca6b)^Math.imul(round,0xc2b2ae35)^Math.imul(Number(id),0x27d4eb2d)^stream;
        seed=Math.imul(seed^(seed>>>16),0x7feb352d);seed=Math.imul(seed^(seed>>>15),0x846ca68b);
        return (seed^(seed>>>16))>>>17;
      };
      const luckTraits=m=>{
        let initialLuck=0,actionBeginLuck=0;
        const seen=new Set();
        for(const id of m.actionPlan?.passiveIds || [])for(const bundle of indexes.passives.get(id)?.effectBundles || []){
          const effect=indexes.effects.get(Number(bundle.effectId));
          if(!effect || seen.has(effect.id) || ![65004,65005].includes(effect.id) || clean(bundle.TargetType)!=='Self' || clean(bundle.passiveSkillAddTiming)!=='SpawnUnit' ||
            clean(bundle.conditionData?.Condition || 'None')!=='None' || clean(effect.condition?.Condition || 'None')!=='None' || number(effect.prob,100)!==100 || number(effect.activationProbability,100)!==100)continue;
          seen.add(effect.id);
          if(clean(effect.applyTiming)==='AddEffect')initialLuck+=number(effect.params[0]);
          else if(clean(effect.applyTiming)==='ActionBegin')actionBeginLuck+=number(effect.params[0]);
        }
        return {initialLuck:Math.min(10,initialLuck),actionBeginLuck};
      };
      const enemyFirstStrike=bossThreat?openingInitiative(enemy.passiveIds):0;
      const initial=members.map((m,index)=>{
        const grant=P.actionGrantSources(catalog,{passiveIds:m.passiveIds || m.actionPlan?.passiveIds || []})[0];
        return {m,index,tieOrder:partyOrder.get(Number(m.id)) ?? partyOrder.size+index,firstStrike:openingInitiative(m.passiveIds),
          actionGrant:grant?{...grant,until:1+grant.duration}:null,mpRecovery:mpRecoveryEntries(m.passiveIdOccurrences || m.passiveIds),...luckTraits(m)};
      });
      const value=(o,staggered)=>{
        const hit=staggered?number(o.brokenDamage,o.damage):o.damage;
        return goals.has('damage') || goals.has('stagger')?(goals.has('damage')?hit/enemyHp:0)+(goals.has('stagger') && !staggered?o.breakDamage/enemyBreak:0):hit;
      };
      // Quote the command selected for this phase at the current resources and statuses. The LB
      // decision uses expected hits without consuming the actual actor's MP, HP or RNG draws.
      const selectedCommandValue=(actor,plan,round,staggered)=>{
        const copy=s=>({...s,currentSkillIds:[...s.currentSkillIds],overclocks:s.overclocks.map(clock=>({...clock})),
          timedSetups:new Map(s.timedSetups),resourceSkips:[]});
        const paths=[{actor:copy(actor),probability:1}];
        let score=0,leafIndex=0;
        for(const step of plan.turn.steps || plan.turn.leaves){
          const wrapper=step.kind==='wrapper',leaf=wrapper?step:plan.turn.leaves[leafIndex++] || step;
          const skill=indexes.skills.get(leaf.skillId);
          if(!skill)continue;
          const chance=leaf.nativeRepeat?1-(leaf.repeatChances || [100]).reduce((miss,p)=>miss*(1-D.skillHitProbability(p)),1):1;
          if(!chance)continue;
          // A failed repeat keeps its payment available for subsequent queue entries.
          const pathCount=paths.length;
          for(let i=0;i<pathCount;i++){
            const path=paths[i],preview=path.actor;
            if(chance<1){
              paths.push({actor:copy(preview),probability:path.probability*(1-chance)});
              path.probability*=chance;
            }
            const payment=payLiveSkill(preview,plan,skill,leaf,round);
            if(!payment)continue;
            preview.currentSkillIds.push(skill.id);
            skillStateEffects(preview,skill,'BeforeDamageCalculation',round);
            if(leaf.timedSetup)preview.timedSetups.set(skill.id,{context:leaf.timedSetup.context,until:round+leaf.timedSetup.duration});
            if(!wrapper && leaf.kind!=='support'){
              const context=liveContext(preview,plan,leaf.context);
              context.accuracyModeled=isAttack(skill);
              context.mpThresholdPercent=payment.mpBefore/Math.max(1,number(plan.maxMp,actor.m.availableMp))*100;
              const roll=rollState(plan.passiveIds || [],skill,plan.characterId,plan.equipment,context);
              if(roll.supported)score+=path.probability*value(roll,staggered);
            }
            skillStateEffects(preview,skill,'AfterDamageCalculation',round);
          }
        }
        return score;
      };
      const fill=(s,amount)=>{const before=s.gauge;s.gauge=Math.max(0,Math.min(s.m.limit.max,s.gauge+Math.trunc(Math.fround(amount))));s.gained+=s.gauge-before;};
      const outcomes=[];let anyCommandPlayed=false;
      const effectWindows=new Map();
      const completeSetCounts=new Map(members.filter(m=>m.requestedStatuses?.length).map(m=>[m.id,Array(rounds).fill(0)]));
      for(let sampleIndex=0;sampleIndex<samples;sampleIndex++){
        const sample=replaySpecific?targetSample:sampleIndex;
        checkSearchDeadline();
        const state=initial.map(s=>({...s,damageElements:new Set(),gauge:Math.max(0,Math.min(number(s.m.limit?.max),number(s.m.limit?.initial))),gained:0,uses:[],finishUses:[],guards:[],extraActions:0,phaseEvents:[],mp:number(s.m.availableMp),mpExhaustedRounds:[],
          hp:number((s.m.actionPlan || s.m.fallbackActionPlan)?.maxHp),hpSpent:0,completedNormalAttackCount:0,receivedAttackCountThisRound:0,targetPreviouslyAttackedSource:false,recoveryDamageBonus:0,recoveryBreakBonus:0,resourceSkips:[],stateLeafResults:[],resourceEvents:[],currentSkillIds:[],skillHistory:[],goodLuck:s.initialLuck,overclocks:[],overheatUntil:0,openingDone:false,rotationIndex:0,demonForm:false,focusLife:0,focusSpeedUntil:0,gambleDraws:0,combatDraws:0}));
        for(const s of state){
          s.friendlyTraceTargets=(skill,targetId,round)=>{
            const target=clean(skill.target);
            return state.filter(other=>other.hp>0 && (target==='Self'?other===s:['Group','All'].includes(target) || other.m.id===targetId) &&
              !spellReflected(skill,actorPassives(s),actorPassives(other),round)).map(other=>other.m.id);
          };
          if(s.m.requestedStatuses?.length){
            s.effectWindows=new Map(s.m.requestedStatuses.map(status=>[status,{covered:0,total:0,late:0,rounds:[],sources:new Set()}]));
          }
          for(const effect of s.m.openingEffects || []){
            if(effect.side==='enemy')applyPartyStatus(s,{...effect,statusKey:effect.status,rootRelation:'Enemies'},
              effect.characterId,0,effect.duration<0?Infinity:1+effect.duration);
          }
          if(nativeEffectFight){
            s.deliverEffects=(skillId,round,friendlyTargetId)=>{
              const skill=indexes.skills.get(skillId),hostile=clean(skill?.relation)==='Enemies';
              for(const source of commandEffects(skillId)){
                if(source.side==='enemy' && !statusAllowed(source.status,round,false))continue;
                if(hostile && spellReflected(skill,actorPassives(s),enemy.passiveIds,round))continue;
                const recipients=source.rootTarget==='Self'?[s]:source.side==='enemy' || ['Group','All'].includes(source.rootTarget)?
                  state:state.filter(target=>target.m.id===friendlyTargetId);
                for(const target of recipients)if(target.hp>0 && (hostile || !spellReflected(skill,actorPassives(s),actorPassives(target),round)))
                  applyPartyStatus(target,source,s.m.id,round);
              }
            };
          }
          s.protectEffects=[];
          const passiveIds=s.m.actionPlan?.passiveIds || s.m.fallbackActionPlan?.passiveIds || s.m.passiveIds || [];
          for(const id of passiveIds)for(const bundle of indexes.passives.get(id)?.effectBundles || []){
            const effect=indexes.effects.get(Number(bundle.effectId));
            if(clean(bundle.TargetType)==='Self' && clean(bundle.passiveSkillAddTiming)==='SpawnUnit' && clean(bundle.conditionData?.Condition || 'None')==='None' &&
              clean(effect?.status)==='DeffenceUp' && number(effect.prob,100)===100 && number(effect.activationProbability,100)===100 && clean(effect.condition?.Condition || 'None')==='None')addProtectStatus(s,effect,0,true);
          }
          s.sameSideProtectCount=()=>state.filter(target=>target.hp>0 && target.protectEffects.some(effect=>target.round<effect.until && effect.actions>0)).length;
        }
        for(const s of state)s.combatRng=round=>draw(sample,round,s.m.id,0x3ac81f09^Math.imul(++s.combatDraws,0x9e3779b9));
        for(const s of state)s.gambleRng=round=>draw(sample,round,s.m.id,0x2d6a5bc1^Math.imul(++s.gambleDraws,0x9e3779b9));
        const supportOpeners=[],timeline=recordTimeline?[]:null;
        let damage=0,breakDamage=0,gauge=0,recoverAt=0,staggers=0,firstStagger=0;
        if(timeline){
          const traceCtx={
            timeline,
            activeTrace:null,
            gauge:()=>gauge,
            noteStatus:status=>{
              const key=String(status || '');
              if(traceCtx.activeTrace && key && !traceCtx.activeTrace.appliedStatuses.includes(key))traceCtx.activeTrace.appliedStatuses.push(key);
            },
            pushSkip:(actor,skillId,wrapperIds,skipReason)=>timeline.push({
              round:actor.round || 1,phase:actor.phase || 'normal',actorId:actor.m.id,actorKind:'ally',skillId:number(skillId),
              wrapperIds:wrapperIds || [],targetIds:[],damage:0,breakDamage:0,staggerGaugeAfter:gauge,triggeredStagger:false,
              hpBefore:actor.hp,hpAfter:actor.hp,mpBefore:actor.mp,mpAfter:actor.mp,appliedStatuses:[],missed:false,reflected:false,skipReason
            })
          };
          for(const s of state)s._trace=traceCtx;
        }
        for(let round=1;round<=rounds;round++){
          checkSearchDeadline();
          report?.('fight samples',sampleIndex,samples,round,rounds);
          const acted=new Set(),normalSeen=new Set(),pending=new Set(),participated=new Set();
          const grant=(source,target,reason)=>{
            if(source.phase!=='normal' || !target || (target.m.actionPlan || target.m.fallbackActionPlan) && target.hp<=0 || participated.has(target) || pending.has(target))return;
            pending.add(target);target.phaseEvents.push({round,phase:'normal',kind:'bonus-granted',sourceId:source.m.id,reason});
          };
          for(const s of state){
            s.performedAttackThisRound=false;s.receivedAttackCountThisRound=0;s.phase='normal';s.targetAlive=id=>state.some(target=>target.m.id===id && target.hp>0);
            s.onSourceBreak=(skill,context)=>{
              if(!(skill.effects || []).includes(54101))return;
              const effect=indexes.effects.get(54101),eligible=state.filter(target=>target!==s && !pending.has(target) && !participated.has(target) && (!(target.m.actionPlan || target.m.fallbackActionPlan) || target.hp>0));
              const chance=number(effect.params[0])+number(analysis(s.m.actionPlan?.passiveIds || s.m.fallbackActionPlan?.passiveIds || [],skill,context).modifiers.bonusPhaseChancePercent);
              const proc=D.skillHitSuccess(chance,s.combatRng(round));
              if(proc && eligible.length)grant(s,eligible[Math.min(eligible.length-1,Math.trunc(Math.fround(Math.fround(Math.fround(s.combatRng(round))*Math.fround(1/32767))*Math.fround(eligible.length))))],'random-ally-stagger');
            };
            s.onSkillEnd=(skill,context)=>{
              for(const bundle of skill.effectBundles || []){
                const effect=indexes.effects.get(Number(bundle.effectId));
                if(context.anyHit===false || clean(effect?.status)!=='DeffenceUp' || clean(bundle.activeSkillAddTiming)!=='AfterDamageCalculation' || number(effect.prob,100)!==100 || number(effect.activationProbability,100)!==100 ||
                  clean(bundle.conditionData?.Condition || 'None')!=='None' || clean(effect.condition?.Condition || 'None')!=='None')continue;
                const targets=clean(bundle.TargetType)==='Self'?[s]:clean(bundle.TargetType)==='SkillTarget' && clean(skill.relation)==='Friendlies'?
                  ['Group','All'].includes(clean(skill.target))?state.filter(target=>target.hp>0):clean(skill.target)==='Self'?[s]:state.filter(target=>target.m.id===context.friendlyTargetId):[];
                for(const target of targets)if(!spellReflected(skill,actorPassives(s),actorPassives(target),round))addProtectStatus(target,effect,round);
              }
              if(s.phase==='finish' && context.anyHit!==false && number(s.m.limit?.max)>0 && (skill.effectBundles || []).some(bundle=>Number(bundle.effectId)===62000 && clean(bundle.TargetType)==='Self' && clean(bundle.activeSkillAddTiming)==='AfterDamageCalculation'))fill(s,20*number(s.m.limit.mult,1));
              for(const bundle of skill.effectBundles || []){
                const id=Number(bundle.effectId),effect=indexes.effects.get(id);if(!effect)continue;
                if(id===54100 && context.anyHit!==false){const chance=number(effect.params[0])+number(analysis(s.m.actionPlan?.passiveIds || s.m.fallbackActionPlan?.passiveIds || [],skill,{...context,anyCritical:context.anyCritical}).modifiers.bonusPhaseChancePercent);if(D.skillHitSuccess(chance,s.combatRng(round)))grant(s,s,'skill-end');}
                if(id===54105){const proc=D.skillHitSuccess(number(effect.params[0]),s.combatRng(round)),target=state.find(other=>other.m.id===Number(context.friendlyTargetId));if(proc)grant(s,target,'call-to-action');}
              }
            };
          }
          for(const s of state){s.round=round;s.targetBroken=()=>scenario.broken || round<recoverAt;s.targetCanBreak=addBreak=>scenario.broken || round<recoverAt || (enemyBreak>0 && gauge+addBreak>=enemyBreak);}
          const liveAgility=s=>{
            if(!s.m.actionPlan || !savedById.has(s.m.actionPlan.characterId) || !indexes.characters.has(s.m.actionPlan.characterId))return number(s.m.agility);
            const plan=s.m.actionPlan,context=liveContext(s,plan);
            const effects=analysis(plan.passiveIds || [],indexes.skills.get(plan.turn.leaves.find(leaf=>leaf.kind!=='support')?.skillId) || indexes.skills.get(plan.turn.leaves[0]?.skillId),context);
            return number(S.characterStats(catalog,snapshot,plan.characterId,plan.equipment,effects.terms).stats.Agility,s.m.agility);
          };
          function priority(agility,id,denominator=1,waitOffset=0){
            return D.initiativePriority({agility,denominator,waitOffset,
              randomRate:D.initiativeJitter(draw(sample,round,id,0x51ed270b),rateAmplitude),
              randomFlat:D.initiativeJitter(draw(sample,round,id,0x68bc21eb),flatAmplitude)});
          }
          const actorPriority=s=>priority(s.m.actionPlan?liveAgility(s):number(round<s.setupUntil?s.m.setupAgility ?? s.m.agility:s.m.agility),
            s.m.id,1,round===1?s.firstStrike:0);
          const order=state.map(s=>({s,priority:actorPriority(s)}));
          if(bossThreat?.skills.length)for(let index=0;index<bossThreat.selections;index++){
            order.push({bossIndex:index,priority:priority(enemyAgility,enemy.id,index+1,round===1?enemyFirstStrike:0)});
          }
          const byPriority=(a,b)=>b.priority-a.priority || Number(!b.s)-Number(!a.s) ||
            (a.s && b.s?b.s.tieOrder-a.s.tieOrder || b.s.index-a.s.index:a.bossIndex-b.bossIndex);
          order.sort(byPriority);
          function consume(s,lb,hits){
            let causedStagger=false,actionIndex=0;
            const finishAction=()=>{if(causedStagger && lb)fill(s,lb.fillOnStagger*lb.mult);causedStagger=false;};
            for(const hit of hits){
              if(hit.actionBoundary){finishAction();actionIndex=number(hit.actionIndex);continue;}
              if(number(hit.actionIndex)!==actionIndex){finishAction();actionIndex=number(hit.actionIndex);}
              const broken=scenario.broken || round<recoverAt;
              s.damageElements.add(clean((broken?hit.brokenElement:hit.element) ?? hit.element ?? 'Unknown'));
              // Native HP calculation precedes the new break state; later hits observe the change.
              const dealt=broken?number(hit.brokenDamage,hit.damage):hit.damage;
              damage+=dealt;
              if(timeline && s._trace.activeTrace)s._trace.activeTrace.damage+=dealt;
              if(broken){if(timeline && s._trace.activeTrace)s._trace.activeTrace.staggerGaugeAfter=gauge;continue;}
              breakDamage+=hit.breakDamage;
              gauge+=hit.breakDamage;
              if(timeline && s._trace.activeTrace)s._trace.activeTrace.breakDamage+=hit.breakDamage;
              if(gauge<enemyBreak){if(timeline && s._trace.activeTrace)s._trace.activeTrace.staggerGaugeAfter=gauge;continue;}
              gauge=0;recoverAt=round+1;staggers++;firstStagger||=round;causedStagger=true;
              if(timeline && s._trace.activeTrace){s._trace.activeTrace.staggerGaugeAfter=0;s._trace.activeTrace.triggeredStagger=true;}
              if(lb)fill(s,gain*lb.mult);
              grant(s,s,'stagger');
              if(allStaggered)for(const target of state)grant(s,target,'all-enemies-staggered');
              s.currentActionNewStagger=true;
            }
            finishAction();
          }

          // A skill may hit several targets, but each recipient reacts and consumes its guard once at skill end.
          function receiveIncoming(s,plan,lb,bossMove,bossIndex,bossTrace=null){
            const hpBefore=s.hp,mirror=round<s.reactionUntil,damageType=bossMove?.damageType || scenario.incomingType;
            let nullifyChance=0;
            if(damageType==='Physic' && s.performedAttackThisRound && canNullify(plan)){
              const attackSkill=indexes.skills.get(plan.turn.leaves.find(leaf=>leaf.kind!=='support')?.skillId) || indexes.skills.get(plan.turn.leaves[0]?.skillId);
              nullifyChance=number(analysis(plan.passiveIds || [],attackSkill,liveContext(s,plan,{incomingType:damageType,performedAttackThisRound:true})).modifiers.incomingPhysicalNullifyChance);
            }
            const guardEffects=s.guards.map(guard=>({...guard})),includedInDefense=[];
            const activeGuards=(s.roleGuards || []).filter(g=>(g.type===damageType || g.type==='all') && round<g.until);
            const defense=plan.bossDefense?liveBossDefense(s,plan,round,bossMove):null;
            for(const type of new Set(activeGuards.map(g=>g.type))){
              const applied=activeGuards.filter(g=>g.type===type).sort((a,b)=>b.percent-a.percent)[0];
              if(guardEffects.some(g=>g.effectId===applied.effectId))continue;
              if(defense?.analysis.terms.some(t=>t.effectId===applied.effectId))includedInDefense.push(applied);
              else guardEffects.push(applied);
            }
            const nullified=nullifyChance>0 && D.skillHitSuccess(nullifyChance,s.combatRng(round));
            const hit=bossMove && defense?threatHit(bossMove,defense):null;
            const passiveFactor=!bossMove && defense?fixedReductionFactor(defense.analysis,damageType):1;
            let received=0,healed=0,landed=0;
            function apply(index){
              if(s.hp<=0)return;
              let raw=scenario.incomingDamage;
              if(hit){
                if(s.combatRng(round)>=hit.hitChance*32768)return;
                const part=hit.parts[index];
                raw=s.combatRng(round)<hit.critChance*32768?part.critical:part.ordinary;
              }
              landed++;
              const amount=nullified || !raw?0:guardedIncoming(raw,guardEffects,mirror,passiveFactor).amount;
              const before=s.hp;
              if(hit?.absorbed){s.hp=Math.max(before,Math.min(plan.maxHp,before+amount));healed+=s.hp-before;return;}
              s.hp=Math.max(0,s.hp-amount);received+=amount;
              if(lb && amount>0)fill(s,D.damageTakenLb(amount,before,plan.maxHp,number(catalog.battleRules.damagedLBIncrease,50))*lb.mult);
              if(!s.hp){
                const fraction=(index+Math.min(1,before/amount))/(hit?.parts.length || 1);
                s.survivalProgress=(round-1+(bossIndex+fraction)/(bossThreat?.selections || 1))/rounds;
                if(bossMove && round===1 && !s.hadNormalOpportunity && plan.turn.explicitPolicy){
                  const initialTurn=plan.openingTurn || plan.rotationTurns?.[0] || plan.turn;
                  const start={...s,hp:plan.maxHp,mp:s.m.availableMp,goodLuck:s.initialLuck,targetAlive:id=>id===s.m.id || s.targetAlive(id)};
                  s.preemptedLegalCommand=!freshTurnAvailable(start,{...plan,turn:initialTurn},round);
                }
              }
            }
            function finish(){
              if(landed){
                s.receivedAttackCountThisRound++;
                s.targetPreviouslyAttackedSource=scenario.enemyCount===1?true:undefined;
              }
              // SkillEndReducedDamage follows the reduction flags. Hit and Run can nullify HP
              // damage after those flags apply; an evaded or absorbed skill has no such result.
              const reduced=landed>0 && !hit?.absorbed && hit?.resistance!=='Invalid';
              const guardsConsumed=reduced && s.guards.length>0;
              if(reduced){
                if(activeGuards.some(g=>g.oneHit))s.roleGuards=s.roleGuards.filter(g=>!activeGuards.includes(g) || !g.oneHit);
                if(guardsConsumed)s.guards=[];
              }
              s.resourceEvents.push({round,kind:'incoming',phase:'normal',nullified,damageType,damage:received,hpBefore,hpAfter:s.hp,mirrorReduction:mirror,
                guardEffects:[...guardEffects,...includedInDefense],guardFactor:guardedIncoming(1,guardEffects,mirror,passiveFactor).factor,guardsConsumed,
                ...(bossMove?{bossSelection:bossIndex+1,bossSkillId:bossMove.id,bossSkillName:bossMove.name,element:bossMove.element,resistance:hit?.resistance,landed,healed}:{})});
              if(timeline){
                if(bossTrace){
                  const b=bossTrace.event;
                  b.targetIds.push(s.m.id);
                  b.damage+=received;b.hpBefore+=hpBefore;b.hpAfter+=s.hp;
                  bossTrace.landed+=landed;bossTrace.absorbed+=(healed>0?1:0);bossTrace.nullified+=(nullified?1:0);
                }else{
                  timeline.push({round,phase:'normal',actorId:enemy.id || 0,actorKind:'boss',skillId:0,wrapperIds:[],targetIds:[s.m.id],
                    damage:received,breakDamage:0,staggerGaugeAfter:gauge,triggeredStagger:false,hpBefore,hpAfter:s.hp,mpBefore:0,mpAfter:0,
                    appliedStatuses:[],missed:!!nullified,reflected:false,skipReason:null});
                }
              }
              if(mirror && landed && s.hp>0)for(const id of s.reactionSkills || []){
                const reactionTurn={steps:[{skillId:id,kind:'attack',context:{reaction:true,triggered:true}}],leaves:[{skillId:id,kind:'attack',context:{reaction:true,triggered:true},actionIndex:0}]};
                consume(s,lb,liveTurnHits(s,{...plan,turn:reactionTurn},round));
              }
            }
            return {apply,finish};
          }
          function runBoss(index){
            if(scenario.broken || round<recoverAt){
              if(timeline)timeline.push({round,phase:'normal',actorId:enemy.id,actorKind:'boss',skillId:0,wrapperIds:[],targetIds:[],damage:0,breakDamage:0,staggerGaugeAfter:gauge,triggeredStagger:false,hpBefore:0,hpAfter:0,mpBefore:0,mpAfter:0,appliedStatuses:[],missed:false,reflected:false,skipReason:'Staggered'});
              return;
            }
            const think=(round-1)*bossThreat.selections+index+1,move=Boss.choose(bossThreat,think,sample);
            if(!move)return;
            const eligible=()=>state.filter(s=>s.hp>0 && (s.m.actionPlan || s.m.fallbackActionPlan));
            const pick=(targets,part)=>targets[Math.floor(draw(sample,think,enemy.id,0x214eaf1b^Math.imul(part,0x9e3779b9))*targets.length/32768)];
            const recipients=new Map(),skill=indexes.skills.get(move.id);
            const count=Math.max(1,(skill.ratios || []).slice(0,Math.max(1,number(skill.hits))).filter(r=>r>0).length);
            const living=eligible(),targets=['All','Group'].includes(move.target)?living:[pick(living,0)];
            const bossTrace=timeline?{landed:0,absorbed:0,nullified:0,event:{round,phase:'normal',actorId:enemy.id,actorKind:'boss',skillId:move.id,wrapperIds:[],targetIds:[],damage:0,breakDamage:0,staggerGaugeAfter:gauge,triggeredStagger:false,hpBefore:0,hpAfter:0,mpBefore:0,mpAfter:0,appliedStatuses:[],missed:false,reflected:false,skipReason:null}}:null;
            for(let part=0;part<count;part++){
              const selected=move.target==='Random'?[pick(eligible(),part)]:targets;
              for(const target of selected){
                if(!target || target.hp<=0)continue;
                if(!recipients.has(target)){
                  const plan=target.m.actionPlan || target.m.fallbackActionPlan;
                  recipients.set(target,receiveIncoming(target,plan,target.m.limit,move,index,bossTrace));
                }
                recipients.get(target).apply(part);
              }
            }
            if(bossTrace)timeline.push(bossTrace.event);
            for(const incoming of recipients.values())incoming.finish();
            if(bossTrace)bossTrace.event.missed=bossTrace.landed===0 || (bossTrace.event.damage===0 && bossTrace.absorbed===0 && bossTrace.nullified>0);
          }
          const runActor=(s,phase,refundedBy=null)=>{
            s.phase=phase;
            s.round=round;
        const staggered=scenario.broken || round<recoverAt,lb=s.m.setupLimit && round<s.setupUntil?s.m.setupLimit:phase==='additional' && s.m.bonusLimit?s.m.bonusLimit:s.m.limit;
            const supported=acted.has(s.m.supportSourceId),basePlan=supported && s.m.supportedActionPlan?s.m.supportedActionPlan:s.m.actionPlan || (phase==='additional'?s.m.fallbackActionPlan:null);
            if(basePlan && s.hp<=0){const reason='The caster has no HP remaining.';s.resourceSkips.push({round,phase:s.phase || 'normal',skillId:0,reason});s._trace?.pushSkip(s,0,[],reason);return;}
            if(phase==='normal' && s.lastCoverageRound!==round){
              s.hadNormalOpportunity=true;s.lastCoverageRound=round;
              let ready=0;
              for(const [status,window] of s.effectWindows || []){
                window.total++;
                const source=activeRequestedEffect(s,status,round);
                if(source){
                  ready++;window.covered++;window.rounds.push(round);
                  window.sources.add([source.characterId,source.skillId || 0,source.passiveId || 0].join('/'));
                }else window.lastMiss=round;
              }
              if(ready && ready===s.effectWindows.size)completeSetCounts.get(s.m.id)[round-1]++;
            }
            // Native normal ActionBegin precedes the command-entry delegate; additional phases do not repeat it.
            if(phase==='normal')for(const gain of s.mpRecovery){
              const maxMp=number((s.m.actionPlan || s.m.fallbackActionPlan)?.maxMp,s.m.availableMp),before=s.mp;
              const amount=D.mpRecoveryAmount(maxMp,gain.value,gain.ratio);
              s.mp=Math.max(0,Math.min(maxMp,s.mp+amount));
              s.resourceEvents.push({round,phase,kind:'mp-recovery',passiveId:gain.passiveId,effectId:gain.effectId,amount,gained:s.mp-before,mpBefore:before,mpAfter:s.mp});
            }
            if(phase==='normal'){s.goodLuck=Math.min(10,s.goodLuck+s.actionBeginLuck);s.focusLife=Math.max(0,s.focusLife-1);}
            const opening=phase==='normal' && basePlan?.openingTurn && !s.openingDone;
            const policy=basePlan?.luckPolicy,requiredLuck=policy?Math.max(number(policy.requiredLuck),number(policy.requiredTurnLuck)):0;
            const bonus=phase==='additional' && basePlan?.bonusTurn;
            const rotationTurn=!opening && !policy && !bonus && basePlan?.rotationTurns?.[s.rotationIndex%basePlan.rotationTurns.length];
            const selectedTurn=basePlan && (opening?basePlan.openingTurn:policy?(s.goodLuck>=requiredLuck?policy.spenderTurn:policy.generatorTurn):bonus || rotationTurn || basePlan.turn);
            const plan=basePlan && {...basePlan,turn:selectedTurn};
            const selectionIssue=plan?freshTurnAvailable(s,plan,round):null;
            const turn=s.m.supportedTurn && supported?s.m.supportedTurn:
              {damage:s.m.damage,brokenDamage:s.m.brokenDamage,breakDamage:s.m.breakDamage,hits:s.m.hits};
            // With the Limit Burst goal ticked it fires as soon as it is ready; otherwise only when it beats the normal turn.
            const partyRoleCast=phase==='normal' && takePartyRoleAction(s,plan,state,round);
            const actual=partyRoleCast?.turn?partyRoleCast:plan;
            if(phase==='normal' && actual && (refundedBy || actual.supportTrace || actual.turn.leaves.some(leaf=>s.actionGrant?.triggerSkillIds.includes(leaf.skillId)))){
              actual.supportTrace ??={round,characterId:s.m.id,wrapperIds:[],wrappers:[],actions:[],mpSpent:0};
              actual.supportTrace.beforeCharacterIds=state.filter(target=>target!==s && target.hp>0 && !normalSeen.has(target)).map(target=>target.m.id);
              if(refundedBy)Object.assign(actual.supportTrace,{grantEffectId:refundedBy.effectId,grantSkillId:refundedBy.skillId});
              supportOpeners.push(actual.supportTrace);
            }
            const bursts=partyRoleCast?[]:(lb?.options || []).filter(o=>o.cost<=s.gauge).map(o=>plan?liveBurst(s,plan,o,round):o).filter(Boolean);
            let ordinaryValue=value(turn,staggered);
            const normalUnaffordable=Boolean(selectionIssue || !plan && number(s.m.turnMp)>s.mp);
            if(normalUnaffordable){
              ordinaryValue=0;
            }else if(bursts.length && !goals.has('limit') && basePlan?.turn.explicitPolicy){
              ordinaryValue=selectedCommandValue(s,plan,round,staggered);
            }
            const setupEnabler=!normalUnaffordable && !goals.has('limit') && round<rounds && plan && !selectedTurn.roleStandby && (
              opening || (policy && s.goodLuck<requiredLuck) ||
              (ordinaryValue===0 && (s.m.setupDuration || selectedTurn.steps?.some(step=>(indexes.skills.get(step.skillId)?.effectBundles || []).some(b=>{
                const eff=indexes.effects.get(Number(b.effectId)),t=eff && clean(eff.type);
                return eff && (['DemonForm','OverClock','Focus'].some(k=>t.includes(k) || clean(eff.status).includes(k)) ||
                  ['ParameterContinuousVariation','DamageMultiplier','AddActionNum'].includes(t) && Number(eff.duration)>0);
              })) || rotationTurn && (basePlan.rotationTurns || []).some(other=>value(other,staggered)>0)))
            );
            const burst=(setupEnabler?[]:bursts).filter(option=>{
              if(requirements.element){
                let projectedBreak=gauge;
                for(const hit of option.hits || [option]){
                  const element=staggered || projectedBreak>=enemyBreak?hit.brokenElement ?? hit.element:hit.element;
                  if(element!==requirements.element)return false;
                  projectedBreak+=number(hit.breakDamage);
                }
              }
              return goals.has('limit') || value(option,staggered)>ordinaryValue;
            }).sort((a,b)=>value(b,staggered)-value(a,staggered))[0];
            let act=partyRoleCast?{hits:partyRoleCast.turn?liveTurnHits(s,partyRoleCast,round):[]}:burst || turn,paidSupport=false;
            let directTrace=null;
            if(burst){
              const used=indexes.skills.get(burst.skillId);
              s.currentSkillIds.push(burst.skillId);s.gauge-=burst.cost;s.uses.push({round,phase,skillId:burst.skillId});
              if(used && ['Decrease','RatioDecrease'].includes(clean(used.parameterVariationType)) && clean(used.parameterType)==='HitPoint')s.performedAttackThisRound=true;
              if(timeline){
                const targetIds=clean(used?.relation)==='Friendlies'?state.filter(t=>t.hp>0).map(t=>t.m.id):[enemy.id];
                directTrace={round,phase,actorId:s.m.id,actorKind:'ally',skillId:burst.skillId,wrapperIds:[],targetIds,
                  damage:0,breakDamage:0,staggerGaugeAfter:gauge,triggeredStagger:false,hpBefore:s.hp,hpAfter:s.hp,mpBefore:s.mp,mpAfter:s.mp,
                  appliedStatuses:[],missed:false,reflected:false,skipReason:null,isLimitBurst:true};
                s._trace.activeTrace=directTrace;
              }
            }else if(!partyRoleCast){
              if(selectionIssue){if(selectionIssue.resource==='MP')s.mpExhaustedRounds.push(round);s.resourceSkips.push({round,phase,...selectionIssue});s._trace?.pushSkip(s,selectionIssue.skillId,[],selectionIssue.reason);act={damage:0,brokenDamage:0,breakDamage:0,hits:[]};}
              else if(!plan && number(s.m.turnMp)>s.mp){s.mpExhaustedRounds.push(round);s._trace?.pushSkip(s,s.m.skillId || s.m.supportAttackId,s.m.wrapperIds || [],'Insufficient MP for the selected command.');act={damage:0,brokenDamage:0,breakDamage:0,hits:[]};}
              else{
                if(plan){
                  s.traceTurn ??= round;
                  act={...turn,hits:liveTurnHits(s,plan,round)};
                  if(opening)s.openingDone=true;
                  if(rotationTurn)s.rotationIndex++;
                }else{
                  const mpBefore=s.mp;
                  s.mp-=number(s.m.turnMp);
                  if(timeline){
                    directTrace={round,phase,actorId:s.m.id,actorKind:'ally',skillId:number(s.m.skillId || s.m.supportAttackId),wrapperIds:s.m.wrapperIds || [],targetIds:[enemy.id],
                      damage:0,breakDamage:0,staggerGaugeAfter:gauge,triggeredStagger:false,hpBefore:s.hp,hpAfter:s.hp,mpBefore,mpAfter:s.mp,
                      appliedStatuses:[],missed:false,reflected:false,skipReason:null};
                    s._trace.activeTrace=directTrace;
                  }
                }
                paidSupport=!plan?.turn.roleStandby;
                if(s.m.setupDuration)s.setupUntil=round+s.m.setupDuration;
              }
            }
            consume(s,lb,act.hits || [act]);
            if(phase==='normal')for(const effect of s.protectEffects)effect.actions--;
            s.actedRound=round;
            if(burst && plan){const used=indexes.skills.get(burst.skillId);if(used)skillStateEffects(s,used,'AfterDamageCalculation',round);s.resourceEvents.push({round,kind:'limit',skillId:burst.skillId,damage:burst.damage,hpAfter:s.hp,mpAfter:s.mp,goodLuckAfter:s.goodLuck});}
            if(directTrace){directTrace.hpAfter=s.hp;directTrace.mpAfter=s.mp;directTrace.staggerGaugeAfter=gauge;timeline.push(directTrace);s._trace.activeTrace=null;}
            if(burst)fill(s,lb.recuperate*lb.mult);
            if(phase==='normal' && !refundedBy && !bossThreat && hasIncoming && plan && s.hp>0){
              const incoming=receiveIncoming(s,plan,lb,null,0);
              incoming.apply(0);incoming.finish();
            }
            if(burst || paidSupport || partyRoleCast)anyCommandPlayed=true;
            if((paidSupport || partyRoleCast) && phase==='normal')acted.add(s.m.id);
            if(phase==='additional' && (paidSupport || burst))s.extraActions++;
            s.phaseEvents.push({round,phase,kind:'actor-finished',paid:!!(paidSupport || burst || partyRoleCast)});
          };
          for(const s of state)s.bossSelectionsPassed=0;
          let pendingRefunds=0;
          while(order.length){
            const entry=order.shift();
            if(entry.s){
              const actor=entry.s;
              if(entry.refundedBy)pendingRefunds--;
              normalSeen.add(actor);
              runActor(actor,'normal',entry.refundedBy);
              if(actor.pendingNormal){
                if(actor.hp>0){
                  order.push({s:actor,refundedBy:actor.pendingNormal});
                  pendingRefunds++;
                }
                actor.pendingNormal=null;
              }
            }else{
              runBoss(entry.bossIndex);
              for(const s of state)s.bossSelectionsPassed++;
            }
            // A refund restores eligibility in the normal queue. Reuse this round's rolls
            // and compare current speeds, including effects from intervening actions.
            if(pendingRefunds){
              for(const next of order)if(next.s)next.priority=actorPriority(next.s);
              order.sort(byPriority);
            }
          }
          // Native Additional commands execute in unique pending-grant insertion order.
          for(const s of pending){participated.add(s);runActor(s,'additional');}
          // Finish opens only after an entered Additional phase, with every living enemy staggered.
          if(pending.size && (scenario.broken || allStaggered && round<recoverAt)){
            const preservedHpWeight=bossThreat?.skills.length ? .5 : .01;
            const partyHp=Math.max(1,state.reduce((sum,target)=>sum+number((target.m.actionPlan || target.m.fallbackActionPlan)?.maxHp),0));
            const finishScore=(damage,healed=0,protectedHp=0)=>goalScore({damage,durability:(healed+protectedHp)*preservedHpWeight})+
              (goals.has('healing')?healed/partyHp:0)+(goals.has('protection')?protectedHp/partyHp:0);
            const protectionValue=guards=>{
              if(!guards.length || !hasIncoming || round>=rounds)return 0;
              return state.filter(target=>target.hp>0).reduce((sum,target)=>{
                const next=[...target.guards.filter(guard=>!guards.some(newGuard=>newGuard.effectId===guard.effectId)),...guards];
                const defense=(target.m.actionPlan || target.m.fallbackActionPlan)?.bossDefense;
                const incoming=bossThreat && defense?Math.max(0,averageThreat(defense)):scenario.incomingDamage;
                if(!incoming)return sum;
                const before=guardedIncoming(incoming,target.guards).amount,after=guardedIncoming(incoming,next).amount;
                return sum+Math.max(0,Math.max(0,target.hp-after)-Math.max(0,target.hp-before));
              },0);
            };
            const candidates=[];
            for(const s of state){
              const finish=s.m.finish,basePlan=s.m.actionPlan || s.m.fallbackActionPlan,skill=indexes.skills.get(Number(finish?.skillId));
              if(!finish?.supported || !basePlan || !skill || s.hp<=0)continue;
              s.phase='finish';
              const activeEffectIds=(skill.effectBundles || []).filter(bundle=>clean(bundle.TargetType)==='Self' && clean(bundle.activeSkillAddTiming)==='BeforeDamageCalculation')
                .map(bundle=>Number(bundle.effectId)).filter(id=>{const effect=indexes.effects.get(id);return effect && !P.decode(effect).unsupported;});
              const supportContext=acted.has(s.m.supportSourceId)?s.m.supportedFinishContext || {}:{};
              const context=liveContext(s,basePlan,{...supportContext,currentSkillIds:[...s.currentSkillIds,skill.id],activeEffectIds:unique([...(supportContext.activeEffectIds || []),...activeEffectIds])});
              const guards=finishGuards(skill),expectedProtection=protectionValue(guards);
              if(finish.kind==='protection'){
                candidates.push({s,skill,basePlan,supportContext,guards,expectedProtection,score:finishScore(0,0,expectedProtection),damage:0});
              }else if(finish.kind==='healing'){
                const passiveAnalysis=analysis(basePlan.passiveIds || [],skill,context);
                const current=S.characterStats(catalog,snapshot,basePlan.characterId,basePlan.equipment,passiveAnalysis.terms),modifiers=passiveAnalysis.modifiers;
                const scale=1+number(modifiers.coefficientPerLevel)*Math.trunc(current.level)+number(modifiers.coefficientScalePercent)/100;
                const coefficient=Math.fround(Math.fround(Math.fround(number(skill.mag))*Math.fround(scale))+Math.fround(number(modifiers.coefficientAdd)));
                const cap=modifiers.damageCapRaised?RAISED_DAMAGE_CAP:DAMAGE_CAP,divine=number(current.stats.Divine);
                const recovered=D.recovery({divine,coefficient,recoveryFactor:modifiers.recoveryFactor,rules:catalog.battleRules,exPhase:true,cap,allDamage:!!skill.isApplyAllMag && !modifiers.ignoreAreaReduction});
                const overheal=skill.id===414100,recipients=state.filter(target=>target.hp>0).map(target=>{
                  const maxHp=number((target.m.actionPlan || target.m.fallbackActionPlan)?.maxHp,target.m.stats?.MaxHitPoint);
                  const extraHpBefore=Math.max(0,target.hp-maxHp);
                  const hpAfter=overheal?target.hp+recovered.amount:Math.max(0,Math.min(target.hp+recovered.amount,maxHp+extraHpBefore));
                  return {target,characterId:target.m.id,hpBefore:target.hp,hpAfter,healed:hpAfter-target.hp,maxHp,extraHpBefore};
                });
                const effectiveHealing=recipients.reduce((sum,target)=>sum+target.healed,0);
                candidates.push({s,skill,basePlan,supportContext,context,healing:recovered.amount,recipients,effectiveHealing,common:{statSource:'Divine',divine,coefficient,cap,level:current.level,skill,extraPhase:true,overheal},score:finishScore(0,effectiveHealing),damage:0});
              }else{
                const preview=rollState(basePlan.passiveIds || [],skill,basePlan.characterId,basePlan.equipment,context);
                if(!preview.supported || requirements.element && preview.element!==requirements.element)continue;
                if(requirements.element){
                  const append=finishAppend(basePlan,skill,context);
                  if(append && append.roll.element!==requirements.element)continue;
                }
                candidates.push({s,skill,basePlan,supportContext,guards,expectedProtection,score:finishScore(preview.damage,0,expectedProtection),damage:preview.damage});
              }
            }
            const selected=candidates.sort((a,b)=>b.score-a.score || b.damage-a.damage || a.s.tieOrder-b.s.tieOrder)[0];
            if(selected){
              const {s,skill,basePlan}=selected,finish=s.m.finish;
              const leaf={skillId:skill.id,kind:'attack',actionIndex:0,context:{...selected.supportContext}};
              const plan={...basePlan,turn:{leaves:[leaf],steps:[leaf],mp:number(skill.cost)}};
              s.traceTurn ??= round;
              s.phaseEvents.push({round,phase:'finish',kind:'finish-selected',skillId:skill.id,visionId:finish.visionId,secondaryReasons:finish.secondaryReasons || []});
              const applyProtection=(payment,paymentSuppressed)=>{
                const recipients=state.filter(target=>target.hp>0).map(target=>{
                  target.guards=[...target.guards.filter(guard=>!selected.guards.some(newGuard=>newGuard.effectId===guard.effectId)),...selected.guards.map(guard=>({...guard}))];
                  return {characterId:target.m.id,guards:target.guards.map(guard=>({...guard}))};
                });
                s.resourceEvents.push({round,phase:'finish',kind:'finish-protection',skillId:skill.id,visionId:finish.visionId,...payment,mpCost:0,hpCost:0,hpAfter:s.hp,mpAfter:s.mp,paymentSuppressed,guards:selected.guards,recipients,expectedProtection:selected.expectedProtection});
              };
              // The direct Finish command bypasses ordinary menu/AP checks; native leaf payment still runs.
              let executed=false;
              if(finish.kind==='protection'){
                const payment=payLiveSkill(s,plan,skill,leaf,round);
                if(payment){
                  let fTrace=null;
                  if(timeline){
                    fTrace={round,phase:'finish',actorId:s.m.id,actorKind:'ally',skillId:skill.id,wrapperIds:[],targetIds:state.filter(t=>t.hp>0).map(t=>t.m.id),
                      damage:0,breakDamage:0,staggerGaugeAfter:gauge,triggeredStagger:false,hpBefore:payment.hpBefore,hpAfter:s.hp,mpBefore:payment.mpBefore,mpAfter:s.mp,
                      appliedStatuses:selected.guards.map(g=>g.status).filter(Boolean),missed:false,reflected:false,skipReason:null,isFinish:true};
                    s._trace.activeTrace=fTrace;
                  }
                  s.currentSkillIds.push(skill.id);skillStateEffects(s,skill,'BeforeDamageCalculation',round);applyProtection(payment,false);skillStateEffects(s,skill,'AfterDamageCalculation',round,{anyHit:true});s.deliverEffects?.(skill.id,round);s.onSkillEnd?.(skill,{anyHit:true});
                  if(fTrace){fTrace.hpAfter=s.hp;fTrace.mpAfter=s.mp;timeline.push(fTrace);s._trace.activeTrace=null;}
                  executed=true;
                }
              }else if(finish.kind==='healing'){
                const payment=payLiveSkill(s,plan,skill,leaf,round);
                if(payment){
                  let fTrace=null;
                  if(timeline){
                    fTrace={round,phase:'finish',actorId:s.m.id,actorKind:'ally',skillId:skill.id,wrapperIds:[],targetIds:selected.recipients.map(r=>r.characterId),
                      damage:0,breakDamage:0,staggerGaugeAfter:gauge,triggeredStagger:false,hpBefore:payment.hpBefore,hpAfter:s.hp,mpBefore:payment.mpBefore,mpAfter:s.mp,
                      appliedStatuses:[],missed:false,reflected:false,skipReason:null,isFinish:true,healed:selected.effectiveHealing};
                    s._trace.activeTrace=fTrace;
                  }
                  s.currentSkillIds.push(skill.id);
                  skillStateEffects(s,skill,'BeforeDamageCalculation',round);
                  for(const recipient of selected.recipients)recipient.target.hp=recipient.hpAfter;
                  recordRecoveryAccumulators(s,skill,selected.recipients);
                  skillStateEffects(s,skill,'AfterDamageCalculation',round,{anyHit:true});s.deliverEffects?.(skill.id,round);s.onSkillEnd?.(skill,{anyHit:true});
                  if(fTrace){fTrace.hpAfter=s.hp;fTrace.mpAfter=s.mp;timeline.push(fTrace);s._trace.activeTrace=null;}
                  s.resourceEvents.push({round,phase:'finish',kind:'finish-heal',skillId:skill.id,visionId:finish.visionId,...payment,hpAfter:s.hp,mpAfter:s.mp,healing:selected.healing,effectiveHealing:selected.effectiveHealing,recipients:selected.recipients.map(({target,...recipient})=>recipient),context:selected.context,common:selected.common});
                  executed=true;
                }
              }else for(const hit of liveTurnHits(s,plan,round)){
                if(hit.actionBoundary)continue;
                s.damageElements.add(clean(hit.brokenElement ?? hit.element ?? 'Unknown'));
                const dealt=number(hit.brokenDamage,hit.damage);
                executed=true;damage+=dealt;
                if(timeline && s._trace.activeTrace){s._trace.activeTrace.damage+=dealt;s._trace.activeTrace.staggerGaugeAfter=gauge;}
              }
              if(executed && finish.kind!=='protection' && selected.guards?.length && s.lastSkillAnyHit!==false)applyProtection({},true);
              if(executed)s.finishUses.push({round,phase:'finish',skillId:skill.id,visionId:finish.visionId});
            }
          }
          // Native144FC2860 archives every unit only after the complete global phase cycle.
          for(const s of state){s.skillHistory.push(s.currentSkillIds);s.skillHistory=s.skillHistory.slice(-Math.max(5,rounds));s.currentSkillIds=[];}
        }
        for(const s of state)for(const [status,window] of s.effectWindows || []){
          const key=s.m.id+'/'+status;
          const totals=effectWindows.get(key) || {covered:0,total:0,late:0,rounds:Array(rounds).fill(0),sources:new Set()};
          totals.covered+=window.covered;totals.total+=window.total;totals.late+=window.late;
          for(const round of window.rounds)totals.rounds[round-1]++;
          for(const source of window.sources)totals.sources.add(source);
          effectWindows.set(key,totals);
        }
        outcomes.push({sample,supportOpeners:supportOpeners.filter(trace=>trace.actions.length),damage:damage/rounds,breakDamage:breakDamage/rounds,staggers,firstStagger,
          preemptedLegalCommand:state.length===1 && !!state[0].preemptedLegalCommand,
          damageElements:Object.fromEntries(state.map(s=>[s.m.id,[...s.damageElements]])),
          extraActions:Object.fromEntries(state.map(s=>[s.m.id,s.extraActions])),phaseEvents:Object.fromEntries(state.map(s=>[s.m.id,s.phaseEvents])),
          remainingGuards:Object.fromEntries(state.map(s=>[s.m.id,s.guards.map(guard=>({...guard}))])),finishUses:Object.fromEntries(state.map(s=>[s.m.id,s.finishUses])),uses:Object.fromEntries(state.map(s=>[s.m.id,s.uses])),gauge:Object.fromEntries(state.map(s=>[s.m.id,s.gained/rounds])),
          mpExhaustedRounds:Object.fromEntries(state.map(s=>[s.m.id,s.mpExhaustedRounds])),remainingMp:Object.fromEntries(state.map(s=>[s.m.id,s.mp])),
          survivalProgress:Object.fromEntries(state.map(s=>[s.m.id,s.survivalProgress ?? (s.hp>0?1:0)])),remainingHp:Object.fromEntries(state.map(s=>[s.m.id,s.hp])),hpSpent:Object.fromEntries(state.map(s=>[s.m.id,s.hpSpent])),resourceSkips:Object.fromEntries(state.map(s=>[s.m.id,s.resourceSkips])),
          stateLeafResults:Object.fromEntries(state.map(s=>[s.m.id,s.stateLeafResults])),resourceEvents:Object.fromEntries(state.map(s=>[s.m.id,s.resourceEvents])),
          ...(timeline?{timeline}:{}),
          remainingGoodLuck:Object.fromEntries(state.map(s=>[s.m.id,s.goodLuck])),overclockCharges:Object.fromEntries(state.map(s=>[s.m.id,Math.max(0,...s.overclocks.map(clock=>clock.charges))])),overheat:Object.fromEntries(state.map(s=>[s.m.id,rounds<s.overheatUntil])),overclockStates:Object.fromEntries(state.map(s=>[s.m.id,s.overclocks.map(clock=>({...clock}))])),demonForm:Object.fromEntries(state.map(s=>[s.m.id,s.demonForm]))});
      }
      const mean=key=>outcomes.reduce((sum,o)=>sum+o[key],0)/samples;
      const damage=mean('damage'),breakDamage=mean('breakDamage');
      const representative=outcomes.slice().sort((a,b)=>Math.abs(a.damage-damage)/enemyHp+Math.abs(a.breakDamage-breakDamage)/enemyBreak-
        Math.abs(b.damage-damage)/enemyHp-Math.abs(b.breakDamage-breakDamage)/enemyBreak || a.sample-b.sample)[0];
      const averageByMember=key=>Object.fromEntries(members.map(m=>[m.id,outcomes.reduce((sum,o)=>sum+o[key][m.id],0)/samples]));
      return {...representative,effectWindows,completeSetCounts,anyCommandPlayed,alwaysPreempted:outcomes.every(outcome=>outcome.preemptedLegalCommand),damage,breakDamage,staggers:mean('staggers'),gauge:averageByMember('gauge'),remainingMp:averageByMember('remainingMp'),remainingHp:averageByMember('remainingHp'),survivalProgress:averageByMember('survivalProgress'),hpSpent:averageByMember('hpSpent'),
        bossDurability:Object.fromEntries(members.map(m=>[m.id,outcomes.reduce((sum,o)=>sum+bossDurability(o.remainingHp[m.id],o.survivalProgress[m.id]),0)/samples])),
        minimumRemainingHp:Object.fromEntries(members.map(m=>[m.id,Math.min(...outcomes.map(o=>o.remainingHp[m.id]))])),
        damageElements:Object.fromEntries(members.map(m=>[m.id,[...new Set(outcomes.flatMap(o=>o.damageElements[m.id]))]])),
        combatSamples:combatRandom?samples:0,initiativeSamples:samples,gambleSamples:gamblePresent?samples:0,sampleKind:bonusPresent || defenseChancePresent || conditionalRepeatPresent || accuracyPresent?'native-initiative-and-combat':gamblePresent?'native-initiative-and-gamble':'native-initiative',representativeSample:representative.sample,usesAreRepresentative:samples>1,
        expectedExtraActions:averageByMember('extraActions'),expectedFinishUses:Object.fromEntries(members.map(m=>[m.id,outcomes.reduce((sum,o)=>sum+o.finishUses[m.id].length,0)/samples])),expectedLimitUses:Object.fromEntries(members.map(m=>[m.id,outcomes.reduce((sum,o)=>sum+o.uses[m.id].length,0)/samples]))};
    }
    const setupCache=new WeakMap();
    function supportedSetups(prepared){
      if(setupCache.has(prepared))return setupCache.get(prepared);
      const choices=new Map();
      for(const id of [400460,408090,408150,404130,404140])if(prepared.legal.has(id))choices.set(id,{});
      for(const source of effectOptions.values()){
        if(!prepared.legal.has(source.skillId) || source.side==='enemy' && !statusAllowed(source.status,1,false))continue;
        const context={battleEffects:[source]};
        if(source.side==='ally'){context.activeEffectIds=source.effectIds;context.friendlyTargetId=prepared.saved.id;}
        else{
          const term=P.decode(indexes.effects.get(source.effectId));
          if(term.kind==='statPercent')context.targetStatPercent={parameter:term.parameter,value:term.value};
        }
        choices.set(source.skillId,{context,duration:source.duration});
      }
      setupCache.set(prepared,choices);
      return choices;
    }
    function setupTurnsFor(prepared,skill,exhaustive=false){
      const turns=[];
      for(const [id,entry] of supportedSetups(prepared)){
        if(!entry.context)continue;
        const setup=indexes.skills.get(id),context=entry.context;
        for(const wrapper of [DUALCAST,ARMS_AKIMBO]){
          if(!prepared.legal.has(wrapper) || !indexes.skills.has(wrapper))continue;
          if(wrapper===DUALCAST && [setup,skill].some(s=>clean(s.attr)!=='Magic'))continue;
          if(catalog.skillRules && [setup,skill].some(s=>!P.skillEligibility(s,{...prepared.stateContext,hierarchySkills:[wrapper],selectorId:wrapper},catalog.skillRules).eligible))continue;
          const reservedIds=unique([wrapper,id]).filter(id=>!prepared.free.has(id));
          const target=context.friendlyTargetId===undefined?{}:{friendlyTargetId:context.friendlyTargetId};
          const leaves=[{skillId:id,kind:'support',context:target,actionIndex:0},{skillId:skill.id,kind:'attack',context,actionIndex:1}];
          turns.push({reservedIds,reservedCost:equipCostOf(reservedIds),wrapperIds:[wrapper],leaves,
            steps:[{skillId:wrapper,kind:'wrapper',depth:0},...leaves.map(leaf=>({...leaf,depth:1}))],
            recipeLabel:`${indexes.skills.get(wrapper).name} → ${setup.name} (${setup.relation==='Friendlies'?'self':'enemy'}) + ${skill.name}`,
            actions:2,multi:wrapper,boost:false,mp:number(indexes.skills.get(wrapper).cost)+D.skillMpCost(number(setup.cost))+D.skillMpCost(number(skill.cost)),
            context,setupContext:context,setupDuration:entry.duration,mixed:true});
        }
      }
      const focusId=400460,focus=indexes.skills.get(focusId);
      if(focus && prepared.legal.has(focusId) && prepared.legal.has(ARMS_AKIMBO) &&
        (!catalog.skillRules || P.skillEligibility(focus,{...prepared.stateContext,hierarchySkills:[ARMS_AKIMBO],selectorId:ARMS_AKIMBO},catalog.skillRules).eligible)){
        for(const child of commandTurns(prepared,skill,null,false,exhaustive,true)){
          const ancestors=[ARMS_AKIMBO];
          let legal=true;
          for(const step of child.steps){
            ancestors.length=step.depth+1;
            if(catalog.skillRules && !P.skillEligibility(indexes.skills.get(step.skillId),{...prepared.stateContext,hierarchySkills:ancestors,selectorId:ancestors.at(-1)},catalog.skillRules).eligible){legal=false;break;}
            if(step.kind==='wrapper')ancestors.push(step.skillId);
          }
          if(!legal)continue;
          const contextFor=context=>({...context,activeEffectIds:unique([12907,1382,...(context?.activeEffectIds || [])])});
          const leaves=[{skillId:focusId,kind:'support',context:{},actionIndex:0},...child.leaves.map((leaf,index)=>({...leaf,context:contextFor(leaf.context),actionIndex:index+1}))];
          const reservedIds=unique([ARMS_AKIMBO,focusId,...child.reservedIds]).filter(id=>!prepared.free.has(id));
          turns.push({...child,reservedIds,reservedCost:equipCostOf(reservedIds),wrapperIds:unique([ARMS_AKIMBO,...child.wrapperIds]),leaves,
            steps:[{skillId:ARMS_AKIMBO,kind:'wrapper',depth:0},{skillId:focusId,kind:'support',context:{},depth:1},
              ...child.steps.map(step=>({...step,context:step.kind==='wrapper'?step.context:contextFor(step.context),depth:step.depth+1}))],
            recipeLabel:`${indexes.skills.get(ARMS_AKIMBO).name} → Focus (self) + [${child.recipeLabel}]`,actions:child.actions+1,multi:ARMS_AKIMBO,
            mp:number(indexes.skills.get(ARMS_AKIMBO).cost)+number(focus.cost)+child.mp,context:leaves[1].context,
            baseContext:child.context,setupContext:{activeEffectIds:[12907,1382]},setupDuration:2,focus:true,mixed:true});
        }
      }
      return turns;
    }
    function goodLuckRequired(leaves){
      const general=catalog.skillRules?.general || {};
      let spent=0,required=0;
      for(const leaf of leaves){
        const checks=(general.costCheckData || []).filter(row=>Number(row.SkillId)===leaf.skillId && clean(row.costType)==='GoodLuck');
        const cost=leaf.paymentSuppressed?0:(general.additionalCostData || []).filter(row=>Number(row.SkillId)===leaf.skillId && clean(row.costType)==='GoodLuck').reduce((sum,row)=>sum+number(row.Cost),0);
        required=Math.max(required,spent+cost,...checks.map(row=>spent+number(row.Cost)));
        spent+=cost;
      }
      return required;
    }
    function stateTurnsFor(prepared,skill,bestBySkill,base=bestBySkill?.get(skill.id)?.turn,generator=bestBySkill?.get(406080)?.turn,luckOnly=false){
      if(!base)return [];
      const turns=[],has=id=>prepared.legal.has(id) && indexes.skills.has(id);
      const single=id=>({reservedIds:[],reservedCost:0,wrapperIds:[],leaves:[{skillId:id,kind:'support',context:{},actionIndex:0}],
        steps:[{skillId:id,kind:'support',context:{},depth:0}],actions:1,multi:null,boost:false,mp:number(indexes.skills.get(id)?.cost),context:{},recipeLabel:indexes.skills.get(id)?.name});
      const combine=(policy,label,statePolicyKind)=>{
        const phases=[base,...(policy.openingTurn?[policy.openingTurn]:[]),...(policy.rotationTurns || [])];
        const reservedIds=unique(phases.flatMap(turn=>[...(turn.reservedIds || []),...(turn.wrapperIds || []),...turn.leaves.map(leaf=>leaf.skillId).filter(id=>id!==skill.id)]))
          .filter(id=>!prepared.free.has(id));
        turns.push({...base,...policy,reservedIds,reservedCost:equipCostOf(reservedIds),
          wrapperIds:unique(phases.flatMap(turn=>turn.wrapperIds || [])),stateful:true,statePolicyKind,recipeLabel:label});
      };
      if(!luckOnly && has(400460))combine({rotationTurns:[single(400460),base]},`Cycle: Focus (self) → ${base.recipeLabel}`,'focus');
      if(!luckOnly && has(408090))combine({openingTurn:single(408090)},`Open with Witching Hour; then ${base.recipeLabel}`,'form');
      const mechabo=new Set(catalog.skillRules?.general?.overclockTargetSkills || []);
      if(!luckOnly && base.leaves.some(leaf=>mechabo.has(leaf.skillId)) && has(404130)){
        combine({openingTurn:single(404130)},`Open with Overclock; then ${base.recipeLabel}`,'overclock');
        if(has(404140))combine({rotationTurns:[single(404130),single(404140),single(404130),base,base]},
          `Cycle: Overclock → Overclock Zero → Overclock → ${base.recipeLabel} → ${base.recipeLabel}`,'overclock-stack');
      }
      const spenders=luckOnly?base.leaves.map(leaf=>leaf.skillId).filter(id=>[406050,406070].includes(id)):[skill.id].filter(id=>[406050,406070].includes(id));
      if(spenders.length && has(406080)){
        if(generator){
          const checks=(catalog.skillRules?.general?.costCheckData || []).filter(row=>spenders.includes(Number(row.SkillId)) && clean(row.costType)==='GoodLuck');
          const requiredLuck=Math.max(0,...checks.map(row=>number(row.Cost))),requiredTurnLuck=goodLuckRequired(base.leaves);
          combine({rotationTurns:[generator,base],luckPolicy:{generatorTurn:generator,spenderTurn:base,requiredLuck,requiredTurnLuck}},
            `Generate Good Luck to ${Math.max(requiredLuck,requiredTurnLuck)} with ${generator.recipeLabel}; then ${base.recipeLabel}`,'luck');
        }
      }
      return turns;
    }
    function* reactionTurnsFor(prepared,bestBySkill){
      const mirror=indexes.skills.get(400790);
      if(!hasIncoming || !mirror || !prepared.legal.has(mirror.id))return [];
      const eligible=skill=>!catalog.skillRules || P.skillEligibility(skill,{...prepared.stateContext,reaction:true,triggered:true},catalog.skillRules).eligible;
      const select=type=>{
        const choices=prepared.active.filter(skill=>clean(skill.dmgType)===type && skill.id!==400240 && eligible(skill));
        return bestBySkill?choices.filter(skill=>bestBySkill.has(skill.id)).sort((a,b)=>bestBySkill.get(b.id).score-bestBySkill.get(a.id).score || number(a.cost)-number(b.cost)).slice(0,2):choices;
      };
      const magic=select('Magic');
      for(const physical of select('Physic'))for(const magical of magic){
        const reactionSkills=[physical.id,magical.id];
        const reservedIds=unique([mirror.id,magical.id]).filter(id=>!prepared.free.has(id));
        const leaf={skillId:mirror.id,kind:'support',context:{},actionIndex:0};
        yield {skill:physical,turn:{reservedIds,reservedCost:equipCostOf(reservedIds),wrapperIds:[mirror.id],
          leaves:[leaf],steps:[{...leaf,depth:0}],scoringLeaves:reactionSkills.map(skillId=>({skillId,kind:'attack',context:{}})),
          reactionSkills,selectionMp:number(mirror.cost)+number(physical.cost)+number(magical.cost),reactionSetup:true,stateful:true,actions:1,multi:null,boost:false,mp:number(mirror.cost),context:{},
          reactionRequirements:'Requires the configured incoming damage event after this stance; each selected response pays its own cost and cannot start an ordinary counter chain.',
          recipeLabel:`${mirror.name} → on incoming damage: ${physical.name} + ${magical.name}`}};
      }
    }
    // Native recipes preserve independent child choices; mixed search uses a bounded shortlist.
    function turnsFor(...args){return [...commandTurns(...args)];}
    function* commandTurns(prepared,skill,otherSkill=null,quick=false,exhaustive=false,excludeArms=false){
      const DOUBLE_ACTION=400710,setups=exhaustive?supportedSetups(prepared):null;
      const selections=exhaustive?[...prepared.active,...[...setups.keys()].map(id=>indexes.skills.get(id))]:null;
      const eligible=(action,parents)=>!catalog.skillRules || (exhaustive?prepared.policyStates:[prepared.stateContext]).some(state=>
        P.skillEligibility(action,{...state,hierarchySkills:parents,selectorId:parents.at(-1)},catalog.skillRules).eligible);
      const has=(id,parents)=>prepared.legal.has(id) && indexes.skills.has(id) && eligible(indexes.skills.get(id),parents);
      const attack=(action,boost=false,reckless=false)=>{const context=boost?{activeEffectIds:[MAGIC_BOOST_EFFECT]}:reckless?{activeEffectIds:[15112]}:{};
        const setup=setups?.get(action.id);
        if(setup?.context?.friendlyTargetId!==undefined)context.friendlyTargetId=setup.context.friendlyTargetId;
        const leaf={skillId:action.id,boost,reckless,context,...(setup?{kind:'support',timedSetup:setup.context?setup:undefined}:{})};
        return {wrapper:null,leaves:[leaf],steps:[{...leaf,kind:setup?'support':'attack',depth:0}],
          wrapperIds:[],mp:D.skillMpCost(number(action.cost),boost || reckless?[150]:[]),label:action.name};};
      const wrap=(id,children)=>({wrapper:id,leaves:children.flatMap(child=>child.leaves),
        steps:[{skillId:id,kind:'wrapper',depth:0},...children.flatMap(child=>child.steps.map(step=>({...step,depth:step.depth+1})))],
        wrapperIds:unique([id,...children.flatMap(child=>child.wrapperIds)]),
        mp:number(indexes.skills.get(id)?.cost)+children.reduce((sum,child)=>sum+child.mp,0),
        label:`${indexes.skills.get(id)?.name || id} → ${children.map(child=>child.wrapper?`[${child.label}]`:child.label).join(' + ')}`});
      const pair=(id,left,right,parents)=>has(id,parents) && eligible(left,[...parents,id]) && eligible(right,[...parents,id]) &&
        (id!==DUALCAST || [left,right].every(action=>clean(action.attr)==='Magic')) &&
        (id!==DOUBLE_ACTION || [left,right].every(action=>clean(action.attr)!=='Magic'));
      function branches(action,parents=[]){
        const choices=[];
        if(eligible(action,parents))choices.push(attack(action));
        if(!setups?.has(action.id) && has(MAGIC_BOOST,parents) && clean(action.dmgType)==='Magic' && eligible(action,[...parents,MAGIC_BOOST]))choices.push(wrap(MAGIC_BOOST,[attack(action,true)]));
        if(!setups?.has(action.id) && has(400700,parents) && clean(action.dmgType)==='Physic' && eligible(action,[...parents,400700]))choices.push(wrap(400700,[attack(action,false,true)]));
        if(!setups?.has(action.id) && scenario.enemyCount===1 && has(400360,parents) && clean(action.attr)==='Magic' && eligible(action,[...parents,400360])){
          const children=Array.from({length:4},(_,index)=>{
            const child=attack(action),context={activeEffectIds:[12945,15128]};
            const payment={mpCost:index===0?D.skillMpCost(number(action.cost),[]):0,dynamicMpCost:true,paymentSuppressed:index>0};
            child.leaves=child.leaves.map(leaf=>({...leaf,...payment,context}));
            child.steps=child.steps.map(step=>({...step,...payment,context}));
            return child;
          });
          // Native Magic Barrage reruns one chosen spell four times; only its first child pays.
          choices.push({...wrap(400360,children),mp:number(indexes.skills.get(400360)?.cost)+D.skillMpCost(number(action.cost),[])});
        }
        for(const id of [DUALCAST,DOUBLE_ACTION]){
          if(!has(id,parents))continue;
          for(const second of exhaustive?selections:[action])if(pair(id,action,second,parents))choices.push(wrap(id,[attack(action),attack(second)]));
        }
        return choices;
      }
      function* recipes(){
        if(otherSkill){
          for(const id of [DUALCAST,DOUBLE_ACTION])if(pair(id,skill,otherSkill,[]))yield wrap(id,[attack(skill),attack(otherSkill)]);
        }else yield* branches(skill);
        if(excludeArms || !has(ARMS_AKIMBO,[]))return;
        for(const left of branches(skill,[ARMS_AKIMBO])){
          if(quick && !otherSkill){yield wrap(ARMS_AKIMBO,[left,left]);continue;}
          for(const second of exhaustive?selections:[otherSkill || skill]){
            for(const right of branches(second,[ARMS_AKIMBO]))yield wrap(ARMS_AKIMBO,[left,right]);
          }
        }
      }
      // The selector spends from a maximum of ten; do not queue siblings that require unavailable luck.
      for(const recipe of recipes()){
        const requiredGoodLuck=goodLuckRequired(recipe.leaves);
        if(requiredGoodLuck>10)continue;
        const reservedIds=unique([...recipe.wrapperIds,...recipe.leaves.map(leaf=>leaf.skillId).filter(id=>id!==skill.id)]).filter(id=>!prepared.free.has(id));
        const leaves=recipe.leaves.map((action,actionIndex)=>({...action,actionIndex}));
        yield {reservedIds,reservedCost:equipCostOf(reservedIds),wrapperIds:recipe.wrapperIds,leaves,steps:recipe.steps,requiredGoodLuck,
          ...(exhaustive && leaves.some(leaf=>leaf.kind==='support')?{stateful:true}:{}),
          recipeLabel:recipe.label,actions:leaves.length,multi:leaves.length>1?recipe.wrapper:null,boost:leaves.some(action=>action.boost),
          mp:recipe.mp,context:leaves[0]?.context || {},mixed:!!otherSkill || exhaustive && leaves.some(leaf=>leaf.skillId!==skill.id),reckless:leaves.some(action=>action.reckless)};
      }
    }
    // Enumerate physical ability sources; grants change required-action costs only after the whole set is known.
    function* jointAbilityPackages(prepared,skill,turn,equipment,freeIds,locked,seed,state){
      const stats0=S.characterStats(catalog,snapshot,prepared.saved.id,equipment,[]);
      const versatility=id=>{
        const ids=indexes.masterSkills.has(id)?indexes.masterSkills.get(id).grants?.passiveIds || []:[id];
        return ids.some(pid=>(indexes.passives.get(pid)?.effects || []).some(effectId=>clean(indexes.effects.get(effectId)?.type)==='DmgMulCmdNum'));
      };
      const hasVersatility=[...freeIds,...prepared.learned,...prepared.learn.masterSkillIds].some(versatility);
      // Unused active commands have the same native count benefit; cheapest legal distinct slots dominate.
      const extras=hasVersatility?unique(prepared.learn.learnedActiveIds).filter(id=>id!==skill.id && !turn.reservedIds.includes(id) && !locked.includes(id) && prepared.legal.has(id) &&
        Number.isFinite(indexes.skills.get(id)?.equipCost) && indexes.skills.get(id).equipCost>=0)
        .sort((a,b)=>indexes.skills.get(a).equipCost-indexes.skills.get(b).equipCost || a-b).slice(0,stats0.maxSkillSlots):[];
      const source=id=>indexes.passives.get(id) || indexes.masterSkills.get(id) || (extras.includes(id)?indexes.skills.get(id):undefined);
      const required=unique([...locked,...turn.reservedIds]).filter(id=>source(id));
      const pool=unique([...prepared.learned,...prepared.learn.masterSkillIds,...extras]).filter(id=>source(id) && !required.includes(id));
      const seedIds=(seed?.equippedIds || []).filter(id=>source(id));
      const conditional=id=>{
        if(extras.includes(id))return 1;
        const item=source(id),passives=indexes.masterSkills.has(id)?item.grants?.passiveIds || []:[id];
        const bundles=passives.flatMap(pid=>indexes.passives.get(pid)?.effectBundles || []);
        if(bundles.some(bundle=>/Critical|LimitBurst|Extra|ExPhase|SkillNum|GoodLuck|DmgMulCmdNum/.test(clean(indexes.effects.get(Number(bundle.effectId))?.type))))return 2;
        return Number(bundles.some(bundle=>clean(bundle.conditionData?.Condition || 'None')!=='None' ||
          /Element|Higher|Buff|Status|AddSkill|OverClock/.test(clean(indexes.effects.get(Number(bundle.effectId))?.type))));
      };
      const seen=new Set();
      const limit=state.limit;
      function* emit(chosen){
        if(state.visited>=(state.visitLimit ?? 4096) || state.evaluated>=limit || state.shouldStop?.()){state.truncated=true;return;}
        const physical=unique([...required,...chosen]).sort((a,b)=>a-b),key=physical.join(',');
        if(seen.has(key))return;
        seen.add(key);state.visited++;
        if(physical.length>stats0.maxSkillSlots)return;
        const masterIds=physical.filter(id=>indexes.masterSkills.has(id)),ids=physical.filter(id=>indexes.passives.has(id));
        const passiveIds=unique([...ids,...masterIds.flatMap(id=>indexes.masterSkills.get(id).grants?.passiveIds || [])]);
        const free=new Set([...prepared.free,...masterIds.flatMap(id=>indexes.masterSkills.get(id).grants?.activeIds || [])]);
        const learnedActions=new Set([...prepared.free,...prepared.learn.learnedActiveIds]);
        if(unique([skill.id,...turn.reservedIds,...locked]).some(id=>!source(id) && !free.has(id) && !learnedActions.has(id)))return;
        const reservedIds=unique([...turn.reservedIds,...locked]).filter(id=>!source(id) && id!==skill.id && (!free.has(id) || locked.includes(id)));
        const activeFree=free.has(skill.id) && !locked.includes(skill.id),cost=equipCostOf(physical)+(activeFree?0:number(skill.equipCost));
        const occurrences=S.passiveIdOccurrences(catalog,prepared.borrowed,equipment,physical);
        const terms=analysis(unique([...freeIds,...passiveIds]),skill,{...turn.context,lbCapacity:prepared.limitMax,passiveIdOccurrences:occurrences}).terms;
        const calculated=S.characterStats(catalog,snapshot,prepared.saved.id,equipment,terms);
        if(cost+equipCostOf(reservedIds)>calculated.skillBudget || physical.length+(activeFree?0:1)+reservedIds.length>calculated.maxSkillSlots)return;
        state.evaluated++;
        yield {ids,masterIds,passiveIds,equippedIds:physical,freeActiveIds:[...free].filter(id=>!locked.includes(id)),cost,activeCost:activeFree?0:number(skill.equipCost),activeSlots:activeFree?0:1,reservedIds};
      }
      // When the action or one of its wrappers is grant-only, a bare seed cannot execute it.
      // Try learned physical Spirits covering those commands before optional passive refinement.
      const learnedActions=new Set([...prepared.free,...prepared.learn.learnedActiveIds]);
      const missing=unique([skill.id,...turn.reservedIds]).filter(id=>indexes.skills.has(id) && !learnedActions.has(id));
      if(missing.length){
        const spirits=prepared.learn.masterSkillIds.map(id=>indexes.masterSkills.get(id)).filter(Boolean)
          .sort((a,b)=>a.equipCost-b.equipCost || a.id-b.id);
        const covered=id=>required.some(source=>(indexes.masterSkills.get(source)?.grants?.activeIds || []).includes(id));
        function* cover(pending,chosen){
          if(state.truncated || state.shouldStop?.())return;
          if(!pending.length){
            yield* emit([...chosen,...seedIds]);
            yield* emit(chosen);
            return;
          }
          for(const spirit of spirits){
            const grants=spirit.grants?.activeIds || [];
            if(grants.includes(pending[0]))yield* cover(pending.filter(id=>!grants.includes(id)),[...chosen,spirit.id]);
            if(state.truncated)return;
          }
        }
        yield* cover(missing.filter(id=>!covered(id)),[]);
      }
      yield* emit(seedIds);
      if(!state.refine)return;
      const sourcePriority=new Map(pool.map(id=>[id,conditional(id)]));
      pool.sort((a,b)=>Number(seedIds.includes(b))-Number(seedIds.includes(a)) || sourcePriority.get(b)-sourcePriority.get(a) || a-b);
      if(!state.preferMinimalDrop)yield* emit([]);
      const removals=new Map(),initial=state.incumbentIds || seedIds;
      for(const id of initial){
        if(required.includes(id))continue;
        const chosen=initial.filter(sourceId=>sourceId!==id);
        yield* emit(chosen);
        removals.set(id,state.scores?.get(unique([...required,...chosen]).sort((a,b)=>a-b).join(',')) ?? -Infinity);
        if(state.truncated)return;
      }
      if(state.preferMinimalDrop){
        let trimmed=initial.slice();
        while(trimmed.length && state.evaluated<limit && !state.truncated){
          const droppable=trimmed.filter(id=>!required.includes(id));
          if(!droppable.length)break;
          droppable.sort((a,b)=>(removals.get(b) ?? -Infinity)-(removals.get(a) ?? -Infinity));
          trimmed=trimmed.filter(id=>id!==droppable[0]);
          if(!trimmed.length)break;
          yield* emit(trimmed);
        }
        if(state.evaluated<limit && !state.truncated)yield* emit([]);
      }
      // Give each source a complete trial before depth-first combinations spend the node budget.
      const direct=pool.filter(id=>!indexes.masterSkills.has(id)).sort((a,b)=>a-b),spirits=pool.filter(id=>indexes.masterSkills.has(id)).sort((a,b)=>a-b),coverage=[];
      // Interleave grants with direct passives so their larger IDs do not postpone every Spirit.
      for(let n=0;n<Math.max(Math.ceil(direct.length/3),spirits.length);n++)coverage.push(...direct.slice(n*3,n*3+3),...spirits.slice(n,n+1));
      const start=state.sourceCursor || 0;
      for(let n=0;n<coverage.length;n++){
        const at=(start+n)%coverage.length;
        const id=coverage[at],incumbent=state.incumbentIds || seedIds,before=state.evaluated;
        if(incumbent.includes(id)){state.nextSourceCursor=(at+1)%coverage.length;continue;}
        yield* emit([...incumbent,id]);
        const replacementOrder=incumbent.slice().sort((a,b)=>(removals.get(b) ?? -Infinity)-(removals.get(a) ?? -Infinity));
        if(state.evaluated===before && !state.truncated)for(const replaced of replacementOrder){
          if(replaced===id || required.includes(replaced))continue;
          yield* emit([...incumbent.filter(seedId=>seedId!==replaced),id]);
          if(state.evaluated>before || state.truncated)break;
        }
        if(state.evaluated===before && !state.truncated)yield* emit([id]);
        if(state.truncated)return;
        state.nextSourceCursor=(at+1)%coverage.length;
      }
      // Versatility and unused commands can each be neutral alone; compare their complete assignments together.
      for(const id of freeIds.some(versatility)?[null]:pool.filter(versatility))for(let count=1;count<=extras.length;count++){
        const incumbent=state.incumbentIds || seedIds,commands=extras.slice(0,count);
        const retained=incumbent.filter(sourceId=>sourceId!==id && !commands.includes(sourceId) && !required.includes(sourceId))
          .sort((a,b)=>(removals.get(b) ?? -Infinity)-(removals.get(a) ?? -Infinity));
        for(let removed=0;removed<=retained.length;removed++){
          const before=state.evaluated;
          yield* emit([...(id?[id]:[]),...commands,...retained.slice(removed)]);
          if(state.truncated)return;
          if(state.evaluated>before)break;
        }
      }
      // A full seed must allow a useful late source to replace an incumbent, not only add to it.
      for(const id of pool)for(const replaced of seedIds){
        if(id===replaced || seedIds.includes(id))continue;
        yield* emit([...seedIds.filter(seedId=>seedId!==replaced),id]);
        if(state.truncated)return;
      }
      // Try conditional pairs even when neither source improves the attack on its own.
      const enablers=pool.filter(conditional);
      for(const id of enablers){yield* emit([...seedIds,id]);if(state.truncated)return;}
      let pairs=0;
      for(let i=0;i<enablers.length && pairs<16;i++)for(let j=0;j<pool.length && pairs<16;j++){
        if(enablers[i]===pool[j])continue;
        yield* emit([enablers[i],pool[j]]);pairs++;
        if(state.truncated)return;
      }
      function* walk(start,chosen){
        yield* emit(chosen);
        if(state.truncated || required.length+chosen.length>=stats0.maxSkillSlots)return;
        for(let i=start;i<pool.length;i++){
          yield* walk(i+1,[...chosen,pool[i]]);
          if(state.truncated)return;
        }
      }
      yield* walk(0,[]);
    }
    const actionPolicyScope='Ordered native attack, setup and reaction commands over the selected horizon, including Additional-phase choices, Good Luck thresholds and ally standby. The model resolves overlapping menu grants to their projected command and uses its configured Limit Burst, Finish, ally and encounter sample rules.';
    const stoppedActionSearch=Symbol('stopped action search');
    function evaluate(input){
      let result;
      if(!input.exhaustiveActions){
        result=evaluateAssignment(input);
      }else{
        let lastUpdate=0;
        const search={complete:false,checked:0,legal:0,scope:actionPolicyScope};
        const report=final=>{
          const now=Date.now();
          if(final || !lastUpdate || now-lastUpdate>=150){
            lastUpdate=now;
            input.onSearchProgress?.({stage:'action policies',checked:search.checked,total:final && search.complete?search.checked:null,legal:search.legal});
          }
        };
        const check=()=>{
          if(input.shouldStop?.())throw stoppedActionSearch;
          // A large fixed kit can produce millions of states before the gear worker replaces its model.
          if(analysisCache.size>=1024)analysisCache.clear();
          if(liveRollCache.size>=512)liveRollCache.clear();
          if(mpCostCache.size>=1024)mpCostCache.clear();
          if(limitCache.size>=256)limitCache.clear();
          report(false);
        };
        let evalResult;
        if((!Array.isArray(input.equippedSkillIds) && !input.current) || input.fixedRoute || input.refineEvaluation){
          evalResult={valid:false,score:-Infinity,reason:'Exhaustive action search requires one fixed ability assignment.'};
        }else try{
          check();
          evalResult=evaluateAssignment({...input,quickSearch:false,actionSearch:search,checkPolicy:check});
          search.complete=true;
        }catch(error){
          if(error!==stoppedActionSearch)throw error;
          evalResult={valid:false,score:-Infinity,reason:'Action search stopped before this assignment was exhausted.'};
        }
        report(true);
        result={...evalResult,actionSearch:search};
      }
      if(input.recordTimeline && result?.valid && !result.timeline){
        const charId=Number((result.actionPlan || result.fallbackActionPlan)?.characterId ?? input.characterId);
        const solo=simulateFight([{id:charId,agility:result.baseAgility ?? result.stats?.Agility,setupAgility:result.setupAgility,
          passiveIds:unique([...(result.alwaysPassiveIds || []),...(result.passiveIds || [])]),passiveIdOccurrences:result.passiveIdOccurrences,
          skillId:result.skillId,wrapperIds:result.turn?.wrapperIds || [],damage:result.damage,brokenDamage:result.brokenDamage,breakDamage:result.breakDamage,
          hits:result.hits,limit:result.limit,setupLimit:result.setupLimit,setupDuration:result.turn?.setupDuration,availableMp:result.availableMp,
          turnMp:result.turnMp,actionPlan:result.actionPlan,fallbackActionPlan:result.fallbackActionPlan,finish:result.finish}],Infinity,undefined,null,true);
        result={...result,timeline:solo.timeline || []};
      }
      return result;
    }
    function evaluateAssignment({actionSearch,checkPolicy,onActionBest,characterId,visionId,equipment,current=false,equippedSkillIds,lockedSkillIds,refineEvaluation,fixedRoute,quickSearch=false,onSearchProgress,shouldStop=()=>false,supportRoles,fixedActionId,jointAbilityBudget=options.jointAbilityBudget}){
      const report=!quickSearch && !actionSearch?progressReporter(onSearchProgress):null;
      let packagesStarted=0;
      const actionId=Number(options.actionId || fixedActionId || 0);
      if(requestError)return {valid:false,score:-Infinity,reason:requestError};
      if(Number(visionId)>0 && !indexes.visions.has(Number(visionId)))return {valid:false,score:-Infinity,reason:`Resonance #${visionId} is missing from the active catalog.`};
      if(actionId && !indexes.skills.has(actionId))return {valid:false,score:-Infinity,reason:`Requested action ${actionId} is unknown.`};
      const prepared=prep(characterId,visionId,current,equippedSkillIds ?? fixedRoute?.equippedSkillIds,!!(actionSearch || fixedRoute?.turn?.explicitPolicy));
      if(!prepared.saved || !C.joined(prepared.saved))return {valid:false,score:-Infinity};
      const reusingStandby=!options.actionId && fixedRoute?.turn?.roleStandby && fixedRoute.skillId===actionId;
      const reusingSetup=!options.actionId && fixedRoute?.turn?.explicitPolicy && fixedRoute.skillId===actionId && supportedSetups(prepared).has(actionId);
      if(actionId && !reusingStandby && !reusingSetup && !prepared.active.some(skill=>skill.id===actionId))return {valid:false,score:-Infinity,
        reason:`Requested action ${indexes.skills.get(actionId).name || actionId} is not an available, supported ordinary offensive action in this loadout.`};
      const allowed=new Set([...prepared.learn.learnedActiveIds,...prepared.learn.learnedPassiveIds,...prepared.learn.masterSkillIds,...prepared.free]);
      if(prepared.fixed){
        if(actionSearch && (prepared.equippedIds.some(id=>!prepared.learn.learnedActiveIds.includes(id) && !prepared.learn.learnedPassiveIds.includes(id) && !prepared.learn.masterSkillIds.includes(id)) ||
          Array.isArray(equippedSkillIds) && equippedSkillIds.filter(id=>id>0).length!==prepared.equippedIds.length))
          return {valid:false,score:-Infinity,reason:'The paid assignment contains a duplicate or a source that cannot be physically equipped.'};
        if(prepared.equippedIds.some(id=>!allowed.has(id)))return {valid:false,score:-Infinity,reason:'The fixed ability loadout contains an unknown or unlearned ability.'};
        if(unique(lockedSkillIds || []).some(id=>!prepared.equippedIds.includes(id)))return {valid:false,score:-Infinity,reason:'The fixed ability assignment is missing a pinned ability.'};
      }
      // A fixed loadout already supplies its abilities. A search must satisfy every requested pin.
      const requested=prepared.fixed?[]:unique(lockedSkillIds || []);
      if(requested.some(id=>!allowed.has(id)))return {valid:false,score:-Infinity,reason:'A pinned ability is an unknown or unlearned ability with this Resonance.'};
      const locked=options.jointOptimization?requested:requested.filter(id=>!prepared.free.has(id));
      const quickLimit=quickSearch?Math.min(32,Math.max(1,Math.trunc(number(jointAbilityBudget,4)))):Infinity;
      let quickTurns=0,quickEvaluations=0;
      const roleFallbackIds=()=>unique([...prepared.healSkills,...prepared.protectSkills].map(s=>s.id)
        .concat(prepared.offensiveSupport.map(a=>a.skillId),prepared.requestedProviders.map(a=>a.skillId),prepared.legal.has(401140)?[401140]:[]));
      if(refineEvaluation || fixedRoute){
        const previous=fixedRoute || refineEvaluation,turn=previous.turn,ids=fixedRoute?prepared.equippedIds:previous.equippedSkillIds;
        const owner=(previous.actionPlan || previous.fallbackActionPlan)?.characterId;
        const explicitSetup=turn?.explicitPolicy && supportedSetups(prepared).has(previous.skillId);
        const validStandby=turn?.roleStandby && roleFallbackIds().includes(previous.skillId) && turn.steps?.length===0 &&
          turn.leaves?.length===1 && turn.leaves[0].kind==='support' && turn.leaves[0].skillId===previous.skillId;
        const phases=turn?[turn,...(turn.rotationTurns || []),turn.openingTurn,turn.bonusTurn].filter(Boolean):[];
        if((fixedRoute?!prepared.fixed || owner!==undefined && owner!==characterId:!options.jointOptimization || prepared.fixed) || !(validStandby || explicitSetup || prepared.active.some(skill=>skill.id===previous.skillId)) ||
          actionId && previous.skillId!==actionId || !Array.isArray(ids) || ids.some(id=>!Number.isInteger(id) || id<=0 || !allowed.has(id)) ||
          !turn || !Array.isArray(turn.leaves) || !turn.leaves.length || !Array.isArray(turn.steps) || !Array.isArray(turn.reservedIds) ||
          !Number.isFinite(turn.mp) || turn.mp<0 || phases.some(phase=>[...(phase.leaves || []),...(phase.steps || [])].some(leaf=>!prepared.legal.has(leaf.skillId)) ||
            (phase.wrapperIds || []).some(id=>!prepared.legal.has(id)) || (phase.reactionSkills || []).some(id=>!prepared.legal.has(id))) ||
          turn.reservedIds.some(id=>!allowed.has(id) && !prepared.legal.has(id)))
          return {valid:false,score:-Infinity,reason:fixedRoute?'The selected route is unavailable with this ability assignment or Resonance.':'The completed action supplied for refinement is unavailable or malformed.'};
      }
      if(locked.length && !options.jointOptimization){
        const stats0=S.characterStats(catalog,snapshot,characterId,equipment,[]);
        const granted=new Set(locked.flatMap(id=>indexes.masterSkills.get(id)?.grants?.activeIds || []));
        const charged=locked.filter(id=>!granted.has(id));
        if(charged.reduce((sum,id)=>sum+number((indexes.passives.get(id) || indexes.masterSkills.get(id) || indexes.skills.get(id))?.equipCost),0)>number(stats0.skillBudget) ||
          charged.length>number(stats0.maxSkillSlots,8))return {valid:false,score:-Infinity,reason:'The pinned abilities alone exceed the ability budget or slots.'};
      }
      const freeIds=unique([...prepared.borrowed,...gearPassives(equipment)]),results=[],rollByContext=new Map(),roleProfiles=new Map(),failedRequirements=new Set();
      let jointTruncated=false,jointEvaluations=0,jointAttempts=0,jointPhase=false,jointSourceCursor=0,advancedFamily=false;
      const excludedRepeats=new Set();
      const resultPackages=new WeakMap(),passiveCoverage=new Map(),eligibleSources=unique([...prepared.learned,...prepared.learn.masterSkillIds])
        .filter(id=>indexes.passives.has(id) || indexes.masterSkills.has(id)).sort((a,b)=>a-b);
      const recipeKey=(skill,turn)=>`${skill.id}:${JSON.stringify(turn.steps || turn.leaves)}`;
      const compareLoadouts=(a,b)=>b.score-a.score || b.tieBreakDamage-a.tieBreakDamage || a.skillCost-b.skillCost || a.equippedSkillIds.length-b.equippedSkillIds.length;
      let simulated=false;
      const scorePackage=(skill,turn,packageInfo)=>{
        if(!packageInfo)return;
        report?.('ability packages',++packagesStarted);
        if(actionId && skill.id!==actionId)return;
        turn=commandTurn(turn,prepared,equipment,packageInfo,skill.id);
        const selectedPassives=unique([...packageInfo.passiveIds,...turn.reservedIds.filter(id=>indexes.passives.has(id))]);
        const allPassives=unique([...freeIds,...selectedPassives]);
        if(!fixedRoute && !turn.explicitPolicy && turn.setupContext?.battleEffects?.some(source=>
          alwaysReflected(indexes.skills.get(source.skillId),allPassives,source.side==='enemy'?enemy.passiveIds:allPassives)))return;
        const commandSensitive=allPassives.some(id=>commandPassives.has(id));
        if(commandSensitive && turn.nativeCommandName && !turn.recipeLabel.startsWith(`${turn.nativeCommandName} command: `))turn={...turn,recipeLabel:`${turn.nativeCommandName} command: ${turn.recipeLabel}`};
        const passiveIdOccurrences=S.passiveIdOccurrences(catalog,prepared.borrowed,equipment,
          prepared.fixed?prepared.equippedIds:unique([...packageInfo.equippedIds,...packageInfo.masterIds,...packageInfo.ids,...turn.reservedIds]));
        const chargedIds=prepared.fixed?prepared.equippedIds:unique([...packageInfo.equippedIds,...turn.reservedIds,...(packageInfo.freeActiveIds.includes(skill.id)?[]:[skill.id])]);
        const buildContext=freshDamageContext(characterId,equipment,chargedIds);
        const passiveAnalysis=analysis(allPassives,skill,{...buildContext,...turn.context,lbCapacity:prepared.limitMax,passiveIdOccurrences});
        const calculated=S.characterStats(catalog,snapshot,characterId,equipment,passiveAnalysis.terms);
        const stats={...calculated.stats,level:calculated.level};
        const baseAgility=turn.focus?S.characterStats(catalog,snapshot,characterId,equipment,analysis(allPassives,skill,{...turn.baseContext,passiveIdOccurrences}).terms).stats.Agility:stats.Agility;
        const criticalAnalysis=analysis(allPassives,skill,{...buildContext,critical:true,...turn.context,passiveIdOccurrences});
        const criticalStats=S.characterStats(catalog,snapshot,characterId,equipment,criticalAnalysis.terms).stats;
        const project=phase=>{
          const repeated=repeatedTurn(phase,allPassives,passiveIdOccurrences,buildContext);
          if(repeated.unsupported){excludedRepeats.add(repeated.unsupported);return null;}
          return priceTurn(repeated.turn,passiveIdOccurrences,{...phase.context,lbPercent:0});
        };
        let priced;
        if(turn.explicitPolicy && (turn.rotationTurns || turn.openingTurn || turn.bonusTurn)){
          // Project each selected command under its own native root, including its repeat, ancestry and cost.
          const {openingTurn,rotationTurns,bonusTurn,luckPolicy,...base}=turn,rows=new Map();
          for(const phase of new Set([base,openingTurn,bonusTurn,...(rotationTurns || [])].filter(Boolean))){
            const projected=commandTurn(phase,prepared,equipment,packageInfo,skill.id);
            const row=project({...projected,explicitPolicy:true});if(!row)return;
            rows.set(phase,row);
          }
          priced=rows.get(base);
          turn={...priced.turn,openingTurn:rows.get(openingTurn)?.turn,bonusTurn:rows.get(bonusTurn)?.turn,rotationTurns:rotationTurns?.map(phase=>rows.get(phase).turn),
            ...(luckPolicy?{luckPolicy:{...luckPolicy,generatorTurn:rows.get(luckPolicy.generatorTurn).turn,spenderTurn:rows.get(luckPolicy.spenderTurn).turn}}:{})};
        }else{
          priced=project(turn);if(!priced)return;
          turn=priced.turn;
        }
        const availableMp=Math.floor(number(stats.MaxMagicPoint ?? stats.MagicPoint)*scenario.mpPercent/100);
        const maxMp=number(stats.MaxMagicPoint ?? stats.MagicPoint);
        const selectionMp=mpRecoveryEntries(passiveIdOccurrences).reduce((mp,gain)=>Math.min(maxMp,mp+D.mpRecoveryAmount(maxMp,gain.value,gain.ratio)),availableMp);
        const reservedIds=packageInfo.reservedIds || turn.reservedIds,reservedCost=equipCostOf(reservedIds);
        // Initial pair reservation is unverified; recommend only initially affordable complete pairs.
        if(!turn.explicitPolicy && turn.reactionSkills && number(turn.selectionMp,turn.mp)>selectionMp)return;
        const opening=turn.explicitPolicy && (turn.openingTurn || turn.rotationTurns?.[0]);
        const initiallyUnaffordable=number(opening?.selectionMp ?? opening?.mp ?? turn.selectionMp,turn.mp)>selectionMp;
        // A ready LB replaces an unpaid normal command. Later ActionBegin MP gains or incoming LB
        // charge can also make a subsequent selection legal; let the sampled battle check payments.
        const resourcesMayChange=turn.explicitPolicy && (prepared.limits.length || scenario.rounds>1 && mpRecoveryEntries(passiveIdOccurrences).length);
        if(initiallyUnaffordable && !resourcesMayChange || packageInfo.cost+reservedCost>calculated.skillBudget || packageInfo.equippedIds.length+packageInfo.activeSlots+reservedIds.length>calculated.maxSkillSlots)return;
        const leafRolls=turn.leaves.map(leaf=>{
          const leafSkill=indexes.skills.get(leaf.skillId);
          if(leaf.kind==='support'){
            const empty={supported:true,damage:0,damageMin:0,damageMax:0,breakDamage:0,breakVerified:true,hits:[]};
            return {normal:empty,broken:empty,actionIndex:leaf.actionIndex,skillId:leaf.skillId,kind:leaf.kind,context:leaf.context};
          }
          const key=`${leaf.skillId}:${allPassives.slice().sort((a,b)=>a-b).join(',')}:copies=${passiveIdOccurrences.slice().sort((a,b)=>a-b).join(',')}:${JSON.stringify([buildContext,leaf.context])}`;
          if(!rollByContext.has(key)){
            const normal=rollState(allPassives,leafSkill,characterId,equipment,{...buildContext,...leaf.context,passiveIdOccurrences});
            const broken=scenario.broken?normal:rollState(allPassives,leafSkill,characterId,equipment,{...buildContext,...leaf.context,broken:true,passiveIdOccurrences});
            if(actionSearch && rollByContext.size>=512)rollByContext.clear();
            rollByContext.set(key,{normal,broken});
          }
          return {...rollByContext.get(key),actionIndex:leaf.actionIndex,skillId:leaf.skillId,kind:leaf.kind || 'attack',context:leaf.context,mpCost:mpCostForStep(leafSkill,passiveIdOccurrences,{...turn.context,...leaf.context,lbPercent:0},leaf).cost,paymentSuppressed:leaf.paymentSuppressed};
        });
        if(leafRolls.some(leaf=>!leaf.normal.supported))return;
        const single=leafRolls.find(leaf=>leaf.kind!=='support')?.normal || leafRolls[0].normal;
        const damage={...single,damage:leafRolls.reduce((sum,leaf)=>sum+leaf.normal.damage,0),
          damageMin:leafRolls.reduce((sum,leaf)=>sum+leaf.normal.damageMin,0),damageMax:leafRolls.reduce((sum,leaf)=>sum+leaf.normal.damageMax,0),
          hits:leafRolls.flatMap(leaf=>combatHits(leaf.normal,leaf.broken).map(hit=>({...hit,actionIndex:leaf.actionIndex}))),
          brokenDamage:leafRolls.reduce((sum,leaf)=>sum+leaf.broken.damage,0),breakDamage:leafRolls.reduce((sum,leaf)=>sum+leaf.normal.breakDamage,0)};
        const cost=packageInfo.cost+reservedCost,selected=[...packageInfo.equippedIds,...reservedIds],packageFree=new Set(packageInfo.freeActiveIds),activeSelected=packageFree.has(skill.id)?[]:[skill.id];
        const supports=[];
        let supportCost=cost,slotsUsed=selected.length+activeSelected.length;
        const roleKey=passiveIdOccurrences.join(',')+'|'+buildContext.equippedCommandActiveCount;
        if(!roleProfiles.has(roleKey)){
          const profiles=roleProfilesFor(prepared,equipment,allPassives,buildContext,passiveIdOccurrences);
          roleProfiles.set(roleKey,profiles);
        }
        const profiles=roleProfiles.get(roleKey);
        const openMpCost=s=>mpCostForStep(s,passiveIdOccurrences,{...buildContext,lbPercent:0}).cost;
        function ensureSupport(candidates,role){
          const affordable=candidates.filter(Boolean).filter(s=>openMpCost(s)<=selectionMp &&
            !(clean(s.relation)==='Enemies' && alwaysReflected(s,allPassives,enemy.passiveIds))).sort((a,b)=>{
            const ap=s=>packageFree.has(s.id) || selected.includes(s.id) || activeSelected.includes(s.id)?0:number(s.equipCost);
            const av=profiles.get(role+':'+a.id),bv=profiles.get(role+':'+b.id);
            return number(bv?.value)-number(av?.value) || number(bv?.group && bv.cover)-number(av?.group && av.cover) || ap(a)-ap(b) || openMpCost(a)-openMpCost(b);
          });
          for(const action of affordable){
            const alreadyFree=packageFree.has(action.id) || activeSelected.includes(action.id) || selected.includes(action.id);
            if(!alreadyFree && !prepared.learn.learnedActiveIds.includes(action.id))continue;
            const roleGoal=role==='requested' || goals.has(role==='healer'?'healing':role==='protector'?'protection':'support') ||
              options.partySize>1 && options.includeSupportOptions && goals.has('durability') && hasIncoming && ['healer','protector'].includes(role);
            const unscoredRole=!roleGoal && ['healer','protector'].includes(role) && (options.fillAbilitySlots ||
              Array.isArray(supportRoles) && !supportRoles.includes(role) || options.jointOptimization &&
              (role==='healer' && options.minHealers===0 || role==='protector' && options.minProtectors===0));
            if((prepared.fixed || !options.includeSupportOptions && !roleGoal || options.fillAbilitySlots && !roleGoal || unscoredRole) && !alreadyFree)continue;
            const extra=alreadyFree?0:number(action.equipCost),extraSlots=alreadyFree?0:1;
            if(supportCost+extra>calculated.skillBudget || slotsUsed+extraSlots>calculated.maxSkillSlots)continue;
            if(extraSlots){activeSelected.push(action.id);supportCost+=extra;slotsUsed++;}
            supports.push({role,skillId:action.id});return true;
          }
          return false;
        }
        for(const status of requestedStatuses){
          const candidates=prepared.requestedProviders.filter(row=>row.status===status && !row.blockedReason).map(row=>indexes.skills.get(row.skillId));
          if(candidates.length)ensureSupport(candidates,'requested');
        }
        const canHeal=ensureSupport(prepared.healSkills,'healer'),canProtect=ensureSupport(prepared.protectSkills,'protector');
        const offensiveIds=unique(prepared.offensiveSupport.map(a=>a.skillId));
        for(const id of offensiveIds)ensureSupport([indexes.skills.get(id)],'support');
        const call=indexes.skills.get(401140),callBundle=call?.effectBundles?.find(bundle=>Number(bundle.effectId)===54105),callEffect=indexes.effects.get(54105);
        const callSupported=prepared.legal.has(401140) && call?.relation==='Friendlies' && clean(call.target)==='Single' &&
          clean(callBundle?.TargetType)==='SkillTarget' && clean(callBundle?.targetRelation)==='Friendlies' && clean(callBundle?.activeSkillAddTiming)==='AfterDamageCalculation' &&
          clean(callBundle?.conditionData?.Condition || 'None')==='None' && clean(callEffect?.type)==='AddExPhase' && number(callEffect?.params?.[0])===100 &&
          number(callEffect?.prob,100)===100 && number(callEffect?.activationProbability,100)===100 && clean(callEffect?.condition?.Condition || 'None')==='None';
        if(callSupported)ensureSupport([call],'bonusPhase');
        // Empty slots are preferable to neutral commands; scored recipes reserve their actual dependencies.
        const legalSkills=new Set([...packageFree,...activeSelected,...selected]);
        const supportSelectorIds=[ARMS_AKIMBO,DUALCAST,400710].filter(id=>legalSkills.has(id));
        const supportProviders=prepared.supportProviders.filter(source=>legalSkills.has(source.skillId));
        const supportActionGrants=P.actionGrantSources(catalog,{passiveIds:allPassives,skillIds:[...activeActionGrants.keys()].filter(id=>legalSkills.has(id))});
        const effectProviders=[...prepared.requestedProviders.filter(source=>legalSkills.has(source.skillId)).map(source=>{
          const command=indexes.skills.get(source.skillId),target=clean(command.relation)==='Enemies'?enemy.passiveIds:
            source.rootTarget==='Self'?allPassives:null;
          return {...source,mpCost:openMpCost(command),blockedReason:source.blockedReason ||
            (target && alwaysReflected(command,allPassives,target)?reflectReason:'')};
        }),...requestedPassives(characterId,allPassives)];
        const roleActions=[...profiles.values()].filter(action=>legalSkills.has(action.skillId) && openMpCost(indexes.skills.get(action.skillId))<=selectionMp)
          .map(action=>({...action,mpCost:openMpCost(indexes.skills.get(action.skillId))}));
        const healing=Math.max(0,...roleActions.filter(a=>a.role==='healer').map(a=>a.value));
        const protection=Math.max(0,...roleActions.filter(a=>a.role==='protector').map(a=>a.value));
        const supportActions=[...prepared.support.buffs,...prepared.support.debuffs].filter(a=>legalSkills.has(a.skillId) &&
          !(a.rootRelation==='Enemies' && alwaysReflected(indexes.skills.get(a.skillId),allPassives,enemy.passiveIds)))
          .map(a=>({...a,mpCost:mpCostForStep(indexes.skills.get(a.skillId),passiveIdOccurrences,{...turn.context,lbPercent:0}).cost}))
          .filter(a=>a.mpCost<=selectionMp && number(a.probability,100)===100 && number(a.activationProbability,100)===100);
        if(callSupported && legalSkills.has(call.id) && mpCostForStep(call,passiveIdOccurrences,{...turn.context,lbPercent:0}).cost<=selectionMp)supportActions.push({skillId:call.id,name:call.name,kind:'bonusPhase',mpCost:mpCostForStep(call,passiveIdOccurrences,{...turn.context,lbPercent:0}).cost,rootRelation:'Friendlies',rootTarget:'Single',effectId:54105,probability:100,activationProbability:100});
        const supportScore=Math.max(0,...supportActions.filter(usefulOffensiveSupport).map(a=>Math.abs(a.value)));
        if(turn.roleStandby && !effectProviders.some(a=>a.skillId===skill.id) && !roleActions.some(a=>a.skillId===skill.id) &&
          !supportActions.some(a=>a.skillId===skill.id && (a.kind==='bonusPhase' || usefulOffensiveSupport(a))))return;
        const survivability=number(stats.MaxHitPoint)*.02+defenseSum(stats,passiveAnalysis.modifiers);
        const limit=prepared.limitMax>0?limitInfo(prepared,equipment,unique([...allPassives,...turn.reservedIds]),{passiveIdOccurrences}):null;
        const setupLimit=limit && turn.setupContext?limitInfo(prepared,equipment,unique([...allPassives,...turn.reservedIds]),{...turn.setupContext,passiveIdOccurrences}):null;
        const accuracyModeled=leafRolls.some(leaf=>number(leaf.normal.accuracyProbability,1)<1) ||
          [...(turn.rotationTurns || []),turn.openingTurn,turn.bonusTurn].filter(Boolean).some(phase=>phase.leaves.some(leaf=>leaf.kind!=='support' &&
            number(rollState(allPassives,indexes.skills.get(leaf.skillId),characterId,equipment,{...buildContext,...leaf.context,passiveIdOccurrences}).accuracyProbability,1)<1));
        const fallbackActionPlan={bossDefense:(hasIncoming || bossThreat)?bossDefense(characterId,stats,calculated.level,passiveAnalysis):undefined,turn,accuracyModeled,openingTurn:turn.openingTurn,bonusTurn:turn.bonusTurn,rotationTurns:turn.rotationTurns,luckPolicy:turn.luckPolicy,characterId,equipment,passiveIds:allPassives,passiveIdOccurrences,equippedCommandActiveCount:equippedCommandActiveCount(characterId,equipment,prepared.fixed?prepared.equippedIds:unique([...selected,...activeSelected])),maxHp:number(stats.MaxHitPoint),maxMp:number(stats.MaxMagicPoint ?? stats.MagicPoint)};
        const historyScaled=allPassives.some(id=>(indexes.passives.get(id)?.effectBundles || []).some(bundle=>clean(indexes.effects.get(Number(bundle.effectId))?.type)==='DmgMulSkillNum'));
        const changingMp=allPassives.some(id=>mpStatePassiveIds.has(id));
        const statePassives=allPassives.some(id=>(indexes.passives.get(id)?.effects || []).some(effectId=>['DmgMulNTNum','DmgMulCmdNum','DmgMulHitCnt','AllParamUp','DmgMulRetaliation','DmgMulByRecoveryVal','BreakDmgByProtect'].includes(clean(indexes.effects.get(effectId)?.type))));
        const actionPlan=turn.explicitPolicy || accuracyModeled || statePassives || hasIncoming || timedEnemy || historyScaled || changingMp || turn.hasNativeRepeats || allPassives.some(id=>openingPassiveIds.has(id)) || turn.focus || turn.stateful || turn.openingTurn || turn.rotationTurns || turn.leaves.some(leaf=>hpCostsFor(leaf.skillId).length || indexes.skills.get(leaf.skillId)?.hasUnit==='Jake' || clean(indexes.skills.get(leaf.skillId)?.attr)==='Mechabo' || (indexes.skills.get(leaf.skillId)?.effects || []).some(id=>[54100,54101].includes(id))) || allPassives.some(id=>[1511,1499,1404].includes(id))?fallbackActionPlan:null;
        const fight=simulateFight([{id:characterId,agility:baseAgility,setupAgility:turn.focus?stats.Agility:undefined,passiveIds:allPassives,passiveIdOccurrences,skillId:skill.id,wrapperIds:turn.wrapperIds || [],damage:damage.damage,brokenDamage:damage.brokenDamage,breakDamage:damage.breakDamage,hits:damage.hits,limit,setupLimit,setupDuration:turn.setupDuration,availableMp,turnMp:turn.mp,actionPlan,fallbackActionPlan,finish:prepared.finish}],quickSearch && !fixedRoute?2:Infinity,checkPolicy,report);
        simulated=true;
        if(turn.explicitPolicy && !turn.roleStandby && !fight.anyCommandPlayed && (initiallyUnaffordable || !fight.alwaysPreempted))return;
        if(options.jointOptimization && !prepared.fixed){
          const key=recipeKey(skill,turn);
          if(!passiveCoverage.has(key))passiveCoverage.set(key,new Set());
          for(const id of packageInfo.equippedIds)if(eligibleSources.includes(id))passiveCoverage.get(key).add(id);
        }
        const finalHp=number(fight.remainingHp[characterId],stats.MaxHitPoint);
        const survivedRounds=Math.floor(number(fight.survivalProgress[characterId])*scenario.rounds+1e-9)/scenario.rounds;
        const durability=bossThreat?.skills.length?fight.bossDurability[characterId]:finalHp>0?(survivability+.02*(finalHp-number(stats.MaxHitPoint)))*.5:-(1-survivedRounds)*enemyHp;
        const minimumRemainingHp=fight.minimumRemainingHp[characterId];
        const damageElements=[...new Set([...leafRolls.filter(leaf=>leaf.kind!=='support').flatMap(leaf=>[leaf.normal.element,leaf.broken.element]),
          ...(fight.damageElements[characterId] || [])])].sort();
        const requirementChecks=[];
        if(requirements.minHp>0)requirementChecks.push({key:'minHp',label:'Minimum HP',met:stats.MaxHitPoint>=requirements.minHp,actual:stats.MaxHitPoint,minimum:requirements.minHp});
        if(requirements.survive)requirementChecks.push({key:'survive',label:'Survive modeled incoming damage',met:Number.isFinite(minimumRemainingHp) && minimumRemainingHp>0,actual:minimumRemainingHp,minimum:1});
        if(requirements.element)requirementChecks.push({key:'element',label:'Damage element',met:damageElements.length>0 && damageElements.every(element=>element===requirements.element),actual:damageElements,expected:requirements.element});
        for(const check of requirementChecks)if(!check.met)failedRequirements.add(check.label);
        if(requirementChecks.some(check=>!check.met))return;
        const estimatedAllyHp=planningAllyHps(characterId);
        const roleScore=(goals.has('healing')?healing/estimatedAllyHp.reduce((a,b)=>a+b,0):0)+
          (goals.has('protection')?protection/(100*estimatedAllyHp.length):0)+(goals.has('support')?supportScore/100:0);
        const score=goalScore({damage:fight.damage,breakDamage:damage.breakVerified?fight.breakDamage:0,gauge:fight.gauge[characterId],durability})+roleScore;
        const warnings=[...(calculated.warnings || []),...(prepared.learn.warnings || []),...excludedRepeats,...(turn.repeatDescription?[turn.repeatDescription]:[])];
        if(leafRolls.some(leaf=>leaf.normal.reflected) || passiveAnalysis.modifiers.reflect && bossThreat?.skills.some(move=>clean(indexes.skills.get(move.id)?.attr)==='Magic')){
          warnings.push('Reflect redirects eligible spells away from their original target. The forecast excludes damage to the recipient of the bounce.');
        }
        const usedCommands=new Set([skill.id,...turn.reservedIds,...turn.leaves.map(leaf=>leaf.skillId)]);
        const unusedCommands=unique([...selected,...activeSelected]).filter(id=>indexes.skills.has(id) && !usedCommands.has(id));
        if(unusedCommands.length && allPassives.some(id=>(indexes.passives.get(id)?.effects || []).includes(12939)))warnings.push(
          `Versatility counts physically equipped commands even when they are not cast: ${unusedCommands.map(id=>indexes.skills.get(id).name).join(', ')}. Their slots and AP are charged; removing them reduces its damage bonus.`);

        const deferredCosts=[...priced.deferred,...(fight.resourceEvents[characterId] || []).flatMap(event=>event.mpCostDeferred || [])];
        if(deferredCosts.length)warnings.push(`MP cost effects with unresolved context were not applied: ${[...new Set(deferredCosts.map(row=>`${row.effectId}: ${row.reason}`))].join(' | ')}`);
        if(packageInfo.masterIds.length)warnings.push('Spirit bundles use native mastery grants and their descriptions; exact runtime expansion has not been traced.');
        if(prepared.excludedActions.length)warnings.push(`Actions excluded by native state/resource rules: ${prepared.excludedActions.join(' | ')}`);
        if(!catalog.skillRules)warnings.push('Action-state rules were not loaded; this is an arithmetic-only check.');
        if(!damage.breakVerified && goals.has('stagger'))warnings.push('Stagger damage formula is not implemented; this objective is unavailable.');
        if(turn.multi)warnings.push(`${turn.recipeLabel}. Native child filters, hierarchy restrictions and queue order are enforced.`);
        if(turn.boost)warnings.push('Each Magic Boost applies to its own following magic attack; its native MP factor uses truncation.');
        if(fight.mpExhaustedRounds[characterId].length)warnings.push(`Not enough MP for the chosen action in rounds ${fight.mpExhaustedRounds[characterId].join(', ')}; those turns contribute no damage. Only verified normal ActionBegin Auto MP Restore is included; other recovery and replacement actions are not modeled.`);
        results.push({valid:true,score,durability,minimumRemainingHp,survivalProgress:fight.survivalProgress[characterId],damageElements,requirementChecks,...damage,turn,limit,setupLimit,finish:prepared.finish,actionPlan,fallbackActionPlan,baseAgility:turn.focus?baseAgility:undefined,setupAgility:turn.focus?stats.Agility:undefined,focus:!!turn.focus,remainingHp:fight.remainingHp[characterId],hpSpent:fight.hpSpent[characterId],resourceSkips:fight.resourceSkips[characterId],fightDamage:fight.damage,fightBreakDamage:fight.breakDamage,limitUses:fight.uses[characterId],finishUses:fight.finishUses?.[characterId] || [],expectedFinishUses:number(fight.expectedFinishUses?.[characterId]),finishCount:(fight.finishUses?.[characterId] || []).length,remainingGuards:fight.remainingGuards?.[characterId] || [],gaugePerRound:fight.gauge[characterId],firstStagger:fight.firstStagger,mpExhaustedRounds:fight.mpExhaustedRounds[characterId],remainingMp:fight.remainingMp[characterId],skillId:skill.id,actionCount:turn.actions,multiActionId:turn.multi,magicBoost:turn.boost,turnMp:turn.mp,singleDamage:single.damage,skillCost:supportCost,skillBudget:calculated.skillBudget,maxSkillSlots:calculated.maxSkillSlots,
          stateLeafResults:fight.stateLeafResults[characterId],resourceEvents:fight.resourceEvents[characterId],remainingGoodLuck:fight.remainingGoodLuck[characterId],overclockCharges:fight.overclockCharges[characterId],overclockStates:fight.overclockStates[characterId],overheat:fight.overheat[characterId],demonForm:fight.demonForm[characterId],
          leafResults:fight.stateLeafResults[characterId]?.length?fight.stateLeafResults[characterId]:leafRolls.map(leaf=>({skillId:leaf.skillId,kind:leaf.kind,context:leaf.context,mpCost:leaf.mpCost,paymentSuppressed:leaf.paymentSuppressed,damage:leaf.normal.damage,breakDamage:leaf.normal.breakDamage,common:leaf.normal.common})),
          recipeLabel:turn.recipeLabel,recipeSteps:turn.steps,skillIds:unique([turn,...(turn.explicitPolicy?[...(turn.rotationTurns || []),turn.openingTurn,turn.bonusTurn].filter(Boolean):[])].flatMap(phase=>[...phase.leaves.map(leaf=>leaf.skillId),...(phase.reactionSkills || [])])),recklessAbandonment:!!turn.reckless,mixedSearchApproximate:!(actionSearch || turn.explicitPolicy),initiativeSamples:fight.initiativeSamples,gambleSamples:fight.gambleSamples,combatSamples:fight.combatSamples,extraActions:fight.extraActions?.[characterId],expectedExtraActions:fight.expectedExtraActions?.[characterId],phaseEvents:fight.phaseEvents?.[characterId],sampleKind:fight.sampleKind,expectedLimitUses:fight.expectedLimitUses,representativeSample:fight.representativeSample,
          passiveIds:selectedPassives,passiveIdOccurrences,equippedSkillIds:unique([...selected,...activeSelected]),alwaysPassiveIds:freeIds,stats,level:calculated.level,
          tieBreakDamage:useDamageTieBreak?fight.damage:0,
          healing,protection,supportScore,roleActions,effectProviders,supportSelectorIds,supportProviders,supportActionGrants,canHeal,canProtect,canSupport:supportScore>0 || supportActions.some(a=>a.kind==='bonusPhase') || effectProviders.some(a=>a.skillId && !a.blockedReason),
          supportTags:supports.map(s=>s.role),supportSkillIds:supports.map(s=>s.skillId),supportActions,
          appliedSynergies:passiveAnalysis.applied.map(t=>({name:t.passiveName || t.type,reason:`${t.passiveName || t.type}: ${t.kind} ${t.value ?? t.element} ${t.parameter || ''}`})),
          passiveAnalysis,criticalAnalysis,criticalStats,coverage:passiveAnalysis.coverage,warnings,availableMp});
        if(prepared.fixed)results.at(-1).equippedSkillIds=prepared.equippedIds.slice();
        resultPackages.set(results.at(-1),packageInfo);
      };
      const consider=(skill,turn,seedOverride)=>{
        if(quickSearch && (quickEvaluations>=quickLimit || quickTurns>=quickLimit*3+4 || shouldStop())){jointTruncated=true;return;}
        if(quickSearch){quickTurns++;onSearchProgress?.({stage:refineEvaluation?'refinement':'abilities',checked:quickEvaluations,total:quickLimit});}
        const joint=options.jointOptimization && !prepared.fixed;
        const attemptLimit=advancedFamily?12:Math.min(quickLimit,Math.max(1,number(jointAbilityBudget,Math.max(128,eligibleSources.length*2))));
        if(joint && jointAttempts>=attemptLimit){jointTruncated=true;return;}
        const seed=seedOverride || passivePackage(prepared,visionId,skill,equipment,freeIds,turn,locked,shouldStop,quickSearch,report);
        if(!joint){scorePackage(skill,turn,seed);quickEvaluations++;return;}
        // The surrogate is only an incumbent; every returned alternative is scored by the complete fight model.
        const state={visited:0,evaluated:0,limit:attemptLimit-jointAttempts,truncated:false,
          refine:jointPhase || requirements.minHp>0 || requirements.survive || !!requirements.element || !seed || !quickSearch && !!actionId,
          ...(quickSearch?{visitLimit:128,shouldStop}:{}),
          sourceCursor:jointSourceCursor,scores:new Map()};
        for(const packageInfo of jointAbilityPackages(prepared,skill,turn,equipment,freeIds,locked,seed,state)){
          const before=results.length;scorePackage(skill,turn,packageInfo);jointEvaluations+=results.length-before;
          if(results.length>before){
            const candidate=results.at(-1);
            state.scores.set(packageInfo.equippedIds.slice().sort((a,b)=>a-b).join(','),candidate.score);
            if(!state.incumbent || compareLoadouts(candidate,state.incumbent)<0){
              state.incumbent=candidate;state.incumbentIds=packageInfo.equippedIds;
            }
          }
        }
        jointAttempts+=state.evaluated;quickEvaluations+=state.evaluated;jointTruncated ||= state.truncated;
        jointSourceCursor=state.nextSourceCursor ?? jointSourceCursor;
      };
      const nextCount=n=>typeof n==='number' && n<Number.MAX_SAFE_INTEGER?n+1:String(BigInt(n)+1n);
      const recordPolicy=(before)=>{
        actionSearch.checked=nextCount(actionSearch.checked);
        if(results.length===before)return;
        actionSearch.legal=nextCount(actionSearch.legal);
        const candidate=results.pop();
        if(!results.length || compareLoadouts(candidate,results[0])<0){
          results[0]=candidate;
          onActionBest?.({...candidate,actionSearch:{...actionSearch}});
        }
      };
      if(actionSearch){
        const active=actionId?prepared.active.filter(skill=>skill.id===actionId):prepared.active;
        const selections=[...prepared.active,...[...supportedSetups(prepared).keys()].map(id=>indexes.skills.get(id))];
        const offense=turn=>turn.leaves.find(leaf=>leaf.kind!=='support')?.skillId || turn.reactionSkills?.[0];
        const hasPhaseSkill=prepared.skills.some(skill=>(skill.effects || []).some(id=>[54100,54101,54105].includes(id)));
        const extraPossible=!scenario.broken || hasPhaseSkill;
        const scorePolicy=(skill,turn)=>{
          checkPolicy();simulated=false;
          turn={...turn,explicitPolicy:true};
          // Only physical sources cost AP/slots. A Spirit can grant any node in a nested command.
          turn.reservedIds=unique(turn.reservedIds).filter(id=>id!==skill.id && prepared.equippedIds.includes(id));
          turn.reservedCost=equipCostOf(turn.reservedIds);
          const before=results.length;
          scorePackage(skill,turn,passivePackage(prepared,visionId,skill,equipment,freeIds,turn,locked));
          recordPolicy(before);
          return simulated;
        };
        function* ordinary(choices){
          for(const skill of choices)for(const turn of commandTurns(prepared,skill,null,false,true))yield {skill,turn};
          yield* reactionTurnsFor(prepared,null);
        }
        const test=(skill,turn)=>{
          const feasible=scorePolicy(skill,turn);
          // Without an opening LB or a later round, a post-stagger command is the second
          // ordinary choice. Its separate phase override has identical outcomes for that horizon.
          if(feasible && extraPossible && !turn.luckPolicy && (scenario.rounds>1 || prepared.limits.length)){
            for(const {turn:bonus} of ordinary(selections)){
              checkPolicy();
              if(!turn.rotationTurns && !turn.openingTurn && commandKey(turn)===commandKey(bonus))continue;
              const reservedIds=unique([...turn.reservedIds,...bonus.reservedIds,...bonus.leaves.map(leaf=>leaf.skillId),...(bonus.reactionSkills || [])]);
              scorePolicy(skill,{...turn,bonusTurn:bonus,reservedIds,recipeLabel:turn.recipeLabel+'; Additional: '+bonus.recipeLabel});
            }
          }
          return feasible;
        };
        const reaches=new Map();
        const commandKey=turn=>JSON.stringify([turn.steps.map(step=>[step.skillId,step.depth]),turn.reactionSkills]);
        // Try immediate legal plans before visiting the much larger Cartesian space of round sequences.
        for(const {skill,turn} of ordinary(selections)){
          checkPolicy();
          const firstAttack=offense(turn);
          if(actionId && firstAttack && firstAttack!==actionId)continue;
          const leader=indexes.skills.get(firstAttack) || skill;
          // A support-only opening may precede a required first attack. Its prefix alone cannot win.
          const feasible=actionId && !firstAttack || test(leader,turn);
          if(reaches.size<512)reaches.set(commandKey(turn),feasible);
          if(!firstAttack)continue;
          if(!turn.stateful)for(const state of stateTurnsFor(prepared,leader,null,turn))test(leader,state);
          if(prepared.legal.has(406080) && turn.leaves.some(leaf=>[406050,406070].includes(leaf.skillId))){
            for(const {turn:source} of ordinary(selections)){
              checkPolicy();
              if(source.leaves.some(leaf=>leaf.skillId===406080))for(const state of stateTurnsFor(prepared,leader,null,turn,source,true))test(leader,state);
            }
          }
        }
        for(const skill of active)for(const turn of setupTurnsFor(prepared,skill,true))test(skill,turn);
        // Native grants admit at most one Additional command per member per round, and Finish does
        // not consume an ordinary selection. A currently staggered enemy cannot be newly staggered.
        const maxCommands=scenario.rounds*(extraPossible?2:1);
        function sequences(skill,phases,allSame=true){
          if(phases.length>=maxCommands)return;
          for(const next of ordinary(selections)){
            checkPolicy();
            const path=[...phases,next.turn],same=allSame && commandKey(phases[0])===commandKey(next.turn);
            // A repeated prefix is already scored by the shorter cycle, but can have a different suffix.
            if(!same){
              const first=path[0],reservedIds=unique(path.flatMap(phase=>[...phase.reservedIds,...phase.leaves.map(leaf=>leaf.skillId)]));
              const turn={...first,rotationTurns:path,reservedIds,stateful:true,
                recipeLabel:'Sequence: '+path.map(phase=>phase.recipeLabel).join(' → ')};
              const firstAttack=path.map(offense).find(Boolean);
              if(actionId && firstAttack && firstAttack!==actionId)continue;
              if((!actionId || firstAttack) && !test(indexes.skills.get(firstAttack) || skill,turn))continue;
            }
            sequences(skill,path,same);
          }
        }
        // A one-choice alphabet has just one observable sequence at every horizon.
        const choices=ordinary(selections);
        if(maxCommands>1 && !choices.next().done && !choices.next().done){
          for(const {skill,turn} of ordinary(selections)){
            checkPolicy();
            const firstAttack=offense(turn),leader=indexes.skills.get(firstAttack) || skill;
            if(actionId && firstAttack && firstAttack!==actionId)continue;
            // Reproduce the first prefix without retaining a table for every command tree.
            // Each subsequent level regenerates alternatives lazily with O(horizon) live paths.
            if(reaches.get(commandKey(turn)) ?? (actionId && !firstAttack || test(leader,turn)))sequences(leader,[turn]);
          }
        }
      }else if(fixedRoute){
        // Rebuild the reserved slots from the actual physical assignment. A Spirit or different
        // Resonance can grant a wrapper for free; removing that source must also revoke its actions.
        const previous=fixedRoute.turn,skill=indexes.skills.get(fixedRoute.skillId);
        const required=unique([...previous.reservedIds,...(previous.wrapperIds || []),...previous.leaves.map(leaf=>leaf.skillId)]);
        const reservedIds=required.filter(id=>id!==skill.id && prepared.equippedIds.includes(id));
        const labelPrefix=previous.nativeCommandName && previous.nativeCommandName+' command: ';
        const recipeLabel=labelPrefix && previous.recipeLabel.startsWith(labelPrefix)?previous.recipeLabel.slice(labelPrefix.length):previous.recipeLabel;
        const turn={...previous,recipeLabel,reservedIds,reservedCost:equipCostOf(reservedIds)};
        scorePackage(skill,turn,passivePackage(prepared,visionId,skill,equipment,freeIds,turn,locked));
      }else if(refineEvaluation){
        jointPhase=true;
        consider(indexes.skills.get(refineEvaluation.skillId),refineEvaluation.turn,
          {equippedIds:refineEvaluation.equippedSkillIds.filter(id=>indexes.passives.has(id) || indexes.masterSkills.has(id) || indexes.skills.has(id) && id!==refineEvaluation.skillId && !refineEvaluation.turn.reservedIds.includes(id))});
      }else{
      // Rank complete action candidates before the finite ability-combination allowance is spent.
      const active=actionId?prepared.active.filter(skill=>skill.id===actionId):prepared.active;
      if(options.jointOptimization && !prepared.fixed || quickSearch){
        const occurrences=S.passiveIdOccurrences(catalog,prepared.borrowed,equipment);
        const baseStats=S.characterStats(catalog,snapshot,characterId,equipment,[]).stats;
        const availableMp=Math.floor(number(baseStats.MaxMagicPoint ?? baseStats.MagicPoint)*scenario.mpPercent/100);
        const possibleRepeats=unique([...freeIds,...prepared.optionalPassives].filter(id=>repeatPassives.has(id)));
        const costSources=occurrences.filter(id=>mpCostPassiveIds.has(id));
        const routePackage={equippedIds:locked,freeActiveIds:[...prepared.free]};
        const needsRoute=costSources.length || possibleRepeats.length || freeIds.some(id=>commandPassives.has(id));
        const leafScores=new Map();
        // Score move selection against this enemy using each wrapper's own power and resource rules.
        // This shortlist uses current gear and potential repeat sources. Full packages still check AP and simulate the fight.
        function recipePriority(skill,turn){
          const routed=needsRoute?commandTurn(turn,prepared,equipment,routePackage,skill.id):turn;
          const projected=possibleRepeats.length?repeatedTurn(routed,possibleRepeats,possibleRepeats).turn || routed:routed;
          let originalScore=0,repeatScore=0,repeatMp=0;
          for(const leaf of projected.leaves){
            const context=leaf.context || {};
            const key=JSON.stringify([skill.id,context.queuedCommandId,context.activeEffectIds]);
            if(!leafScores.has(key)){
              const roll=rollState(freeIds,skill,characterId,equipment,{...context,passiveIdOccurrences:occurrences});
              leafScores.set(key,roll.supported?goalScore({damage:roll.damage,breakDamage:roll.breakDamage}):0);
            }
            const value=leafScores.get(key);
            if(!leaf.nativeRepeat){originalScore+=value;continue;}
            const probability=1-leaf.repeatChances.reduce((remaining,chance)=>remaining*(1-chance/100),1);
            repeatScore+=value*probability;
            repeatMp+=mpCostForStep(skill,costSources,{lbPercent:0},leaf).cost*probability;
          }
          const originalMp=costSources.length?priceTurn(routed,costSources,{lbPercent:0}).turn.mp:routed.mp;
          const fullMp=originalMp+repeatMp;
          const rounds=fullMp>0?Math.min(scenario.rounds,Math.floor(availableMp/fullMp)):scenario.rounds;
          const remaining=availableMp-rounds*fullMp;
          const partial=rounds<scenario.rounds && remaining>=originalMp?originalScore+
            repeatScore*(repeatMp>0?Math.min(1,(remaining-originalMp)/repeatMp):1):0;
          return rounds*(originalScore+repeatScore)+partial;
        }
        let considered=active;
        if(quickSearch && active.length>8){
          // A lower-tier paid attack can win a long fight even if eight moves hit harder per cast.
          const base=active.map(skill=>{
            const roll=rollState(freeIds,skill,characterId,equipment,{passiveIdOccurrences:occurrences});
            const cost=mpCostForStep(skill,costSources,{lbPercent:0}).cost;
            const uses=cost>0?Math.min(scenario.rounds,Math.floor(availableMp/cost)):scenario.rounds;
            return {skill,roll,sustained:goalScore(roll)*uses};
          }).filter(x=>x.roll.supported);
          base.sort((a,b)=>goalScore(b.roll)-goalScore(a.roll) || b.skill.mag-a.skill.mag);
          const bestPhysical=base.find(x=>clean(x.skill.calcType)==='Physic'),bestMagic=base.find(x=>clean(x.skill.calcType)==='Magic');
          const sustained=base.slice().sort((a,b)=>b.sustained-a.sustained);
          const byBreak=base.slice().sort((a,b)=>b.roll.breakDamage-a.roll.breakDamage)[0];
          const requiredElement=requirements.element && base.find(x=>x.roll.element===requirements.element && x.roll.damage>0);
          considered=[...new Set([requiredElement,sustained[0],base[0],bestPhysical,bestMagic,base.find(x=>x.roll.resistance==='Weakness'),byBreak,
            // Fill the rest alternately by sustained value and by per-cast value: MP passives are not
            // equipped yet here, so a strong spell that looks unaffordable must not be crowded out.
            base.find(x=>prepared.free.has(x.skill.id)),...sustained.flatMap((x,i)=>[x,base[i]])].filter(Boolean).map(x=>x.skill))].slice(0,8);
        }
        const streams=considered.map((skill,i)=>{
          if(quickSearch)onSearchProgress?.({stage:'actions',checked:i+1,total:considered.length});
          else report?.('actions',i+1,considered.length);
          const ranked=turnsFor(prepared,skill,null,quickSearch).map(turn=>({turn,score:recipePriority(skill,turn)}))
            .sort((a,b)=>b.score-a.score || a.turn.mp-b.turn.mp || b.turn.actions-a.turn.actions);
          return {skill,turns:ranked.map(row=>row.turn),next:0,priority:ranked[0]?.score ?? -Infinity};
        }).sort((a,b)=>b.priority-a.priority || number(b.skill.mag)-number(a.skill.mag));
        // Compare a weakness hit and distinct attack calculations before near-identical variants consume the allowance.
        const weakLeader=streams.find(stream=>stream.priority>0 && resolvedResistance(stream.skill,clean(stream.skill.element))==='Weakness');
        const leaders=new Map();
        for(const stream of streams)if(stream.priority>0 && !leaders.has(stream.skill.calcType))leaders.set(stream.skill.calcType,stream);
        const requiredLeader=requirements.element && streams.find(stream=>stream.priority>0 &&
          (analysis(freeIds,stream.skill,{passiveIdOccurrences:occurrences}).modifiers.element || clean(stream.skill.element))===requirements.element);
        const order=[...new Set([requiredLeader,streams[0],weakLeader,...leaders.values(),...streams].filter(Boolean))];
        let more=true;
        while(more && (!quickSearch || quickEvaluations<quickLimit && quickTurns<quickLimit*3+4 && !shouldStop())){
          more=false;
          for(const stream of order){
            if(stream.next>=stream.turns.length)continue;
            more=true;consider(stream.skill,stream.turns[stream.next++]);
          }
        }
      }else{
        for(const skill of active)for(const turn of turnsFor(prepared,skill))consider(skill,turn);
      }
      if(!quickSearch){
      if(options.jointOptimization && !prepared.fixed){
        jointPhase=true;
        const recipes=[],seenRecipes=new Set();
        for(const result of results.slice().sort(compareLoadouts)){
          const key=JSON.stringify([result.skillId,result.recipeSteps.filter(step=>!step.nativeRepeat).map(step=>[step.skillId,step.depth])]);
          if(seenRecipes.has(key))continue;
          recipes.push(result);seenRecipes.add(key);
          if(recipes.length===3)break;
        }
        // Give leading complete recipes a fresh bounded refinement allowance after broad action comparisons.
        for(const result of recipes){if(jointAbilityBudget===undefined)jointAttempts=0;consider(indexes.skills.get(result.skillId),result.turn,resultPackages.get(result));}
      }
      // The sampled seed for each advanced recipe competes independently of the full passive
      // refinement already spent on ordinary attacks. Explicit tight budgets still cap the entire call.
      const beginFamily=()=>{
        if(options.jointOptimization && !prepared.fixed && jointAbilityBudget===undefined){
          jointPhase=false;advancedFamily=true;jointAttempts=0;
        }
      };
      beginFamily();
      // Preserve repeated baselines, then test at most four mixed recipes from damage/stagger/MP leaders.
      const bestBySkill=new Map();
      for(const result of results){const current=bestBySkill.get(result.skillId);if(!current || compareLoadouts(result,current)<0)bestBySkill.set(result.skillId,result);}
      const baseline=[...bestBySkill.values()];
      const shortlist=unique([
        ...baseline.slice().sort((a,b)=>b.score-a.score).slice(0,1).map(r=>r.skillId),
        ...baseline.slice().sort((a,b)=>b.damage/b.actionCount-a.damage/a.actionCount).slice(0,1).map(r=>r.skillId),
        ...baseline.slice().sort((a,b)=>b.breakDamage/b.actionCount-a.breakDamage/a.actionCount).slice(0,1).map(r=>r.skillId),
        ...baseline.slice().sort((a,b)=>number(indexes.skills.get(a.skillId)?.cost)-number(indexes.skills.get(b.skillId)?.cost)).slice(0,1).map(r=>r.skillId),
        ...baseline.slice().sort((a,b)=>b.score-a.score).map(r=>r.skillId)
      ]).slice(0,4);
      const leafProxy=new Map();
      // These order mixed candidates; their actual command provenance is scored on the complete recipe.
      const proxyKey=leaf=>{const {hierarchySkills,queuedCommandId,commandId,initialCommandId,parentActionId,...context}=leaf.context || {};return `${leaf.skillId}:${JSON.stringify(context)}`;};
      for(const result of results)for(const [index,leaf] of result.turn.leaves.entries()){
        const key=proxyKey(leaf);
        const hits=result.hits.filter(hit=>number(hit.actionIndex)===index);
        const score=goalScore({damage:hits.reduce((sum,hit)=>sum+hit.damage,0),breakDamage:hits.reduce((sum,hit)=>sum+hit.breakDamage,0)});
        if(!leafProxy.has(key) || score>leafProxy.get(key).score)leafProxy.set(key,{hits,score});
      }
      const mixed=[];
      for(const first of shortlist)for(const second of shortlist){
        if(first===second)continue;
        const skill=indexes.skills.get(first),base=bestBySkill.get(first);
        for(const turn of turnsFor(prepared,skill,indexes.skills.get(second))){
          report?.('mixed commands',mixed.length);
          const hits=turn.leaves.flatMap((leaf,index)=>{
            const sample=leafProxy.get(proxyKey(leaf));
            return (sample?.hits || []).map(hit=>({...hit,actionIndex:index}));
          });
          if(!hits.length)continue;
          const proxy=simulateFight([{id:characterId,agility:base.stats.Agility,damage:hits.reduce((sum,hit)=>sum+hit.damage,0),
            brokenDamage:hits.reduce((sum,hit)=>sum+hit.brokenDamage,0),breakDamage:hits.reduce((sum,hit)=>sum+hit.breakDamage,0),
            hits,limit:base.limit,availableMp:base.availableMp,turnMp:turn.mp}],Infinity,undefined,report);
          const approx=goalScore({damage:proxy.damage,breakDamage:proxy.breakDamage,gauge:proxy.gauge[characterId]});
          mixed.push({skill,turn,approx});
        }
      }
      const chosen=new Set();
      let successfulMixed=0;
      // Reuse already calculated hit records; invalid AP/slot mixtures do not spend a successful candidate slot.
      for(const entry of mixed.sort((a,b)=>b.approx-a.approx || a.turn.mp-b.turn.mp)){
        if(successfulMixed>=4)break;
        const key=entry.turn.steps.map(step=>`${step.skillId}@${step.depth}`).join(',');
        if(chosen.has(key))continue;
        chosen.add(key);
        const before=results.length;
        consider(entry.skill,entry.turn);
        if(results.length>before)successfulMixed++;
      }
      beginFamily();
      for(const id of shortlist){const skill=indexes.skills.get(id);for(const turn of setupTurnsFor(prepared,skill))consider(skill,turn);}

      beginFamily();
      const stateSkills=unique([...shortlist,...[406050,406070].filter(id=>bestBySkill.has(id))]);
      const stateFamilies=new Map();
      for(const id of stateSkills){
        const skill=indexes.skills.get(id);
        for(const turn of stateTurnsFor(prepared,skill,bestBySkill)){
          if(!stateFamilies.has(turn.statePolicyKind))stateFamilies.set(turn.statePolicyKind,[]);
          stateFamilies.get(turn.statePolicyKind).push({skill,turn});
        }
      }
      let statePolicies=0;
      // Try each native state family before spending the remaining budget on alternative skills in that family.
      while(statePolicies<8 && [...stateFamilies.values()].some(queue=>queue.length)){
        for(const queue of stateFamilies.values()){
          if(statePolicies>=8)break;
          while(queue.length){
            const {skill,turn}=queue.shift(),before=results.length;
            consider(skill,turn);
            if(results.length>before){statePolicies++;break;}
          }
        }
      }

      beginFamily();
      for(const {skill,turn} of reactionTurnsFor(prepared,bestBySkill))consider(skill,turn);

      beginFamily();
      const luckPassives=[1511,1499].filter(id=>prepared.learned.includes(id));
      if(!prepared.fixed && luckPassives.length){
        const bases=results.slice().sort((a,b)=>b.score-a.score).slice(0,2);
        for(const base of bases)for(let mask=1;mask<(1<<luckPassives.length);mask++){
          const reservedIds=unique([...base.turn.reservedIds,...luckPassives.filter((_,i)=>mask&(1<<i))]);
          consider(indexes.skills.get(base.skillId),{...base.turn,reservedIds,reservedCost:equipCostOf(reservedIds)});
        }
      }

      beginFamily();
      // Phase-only abilities have zero value in a normal-turn surrogate; compare their legal packages explicitly.
      if(!prepared.fixed){
        const ranked=results.slice().sort((a,b)=>b.score-a.score),phaseBases=new Set([ranked[0]]);
        for(const ids of [[447800,447810],[447400,447410]])phaseBases.add(ranked.find(result=>result.turn.leaves.some(leaf=>ids.includes(leaf.skillId))));
        for(const base of [...phaseBases].filter(Boolean)){
          const ids=[1335,...(base.turn.leaves.some(leaf=>[447800,447810].includes(leaf.skillId))?[1361,1466]:[]),...(base.turn.leaves.some(leaf=>[447400,447410].includes(leaf.skillId))?[1436]:[])].filter(id=>prepared.learned.includes(id));
          for(let mask=1;mask<(1<<ids.length);mask++){
            const reservedIds=unique([...base.turn.reservedIds,...ids.filter((_,index)=>mask&(1<<index))]);
            consider(indexes.skills.get(base.skillId),{...base.turn,reservedIds,reservedCost:equipCostOf(reservedIds)});
          }
        }
      }

      beginFamily();
      const conditionalPassives=[...(prepared.limitMax>0?[1404]:[]),...(hasIncoming && (bossThreat?bossThreat.skills.some(move=>move.damageType==='Physic'):scenario.incomingType==='Physic')?[1334]:[])].filter(id=>prepared.learned.includes(id));
      if(!prepared.fixed && conditionalPassives.length)for(const base of results.slice().sort((a,b)=>b.score-a.score).slice(0,2)){
        for(const id of conditionalPassives){
          const optionalOpening=id===1404 && prepared.learned.includes(1004)?[[],[1004]]:[[]];
          for(const opening of optionalOpening){const reservedIds=unique([...base.turn.reservedIds,id,...opening]);consider(indexes.skills.get(base.skillId),{...base.turn,reservedIds,reservedCost:equipCostOf(reservedIds)});}
        }
      }

      beginFamily();
      // Retry the best turns with LB gauge passives reserved; they only pay off through Limit Bursts in the fight simulation.
      // Each learned tier competes on its actual AP/slot cost; the strongest tier may not fit.
      const charges=LB_CHARGE_IDS.filter(id=>prepared.learned.includes(id)),extras=LB_EXTRA_IDS.filter(id=>prepared.learned.includes(id));
      if(!prepared.fixed && (prepared.limits.length || (goals.has('limit') && prepared.limitMax>0)) && charges.length+extras.length){
        const sets=[];
        for(const charge of [null,...charges])for(let mask=0;mask<(1<<extras.length);mask++){
          const ids=[...(charge?[charge]:[]),...extras.filter((_,i)=>mask&(1<<i))];
          if(ids.length)sets.push(ids);
        }
        for(const base of results.slice().sort((a,b)=>b.score-a.score).slice(0,1))for(const ids of sets){
          const reservedIds=unique([...base.turn.reservedIds,...ids]);
          consider(indexes.skills.get(base.skillId),{...base.turn,reservedIds,reservedCost:equipCostOf(reservedIds)});
        }
      }
      }
      }
      if((!results.length || actionSearch) && !actionId && !refineEvaluation && !fixedRoute){
        // Some fixed or resource-limited loadouts only have an ally command. The empty ordinary step list
        // neither pays for a heal on a healthy ally nor invents a basic attack. Party policies pay on use.
        const fallbackIds=roleFallbackIds();
        if(quickSearch && (goals.has('healing') || goals.has('protection'))){
          const preferred=new Set([...(goals.has('healing')?prepared.healSkills:[]),...(goals.has('protection')?prepared.protectSkills:[])].map(skill=>skill.id));
          fallbackIds.sort((a,b)=>Number(preferred.has(b))-Number(preferred.has(a)));
        }
        for(const id of fallbackIds){
          if(quickSearch && shouldStop())break;
          const support=indexes.skills.get(id),leaf={kind:'support',skillId:id,actionIndex:0,context:{},paymentSuppressed:true};
          const turn={roleStandby:true,recipeLabel:'Stand by for '+support.name,actions:0,mp:0,reservedIds:[],reservedCost:0,wrapperIds:[],
            leaves:[leaf],steps:[],context:{}};
          if(actionSearch){
            checkPolicy();
            const before=results.length;
            scorePackage(support,turn,passivePackage(prepared,visionId,support,equipment,freeIds,turn,locked));
            recordPolicy(before);
          }else scorePackage(support,turn,passivePackage(prepared,visionId,support,equipment,freeIds,turn,locked,shouldStop,quickSearch));
        }
      }
      if(actionSearch && excludedRepeats.size)actionSearch.excludedPolicies=[...excludedRepeats];
      if(!results.length)return {valid:false,score:-Infinity,reason:failedRequirements.size?
        `No fully evaluated build met the selected requirements: ${[...failedRequirements].join(', ')}.`:
        'No supported, affordable, legally learned ordinary attack or ally command.'};
      // Equal selected goals use the secondary damage comparison, then lower AP and fewer slots.
      const stableIds=result=>JSON.stringify([result.skillId,...result.equippedSkillIds.slice().sort((a,b)=>a-b),result.recipeSteps?.map(step=>step.skillId)]);
      const compareResult=(a,b)=>compareLoadouts(a,b) || stableIds(a).localeCompare(stableIds(b));
      let best=results.sort(compareResult)[0];
      if(quickSearch && !fixedRoute){
        const full=[];
        const seen=new Set();
        for(const candidate of results){
          const key=JSON.stringify([candidate.skillId,candidate.recipeLabel,candidate.recipeSteps?.map(step=>[step.skillId,step.depth]),candidate.equippedSkillIds]);
          if(seen.has(key))continue;
          seen.add(key);
          const exact=evaluate({characterId,visionId,equipment,lockedSkillIds,supportRoles,fixedActionId, fixedRoute:candidate});
          if(exact.valid){if(resultPackages.has(candidate))resultPackages.set(exact,resultPackages.get(candidate));full.push(exact);}
          if(seen.size>=(full.length?4:16) || shouldStop())break;
        }
        if(!full.length)return {valid:false,score:-Infinity,reason:'The shortlisted routes did not satisfy the requirements across all modeled fight samples.'};
        best=full.sort(compareResult)[0];best.quickVerifiedCandidates=full.length;
      }
      if(refineEvaluation && !quickSearch && jointAbilityBudget===undefined){
        // Ability changes can make a previously unaffordable action the stronger complete build.
        const fixed=evaluate({characterId,visionId,equipment,equippedSkillIds:best.equippedSkillIds,lockedSkillIds,supportRoles,fixedActionId});
        if(fixed.valid && compareResult(fixed,best)<0){
          results.push(fixed);jointAttempts=0;
          consider(indexes.skills.get(fixed.skillId),fixed.turn,{equippedIds:fixed.equippedSkillIds.filter(id=>id!==fixed.skillId && !fixed.turn.reservedIds.includes(id))});
          best=results.sort(compareResult)[0];
        }
      }
      if(quickSearch && !fixedRoute){best.searchTruncated=true;best.quickAbilityEvaluations=quickEvaluations;}
      if(options.jointOptimization && !prepared.fixed){best.jointAbilityEvaluations=jointEvaluations;best.jointSearchTruncated=jointTruncated || !!quickSearch;
        const tried=passiveCoverage.get(recipeKey(indexes.skills.get(best.skillId),best.turn)) || new Set();
        const omitted=eligibleSources.filter(id=>!tried.has(id));
        best.jointPassiveCoverage={eligibleIds:eligibleSources,triedIds:[...tried].sort((a,b)=>a-b),omittedIds:omitted,complete:omitted.length===0};
        if(jointTruncated)best.warnings.push('Joint ability search reached its bound; this is the best fully scored combination visited.');}
      best.warnings=[...new Set([...best.warnings,...excludedRepeats])];
      if(options.partySize>1 && !prepared.fixed && !refineEvaluation && !shouldStop()){
        const wanted=(options.minHealers>0 || goals.has('healing')?1:0) | (options.minProtectors>0 || goals.has('protection')?2:0);
        const mask=e=>(e.canHeal?1:0) | (e.canProtect?2:0);
        if(wanted && (mask(best)&wanted)!==wanted){
          const roleBySkill=new Map();
          for(const [bit,skills] of [[1,prepared.healSkills],[2,prepared.protectSkills]])for(const s of skills)if(wanted&bit)
            roleBySkill.set(s.id,(roleBySkill.get(s.id) || 0)|bit);
          const sources=unique([...prepared.learn.learnedActiveIds,...prepared.learn.masterSkillIds]).map(id=>{
            const grants=indexes.masterSkills.get(id)?.grants?.activeIds || [id];
            return {id,roles:grants.reduce((roles,skillId)=>roles|(roleBySkill.get(skillId) || 0),0)};
          }).filter(row=>row.roles).sort((a,b)=>equipCostOf([a.id])-equipCostOf([b.id]) || a.id-b.id);
          // Reserve ordinary slots and Spirit grants before optional damage passives. Keep the unrestricted incumbent.
          const alternatives=new Map(),freeRoles=[...prepared.free].reduce((roles,id)=>roles|(roleBySkill.get(id) || 0),0);
          const record=candidate=>{
            const signature=mask(candidate)&wanted;
            if(!(signature&~mask(best)) || alternatives.has(signature) && compareResult(candidate,alternatives.get(signature))>=0)return;
            alternatives.set(signature,candidate);
          };
          if(!quickSearch)for(const candidate of results)record(candidate);
          const tries=new Set();
          for(const need of [wanted,1,2].filter(need=>(wanted&need)===need && (mask(best)&need)!==need)){
            if(shouldStop() || [...alternatives.keys()].some(roles=>(roles&need)===need))continue;
            const needed=need&~freeRoles;
            const sets=sources.filter(s=>(s.roles&needed)===needed).map(s=>[s.id]);
            if(needed===3)for(const heal of sources.filter(s=>s.roles===1).slice(0,2))
              for(const guard of sources.filter(s=>s.roles===2).slice(0,2))sets.push([heal.id,guard.id]);
            sets.sort((a,b)=>equipCostOf(a)-equipCostOf(b) || a.length-b.length);
            const simple=results.find(r=>r.turn.leaves.length===1 && !r.turn.wrapperIds?.length && (best.turn.leaves.length>1 || r.skillId!==best.skillId));
            const routes=simple?[best,simple]:[best];
            for(const ids of sets.slice(0,3))for(const base of routes){
              const key=JSON.stringify([base.skillId,base.recipeLabel,ids]);if(tries.has(key) || shouldStop())continue;tries.add(key);
              const skill=indexes.skills.get(base.skillId),seedPkg=resultPackages.get(base) || {equippedIds:(base.equippedSkillIds || []).filter(id=>id!==base.skillId && !base.turn?.reservedIds?.includes(id))};
              const state={visited:0,evaluated:0,limit:Math.max(4,(seedPkg.equippedIds?.length || 0)+2),visitLimit:64,refine:true,preferMinimalDrop:true,scores:new Map(),shouldStop};
              const packages=jointAbilityPackages(prepared,skill,base.turn,equipment,freeIds,unique([...locked,...ids]),seedPkg,state);
              for(const pkg of packages){
                const before=results.length;scorePackage(skill,base.turn,pkg);
                if(results.length===before)continue;
                let candidate=results.pop();
                state.scores.set(pkg.equippedIds.join(','),candidate.score);
                if(quickSearch && (mask(candidate)&need)===need)
                  candidate=evaluate({characterId,visionId,equipment,lockedSkillIds,fixedActionId,fixedRoute:candidate});
                if(candidate.valid && (!quickSearch || (mask(candidate)&need)===need))record(candidate);
              }
              if([...alternatives.keys()].some(roles=>(roles&need)===need))break;
            }
          }
          if(alternatives.size)best.roleAlternatives=[...alternatives.values()];
        }
        if(requestedStatuses.size){
          const capabilities=e=>new Set((e.effectProviders || []).filter(source=>!source.blockedReason)
            .map(source=>[source.status,source.side,source.rootTarget,source.passiveId?'opening':'command'].join('/')));
          const present=capabilities(best),specialists=new Map();
          for(const candidate of results){
            if(candidate===best || !candidate.valid)continue;
            const covered=capabilities(candidate);
            if(![...covered].some(key=>!present.has(key)))continue;
            const key=[...covered].sort().join('|'),previous=specialists.get(key);
            if(!previous || compareResult(candidate,previous)<0)specialists.set(key,candidate);
          }
          const alternatives=best.roleAlternatives || [];
          for(const candidate of [...specialists.values()].sort(compareResult).slice(0,8)){
            if(shouldStop())break;
            const exact=quickSearch?evaluate({characterId,visionId,equipment,fixedActionId,fixedRoute:candidate}):candidate;
            if(exact.valid && !alternatives.includes(exact))alternatives.push(exact);
          }
          if(alternatives.length)best.roleAlternatives=alternatives;
        }
      }
      return best;
    }
    let unassumedPartyModel;
    function evaluateParty(members,{samples=Infinity,compareSupportPolicies=true,requestedOnly=false,onSearchProgress,recordTimeline=false,shouldStop=()=>false,replaySample=null,useRequestedPolicies=false,replayActionOverrides=null,replayPolicyFlags=null}={}){
      if(selectedEffects.length){
        unassumedPartyModel ??=createModel(catalog,snapshot,enemy,{...options,assumedEffects:[],mode:'party'});
        const actual=members.map(member=>({...member,evaluation:unassumedPartyModel.evaluate({
          characterId:member.characterId,visionId:member.visionId,equipment:member.equipment,equippedSkillIds:member.evaluation.equippedSkillIds,
          fixedActionId:member.fixedActionId})}));
        if(actual.some(member=>!member.evaluation.valid))return {valid:false,score:-Infinity,effectCoverage:[],effectCoverageFraction:null,
          reason:'A character preview could not be replayed without assumed effects.'};
        return unassumedPartyModel.evaluateParty(actual,{samples,compareSupportPolicies,requestedOnly,onSearchProgress,recordTimeline,shouldStop,replaySample,useRequestedPolicies,replayActionOverrides,replayPolicyFlags});
      }
      const report=progressReporter(onSearchProgress);
      // A supplied numeric member preview can have no replay of its own. A copied owner's commands
      // would charge the wrong character and replace the preview's explicitly supplied damage.
      members=members.map(member=>{
        const e=member.evaluation,belongs=plan=>!plan?.characterId || plan.characterId===member.characterId;
        if(belongs(e.actionPlan) && belongs(e.fallbackActionPlan))return member;
        return {...member,evaluation:{...e,actionPlan:belongs(e.actionPlan)?e.actionPlan:null,
          fallbackActionPlan:belongs(e.fallbackActionPlan)?e.fallbackActionPlan:null}};
      });
      const baseline=members.reduce((sum,m)=>sum+m.evaluation.damage,0);
      const baselineBreak=members.reduce((sum,m)=>sum+number(m.evaluation.breakDamage),0);
      const memberIds=members.map(m=>m.characterId);
      const partyPassives=new Map(members.map(({characterId,evaluation:e})=>[characterId,
        (e.actionPlan || e.fallbackActionPlan)?.passiveIds || unique([...(e.alwaysPassiveIds || []),...(e.passiveIds || [])])]));
      const requests=[...requestedByMember].flatMap(([characterId,statuses])=>statuses.map(status=>({characterId,status,providers:[]})));
      const requestedPolicies=new Map(),openingEffects=new Map();
      const keptCommand=id=>options.fixedBuilds?.[id]?.actionRoute || options.fixedBuilds?.[id]?.actionId;
      for(const caster of members){
        const e=caster.evaluation,kept=keptCommand(caster.characterId);
        const passives=unique([...(e.alwaysPassiveIds || []),...(e.passiveIds || [])]);
        for(const source of openingSources(passives,1)){
          if(source.side==='enemy' && (!statusAllowed(source.status,1,false) || source.random && scenario.enemyCount>1))continue;
          const provider={...source,characterId:caster.characterId};
          for(const recipient of source.side==='enemy'?memberIds:[caster.characterId]){
            if(!openingEffects.has(recipient))openingEffects.set(recipient,[]);
            openingEffects.get(recipient).push(provider);
          }
        }
        const phases=kept?[e.turn,...(e.turn?.rotationTurns || []),e.turn?.openingTurn,e.turn?.bonusTurn].filter(Boolean):[];
        const keptSkills=kept?new Set([e.skillId,...(e.skillIds || []),...phases.flatMap(phase=>
          [...(phase.leaves || []),...(phase.steps || [])].map(step=>step.skillId).concat(phase.reactionSkills || []))]):null;
        const finishSources=requests.length && e.finish?.supported?commandEffects(e.finish.skillId):[];
        for(const source of [...(e.effectProviders || []),...finishSources]){
          const affected=requests.filter(r=>r.status===source.status && (source.rootTarget!=='Self' || caster.characterId===r.characterId) &&
            memberIds.includes(r.characterId));
          if(!affected.length)continue;
          const provider={...source,characterId:caster.characterId};
          const finish=finishSources.includes(source);
          if(kept && source.skillId && !finish && !keptSkills.has(source.skillId))
            provider.blockedReason ||= 'Casting this skill would replace the selected command.';
          const command=indexes.skills.get(source.skillId);
          const eligible=affected.filter(request=>{
            const target=clean(command?.relation)==='Enemies'?enemy.passiveIds:partyPassives.get(request.characterId);
            const blocked=!provider.blockedReason && command && alwaysReflected(command,partyPassives.get(caster.characterId),target);
            request.providers.push(blocked?{...provider,blockedReason:reflectReason}:provider);
            return !blocked && !provider.blockedReason;
          });
          if(!eligible.length)continue;
          if(source.passiveId || finish)continue;
          // Actions in the kept rotation deliver their real packets when they resolve.
          // A standby support command still needs a recipient for its chosen skill.
          if(kept && !(e.turn?.roleStandby && source.skillId===e.skillId))continue;
          const targets=eligible.map(request=>request.characterId);
          const group=source.side==='enemy' || ['All','Group'].includes(source.rootTarget);
          const nativeAction=e.supportActions?.find(action=>action.skillId===source.skillId && action.effectId===source.effectId);
          const protection=e.roleActions?.find(action=>action.skillId===source.skillId && action.role==='protector');
          const recovery=e.roleActions?.find(action=>action.skillId===source.skillId && action.role==='healer');
          const policies=requestedPolicies.get(caster.characterId) || [];
          const action={...nativeAction,...source,role:'buff',statusKey:source.status,guards:protection?.guards,
            amount:recovery?.amount,hpPercent:recovery?.hpPercent};
          if(group)policies.push({...action,targetIds:memberIds,requestedFor:targets});
          else for(const id of targets)policies.push({...action,targetIds:[id],requestedFor:[id]});
          requestedPolicies.set(caster.characterId,policies);
        }
      }
      for(const policies of requestedPolicies.values())for(const action of policies){
        action.requestPackets=policies.filter(other=>other.skillId===action.skillId &&
          (other.rootTarget!=='Single' || other.side==='enemy' || other.targetIds[0]===action.targetIds[0])).flatMap(other=>
          requests.filter(request=>request.status===other.status && other.requestedFor.includes(request.characterId)).map(request=>({
            characterId:request.characterId,status:request.status,side:other.side,
            sourceCount:new Set(request.providers.filter(source=>!source.blockedReason).map(source=>source.characterId)).size})));
      }
      let damage=baseline,breakDamage=baselineBreak,supportDescription='',supportUsed=null,actionOverrides={};
      const proposals=new Map();
      const availableCasters=members.filter(member=>!keptCommand(member.characterId));
      const offer=(caster,slot,proposal)=>{
        const key=caster.characterId+':'+slot;
        if(!proposals.has(key))proposals.set(key,[]);
        proposals.get(key).push(proposal);
      };
      // Comparing a paid buff with its no-cast baseline uses the same live HP, MP and command
      // model on both sides, including for actors whose ordinary turn otherwise has a static fast path.
      const compareOptional=compareSupportPolicies && !requestedOnly;
      const canCompareTimedSupport=compareOptional && availableCasters.some(m=>(m.evaluation.supportActions || []).some(action=>
        action.effectId>0 && action.duration>0 && usefulOffensiveSupport(action)));
      const stopPartySimulation=Symbol('stop party simulation');
      const simulate=(overrides,orderRequested=true,multiSupport=true,earlyRefresh=true,timeline=false,sampleLimit=samples,allowStop=false,targetSample=replaySample)=>{
        const checkDeadline=allowStop?()=>{if(shouldStop())throw stopPartySimulation;}:undefined;
        return simulateFight(members.map(m=>{
        const override=overrides[m.characterId];
        const e=override?.supportedTurn?{...m.evaluation,supportSourceId:override.supportSourceId,supportedTurn:override.supportedTurn,supportedActionPlan:override.supportedActionPlan,supportedFinishContext:override.supportedFinishContext}:{...m.evaluation,...override};
        return {id:m.characterId,agility:e.baseAgility ?? e.stats.Agility,setupAgility:e.setupAgility,skillId:e.skillId,wrapperIds:e.turn?.wrapperIds || [],damage:e.damage,brokenDamage:e.brokenDamage,breakDamage:number(e.breakDamage),hits:e.hits,limit:e.limit,availableMp:e.availableMp,turnMp:e.turnMp,setupLimit:e.setupLimit,setupDuration:e.turn?.setupDuration,actionPlan:e.actionPlan,fallbackActionPlan:e.fallbackActionPlan,finish:e.finish,bonusLimit:e.bonusLimit,supportedActionPlan:e.supportedActionPlan,supportedFinishContext:e.supportedFinishContext,
          passiveIds:unique([...(e.alwaysPassiveIds || []),...(e.passiveIds || [])]),passiveIdOccurrences:e.passiveIdOccurrences,supportSourceId:e.supportSourceId,supportedTurn:e.supportedTurn,
          rolePolicy:orderRequested && requestedPolicies.has(m.characterId)?[...requestedPolicies.get(m.characterId),...(e.rolePolicy || [])]:e.rolePolicy,
          requestedStatuses:requestedByMember.get(m.characterId),openingEffects:openingEffects.get(m.characterId),
          supportSelectorIds:keptCommand(m.characterId)?[]:e.supportSelectorIds,
          supportAttackId:e.skillId,supportActionGrants:e.supportActionGrants,multiSupport:multiSupport && e.multiSupport!==false,earlyRefresh,
          projectSupportTurn:turn=>{
            const prepared=prep(m.characterId,m.visionId,false,e.equippedSkillIds);
            return commandTurn(turn,prepared,m.equipment || prepared.saved.equipment,{freeActiveIds:[],equippedIds:e.equippedSkillIds || [],reservedIds:[]},turn.steps[0].skillId);
          },
          ...(canCompareTimedSupport || requests.length || replayPolicyFlags?.forceActionPlan?{actionPlan:e.actionPlan || e.fallbackActionPlan}:{})};
        }),sampleLimit,checkDeadline,report,timeline,targetSample);
      };
      const coverageOf=(f,request)=>{
        const row=f.effectWindows.get(request.characterId+'/'+request.status);
        // Missed normal turns (including a knockout) cannot satisfy a before-action requirement.
        return (row?.covered || 0)/(f.initiativeSamples*scenario.rounds);
      };
      const coverageFraction=f=>requests.length?requests.reduce((sum,request)=>sum+coverageOf(f,request),0)/requests.length:null;
      const allyTotalHp=Math.max(1,members.reduce((sum,m)=>sum+number(m.evaluation.stats?.MaxHitPoint),0));
      const fightHealedShare=f=>{
        let healed=0;
        for(const events of Object.values(f.resourceEvents || {}))for(const event of events){
          if(event.kind==='ally-heal')for(const target of event.targets || [])healed+=Math.max(0,number(target.healed));
          else if(event.kind==='finish-heal')healed+=Math.max(0,number(event.effectiveHealing));
        }
        return healed/(allyTotalHp*scenario.rounds);
      };
      const fightProtectedShare=f=>{
        let prevented=0;
        for(const events of Object.values(f.resourceEvents || {}))for(const event of events){
          if(event.kind==='incoming' && event.guardEffects?.length && event.guardFactor>0 && event.guardFactor<1){
            prevented+=Math.max(0,number(event.damage)/event.guardFactor-number(event.damage));
          }
        }
        return prevented/(allyTotalHp*scenario.rounds);
      };
      const defenseScoreFor=f=>members.reduce((sum,m)=>{
        const e=m.evaluation,hp=e.actionPlan || e.fallbackActionPlan?number(f.remainingHp[m.characterId],e.stats.MaxHitPoint):number(e.stats.MaxHitPoint);
        if(bossThreat?.skills.length)return sum+f.bossDurability[m.characterId];
        return sum+(hp>0?hp*.01+defenseSum(e.stats,e.passiveAnalysis?.modifiers)*.5:-(1-number(f.survivalProgress[m.characterId]))*enemyHp);
      },0);
      let baselineFightDamage=0,screenBaselineDamage=0,screeningActive=false;
      const fightScore=(f,offensive=true)=>goalScore({damage:f.damage,breakDamage:f.breakDamage,durability:defenseScoreFor(f),gauge:members.reduce((sum,m)=>sum+number(f.gauge[m.characterId]),0)/Math.max(1,members.length)})+
        (offensive && goals.has('support') && !goals.has('damage')?Math.max(0,f.damage-(screeningActive?screenBaselineDamage:baselineFightDamage))/enemyHp:0)+
        (goals.has('healing')?fightHealedShare(f):0)+(goals.has('protection')?fightProtectedShare(f):0);
      if(!compareSupportPolicies && (replayActionOverrides || useRequestedPolicies || replayPolicyFlags || Number.isInteger(replaySample))){
        const flags=replayPolicyFlags || {};
        const orderReq=flags.orderRequested ?? (!!useRequestedPolicies && requestedPolicies.size>0);
        const multiSup=flags.multiSupport ?? true;
        const earlyRef=flags.earlyRefresh ?? true;
        const fight=simulate(replayActionOverrides || {},orderReq,multiSup,earlyRef,recordTimeline,samples,false,replaySample);
        return {timeline:fight.timeline,damage:fight.damage,breakDamage:fight.breakDamage};
      }
      const canFundSupport=(evaluation,cost)=>{
        const maxMp=number(evaluation.stats?.MaxMagicPoint,evaluation.availableMp),gains=mpRecoveryEntries(evaluation.passiveIdOccurrences || evaluation.passiveIds);
        let mp=number(evaluation.availableMp);
        for(let round=0;round<scenario.rounds;round++){
          for(const gain of gains)mp=Math.min(maxMp,mp+D.mpRecoveryAmount(maxMp,gain.value,gain.ratio));
          if(mp<cost)return false;mp-=cost;
        }
        return true;
      };
      // Call replaces the normal command; the selected ally's paid additional turn is queued by the native phase model.
      for(const caster of (compareOptional?availableCasters:[]))for(const action of caster.evaluation.supportActions || []){
        if(action.kind!=='bonusPhase' || action.skillId!==401140)continue;
        const source=caster.evaluation,original=source.actionPlan || source.fallbackActionPlan;
        if(!original?.turn)continue;
        for(const target of members.filter(member=>member!==caster)){
          const targetPlan=target.evaluation.actionPlan || target.evaluation.fallbackActionPlan;
          if(!targetPlan || number(targetPlan.maxHp)<=0)continue;
          const context={friendlyTargetId:target.characterId},mpCost=number(action.mpCost,number(indexes.skills.get(action.skillId)?.cost));
          const leaf={skillId:action.skillId,kind:'support',context,mpCost,actionIndex:0};
          const callTurn={leaves:[leaf],steps:[{...leaf,depth:0}],mp:mpCost,recipeLabel:`${action.name} → ${indexes.characters.get(target.characterId)?.name || target.characterId}`};
          const callPlan={...original,turn:callTurn,openingTurn:undefined,rotationTurns:undefined,luckPolicy:undefined,bonusTurn:original.turn};
          const overrides={[caster.characterId]:{skillId:action.skillId,skillIds:[action.skillId],damage:0,damageMin:0,damageMax:0,brokenDamage:0,breakDamage:0,hits:[],
            turnMp:mpCost,actionCount:1,multiActionId:null,magicBoost:false,limit:source.limit?{...source.limit,options:[]}:null,bonusLimit:source.bonusLimit || source.limit,
            setupLimit:null,turn:callTurn,actionPlan:callPlan,recipeLabel:callTurn.recipeLabel,recipeSteps:callTurn.steps,
            leafResults:[{skillId:action.skillId,kind:'support',context,mpCost,damage:0,breakDamage:0,common:{}}],
            actionDescription:`Uses ${action.name} instead of its normal attack; ${indexes.characters.get(target.characterId)?.name || target.characterId} may take one paid additional participation after normal actors finish.`}};
          offer(caster,'offense',{overrides,delta:-source.damage,breakDelta:-number(source.breakDamage),
            used:{characterId:caster.characterId,skillId:action.skillId,kind:'bonusPhase',targetIds:[target.characterId]},
            description:`${indexes.characters.get(caster.characterId)?.name || caster.characterId} uses ${action.name} on ${indexes.characters.get(target.characterId)?.name || target.characterId}. It costs ${mpCost} MP each normal turn; the recipient pays its own additional action cost. Duplicate grants do not add another participation.`});
        }
      }
      // A support action replaces its caster's attack. No free pre-buff or off-turn setup.
      for(const caster of availableCasters){
        if(!compareOptional || !goals.has('damage') && !goals.has('support'))break;
        for(const action of caster.evaluation.supportActions || []){
          if(!['damagePercent','statPercent'].includes(action.kind) || clean(action.rootTarget)==='Self' || clean(action.bundleTarget)==='Self')continue;
          if(isAttack(indexes.skills.get(action.skillId)))continue;
          const supportMp=number(action.mpCost,number(indexes.skills.get(action.skillId)?.cost));
          const timed=action.effectId && action.duration>0 && clean(indexes.effects.get(action.effectId)?.proceedTiming)==='BeginTurn';
          if(action.effectId>0 && !usefulOffensiveSupport(action))continue;
          if(!timed && !canFundSupport(caster.evaluation,supportMp))continue;
          const command=indexes.skills.get(action.skillId);
          if(action.rootRelation==='Enemies' && alwaysReflected(command,partyPassives.get(caster.characterId),enemy.passiveIds))continue;
          const recipients=members.filter(m=>m!==caster && (action.rootRelation==='Enemies' ||
            !alwaysReflected(command,partyPassives.get(caster.characterId),partyPassives.get(m.characterId))));
          if(!recipients.length)continue;
          if(!timed && action.kind==='statPercent' && (action.rootRelation!=='Enemies' || !['Defence','Mind'].includes(action.parameter)))continue;
          const groups=action.rootRelation==='Enemies' || /All|Multi|Group/.test(action.rootTarget)?[recipients]:recipients.map(m=>[m]);
          for(const targets of groups){
            const targetIds=targets.map(m=>m.characterId);
            if(timed){
              const original=caster.evaluation.actionPlan || caster.evaluation.fallbackActionPlan;
              if(!original)continue;
              // Enemy-targeted statuses apply to every attacker. Friendly groups include their caster.
              const affected=action.rootRelation==='Enemies' || /All|Multi|Group/.test(action.rootTarget)?members.map(m=>m.characterId):targetIds;
              const cleanedStatus=clean(action.status);
              const statusKey=cleanedStatus && cleanedStatus!=='None'?cleanedStatus:action.effectId;
              const policy={...action,role:'buff',targetIds:affected,statusKey,mpCost:supportMp};
              const description=`${indexes.characters.get(caster.characterId)?.name || caster.characterId} casts ${action.name} when its ${action.duration}-turn effect needs refreshing and otherwise uses the selected attack.`;
              offer(caster,'offense',{overrides:{[caster.characterId]:{actionPlan:original,rolePolicy:[policy],actionDescription:description}},
                used:{characterId:caster.characterId,skillId:action.skillId,targetIds,kind:'buff'},description});
              continue;
            }
            let next=baseline-caster.evaluation.damage;
            let nextBreak=baselineBreak-number(caster.evaluation.breakDamage);
            const casterEvaluation=caster.evaluation;
            const supportTurn={leaves:[{skillId:action.skillId,kind:'support',context:{},mpCost:supportMp,actionIndex:0}],steps:[{skillId:action.skillId,kind:'support',context:{},mpCost:supportMp,depth:0}],mp:supportMp,recipeLabel:action.name};
            const supportPlan=hasIncoming || casterEvaluation.actionPlan?{bossDefense:casterEvaluation.fallbackActionPlan?.bossDefense,turn:supportTurn,bonusTurn:casterEvaluation.turn,characterId:caster.characterId,
              equipment:caster.equipment || savedById.get(caster.characterId)?.equipment,
              passiveIds:unique([...(casterEvaluation.alwaysPassiveIds || []),...(casterEvaluation.passiveIds || []),...(casterEvaluation.actionPlan?.passiveIds || [])]),
              passiveIdOccurrences:casterEvaluation.passiveIdOccurrences,
              maxHp:number(casterEvaluation.stats.MaxHitPoint),maxMp:number(casterEvaluation.stats.MaxMagicPoint ?? casterEvaluation.availableMp)}:null;
            const overrides={[caster.characterId]:{skillId:action.skillId,damage:0,damageMin:0,damageMax:0,brokenDamage:0,breakDamage:0,hits:[],turnMp:supportMp,actionCount:1,multiActionId:null,magicBoost:false,limit:casterEvaluation.limit?{...casterEvaluation.limit,options:[]}:null,bonusLimit:casterEvaluation.limit,setupLimit:null,turn:supportPlan?supportTurn:null,actionPlan:supportPlan,recipeLabel:action.name,actionDescription:'Recasts a support action each round instead of attacking.'}};
            for(const target of targets){
              const evaluation=target.evaluation,skill=indexes.skills.get(evaluation.skillId);
              if((action.tests || []).some(test=>test.key!=='skill.dmgType'))continue;
              const context=action.kind==='damagePercent'?{additionalDamagePercent:action.value}:
                {targetStatPercent:{parameter:action.parameter,value:action.value}};
              const passiveIds=unique([...(evaluation.alwaysPassiveIds || []),...(evaluation.passiveIds || [])]);
              const equipment=target.equipment || savedById.get(target.characterId)?.equipment;
              const leaves=evaluation.turn?.leaves || Array.from({length:number(evaluation.actionCount,1)},()=>({skillId:skill.id,context:evaluation.turn?.context || {}}));
              const supportContext=leaf=>{
                const selected=indexes.skills.get(leaf.skillId ?? skill.id);
                const existingIds=leaf.context?.activeEffectIds || [];
                const duplicate=existingIds.some(id=>id===action.effectId || (clean(indexes.effects.get(id)?.status)!=='None' && clean(indexes.effects.get(id)?.status)===clean(indexes.effects.get(action.effectId)?.status))) || (action.kind==='statPercent' && leaf.context?.targetStatPercent?.parameter===action.parameter);
                const matches=!duplicate && !(action.tests || []).some(test=>test.key==='skill.dmgType' && clean(selected.dmgType)!==clean(test.value)) &&
                  (action.kind!=='statPercent' || action.parameter===(clean(selected.calcType)==='Magic'?'Mind':'Defence'));
                return matches?context:{};
              };
              const revise=(leaf,isBroken)=>leaf.kind==='support'?{damage:0,damageMin:0,damageMax:0,breakDamage:0,hits:[]}:rollState(passiveIds,indexes.skills.get(leaf.skillId ?? skill.id),target.characterId,equipment,{...leaf.context,...supportContext(leaf),...(isBroken?{broken:true}:{}),passiveIdOccurrences:evaluation.passiveIdOccurrences});
              const revised=leaves.map(leaf=>revise(leaf,false));
              const broken=leaves.map(leaf=>revise(leaf,true));
              const sum=key=>revised.reduce((total,r)=>total+number(r[key]),0);
              const supportedTurn={damage:sum('damage'),damageMin:sum('damageMin'),damageMax:sum('damageMax'),brokenDamage:broken.reduce((total,r)=>total+r.damage,0),
                breakDamage:sum('breakDamage'),hits:revised.flatMap((r,i)=>combatHits(r,broken[i]).map(hit=>({...hit,actionIndex:i})))};
              next+=supportedTurn.damage-evaluation.damage;
              nextBreak+=supportedTurn.breakDamage-number(evaluation.breakDamage);
              const supportPhase=phase=>phase && ({...phase,leaves:phase.leaves.map(leaf=>({...leaf,context:{...leaf.context,...supportContext(leaf)}}))});
              const referencePlan=evaluation.actionPlan || evaluation.fallbackActionPlan;
              const supportedActionPlan=referencePlan?{...referencePlan,turn:supportPhase(evaluation.turn),bonusTurn:supportPhase(referencePlan.bonusTurn),openingTurn:supportPhase(referencePlan.openingTurn),rotationTurns:referencePlan.rotationTurns?.map(supportPhase),luckPolicy:referencePlan.luckPolicy?{...referencePlan.luckPolicy,generatorTurn:supportPhase(referencePlan.luckPolicy.generatorTurn),spenderTurn:supportPhase(referencePlan.luckPolicy.spenderTurn)}:undefined}:null;
              overrides[target.characterId]={...supportedTurn,skillId:skill.id,supportedTurn,supportedActionPlan,supportedFinishContext:evaluation.finish?.supported?supportContext({skillId:evaluation.finish.skillId,context:{}}):{},supportSourceId:caster.characterId,actionDescription:`Receives ${action.name} only when its caster acts earlier in the sampled round.`};
            }
            offer(caster,'offense',{overrides,delta:next-baseline,breakDelta:nextBreak-baselineBreak,
              used:{characterId:caster.characterId,skillId:action.skillId,targetIds},
              description:`${indexes.characters.get(caster.characterId)?.name || caster.characterId} uses ${action.name} for allies acting later in the round.`});
          }
        }
      }
      if(compareOptional && hasIncoming && members.length>1){
        for(const caster of availableCasters){
          const source=caster.evaluation,original=source.actionPlan || source.fallbackActionPlan;
          if(!original?.turn)continue;
          const policies={};
          for(const role of ['healer','protector']){
            const policy=(source.roleActions || []).filter(a=>a.role===role && (role==='healer' || a.guards?.length)).map(a=>{
              const other=source.roleActions.find(b=>b.skillId===a.skillId && a.role!==b.role);
              return other?{...other,...a}:a;
            });
            if(policy.length)policies[role]=policy;
          }
          if(policies.healer && policies.protector)policies.combined=[...policies.healer,...policies.protector];
          for(const [kind,policy] of Object.entries(policies)){
            const description=(indexes.characters.get(caster.characterId)?.name || caster.characterId)+
              (kind==='healer'?' heals a wounded party member.':kind==='protector'?' renews matching protection.':' chooses between healing and renewing protection.')+' Each cast replaces a normal action.';
            const scopes=policy.some(action=>!action.group)?[policy.map(action=>({...action,allyOnly:true})),policy]:[policy];
            for(const rolePolicy of scopes)offer(caster,'defense',{overrides:{[caster.characterId]:{actionPlan:original,rolePolicy}},
              used:{characterId:caster.characterId,kind,skillId:policy[0].skillId,targetIds:[]},description});
          }
        }
      }
      if(compareOptional && (goals.has('damage') || goals.has('stagger') || goals.has('support')))for(const caster of availableCasters){
        const e=caster.evaluation,original=e.actionPlan || e.fallbackActionPlan;
        if(!original)continue;
        const actions=[];
        for(const source of e.supportProviders || []){
          const skill=indexes.skills.get(source.skillId);
          if(!skill || source.side==='enemy' && (!canLandDuringFight(source.status) ||
            alwaysReflected(skill,partyPassives.get(caster.characterId),enemy.passiveIds)))continue;
          const group=source.side==='enemy' || ['Group','All'].includes(source.rootTarget);
          const possible=members.filter(m=>(source.rootTarget!=='Self' || m===caster) &&
            (source.side==='enemy' || !alwaysReflected(skill,partyPassives.get(caster.characterId),partyPassives.get(m.characterId))));
          const sets=group?[possible]:possible.map(m=>[m]);
          for(const set of sets){
            if(!set.length)continue;
            const targetIds=set.map(m=>m.characterId);
            const guards=e.roleActions?.find(action=>action.role==='protector' && action.skillId===source.skillId)?.guards;
            const action={...source,statusKey:source.status,role:'buff',mpCost:number(skill.cost),targetIds,guards};
            actions.push(action);
            if(source.offensiveSupport)continue;
            offer(caster,'offense',{overrides:{[caster.characterId]:{actionPlan:original,rolePolicy:[action]}},delta:0,breakDelta:0,
              used:{characterId:caster.characterId,skillId:skill.id,targetIds,kind:'buff'},description:`${indexes.characters.get(caster.characterId)?.name || caster.characterId} uses ${skill.name} while its effect is missing.`});
          }
        }
        if(actions.length>1 && (e.supportSelectorIds?.length || e.supportActionGrants?.length)){
          offer(caster,'offense',{overrides:{[caster.characterId]:{actionPlan:original,rolePolicy:actions}},delta:0,breakDelta:0,
            used:{characterId:caster.characterId,skillId:e.supportSelectorIds?.[0] || actions[0].skillId,targetIds:memberIds,kind:'opener'},
            description:`${indexes.characters.get(caster.characterId)?.name || caster.characterId} uses available support skills together and resumes the selected attack while their effects last.`});
        }
      }
      const selected=[];
      const compose=policies=>{
        const overrides={};
        for(const row of policies)for(const [id,policy] of Object.entries(row.overrides)){
          const previous=overrides[id] || {};
          const roles=[...(previous.rolePolicy || []),...(policy.rolePolicy || [])];
          overrides[id]={...previous,...policy,...(roles.length?{rolePolicy:roles}:{}),
            ...(previous.actionPlan && policy.rolePolicy?{actionPlan:previous.actionPlan}:{})};
        }
        return overrides;
      };
      // At most one normal action is consumed on each turn. Compare each caster's proposed
      // policy against the already accepted party, retaining independent and combined role choices.
      const hasPolicyAlternatives=proposals.size>0 ||
        (compareSupportPolicies && requestedPolicies.size>0 && (
          scenario.rounds>1 && members.some(m=>m.evaluation.supportActionGrants?.length) ||
          members.some(m=>m.evaluation.supportSelectorIds?.length)
        ));
      const screenSamples=compareSupportPolicies && samples>4 && hasPolicyAlternatives?4:samples;
      screeningActive=screenSamples<samples;
      let fightArgs=[{},false,true,true];
      let fight=simulate({},false,true,true,!compareSupportPolicies && !screeningActive && recordTimeline,screenSamples);
      screenBaselineDamage=fight.damage;
      baselineFightDamage=fight.damage;
      let baselineIsFull=!screeningActive;
      if(compareSupportPolicies && requestedPolicies.size){
        fightArgs=[{},true,true,true];
        fight=simulate(...fightArgs,false,screenSamples);
      }
      let bestCoverage=coverageFraction(fight),bestScore=fightScore(fight),bestOffensive=false,runnerUp=null;
      const betterResult=(candCov,candScore,candDmg,refCov,refScore,refDmg)=>
        candCov>refCov || candCov===refCov && (candScore>refScore || candScore===refScore && useDamageTieBreak && candDmg>refDmg);
      const considerRunnerUp=(candFight,args,overrides,selectedSnapshot,offensive,candCov,candScore)=>{
        if(!screeningActive)return;
        if(!runnerUp || betterResult(candCov,candScore,candFight.damage,runnerUp.coverage,runnerUp.score,runnerUp.damage)){
          runnerUp={args,overrides,selected:selectedSnapshot,offensive,coverage:candCov,score:candScore,damage:candFight.damage};
        }
      };
      let stoppedEarly=false;
      if(compareSupportPolicies && requestedPolicies.size && scenario.rounds>1 && members.some(m=>m.evaluation.supportActionGrants?.length)){
        try{
          const afterExpiry=simulate({},true,true,false,false,screenSamples,true),lateCoverage=coverageFraction(afterExpiry),lateScore=fightScore(afterExpiry);
          if(lateCoverage>bestCoverage || lateCoverage===bestCoverage && lateScore>=bestScore){
            considerRunnerUp(fight,fightArgs,actionOverrides,selected.slice(),bestOffensive,bestCoverage,bestScore);
            fight=afterExpiry;bestCoverage=lateCoverage;bestScore=lateScore;fightArgs=[{},true,true,false];
          }else{
            considerRunnerUp(afterExpiry,[{},true,true,false],actionOverrides,selected.slice(),false,lateCoverage,lateScore);
          }
        }catch(err){if(err!==stopPartySimulation)throw err;stoppedEarly=true;}
      }
      if(!stoppedEarly && compareSupportPolicies && requestedPolicies.size && members.some(m=>m.evaluation.supportSelectorIds?.length)){
        try{
          const single=simulate({},true,false,true,false,screenSamples,true),singleCoverage=coverageFraction(single),singleScore=fightScore(single);
          if(singleCoverage>bestCoverage || singleCoverage===bestCoverage && singleScore>=bestScore){
            considerRunnerUp(fight,fightArgs,actionOverrides,selected.slice(),bestOffensive,bestCoverage,bestScore);
            fight=single;bestCoverage=singleCoverage;bestScore=singleScore;fightArgs=[{},true,false,true];
          }else{
            considerRunnerUp(single,[{},true,false,true],actionOverrides,selected.slice(),false,singleCoverage,singleScore);
          }
        }catch(err){if(err!==stopPartySimulation)throw err;stoppedEarly=true;}
      }
      const policyTotal=report?[...proposals.values()].reduce((sum,choices)=>sum+choices.length,0):0;
      let policiesChecked=0;
      if(!stoppedEarly)for(const choices of proposals.values()){
        if(shouldStop()){stoppedEarly=true;break;}
        let best=null;
        try{
          for(const choice of choices){
            if(shouldStop()){stoppedEarly=true;break;}
            report?.('support policies',++policiesChecked,policyTotal);
            let proposal=choice,overrides=compose([...selected,choice]),candidate=simulate(overrides,true,true,true,false,screenSamples,true);
            const offensive=[...selected,choice].some(p=>!['healer','protector','combined'].includes(p.used.kind));
            const casterId=choice.used.characterId;
            if(choice.overrides[casterId]?.rolePolicy && candidate.supportOpeners.some(root=>root.characterId===casterId && root.wrapperIds.length)){
              const singlePolicy={...choice.overrides[casterId],multiSupport:false};
              const alternative={...choice,overrides:{...choice.overrides,[casterId]:singlePolicy}};
              const singles=compose([...selected,alternative]),single=simulate(singles,true,true,true,false,screenSamples,true);
              const singleCoverage=coverageFraction(single),wrappedCoverage=coverageFraction(candidate);
              if(singleCoverage>wrappedCoverage || singleCoverage===wrappedCoverage && fightScore(single,offensive)>=fightScore(candidate,offensive)){
                proposal=alternative;overrides=singles;candidate=single;
              }
            }
            const score=fightScore(candidate,offensive);
            const candidateCoverage=coverageFraction(candidate);
            if(betterResult(candidateCoverage,score,candidate.damage,bestCoverage,bestScore,fight.damage)){
              considerRunnerUp(fight,fightArgs,actionOverrides,[...selected,...(best?[best]:[])],bestOffensive,bestCoverage,bestScore);
              bestScore=score;bestCoverage=candidateCoverage;bestOffensive=offensive;best=proposal;fight=candidate;actionOverrides=overrides;fightArgs=[overrides,true,true,true];
            }else{
              considerRunnerUp(candidate,[overrides,true,true,true],overrides,[...selected,proposal],offensive,candidateCoverage,score);
            }
          }
        }catch(err){
          if(err!==stopPartySimulation)throw err;
          stoppedEarly=true;
        }
        if(best)selected.push(best);
        if(stoppedEarly)break;
      }
      if(screeningActive){
        screeningActive=false;
        if(goals.has('support') && !goals.has('damage') && !shouldStop()){
          baselineFightDamage=simulate({},false,true,true,false,samples).damage;
          baselineIsFull=true;
        }
        fight=simulate(...fightArgs,recordTimeline,samples);
        if(!selected.length && !requestedPolicies.size){
          baselineFightDamage=fight.damage;
          baselineIsFull=true;
        }
        if(runnerUp && !shouldStop()){
          try{
            const runnerFight=simulate(...runnerUp.args,false,samples,true);
            const winCov=coverageFraction(fight),runCov=coverageFraction(runnerFight);
            const winScore=fightScore(fight,bestOffensive),runScore=fightScore(runnerFight,runnerUp.offensive);
            if(betterResult(runCov,runScore,runnerFight.damage,winCov,winScore,fight.damage)){
              fight=recordTimeline?simulate(...runnerUp.args,true,samples):runnerFight;
              fightArgs=runnerUp.args;actionOverrides=runnerUp.overrides;selected.splice(0,selected.length,...runnerUp.selected);
            }
          }catch(err){if(err!==stopPartySimulation)throw err;}
        }
        if(!baselineIsFull && selected.some(row=>!['healer','protector','combined'].includes(row.used.kind)) && !shouldStop()){
          baselineFightDamage=simulate({},false,true,true,false,samples).damage;
        }
      }else if(recordTimeline && !fight.timeline){
        fight=simulate(...fightArgs,true,samples);
      }
      const supportPolicies=selected.map(row=>{
        const used=row.used;
        if(used.kind==='opener'){
          const turns=fight.supportOpeners.filter(turn=>turn.characterId===used.characterId && turn.actions.some(action=>action.support));
          if(!turns.length)return null;
          return {...used,skillId:turns[0].wrapperIds[0] || turns[0].actions[0].skillId,
            targetIds:unique(turns.flatMap(turn=>turn.actions.filter(a=>a.support).flatMap(a=>a.targetIds))),
            rounds:unique(turns.map(turn=>turn.round)),mpSpent:turns.reduce((sum,turn)=>sum+turn.mpSpent,0)};
        }
        if(!['healer','protector','combined'].includes(used.kind))return used;
        const casts=(fight.resourceEvents[used.characterId] || []).filter(e=>e.kind==='ally-heal' || e.kind==='ally-protection');
        return {...used,skillId:casts[0]?.skillId ?? used.skillId,targetIds:unique(casts.flatMap(e=>e.targets.map(t=>t.characterId)))};
      }).filter(Boolean);
      const descriptions=selected.map(row=>row.description);
      for(const [characterId,policies] of requestedPolicies){
        const casts=(fight.resourceEvents[characterId] || []).filter(event=>event.requested);
        for(const skillId of new Set(casts.map(event=>event.skillId))){
          const uses=casts.filter(event=>event.skillId===skillId),rounds=uses.map(event=>event.round);
          if(supportPolicies.some(policy=>policy.characterId===characterId && policy.skillId===skillId))continue;
          const mpSpent=uses.reduce((total,event)=>total+number(event.mpCost),0);
          const targetIds=unique(policies.filter(action=>action.skillId===skillId).flatMap(action=>action.requestedFor));
          supportPolicies.push({characterId,skillId,kind:'requested',targetIds,rounds,mpSpent});
          const caster=indexes.characters.get(characterId)?.name || characterId,skill=indexes.skills.get(skillId)?.name || skillId;
          descriptions.push(`In the displayed sample, ${caster} uses ${skill} in round${rounds.length===1?'':'s'} ${rounds.join(', ')} (${mpSpent} MP total).`);
        }
      }
      supportUsed=supportPolicies[0] || null;
      supportDescription=descriptions.join(' ');
      if(selected.length){
        const includesTimed=selected.some(row=>row.delta===undefined);
        damage=includesTimed?fight.damage:baseline+selected.reduce((n,row)=>n+row.delta,0);
        breakDamage=includesTimed?fight.breakDamage:baselineBreak+selected.reduce((n,row)=>n+row.breakDelta,0);
      }
      const roundDamage=damage,roundBreakDamage=breakDamage;
      damage=fight.damage;breakDamage=fight.breakDamage;
      const defenseScore=defenseScoreFor(fight);
      const gaugePerRound=members.reduce((sum,m)=>sum+number(fight.gauge[m.characterId]),0)/Math.max(1,members.length);
      const roleOptions={healer:null,protector:null};
      for(const member of members){
        const allies=members.filter(other=>other.characterId!==member.characterId && number(other.evaluation.stats?.MaxHitPoint)>0);
        if(!allies.length)continue;
        const allyHp=allies.reduce((sum,ally)=>sum+ally.evaluation.stats.MaxHitPoint,0);
        for(const action of member.evaluation.roleActions || []){
          const command=indexes.skills.get(action.skillId);
          const eligible=allies.filter(ally=>!alwaysReflected(command,partyPassives.get(member.characterId),partyPassives.get(ally.characterId)));
          if(!eligible.length)continue;
          const targets=action.group?eligible:[eligible.reduce((best,next)=>next.evaluation.stats.MaxHitPoint>best.evaluation.stats.MaxHitPoint?next:best)];
          const value=roleCapacity(action,targets.map(target=>target.evaluation.stats.MaxHitPoint));
          const share=action.role==='healer'?value/allyHp:value/(100*allies.length),prev=roleOptions[action.role];
          if(!prev || share>prev.share || share===prev.share && action.mpCost<prev.mpCost)
            roleOptions[action.role]={...action,characterId:member.characterId,targetIds:targets.map(target=>target.characterId),value,share};
        }
      }
      const healing=number(roleOptions.healer?.value),protection=number(roleOptions.protector?.value);
      const supportGain=supportPolicies.some(used=>!['healer','protector','combined'].includes(used.kind))?Math.max(0,damage-baselineFightDamage):0;
      const roleScore=(goals.has('healing')?number(roleOptions.healer?.share)+fightHealedShare(fight):0)+
        (goals.has('protection')?number(roleOptions.protector?.share)+fightProtectedShare(fight):0)+
        (goals.has('support') && !goals.has('damage')?supportGain/enemyHp:0);
      const score=goalScore({damage,breakDamage,gauge:gaugePerRound,durability:defenseScore})+roleScore;
      const effectCoverage=requests.map(({characterId,status,providers})=>{
        const window=fight.effectWindows.get(characterId+'/'+status),samples=fight.initiativeSamples;
        const coveredActions=number(window?.covered)/samples,lateActions=number(window?.late)/samples,totalActions=scenario.rounds;
        const usable=providers.filter(source=>!source.blockedReason);
        const state=coveredActions===totalActions?'covered':coveredActions>0?'partial':lateActions?'late':usable.length?'unmet':'unavailable';
        const reason=!memberIds.includes(characterId)?'The requested character is outside this party.':
          state==='covered'?'Active before every sampled normal action.':state==='partial'?'Active before some sampled normal actions.':
          state==='late'?'Applied after the recipient took its normal action.':
          !providers.length && effectOptions.get(status)?.selfOnly && options.fixedBuilds?.[characterId]?
            'This effect only affects its user. The kept build has no command or opening effect that supplies it.':
          !providers.length?'No equipped source on this party can supply this effect to the recipient.':
          !usable.length?providers[0].blockedReason:!compareSupportPolicies?'The starting formation was checked before searching support commands.':
          'The source could not deliver this effect before the recipient acted with the available actions and resources.';
        const roundCoverage=window?window.rounds.map(count=>count/samples):Array(totalActions).fill(0);
        return {characterId,status,state,coveredActions,totalActions,lateActions,roundCoverage,reason,providers:providers.map(({characterId,skillId,passiveId,blockedReason})=>({
          characterId,...(skillId?{skillId}:{passiveId}),...(blockedReason?{blockedReason}:{}),
          supplied:window?.sources.has([characterId,skillId || 0,passiveId || 0].join('/')) || false}))};
      });
      // Individual buff rates can come from different samples. Count complete setups at the same action.
      const completeSetupCoverage=Object.fromEntries([...fight.completeSetCounts].map(([id,counts])=>[id,counts.map(count=>count/fight.initiativeSamples)]));
      return {score,effectCoverage,completeSetupCoverage,effectCoverageFraction:coverageFraction(fight),damage,breakDamage,roundDamage,roundBreakDamage,healing,protection,supportGain,roleOptions,limitUses:fight.uses,gauge:fight.gauge,mpExhaustedRounds:fight.mpExhaustedRounds,remainingMp:fight.remainingMp,remainingHp:fight.remainingHp,survivalProgress:fight.survivalProgress,hpSpent:fight.hpSpent,resourceSkips:fight.resourceSkips,stateLeafResults:fight.stateLeafResults,resourceEvents:fight.resourceEvents,...(fight.timeline?{timeline:fight.timeline}:{}),remainingGoodLuck:fight.remainingGoodLuck,overclockCharges:fight.overclockCharges,overclockStates:fight.overclockStates,overheat:fight.overheat,demonForm:fight.demonForm,staggers:fight.staggers,firstStagger:fight.firstStagger,rounds:scenario.rounds,supportUsed,supportPolicies,supportDescription,actionOverrides,replayPolicyFlags:{orderRequested:fightArgs[1],multiSupport:fightArgs[2],earlyRefresh:fightArgs[3],forceActionPlan:canCompareTimedSupport || requests.length>0},supportSearchTruncated:!compareSupportPolicies,warnings:globalWarnings,
        supportOpeners:fight.supportOpeners,initiativeSamples:fight.initiativeSamples,gambleSamples:fight.gambleSamples,combatSamples:fight.combatSamples,extraActions:fight.extraActions,expectedExtraActions:fight.expectedExtraActions,finishUses:fight.finishUses || {},expectedFinishUses:fight.expectedFinishUses || {},finishCount:Object.values(fight.finishUses || {}).reduce((sum,uses)=>sum+uses.length,0),remainingGuards:fight.remainingGuards || {},phaseEvents:fight.phaseEvents,sampleKind:fight.sampleKind,representativeSample:fight.representativeSample,usesAreRepresentative:true,expectedLimitUses:fight.expectedLimitUses,
        tieBreakDamage:useDamageTieBreak?damage:0,baselineDamage:baseline,goals:[...goals],objectiveWeights:'Selected goals combine damage and offensive support gain relative to enemy HP, stagger relative to the stagger bar, LB gain relative to 100, and durability in enemy-HP units. Ally healing compares one cast with the other party members’ total maximum HP. Protection compares mitigation per ally.'};
    }
    function explainAbilities({characterId,visionId,equipment,evaluation},{quickSearch=false,onSearchProgress,shouldStop=()=>false}={}){
      const ids=evaluation.equippedSkillIds || [];
      const args={characterId,visionId,equipment,fixedRoute:evaluation};
      const fixed=quickSearch?evaluation:evaluate({...args,equippedSkillIds:ids});
      const reasons=[];
      for(const [index,id] of ids.entries()){
        if(quickSearch && shouldStop())break;
        onSearchProgress?.({stage:'abilities',checked:index+1,total:ids.length});
        const without=evaluate({...args,equippedSkillIds:ids.filter(other=>other!==id)});
        const metrics=without.valid?{valid:true,damage:without.fightDamage,stagger:without.fightBreakDamage,score:without.score}: {valid:false,reason:without.reason};
        reasons.push({id,cost:equipCostOf([id]),without:metrics,
          damageDelta:fixed.valid && without.valid?fixed.fightDamage-without.fightDamage:null,
          staggerDelta:fixed.valid && without.valid?fixed.fightBreakDamage-without.fightBreakDamage:null,
          hpDelta:fixed.valid && without.valid?fixed.remainingHp-without.remainingHp:null,
          gaugeDelta:fixed.valid && without.valid?(fixed.gaugePerRound ?? 0)-(without.gaugePerRound ?? 0):null,
          healingDelta:fixed.valid && without.valid?fixed.healing-without.healing:null,
          protectionDelta:fixed.valid && without.valid?fixed.protection-without.protection:null,
          scoreDelta:fixed.valid && without.valid?fixed.score-without.score:null});
      }
      return reasons;
    }
    const supportSelectorAllows=(wrapperId,skillId,hierarchy=[])=>P.supportSelectorAllows(wrapperId,skillId,hierarchy,indexes.skills,catalog.skillRules);
    // Pick a second gear layout for a fresh command/ability search. A cheap opening
    // route can gain nothing from an MP discount that makes a different spell sustainable.
    const costliestAttack=new WeakMap();
    function castsFromGear(member){
      const prepared=prep(member.characterId,member.visionId);
      if(!costliestAttack.has(prepared)){
        let highestCost=0,choice=null;
        for(const skill of prepared.active){
          // Benchmark gear against an attack: a costly Raise or party buff is not what the build spends MP on.
          if(options.actionId && skill.id!==options.actionId || !(skill.cost>0) || !options.actionId && !isAttack(skill))continue;
          const cost=mpCostForStep(skill,[],{lbPercent:0}).cost;
          if(cost>highestCost){choice=skill;highestCost=cost;}
        }
        costliestAttack.set(prepared,choice);
      }
      const attack=costliestAttack.get(prepared);
      if(!attack)return 0;
      const maxMp=number(member.evaluation.stats?.MaxMagicPoint);
      const sources=S.passiveIdOccurrences(catalog,prepared.borrowed,member.equipment,member.evaluation.equippedSkillIds);
      const cost=mpCostForStep(attack,sources.filter(id=>mpCostPassiveIds.has(id)),{lbPercent:0}).cost;
      const restored=mpRecoveryEntries(sources)
        .reduce((sum,gain)=>sum+D.mpRecoveryAmount(maxMp,gain.value,gain.ratio),0);
      return (maxMp*scenario.mpPercent/100+restored*Math.max(0,scenario.rounds-1))/Math.max(1,cost);
    }
    return {evaluate,evaluateParty,explainAbilities,scenario,evidence,globalWarnings,prep,requestedPassives,openingInitiative,supportSelectorAllows,requestError,castsFromGear};
  }
  // "Any fight": a neutral boss at the party's average level, with the median stats of the bosses nearest that level
  // and no elemental weaknesses, resistances, passives or status resistances, so no element or matchup is favoured.
  const GENERAL_ENEMY_ID='general';
  function generalEnemy(catalog,snapshot){
    const active=new Set((snapshot.party || []).map(Number).filter(id=>id>0));
    const levels=snapshot.characters.filter(c=>active.has(Number(c.id)) && catalog.characters.some(n=>n.id===c.id))
      .map(c=>S.characterStats(catalog,snapshot,c.id,c.equipment,[]).level).filter(Number.isFinite);
    const level=Math.max(1,Math.round(levels.reduce((a,b)=>a+b,0)/Math.max(1,levels.length)));
    const bosses=(catalog.enemies || []).filter(e=>e.isBoss && e.stats).sort((a,b)=>Math.abs(a.level-level)-Math.abs(b.level-level)).slice(0,7);
    const median=key=>{const v=bosses.map(e=>number(e.stats[key])).sort((a,b)=>a-b);return v.length?v[v.length>>1]:0;};
    const stats=Object.fromEntries(Object.keys(bosses[0]?.stats || {}).map(key=>[key,median(key)]));
    return {id:GENERAL_ENEMY_ID,name:'Any fight',level,isBoss:true,general:true,basis:bosses.map(e=>e.name),stats,
      resistances:Object.fromEntries(['Fire','Ice','Wind','Earth','Thunder','Water','Light','Dark'].map(e=>[e,'None'])),
      statusResistances:{},skillIds:[],passiveIds:[]};
  }
  const api={createModel,knapsack,isAttack,isHealing,generalEnemy,GENERAL_ENEMY_ID};
  if(typeof module!=='undefined')module.exports=api;else root.CompanionBattle=api;
})(typeof globalThis!=='undefined'?globalThis:this);
