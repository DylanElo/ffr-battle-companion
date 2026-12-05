(function(root){
  'use strict';
  const C=typeof module!=='undefined'?require('./core.js'):root.Companion;
  const D=typeof module!=='undefined'?require('./damage.js'):root.NativeDamage;
  const S=typeof module!=='undefined'?require('./stats.js'):root.CompanionStats;
  // Older catalogs omit the per-unit AI pools. Keep their original stock weights for existing imports.
  const legacyRows={
    113: {"aiId":113,"fight":500130,"pools":[[[500130,30],[500030,30],[500030,10]],[[255000,40],[250010,60],[220280,0],[500020,0]]]},
    159: {"aiId":159,"fight":500130,"pools":[[[500050,30],[500140,40],[501260,0]],[[500560,0],[501050,30],[500130,40]]]},
    160: {"aiId":160,"fight":500090,"pools":[[[501790,40],[501040,60]],[[501600,0],[501050,35],[255080,65],[501700,0],[502080,0],[240030,0],[230080,0],[230190,0],[230030,0],[220280,0]]]},
    206: {"aiId":17,"fight":500020,"pools":[[[500020,60],[501050,25],[500340,15]],[[500020,30],[250020,40],[500340,30]]]},
    250: {"aiId":250,"fight":500020,"pools":[[[500140,30],[500950,40]],[[255170,0],[501670,0],[505090,65],[500630,30],[250230,0],[250110,0],[505420,0],[505430,0]]]},
    272: {"aiId":1,"fight":500140,"pools":[[[500140,30],[500170,20],[500520,30],[500320,20]],[]]},
    305: {"aiId":305,"fight":500020,"pools":[[[250060,40],[500190,60]],[[505220,0],[505230,0],[500470,60],[501650,40],[505090,0],[501830,0]]]},
    2004: {"aiId":2004,"fight":500130,"pools":[[[500130,30],[500030,30],[500030,10]],[[250010,50],[250210,50],[220280,0],[500970,0],[501280,0]]]},
    2012: {"aiId":2012,"fight":500140,"pools":[[[250140,40],[501040,60]],[[500350,50],[500800,50],[501070,0],[505040,0],[501680,0]]]},
    2013: {"aiId":2013,"fight":500140,"pools":[[[500450,30],[501030,70]],[[255100,30],[500800,40],[500460,40],[501250,0],[501290,0],[501360,0],[501520,0],[501550,0],[230100,0],[230110,0]]]},
    2019: {"aiId":2019,"fight":500020,"pools":[[[500020,20],[500920,50],[501050,30]],[[500950,30],[505040,70],[230100,0]]]},
    2020: {"aiId":2020,"fight":500020,"pools":[[[500490,60],[500570,40]],[[500390,40],[500400,60],[500180,0],[500520,0],[230110,0]]]},
    2026: {"aiId":2026,"fight":500020,"pools":[[[501030,60],[250190,40]],[[255130,40],[500410,60],[500700,0],[500600,0],[500860,0]]]},
    2028: {"aiId":2028,"fight":500100,"pools":[[[250100,50],[255070,50]],[[500750,0],[255130,50],[500820,20],[250260,30],[230110,0]]]},
    2029: {"aiId":2029,"fight":500130,"pools":[[[501510,40],[501030,40],[500970,20]],[[500790,60],[220320,30],[500710,0]]]},
    2030: {"aiId":2030,"fight":500090,"pools":[[[501790,80],[230160,20]],[[500600,50],[500610,40],[500620,0],[501180,0]]]},
    2031: {"aiId":2031,"fight":500020,"pools":[[[500190,40],[505060,60]],[[501040,50],[500920,40],[505040,0]]]},
    2032: {"aiId":2032,"fight":500020,"pools":[[[501040,40],[501050,60]],[[501840,0],[505040,40],[501070,60],[250020,0],[501510,0]]]},
    2033: {"aiId":2033,"fight":500020,"pools":[[[500920,50],[501050,40]],[[502380,0],[505040,50],[255160,40],[230100,0],[501830,0]]]},
    2034: {"aiId":2034,"fight":500100,"pools":[[[250180,30],[250300,15],[230010,30]],[[500710,0],[500410,60],[220290,40],[235010,0],[230180,0]]]},
    2044: {"aiId":2044,"fight":500090,"pools":[[[500610,60],[500620,40],[502220,0]],[[255190,0],[250230,70],[255160,30]]]},
    2045: {"aiId":2045,"fight":500920,"pools":[[[501830,60],[501030,40],[505060,0],[501630,0]],[[502230,0],[255050,30],[500950,70],[501040,0]]]},
    2046: {"aiId":2046,"fight":500120,"pools":[[[501070,100]],[[501650,100],[500580,0],[505020,0],[255190,0],[500870,0]]]},
    2047: {"aiId":2047,"fight":500140,"pools":[[[501040,0],[250350,0],[501030,60],[502240,40]],[[501050,40],[501830,60]]]},
    2048: {"aiId":2048,"fight":500130,"pools":[[[501050,0],[505200,0],[501570,40],[500710,60]],[[255190,70],[502240,30]]]},
    2049: {"aiId":2049,"fight":500140,"pools":[[[500140,25],[500170,25],[500330,25],[500320,25]],[[501670,0],[502020,0]]]},
    2050: {"aiId":2050,"fight":500130,"pools":[[[502030,30],[502040,20],[501630,40]],[[502020,0],[502610,0]]]},
    2051: {"aiId":2051,"fight":500020,"pools":[[[500020,40],[501050,40],[250350,20],[250340,0]],[[501040,0],[505200,0],[505160,0]]]},
    2058: {"aiId":2058,"fight":500130,"pools":[[[501510,60],[250220,40]],[[501870,0],[500460,60],[500450,40]]]},
    4000: {"aiId":4000,"fight":500140,"pools":[[[500140,50],[250070,30],[500540,20]],[[500540,60],[500490,40],[250070,0],[570130,0],[570140,0],[500470,0]]]},
    4001: {"aiId":4000,"fight":500140,"pools":[[[500140,50],[230020,30],[500890,20]],[[500890,60],[500330,40],[235010,0],[570130,0],[570140,0],[500320,0]]]},
    4002: {"aiId":4002,"fight":500140,"pools":[[[500140,60],[501040,40]],[[501050,60],[502040,40],[570230,0],[500900,0]]]},
    4003: {"aiId":4003,"fight":500140,"pools":[[[500140,60],[501050,40]],[[505940,60],[250020,40],[570230,0],[500900,0]]]},
    4015: {"aiId":4015,"fight":501510,"pools":[[[501510,70],[505940,30]],[[502030,0],[501900,0],[255160,0],[255170,0],[250350,0],[570710,0],[505200,0]]]},
    4021: {"aiId":4021,"fight":501830,"pools":[[[501830,50],[501510,30],[501030,20]],[[501040,0],[571330,0],[502030,0],[571310,0],[250330,0],[250400,0],[255270,0],[501670,0],[250350,0],[230120,0],[501630,0],[500790,0],[571310,0]]]},
    4023: {"aiId":4023,"fight":500150,"pools":[[[500380,50],[500400,30],[500750,20]],[[571510,0],[500740,0],[571520,40],[571530,30],[505200,30],[500670,0],[500730,0],[571540,0],[571550,0],[505120,0],[502000,0],[500150,0]]]},
  };
  const {clean}=C;
  const statusNames=['None','Poison','Blind','Sleep','Silence','Paralyzation','Confusion','Stoned','Charme','Stop','Berserk','Doom','Slow','InstantDeath','Gravide','AttackDown','DeffenceDown','IntelligenceDown','MindDown'];
  function statusResistance(unit,modifiers,status){
    return Number(unit.statusResistances?.[status] || 0)+Number(modifiers?.statusResists?.[statusNames.indexOf(status)] || 0);
  }
  function profile(enemy,skills,indexes={}){
    const allowed=new Set(enemy.skillIds || []);
    const source=enemy.ai ? {aiId:enemy.ai.id,pools:enemy.ai.pools} : legacyRows[enemy.id];
    const native=source && source.aiId===enemy.aiId && Array.isArray(source.pools) ? source : null;
    const available=id=>{
      const skill=skills.get(id);
      return allowed.has(id) && C.isOrdinaryAttack(skill) && ['Physic','Magic'].includes(clean(skill.calcType)) &&
        ['Single','Group','All','Random'].includes(clean(skill.target));
    };
    // A missing formula or skill row still occupies its positive draw. No random weight is known for a zero-only AI.
    let pools=(native?.pools || []).map(pool=>pool.filter(([id,weight])=>allowed.has(id) && weight>0)).filter(pool=>pool.length);
    if(!native && allowed.size)pools=[[...allowed].map(id=>[id,1])];
    pools=pools.map(pool=>{
      const total=pool.reduce((sum,[,weight])=>sum+weight,0);
      return pool.map(([id,weight])=>({id,share:weight/total}));
    });
    const shares=new Map();
    for(const pool of pools)for(const {id,share} of pool)shares.set(id,(shares.get(id)||0)+share/pools.length);
    const describe=id=>{
      const s=skills.get(id);
      return {id,name:s.name,damageType:clean(s.dmgType),element:clean(s.element),target:clean(s.target)};
    };
    const moves=[...shares].filter(([id])=>available(id)).map(([id,share])=>({...describe(id),share}));
    const scriptedSkills=native?[...allowed].filter(id=>available(id) && !shares.has(id)).map(describe):[];
    const other=id=>({id,name:skills.get(id)?.name || `Unknown skill #${id}`,missing:!skills.has(id)});
    const otherWeightedSkills=[...shares].filter(([id])=>!available(id)).map(([id,share])=>({...other(id),share}));
    const otherListedSkills=native?[...allowed].filter(id=>!available(id) && !shares.has(id)).map(other):[];
    const damageTypes=[...new Set([...moves,...scriptedSkills].map(move=>move.damageType))];
    const alternating=native?.aiId===17 && pools.length===2;
    let selections=1,permanentReflect=false;
    for(const id of enemy.passiveIds || [])for(const bundle of indexes.passives?.get(id)?.effectBundles || []){
      const effect=indexes.effects?.get(bundle.effectId);
      if(clean(bundle.passiveSkillAddTiming)!=='SpawnUnit' || clean(bundle.TargetType)!=='Self' ||
        clean(bundle.conditionData?.Condition || 'None')!=='None' || !effect ||
        clean(effect.condition?.Condition || 'None')!=='None' || Number(effect.duration ?? -1)!==-1 ||
        Number(effect.prob ?? 100)!==100 || Number(effect.activationProbability ?? 100)!==100)continue;
      if(clean(effect.type)==='Reflect' && clean(bundle.targetRelation)==='Friendlies')permanentReflect=true;
      // Each stock unit carries at most one permanent extra-selection grant.
      if(clean(effect.type)==='AddActionNum' && Number.isInteger(effect.params[0]) && effect.params[0]>0)selections=Math.max(selections,1+effect.params[0]);
    }
    const statusThreats=[];
    for(const id of allowed){
      const skill=skills.get(id);
      if(!skill || skill.relation!=='Enemies')continue;
      for(const bundle of skill.effectBundles || []){
        const effect=indexes.effects?.get(bundle.effectId),status=clean(effect?.status);
        if(!effect || !statusNames.includes(status) || status==='None' || clean(bundle.TargetType)!=='SkillTarget' ||
          clean(bundle.activeSkillAddTiming)!=='AfterDamageCalculation')continue;
        statusThreats.push({skillId:id,skillName:skill.name,status,baseChance:effect.prob});
      }
    }
    const sourceLabel=alternating?'Native Turn2 AI alternates its weighted pools, beginning with the first.':
      native && !pools.length?'The native AI assigns no positive random weight to the listed moves. Their timing depends on the encounter script.':
      native?'The forecast uses native weights within each pool and gives the positive-weight pools equal time.':
      'The forecast gives listed moves equal weight because this entry has no matching native AI data.';
    const summary=[sourceLabel];
    if(permanentReflect)summary.push('This enemy starts with permanent Reflect. Eligible spells need penetration to hit it directly. Damage to the recipient of a bounce is outside the forecast.');
    if(pools.length)summary.push(selections===1?'One selection is modeled per round.':`The unit’s permanent action-count passive grants ${selections} selections each round.`);
    if(otherWeightedSkills.length)summary.push('Selections without a supported HP calculation include '+otherWeightedSkills.map(move=>move.name).join(', ')+'. Their draws keep their native weight.');
    if(moves.length)summary.push('The forecast samples uniform single targeting and center damage variance.');
    else summary.push('The forecast projects no incoming HP damage from this move list.');
    summary.push('Scripted phases, counters, added enemies and the later effects of ailments are outside the HP forecast.');
    const damageIds=new Set(moves.map(move=>move.id));
    return {skills:moves,scriptedSkills,otherWeightedSkills,otherListedSkills,damageTypes,selections,statusThreats,
      skillIds:[...damageIds],pools,alternating,aiSource:native?(enemy.ai?'unit':'legacy'):'listed',
      excludedSkillIds:[...allowed].filter(id=>!damageIds.has(id)),summary:summary.join(' ')};
  }
  function choose(profile,round,sample){
    if(!profile.pools.length)return null;
    // Low-discrepancy samples retain the same move sequence when comparing alternate equipment.
    const fraction=(sample*.61803398875+(round-1)*.38196601125+.37)%1;
    const n=profile.pools.length;
    const pool=profile.pools[profile.alternating?(round-1)%n:Math.floor(fraction*n)];
    const roll=profile.alternating?fraction:fraction*n%1;
    let cumulative=0,lastPositive=null;
    for(const move of pool){
      if(move.share>0)lastPositive=move;
      cumulative+=move.share;
      if(roll<cumulative)return profile.skills.find(s=>s.id===move.id) || null;
    }
    return lastPositive && cumulative>=1-1e-9?(profile.skills.find(s=>s.id===lastPositive.id) || null):null;
  }
  function parameter(enemy,key,terms=[],percents={},parent=0){
    const base=Number(enemy.stats?.[key] || 0)+parent,basis=Math.max(0,Math.min(9999,base));
    let value=base;
    for(const term of terms)if(term.parameter===key && ['statFlat','statPercent','statScale'].includes(term.kind))value+=S.effectDelta(basis,term);
    if(percents[key]!==undefined)value+=S.effectDelta(basis,{kind:'statPercent',value:percents[key]});
    return Math.max(0,Math.min(9999,Math.trunc(value)));
  }
  function hit(skill,enemy,defender,rules,difficultyTaken=1,offense){
    const {stats,level,resistances={},analysis}=defender;
    const mods=analysis.modifiers,magic=clean(skill.calcType)==='Magic',type=clean(skill.dmgType);
    const source=offense?.modifiers || {},terms=offense?.terms || [],adjust=defender.enemyStatPercents || {};
    const stat=(key,parent)=>parameter(enemy,key,terms,adjust,parent?parameter(enemy,parent,terms,adjust):0);
    const attack=magic && clean(skill.element)==='Light'?stat('Divine','Mind'):source.dominantPower?
      Math.max(stat('PhysicalAttack','Attack'),stat('MagicalAttack','Intelligence')):magic?stat('MagicalAttack','Intelligence'):stat('PhysicalAttack','Attack');
    const defense=mods.dominantDefence?Math.max(stats.PhysicalDefense,stats.MagicalDefense):stats[magic?'MagicalDefense':'PhysicalDefense'];
    const element=source.element || clean(skill.element);
    const priority=key=>rules.resistancePriorities?.['eResistance::'+key] ?? {None:0,Weakness:25,Halved:50,Invalid:75,Absorb:100}[key] ?? 0;
    const native=clean(resistances[element] || 'None'),extra=mods.resistances?.[element] || 'None';
    const resistance=priority(extra)>priority(native)?extra:native;
    const factor=rules.elementResistanceValues?.['eResistance::'+resistance] ?? {None:1,Weakness:1.5,Halved:.5,Invalid:0,Absorb:-1}[resistance] ?? 1;
    const statusResist=statusResistance(defender,mods,clean(skill.statusCondition || 'None'));
    const reflected=reflectsSpell(skill,source,mods);
    const hitChance=reflected?0:D.skillHitProbability(Number(skill.accuracy),{accuracyBonus:source.accuracyBonus || 0,evasion:mods[type==='Magic'?'magicEvasionPercent':'physicalEvasionPercent'] || 0,maxEvasion:rules.evasionLimit??75,statusResistance:statusResist});
    const reduction=analysis.terms.filter(t=>t.kind===(type==='Magic'?'magicReductionPercent':'physicalReductionPercent'))
      .reduce((product,t)=>Math.fround(product*Math.fround(Math.max(0,Math.min(100,100-t.value))*.01+2**-23)),1);
    const ratios=(skill.ratios || []).slice(0,Math.max(1,Number(skill.hits)||1)).filter(x=>x>0);
    const critChance=['Halved','Invalid','Absorb'].includes(resistance)?0:D.criticalProbability((Number(skill.criticalHitRate)||0)+(source.critRatePercent || 0));
    const parts=(ratios.length?ratios:[1]).map(hitRatio=>{
      const base={skill,attack,defense:Math.max(1,defense || 1),level:Math.max(1,enemy.level || 1),targetLevel:Math.max(1,level || 1),rules,
        elementFactor:factor+(source.weaknessFactorAdd || 0),outgoingFactor:reduction*(offense?.damageFactor ?? 1),difficultyTaken,hitRatio,
        coefficientScale:1+(source.coefficientPerLevel || 0)*(enemy.level || 1)+(source.coefficientScalePercent || 0)/100,
        coefficientAdd:source.coefficientAdd || 0,criticalBonus:(source.critDamagePercent || 0)/100,damageCap:source.damageCapRaised?99999:9999};
      const ordinary=D.damage(base).amount;
      return {ordinary,critical:critChance?D.damage({...base,critical:true}).amount:ordinary};
    });
    return {resistance,absorbed:factor<0,reflected,hitChance,critChance,parts};
  }
  function reflectsSpell(skill,caster,target){
    return target.reflect===true && clean(skill.attr)==='Magic' && skill.isReflectPenetration===false && !caster.reflectPenetration;
  }
  function expected(hit){
    const sign=hit.absorbed?-1:1;
    return sign*hit.hitChance*hit.parts.reduce((sum,p)=>sum+p.ordinary+(p.critical-p.ordinary)*hit.critChance,0);
  }
  const api={profile,choose,hit,expected,parameter,statusResistance,reflectsSpell};
  if(typeof module!=='undefined')module.exports=api;else root.CompanionBossThreat=api;
})(typeof globalThis!=='undefined'?globalThis:this);
