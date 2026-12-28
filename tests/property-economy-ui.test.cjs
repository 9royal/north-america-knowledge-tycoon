'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = name => fs.readFileSync(path.join(__dirname, '../public/game/', name), 'utf8');
const section = (s,a,b) => { const i=s.indexOf(a),j=s.indexOf(b,i); assert.ok(i>=0 && j>i);return s.slice(i,j); };
const engineContext = vm.createContext({}); vm.runInContext(source('classroom-engine.js'), engineContext);
const E=engineContext.NAClassroom, R=E.DEFAULT_RULES;
const plain = value => JSON.parse(JSON.stringify(value));
// Isolate trading tests from movement income: the player has spent the first bonus.
const start = () => ({...E.createProgress('70101',0),lapProgress:32,pos:3,lapRemainder:3,totalEarned:20});
function earn(state,n) {for(let i=0;i<n;i++)state=E.award(state,'q'+i,true,R).state;return state;}

test('local land, first house and extension spend actual coins and keep total assets consistent',()=>{
  let state=earn(start(),10); const original=JSON.stringify(state);
  const bought=E.tradeProperty(state,3,'buy',R);
  assert.equal(bought.ok,true);assert.equal(bought.type,'landPurchase');assert.equal(bought.cost,20);
  assert.equal(JSON.stringify(state),original,'trade must not mutate the stored prior state');
  state=bought.state;assert.equal(state.coins,80);assert.equal(E.assetSummary(state).totalAssets,100);
  assert.equal(E.tradeProperty(state,3,'buy',R).ok,false,'a duplicate buy cannot charge again');
  state=E.tradeProperty(state,3,'build',R).state;
  assert.equal(state.properties[0].level,1);assert.equal(state.coins,60);
  assert.equal(E.tradeProperty(state,3,'build',R).ok,false);
  state=E.tradeProperty(state,3,'upgrade',R).state;
  assert.equal(state.properties[0].level,2);assert.equal(state.properties[0].invested,70);assert.equal(state.coins,30);
  assert.equal(E.tradeProperty(state,3,'upgrade',R).ok,false);
  assert.equal(E.propertyOffer(state,3,R).action,null);
  state=E.purchase(state,'snowmobile',R).state;
  assert.equal(state.coins,0);assert.equal(E.assetSummary(state).propertyValue,70);
  assert.equal(E.assetSummary(state).vehicleValue,30);assert.equal(E.assetSummary(state).totalAssets,100);
  assert.equal(E.assetSummary(E.equip(state,'scooter').state).totalAssets,100,'equipping a lower vehicle never loses the purchased vehicle asset');
});

test('local buying rejects special tiles, a different position, insufficient funds and corrupt holdings',()=>{
  const state=start();
  assert.equal(E.tradeProperty(state,3,'buy',R).reason,'insufficient_coins');
  for(const tile of [0,5,13,21,29])assert.equal(E.propertyOffer({...state,pos:tile},tile,R),null);
  const rich=earn(state,10);
  assert.equal(E.tradeProperty(rich,4,'buy',R).reason,'not_current_tile');
  assert.equal(E.tradeProperty(rich,3,'upgrade',R).reason,'invalid_property_action');
  assert.equal(E.tradeProperty(rich,3,'skip',R).state.coins,100);
  for(const properties of [[{tileIndex:5,level:0,invested:20}], [{tileIndex:3,level:3,invested:70}], [{tileIndex:3,level:0,invested:-1}], [{tileIndex:3,level:0,invested:20},{tileIndex:3,level:0,invested:20}]]) {
    assert.equal(E.tradeProperty({...rich,properties},3,'buy',R).reason,'invalid_state');
  }
});

test('local land unlock needs 32 net forward steps and existing holdings can still be built on',()=>{
  let state=earn(E.createProgress('70101',0),5);
  state=E.recordTravel(state,-2,30);
  state=E.recordTravel(state,33,31);
  assert.equal(state.lapProgress,31);
  const blocked=E.tradeProperty(state,31,'buy',R);
  assert.equal(blocked.reason,'first_lap_required');
  assert.equal(blocked.state.coins,50);
  assert.equal(E.propertyOffer(state,31,R).action,null);
  const holding={...state,properties:[{tileIndex:31,level:0,invested:20}]};
  assert.equal(E.tradeProperty(holding,31,'build',R).ok,true);

  state=E.recordTravel(state,1,0);
  state=E.recordTravel(state,-1,31);
  assert.equal(state.lapProgress,32);
  assert.equal(E.tradeProperty(state,31,'buy',R).ok,true);
});

