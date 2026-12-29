'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = file => fs.readFileSync(path.join(__dirname,'..',file),'utf8');
const room = { id:'room', classId:701, title:'測試', status:'ended', assetMode:'individual', economyEnabled:true,
  rules:{snowmobilePrice:30,jeepPrice:60} };
const players = [
  {id:'a',seat:9,character:0, groupId:'g1',groupNumber:1,coins:10,totalAssets:100,totalEarned:999},
  {id:'b',seat:2,character:1, groupId:'g1',groupNumber:1,coins:70,totalAssets:100},
  {id:'c',seat:4,character:2, groupId:'g2',groupNumber:2,coins:20,totalAssets:80},
  {id:'d',seat:3,character:3, groupId:'g2',groupNumber:2,coins:50,totalAssets:50}
];
const groups = [{name:'第 1 組', memberIds:['a','b']},{name:'第 2 組',memberIds:['c','d']}];
function helper() {
  const ctx = vm.createContext({});
  vm.runInContext(source('public/game/asset-honors.js'),ctx);
  return ctx.NAAssetHonors;
}
const plain = v => JSON.parse(JSON.stringify(v));
test('rank by total assets, not coins or answer rewards; ties share rank and seat is display order only', () => {
  const a = helper();
  assert.deepEqual(plain(a.rank(room,players).map(p => [p.id,p.rank,p.total])), [['b',1,100],['a',1,100],['c',2,80],['d',3,50]]);
  const results = plain(a.awards(room,players,groups));
  assert.deepEqual(results.groups.map(g=>g.winners.map(p=>p.id)), [['b','a'],['c']]);
  assert.deepEqual(results.champion.map(p=>p.id), ['b','a']);
  assert.deepEqual(results.runnerUp.map(p=>p.id), ['c']);
  assert.equal(results.complete,true);
});
test('shared wallets are never ranked; unknown economy totals are not replaced with cash', () => {
  const a = helper();
  assert.deepEqual(plain(a.rank({...room,assetMode:'shared'},players)), []);
  assert.equal(a.total(room, {coins:100}),null);
  const unknown = [{...players[0],totalAssets:undefined},players[1]];
  const awards = a.awards(room,unknown,groups);
  assert.equal(awards.complete,false);
  assert.equal(awards.groups[0].complete,false);
  assert.equal(awards.classRank.at(-1).rank,null);
});
test('older personal rooms value owned vehicles at the actual room prices', () => {
  const a = helper();
  assert.equal(a.total({...room,economyEnabled:false},{coins:4,ownedVehicles:['scooter','snowmobile','jeep']}),94);
  assert.equal(a.total({...room,economyEnabled:false},{coins:0,ownedVehicles:['scooter']}),0);
});
test('many tied players share a champion; no invented runner-up when all balances tie', () => {
  const a = helper();
  const tied = players.map(p=>({...p,totalAssets:0}));
  const r=a.awards(room,tied,groups);
  assert.equal(r.champion.length,4); assert.equal(r.runnerUp.length,0);
});

