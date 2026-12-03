const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const repo = process.env.SOLENT_REPO || path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(repo, 'app.js'), 'utf8');
const near = (a,b) => assert.ok(Math.abs(a-b)<1e-8, `${a} != ${b}`);

function context(){
  const c = vm.createContext({console});
  const run = s => vm.runInContext(s,c);
  run('const RAD=Math.PI/180, DEG=180/Math.PI;');
  for(const name of ['norm360','norm180','toRad','vecFrom','currentToVector','distanceNm','bearingDeg','destinationPointNm','legMode','targetSpeed','targetFor','tackHeadings','inputsWithCurrent','waterWindFromCurrent','waterWindInputs','waterWindAtPosition','crs2Actions','riReverseActions','reachBspForHeading']){
    const line = source.match(new RegExp('^function '+name+'\\([^\\n]*', 'm'))?.[0];
    assert.ok(line, name);
    const body = line.endsWith('}') ? line : source.match(new RegExp('^function '+name+'\\([^]*?^}', 'm'))[0];
    run(body);
  }
  run(`
    var inputs={twd:0,tws:10,set:90,drift:2,usePolar:true,polarFactor:1,
      upTwa:45,dnTwa:150,reachTwa:90,upBsp:5,dnBsp:7,reachBsp:6};
    var current={set:90,drift:2};
    var polar={rows:[{}]};
    polarSpeed=(tws,twa)=>tws+twa/100;
    selectedCurrentAtPosition=()=>current;
    var start={lat:50.7,lon:-1.3};
    var mark=destinationPointNm(start,65,1);
  `);
  return {run};
}

test('wind conversion: calm, opposing, following, cross tide and rotated vectors',()=>{
  const {run}=context();
  for(const angle of [0,90,180,270]){
    for(const [offset,drift,speed,shift] of [[0,0,10,0],[0,2,12,0],[180,2,8,0],[90,2,Math.sqrt(104),Math.atan2(2,10)*180/Math.PI]]){
      const w=run(`waterWindFromCurrent({twd:${angle},tws:10},{set:${angle+offset},drift:${drift}})`);
      near(w.tws,speed); near(((w.twd-angle-shift+540)%360)-180,0);
    }
  }
});

test('component current and set/drift produce identical wind without mutating inputs',()=>{
  const {run}=context();
  const w=run('waterWindInputs(inputs,{set:0,drift:999,east:2,north:0})');
  near(w.tws,Math.sqrt(104)); near(w.twd,Math.atan2(2,10)*180/Math.PI);
  near(run('inputs.tws'),10); near(run('inputs.twd'),0);
  near(run('waterWindAtPosition(0,0,new Date(),inputs).tws'),w.tws);
});

test('forward and reverse actions use local water wind and polar speed exactly once',()=>{
  const {run}=context();
  for(const drift of [0,2,4]){
    run(`current={set:90,drift:${drift}}`);
    const wind=run('waterWindFromCurrent(inputs,current)');
    const actions=run('crs2Actions(start,mark,"upwind",{twa:45,bsp:999},inputs,current)');
    near(actions[0].heading,((wind.twd-45)+360)%360);
    near(actions[0].bsp,wind.tws+0.45);
    assert.deepEqual(run('riReverseActions(start,mark,"upwind",{twa:45,bsp:999},inputs,current)'),actions);
    near(run('inputs.twd'),0);
  }
});

function loadPrediction(run){
  run(`predict=function(){}; readInputs=()=>inputs;
    var course=[start,mark]; readSimulationInputs=()=>({raceStart:new Date(0)});
    staticLegCurrentFor=()=>current;
    solveTwoBoardLeg=(dist,bearing,mode,target,local)=>({totalHours:1,cts:String(local.twd)});
    solveReachLeg=solveTwoBoardLeg;`);
  const begin=source.indexOf("if(typeof predict === 'function' && !predict.__selectedCurrentWrapped)");
  run(source.slice(begin,source.indexOf('\nfunction syncManualCurrentVisibility',begin)));
}

test('static prediction classifies and looks up polar using corrected water wind',()=>{
  const {run}=context(); loadPrediction(run);
  const result=run('predict()[0]');
  assert.equal(result.mode,'upwind'); // 65 deg to ground wind, 53.69 deg to water wind.
  near(result.target.bsp,Math.sqrt(104)+0.45);
  near(Number(result.cts),Math.atan2(2,10)*180/Math.PI);
});

test('final simulator classifies with corrected wind but passes ground inputs to per-step solvers',()=>{
  const {run}=context(); loadPrediction(run);
  run(`simulateCourse=function(){}; readCustomPoints=()=>{}; validPoint=()=>true;
    $=()=>({value:'manual'}); renderCourseList=renderTable=renderMap=()=>{};
    var lastSimulation=null, calls=[];
    crs2RouteLegWithReverseIsochrone=(a,b,mode,target,raw,cfg,t)=>{
      calls.push({mode,target,rawTwd:raw.twd,rawTws:raw.tws});
      return {track:[a,b],endTime:new Date(t.getTime()+60000),elapsedSec:60,
        reached:true,failed:false,guardLimited:false,portSec:30,stbdSec:30};
    };
    solveReachLegDeterministic=crs2RouteLegWithReverseIsochrone;`);
  const begin=source.indexOf("if(typeof simulateCourse === 'function' && !simulateCourse.__deterministicReachWrapped)");
  const end=source.indexOf('simulateCourse.__deterministicReachWrapped = true;',begin);
  run(source.slice(begin,source.indexOf('\n}',end)+2));
  run('simulateCourse()');
  const call=run('calls[0]');
  assert.equal(call.mode,'upwind'); near(call.target.bsp,Math.sqrt(104)+0.45);
  near(call.rawTwd,0); near(call.rawTws,10);
});

test('reach polar and board targets share the same water-relative wind',()=>{
  const {run}=context();
  const result=run('reachBspForHeading(90,inputs,waterWindAtPosition(0,0,new Date(),inputs))');
  near(result.absTwa,90-Math.atan2(2,10)*180/Math.PI);
  near(result.bsp,Math.sqrt(104)+result.absTwa/100);
});