test('local storage preserves property value through award, switch and reload without touching recess points',()=>{
  const map=new Map([['NA_Knowledge_2026_points_v1','keep-recess-records']]);
  const storage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v)};
  let state=E.tradeProperty(earn(start(),5),3,'buy',R).state;
  state=E.purchase(state,'snowmobile',R).state;
  state=E.award(state,'next',true,R).state;
  state=E.equip(state,'scooter').state;
  assert.equal(E.writeProgress(state,storage).ok,true);
  const loaded=E.readProgress('70101',storage).state;
  assert.equal(loaded.lapProgress,32);
  assert.deepEqual(plain(loaded.properties),[{tileIndex:3,level:0,invested:20}]);
  assert.equal(E.assetSummary(loaded).totalAssets,60);
  assert.equal(map.get('NA_Knowledge_2026_points_v1'),'keep-recess-records');
  const legacy={...start(),vehicle:'snowmobile',ownedVehicles:['scooter','snowmobile'],coins:20,totalEarned:50};
  delete legacy.properties;delete legacy.vehicleInvestment;delete legacy.lapProgress;
  map.set(E.STORAGE_KEYS.progress,JSON.stringify({'70102':{...legacy,studentId:'70102'}}));
  const restored=E.readProgress('70102',storage);
  assert.equal(restored.ok,true);assert.deepEqual(plain(restored.state.properties),[]);
  assert.equal(restored.state.lapProgress,0);
  assert.equal(E.assetSummary(restored.state).vehicleValue,null,'unknown historical purchase prices are never fabricated');
});

function harness(){
  const nodes=new Map();const $=id=>{if(!nodes.has(id))nodes.set(id,{hidden:true,textContent:'',querySelector(){return null;}});return nodes.get(id);};
  const context=vm.createContext({
    $, window:{}, remote:{room:{id:'room',status:'active',stage:1},player:{id:'a',character:3,coins:40},group:{activePlayerId:'a'},pending:null},
    credential:{token:'fixture'}, connected:true, mutation:false, animating:false,heldFeedback:null,dismissedFeedback:'',
    viewKey:'',busy:false,phase:'ready',current:null,answered:false,displayedQuestionTurnId:'',displayedQuestionRevision:'',
    names:Array.from({length:32},(_,i)=>`格${i}`), sounds:[],shown:[],questionCalls:[],calls:[],notices:[],
    active:()=>!!context.credential,isIndividual:()=>true,isCyclic:()=>true,myTurn:()=>context.remote.group.activePlayerId===context.remote.player.id,
    mayAct:()=>context.connected&&!context.mutation&&!context.animating&&context.remote.room.status==='active'&&context.myTurn(),
    clearDisplayedQuestion(){},hideAbilityPrompt(){},sync(){},presentFeedback(){},presentAbility(){},presentEvent(){},
    questionViewKey:p=>p.id+':question',seatLabel:s=>`${s} 號`,
    presentQuestion:p=>context.questionCalls.push(p),reconcileView(){},
    ui:{notice:m=>context.notices.push(m),rebuildGarage(){}},
    mutate:(route,fields,callback)=>context.calls.push({route,fields,callback}),
    NASound:{play:(kind,options)=>{context.sounds.push({kind,...options});return true;}},
    NAPropertyUI:{showDecision:c=>context.shown.push(c),hideDecision:()=>context.hiddenCount=(context.hiddenCount||0)+1}
  });
  const s=source('classroom-online.js');
  vm.runInContext(section(s,'  function playTransaction(','  function presentEvent(')+section(s,'  window.NAOnline = Object.freeze(','  async function initialize('),context);
  return context;
}
const receipt=(type,more={})=>({id:'receipt-1',type,playerId:'a',character:3,amount:4,...more});
const propertyPending=()=>({id:'turn',playerId:'a',seat:1,status:'property',property:{tileIndex:3,name:'三姊妹農法',action:'buy',cost:20,canAfford:true,level:null}});