class El {
  constructor() { this.children=[]; this.listeners={}; this.textContent=''; this.classList={toggle(){}}; this.open=false; }
  append(...nodes){this.children.push(...nodes);}
  replaceChildren(...nodes){this.children=nodes;}
  addEventListener(key,fn){this.listeners[key]=fn;}
  showModal(){this.open=true;}
  close(){this.open=false;}
  click(){if(!this.disabled)this.listeners.click?.();}
}
test('teacher shows each group sequentially, then a stable class podium; manual replay and close work', () => {
  const ids=new Map(), timers=new Map(); let sequence=0;
  const doc={getElementById(id){if(!ids.has(id))ids.set(id,new El());return ids.get(id);},createElement(){return new El();}};
  const ctx=vm.createContext({document:doc,setTimeout(fn,ms){assert.equal(ms,5000);timers.set(++sequence,fn);return sequence;},clearTimeout(id){timers.delete(id);}});
  vm.runInContext(source('public/game/asset-honors.js'),ctx);
  vm.runInContext(source('public/teacher/honors.js'),ctx);
  const tick=()=>{assert.equal(timers.size,1);const [id,fn]=[...timers][0];timers.delete(id);fn();};
  assert.equal(ctx.NAHonorShow.open({room:{...room,status:'active'},players,groups}),false);
  assert.equal(ctx.NAHonorShow.open({room,players,groups}),true);
  assert.match(doc.getElementById('awardsTitle').textContent,/第 1 組/);
  tick(); assert.match(doc.getElementById('awardsTitle').textContent,/第 2 組/);
  tick(); assert.equal(doc.getElementById('awardsTitle').textContent,'2 人組總冠亞軍 · 共 2 組');
  assert.equal(doc.getElementById('awardCards').children.length,2);
  assert.equal(timers.size,0);
  doc.getElementById('awardsPlay').click(); assert.match(doc.getElementById('awardsTitle').textContent,/第 1 組/);
  doc.getElementById('awardsPlay').click(); assert.equal(timers.size,0);
  doc.getElementById('awardsNext').click(); assert.match(doc.getElementById('awardsTitle').textContent,/第 2 組/);
  assert.equal(timers.size,0);
  ctx.NAHonorShow.close(); assert.equal(doc.getElementById('assetAwardsDialog').open,false);assert.equal(timers.size,0);
});

test('teacher award tracks switch once at the podium, retry autoplay, respect manual pause and release audio', async () => {
  const elements = new Map(), transitions = [], starts = [];
  const doc = new El();
  doc.getElementById = id => {
    if (!elements.has(id)) elements.set(id, Object.assign(new El(),{ setAttribute(k,v){this[k]=v;} }));
    return elements.get(id);
  };
  let media;
  class Audio extends El {
    constructor(){super();media=this;this.paused=true;}
    pause(){ this.paused=true; }
    async play(){
      starts.push(this.src);
      if(starts.length===1) throw Error('user gesture required');
      this.paused=false;
    }
  }
  const window = new El();
  window.NABackgroundMusic = { state:()=>({volume:31}), awards:v=>transitions.push(v) };
  const ctx=vm.createContext({window,document:doc,Audio});
  vm.runInContext(source('public/teacher/award-audio.js'),ctx);
  const controls=window.NAAwardAudio, btn=doc.getElementById('awardsMusic');
  const flush = () => new Promise(resolve=>setImmediate(resolve));
  controls.begin();controls.slide(false);await flush();
  assert.match(btn.textContent,/點按播放/);
  btn.click();await flush();
  assert.equal(media.volume,.31); assert.equal(media.loop,true);
  assert.equal(btn.textContent,'暫停頒獎樂');
  controls.slide(false);assert.equal(starts.length,2);
  controls.slide(true);await flush();
  assert.equal(media.loop,false);assert.match(starts[2],/finale\.mp3/);
  btn.click();controls.slide(false);assert.equal(media.paused,true);
  btn.click();await flush();assert.match(starts[3],/parade\.mp3/);
  controls.end();assert.equal(media.paused,true);
  assert.deepEqual(transitions,[true,false]);
});

test('five groups of three and five groups of four have independent winners, ties and runners-up',()=>{
  const roster=[], teams=[];
  for(let i=0;i<10;i++){
    const g={name:'G'+i,memberIds:[]};
    for(let j=0;j<(i<5?3:4);j++){
      const id='p'+roster.length;
      roster.push({id,seat:roster.length+1,groupNumber:i+1,totalAssets:i<5?100+j:40+j});
      g.memberIds.push(id);
    }
    teams.push(g);
  }
  const a=plain(helper().awards(room,roster,teams));
  assert.equal(a.champion.length,0);
  assert.deepEqual(a.divisions.map(d=>[d.size,d.groupCount,d.ranking.length,d.champion.length,d.champion[0].total,d.runnerUp[0].total]),[[3,5,15,5,102,101],[4,5,20,5,43,42]]);
});