test('a paid toll speaks only for its actual payer while zero, observer, ended and unknown receipts stay silent',()=>{
  const h=harness();
  assert.equal(h.playTransaction(receipt('toll')),true);
  assert.equal(h.sounds[0].kind,'toll');assert.equal(h.sounds[0].character,3);
  assert.equal(h.sounds[0].key,'transaction:room:receipt-1');
  h.playTransaction(receipt('toll',{amount:0}));h.playTransaction(receipt('toll',{playerId:'b'}));h.playTransaction(receipt('invented'));
  h.remote.room.status='ended';h.playTransaction(receipt('toll'));
  assert.equal(h.sounds.length,1);
});

test('a property decision waits for confirmed success, shows no answer early and suppresses replayed sounds',()=>{
  const h=harness();h.remote.pending=propertyPending();
  h.presentLanding(h.remote.pending);
  assert.equal(h.questionCalls.length,0);assert.equal(h.phase,'property');assert.equal(h.sounds.length,0);
  h.shown.at(-1).onAction('buy');
  assert.equal(h.calls[0].route,'/api/student/property');assert.deepEqual(plain(h.calls[0].fields),{turnId:'turn',action:'buy'});
  assert.equal(h.sounds.length,0,'sending a request is not confirmation');
  h.remote.pending={...h.remote.pending,status:'question'};
  h.calls[0].callback({transaction:receipt('landPurchase'),replayed:false,state:h.remote});
  assert.equal(h.questionCalls.length,1);assert.equal(h.sounds[0].kind,'landPurchase');
  h.calls[0].callback({transaction:receipt('landPurchase'),replayed:true,state:h.remote});
  assert.equal(h.sounds.length,1,'recovery of a completed purchase is silent');
});

test('property state restored by polling is silent and spectators or paused players cannot send actions',()=>{
  const h=harness();h.remote.pending=propertyPending();
  const s=source('classroom-online.js');
  vm.runInContext(section(s,'  function reconcileView()','  async function mutate('),h);
  h.reconcileView();h.reconcileView();assert.equal(h.sounds.length,0);
  h.remote.room.status='paused';h.shown.at(-1).onAction('buy');assert.equal(h.calls.length,0);
  h.remote.room.status='active';h.remote.group.activePlayerId='b';h.viewKey='';h.reconcileView();
  assert.equal(h.calls.length,0);assert.equal(h.sounds.length,0);assert.ok(h.hiddenCount>0);
});

test('buy-and-equip is one vehicle sound and switching uses its own receipt without replaying',()=>{
  const h=harness();
  h.window.NAOnline.vehicle('snowmobile','purchase');assert.equal(h.sounds.length,0);
  h.calls.at(-1).callback({replayed:false,transaction:receipt('vehiclePurchase',{vehicle:'snowmobile'})});
  assert.deepEqual(h.sounds.map(x=>x.kind),['vehiclePurchase']);
  h.window.NAOnline.vehicle('scooter','equip');
  h.calls.at(-1).callback({replayed:false,transaction:receipt('vehicleEquip',{id:'receipt-2',vehicle:'scooter',amount:0})});
  assert.deepEqual(h.sounds.map(x=>x.kind),['vehiclePurchase','vehicleSwitch']);
  h.calls.at(-1).callback({replayed:true,transaction:receipt('vehicleEquip',{id:'receipt-2',vehicle:'scooter'})});
  h.calls.at(-1).callback({replayed:false,transaction:null});
  assert.equal(h.sounds.length,2);
});

test('local lap bonus survives storage, reverse crossings and a second full lap',()=>{
  const map=new Map(), storage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v)};
  let s=E.createProgress('70101',0);
  s=E.recordTravel(s,-1,31);
  s=E.recordTravel(s,1,0);
  assert.equal(s.coins,0);
  s=E.recordTravel(E.recordTravel(s,16,16),16,0);
  assert.equal(s.coins,20);
  assert.equal(s.totalEarned,20);
  s=E.recordTravel(s,-2,30);
  assert.ok(E.writeProgress(s,storage).ok);
  s=E.readProgress('70101',storage).state;
  s=E.recordTravel(s,4,2);
  assert.equal(s.coins,20);
  s=E.recordTravel(E.recordTravel(s,15,17),17,2);
  assert.equal(s.coins,40);
  assert.equal(s.lapRemainder,2);
  assert.equal(E.assetSummary(s).totalAssets,40);
});
