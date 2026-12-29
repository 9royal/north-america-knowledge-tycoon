



const $=s=>document.getElementById(s),c=$('board'),g=c.getContext('2d');
const names=['起點','北美洲','原住民族','三姊妹農法','岡波燉湯','機會','野米','北美甜點','美國','黃石公園','自由女神像','梅薩維德','恐龍公園','命運','維京人遺址','爵士與嘻哈','加拿大','原生生態','北極熊','麝牛','浣熊','機會','北美美術','好萊塢','格陵蘭','因紐特音樂','格陵蘭日常','牛仔褲','北美校園','命運','北美運動','北極世界'];
const colors=['#e99937','#77b05b','#468ac7','#df6f5b','#e8c849','#a182c5'],chars=['湯姆','哈克','蘇洛','桃樂絲','安妮','喬'];
const imgs=ASSETS.sprites.map(row=>row.map(src=>{const i=new Image();i.src=src;return i}));const land=ASSETS.scenes.map(src=>{let i=new Image();i.src=src;return i});
const coords=Array.from({length:32},(_,i)=>i<=8?[0,8-i]:i<=16?[i-8,0]:i<=24?[8,i-16]:[32-i,8]);
const P=(x,y,z=0)=>[640+(x-y)*59,343+(x+y-9)*32-z];
function poly(p,fill,stroke,width=1){g.beginPath();p.forEach((a,i)=>i?g.lineTo(...a):g.moveTo(...a));g.closePath();g.fillStyle=fill;g.fill();if(stroke){g.strokeStyle=stroke;g.lineWidth=width;g.stroke()}}
function plane(x,y,w,h,z,color,stroke){poly([P(x,y,z),P(x+w,y,z),P(x+w,y+h,z),P(x,y+h,z)],color,stroke)}
function block(x,y,w,h,top,bottom,fill,a,b){poly([P(x,y+h,bottom),P(x+w,y+h,bottom),P(x+w,y+h,top),P(x,y+h,top)],a,'#785940');poly([P(x+w,y,bottom),P(x+w,y+h,bottom),P(x+w,y+h,top),P(x+w,y,top)],b,'#785940');plane(x,y,w,h,top,fill,'#fff1d7')}
function text(s,x,y,size,col,weight=700){g.font=`${weight} ${size}px system-ui,sans-serif`;g.textAlign='center';g.textBaseline='middle';g.fillStyle=col;g.fillText(s,x,y)}
let character=0,pos=0,round=0,busy=false,session=0,dir=1,level=null,score=0,current=null,answered=false,seen=new Set(),phase="setup";
let student=null, trial=false, localEarned=0, regMode="points", regGrade=0, regClass=0, regSeat=0, regStep=0, storageOK=true;
const ledgerKey="NA_Knowledge_2026_points_v1";
let pointSaveFailed=false, flashPointState=null;

// Recess keeps two dice rolls. A granted card adds one reading question after
// both ordinary questions, never a third move or a chain of event cards.
let recessBonus=null, recessBonusActive=false;
function recessQuestionNumber(){return recessBonusActive?3:round}
function recessQuestionTotal(){return recessBonus?3:2}
function recessIsFinalQuestion(){return recessBonusActive||(round>=2&&!recessBonus)}
function recessContinueLabel(short=false){
 if(recessIsFinalQuestion())return short?'查看結果':'查看本局結果';
 return round>=2&&recessBonus?'加碼挑戰':short?'繼續':'下一次擲骰';
}
globalThis.NARecessChallenge=Object.freeze({state:()=>({
 questionNumber:recessQuestionNumber(),questionTotal:recessQuestionTotal(),
 bonusActive:recessBonusActive,bonus:recessBonus?{...recessBonus}:null
})});
function drawRecessBonus(kind){
 const eventTiles=kind==='chance'?[5,21]:kind==='fate'?[13,29]:[];
 if(recessBonus||recessBonusActive||![1,2].includes(round)||
    !eventTiles.includes(pos)||globalThis.NAVehicleControls?.isClass()||document.body.classList.contains('classroom'))return false;
 const allowed=trial?Math.random()<1/7:globalThis.NARecessBridge?.bonusEligible(kind,round,pos)===true;
 if(!allowed)return false;
 recessBonus={kind,round,tile:pos};
 return true;
}

let ground=document.createElement('canvas');ground.width=1280;ground.height=720;let groundReady=false;
if (land[0]) land[0].onload = () => { groundReady = false; if (!busy) render(); };
// Decorative ocean stays behind the original terrain, tiles and game pieces.
const oceanBackground=new Image();
oceanBackground.onload=oceanBackground.onerror=()=>{
 groundReady=false;
 // A moving piece must keep its interpolated position until the next frame.
 if(!busy)render();
};
oceanBackground.src='assets/ocean/ocean-v0139.png';
function terrain(){
 g.clearRect(0,0,1280,720);
 if(oceanBackground.complete&&oceanBackground.naturalWidth){g.drawImage(oceanBackground,0,0,1280,720)}
 else{
  // Preserve the previous sea while loading, or if the decorative asset fails.
  let sea=g.createLinearGradient(0,0,0,720);sea.addColorStop(0,'#64c5d9');sea.addColorStop(.55,'#319dbf');sea.addColorStop(1,'#207ca6');g.fillStyle=sea;g.fillRect(0,0,1280,720);
  for(let i=0;i<116;i++){let x=(i*193+79)%1280,y=(i*101+33)%720;g.strokeStyle=i%3?'rgba(224,249,238,.20)':'rgba(10,107,150,.23)';g.lineWidth=1.5+(i%3)*.5;g.beginPath();g.moveTo(x,y);g.quadraticCurveTo(x+10,y-3,x+23+(i%4)*3,y);g.stroke()}
 }
 block(0,0,9,9,0,-21,'#9acb72','#92734d','#6d7849');plane(1,1,7,7,1,'#9cce77','#e4e6b0');
 // One continuous terrain; drawn before the precise interactive ring.
 const im=land[0]; if(im.complete&&im.naturalWidth){let w=820,h=w*im.naturalHeight/im.naturalWidth;g.drawImage(im,640-w/2,568-h,w,h)}
 ground.getContext('2d').drawImage(c,0,0);groundReady=true;
}
const tiles=coords.map((a,i)=>({x:a[0],y:a[1],i})).sort((a,b)=>a.x+a.y-b.x-b.y);
let cachedTilePosition=-1;
function paintTiles(){
for(const t of tiles){let special=[5,21].includes(t.i)?'chance':[13,29].includes(t.i)?'fate':[0,8,16,24].includes(t.i)?'corner':'';let active=t.i===pos;const z=active?9:4;const fill=special==='chance'?'#ec8137':special==='fate'?'#3d8bc4':special==='corner'?'#4e9566':'#ffe9be';block(t.x+.025,t.y+.025,.95,.95,z,-5,fill,'#b78652','#966638');let [px,py]=P(t.x+.5,t.y+.5,z);if(active){poly([P(t.x+.05,t.y+.05,z+.3),P(t.x+.95,t.y+.05,z+.3),P(t.x+.95,t.y+.95,z+.3),P(t.x+.05,t.y+.95,z+.3)],'rgba(255,220,57,.28)','#fff455',3)}const col=special?'#ffffff':'#493929';text(t.i===0?'GO':String(t.i).padStart(2,'0'),px,py-11,12,col,800);text(names[t.i],px,py+7,names[t.i].length>4?12:14,col,800)}
}
function render(x=coords[pos][0]+.5,y=coords[pos][1]+.5,hop=0){
 // Registration is an opaque full-screen surface. All entry points render
 // after dismissing it. Avoid painting hidden canvases during sign-in.
 if(!$('registration').hidden)return;
 const dirty=!groundReady;
 if(dirty)terrain();
 g.clearRect(0,0,1280,720);
 const layered=globalThis.NAClassroomScene?.drawGround(ground,dirty);
 if(!layered){
  g.drawImage(ground,0,0);
  paintTiles();
 }else if(!dirty && cachedTilePosition===pos){
  g.drawImage(ground,0,0);
 }else{
  // The scenery layer has already copied the terrain. Reuse its staging
  // canvas for the tile ring only. Property, seat and pawn art stays live.
  paintTiles();
  const ring=ground.getContext('2d');
  ring.clearRect(0,0,1280,720);
  ring.drawImage(c,0,0);
  cachedTilePosition=pos;
 }
if(window.NAVehicleUI?.drawPlayers(g,P,coords,{x,y,hop}))return;const [px,py]=P(x,y,10);if(window.NAVehicleUI?.drawVehicle(g,character,px,py,hop))return;g.fillStyle='rgba(30,48,24,.25)';g.beginPath();g.ellipse(px,py+2,23*(1-hop/100),9*(1-hop/100),0,0,Math.PI*2);g.fill();const im=imgs[character][dir];if(im.complete&&im.naturalWidth){let h=69,w=h*im.width/im.height;g.save();g.translate(px,py-hop);g.fillStyle=colors[character];g.beginPath();g.ellipse(0,1,25,12,0,0,Math.PI*2);g.fill();g.strokeStyle='rgba(55,49,34,.5)';g.lineWidth=1.4;g.stroke();g.fillStyle='rgba(255,255,255,.23)';g.beginPath();g.ellipse(0,-4,23,8,0,0,Math.PI*2);g.fill();g.drawImage(im,-w/2,-h-3,w,h);g.restore()}}
chars.forEach((n,i)=>{let b=document.createElement('button');b.className='char'+(i===0?' active':'');b.innerHTML=`<img src="${ASSETS.sprites[i][1]}" alt=""><span>${n}</span>`;b.onclick=()=>{if(busy||round)return;character=i;document.querySelectorAll('.char').forEach((x,j)=>x.classList.toggle('active',j===i));render();globalThis.NACharacterVoice?.select(i)};$('chars').appendChild(b)});
const pips=[[[50,50]],[[25,25],[75,75]],[[25,25],[50,50],[75,75]],[[25,25],[75,25],[25,75],[75,75]],[[25,25],[75,25],[50,50],[25,75],[75,75]],[[25,23],[75,23],[25,50],[75,50],[25,77],[75,77]]];const transforms=['translateZ(33px)','rotateX(90deg) translateZ(33px)','rotateY(90deg) translateZ(33px)','rotateY(-90deg) translateZ(33px)','rotateX(-90deg) translateZ(33px)','rotateY(180deg) translateZ(33px)'];const angles=[[0,0],[-90,0],[0,-90],[0,90],[90,0],[0,180]];
transforms.forEach((tr,i)=>{let f=document.createElement('div');f.className='face';f.style.transform=tr;pips[i].forEach(([x,y])=>{let p=document.createElement('i');p.className='pip';p.style.left=x+'%';p.style.top=y+'%';f.append(p)});$('cube').append(f)});
const wait=ms=>new Promise(r=>setTimeout(r,ms));function sync(){ $('hud').textContent=`${student?student.id+'｜':''}${chars[character]}｜第 ${round}/2 次｜${String(pos).padStart(2,'0')} ${names[pos]}｜答對 ${score} 題`; $('roll').disabled=busy||round>=2||!level; $('roll').textContent=round>=2?(recessBonus&&phase!=='finished'?'加碼挑戰':'本局完成'):level?'擲骰子':'請先報到';document.querySelectorAll('.char').forEach(x=>x.disabled=busy||round>0);$('changeIdentity').disabled=busy||round>0;$('freePlay').disabled=busy||round>0;$('localRecord').disabled=busy;$('identityLabel').textContent=student?student.classId+' 班 '+student.seat+' 號':trial?'自由試玩（不集點）':'尚未報到';$('bandLabel').textContent=level?({L:'低年級｜注音',M:'中高年級',H:'國中'}[level]):'';syncFlashPoints()}
function classCount(n){return n<=6?3:10}function seatCount(n){return n<6?30:n===6?33:40}function band(n){return n<=2?'L':n<=6?'M':'H'}
function readLedger(){const result=globalThis.NAFlashPoints?.read()||{ok:false,rows:null};storageOK=result.ok;return result.ok?result.rows:null}
function refreshFlashPointSummary(){
 if(!student||trial||document.body.classList.contains('classroom')){flashPointState=null;return null}
 const result=globalThis.NAFlashPoints?.summary(student.id)||{ok:false,total:null,questionIds:[]};
 flashPointState={studentId:student.id,...result};storageOK=result.ok;return flashPointState;
}
function syncFlashPoints(){
 const panel=$('flashPointPanel');if(!panel)return;
 panel.hidden=document.body.classList.contains('classroom')||(!student&&!trial);
 if(panel.hidden)return;
 const set=(id,value)=>{if($(id).textContent!==value)$(id).textContent=value};
 set('flashSessionLabel',trial?'本局答對':'本機新增');
 set('flashSessionPoints',trial?`${score} 題`:`${localEarned} 點`);
 if(trial){set('flashTotalPoints','不集點');set('flashPointNote','自由試玩不記錄點數');panel.classList.remove('pointWarning');return}
 const total=flashPointState?.studentId===student.id?flashPointState:refreshFlashPointSummary();
 set('flashTotalPoints',total?.ok?`${total.total} 點`:'暫時無法讀取');
 set('flashPointNote',!total?.ok?'點數讀取失敗，請保留本頁並請老師協助。':pointSaveFailed?'部分點數未存入；累積只顯示已儲存的點數。':'同班級、座號可接續累積・保存在此瀏覽器');
 panel.classList.toggle('pointWarning',!total?.ok||pointSaveFailed);
}
function recordPoint(q){
 if(!student||trial)return 'trial';
 if(document.body.classList.contains('classroom'))return 'classroom';
 const result=globalThis.NAFlashPoints?.award(student,q.id)||{status:'failed',total:null};
 if(result.status==='saved')localEarned++;
 if(result.status==='failed')pointSaveFailed=true;
 refreshFlashPointSummary();return result.status;
}
globalThis.addEventListener('storage',event=>{if(event.key===ledgerKey||event.key===null){refreshFlashPointSummary();syncFlashPoints()}});
let regCharacter=-1;
function openReg(mode='points'){if(busy||round>0)return;globalThis.NACharacterVoice?.clear();regMode=mode;regGrade=regClass=regSeat=0;regCharacter=-1;$('registration').hidden=false;renderReg()}
function renderReg(classroomCapacity=0){
 $('regWarning').textContent='';$('regTitle').textContent=regMode==='trial'?'自由冒險':'冒險家報到';$('regHelp').textContent=regMode==='trial'?'選擇年級與角色・不記錄書展點數':'選擇自己的班級座號與角色';$('regPoints').classList.toggle('active',regMode==='points');$('regFree').classList.toggle('active',regMode==='trial');$('classGroup').hidden=$('seatGroup').hidden=regMode==='trial';
 function fill(id,n,label,current,fn){const host=$(id);host.replaceChildren();if(!n){const p=document.createElement('div');p.className='regPlaceholder';p.style.gridColumn='1/-1';p.textContent=id==='regClasses'?'先選擇年級':'先選擇班級';host.append(p);return}for(let i=1;i<=n;i++){let b=document.createElement('button');b.textContent=label(i);b.classList.toggle('selected',current===i);b.setAttribute('aria-pressed',current===i);b.onclick=()=>fn(i);host.append(b)}}
 fill('regGrades',9,i=>i,regGrade,i=>{if(regGrade!==i){regGrade=i;regClass=regSeat=0}renderReg()});
 fill('regClasses',regGrade?classCount(regGrade):0,i=>regGrade*100+i,regClass,i=>{if(regClass!==i){regClass=i;regSeat=0}renderReg()});
 fill('regSeats',regClass?Math.max(seatCount(regGrade),Number.isInteger(classroomCapacity)?classroomCapacity:0):0,i=>String(i).padStart(2,'0'),regSeat,i=>{regSeat=i;renderReg()});
 const host=$('regCharacters');host.replaceChildren();chars.forEach((name,i)=>{let b=document.createElement('button');b.className='regAvatar'+(regCharacter===i?' selected':'');b.setAttribute('aria-pressed',regCharacter===i);let im=document.createElement('img');im.src=ASSETS.sprites[i][1];im.alt='';let label=document.createElement('span');label.textContent=name;b.append(im,label);b.onclick=()=>{const hadFocus=document.activeElement===b;regCharacter=i;globalThis.NACharacterVoice?.select(i);renderReg();if(hadFocus)host.children[i]?.focus()};host.append(b)});
 const ready=regGrade>0&&regCharacter>=0&&(regMode==='trial'||(regClass>0&&regSeat>0));$('regConfirm').disabled=!ready;
 const identity=regMode==='trial'?(regGrade?regGrade+' 年級・自由試玩':'選擇年級'):regSeat?`${regGrade*100+regClass} 班 ${String(regSeat).padStart(2,'0')} 號`:regClass?`${regGrade*100+regClass} 班・選擇座號`:regGrade?`${regGrade} 年級・選擇班級`:'選擇班級座號';$('regPath').textContent=identity+(regCharacter>=0?' ｜ '+chars[regCharacter]:'');
}
$('changeIdentity').onclick=()=>openReg();$('freePlay').onclick=()=>openReg('trial');$('regFree').onclick=()=>{regMode='trial';renderReg()};$('regPoints').onclick=()=>{regMode='points';renderReg()};
$('regConfirm').onclick=()=>{if(regGrade<1||regGrade>9||regCharacter<0||regCharacter>=chars.length)return;if(regMode==='points'){if(regClass<1||regClass>classCount(regGrade)||regSeat<1||regSeat>seatCount(regGrade))return;readLedger();try{if(!storageOK)throw Error();localStorage.setItem(ledgerKey,localStorage.getItem(ledgerKey)||'[]')}catch(e){storageOK=false;$('regWarning').textContent='本機儲存不可用，請改用自由試玩。';return}const classId=regGrade*100+regClass;student={id:String(classId)+String(regSeat).padStart(2,'0'),grade:regGrade,classId,seat:regSeat};trial=false}else{student=null;trial=true}localEarned=0;pointSaveFailed=false;flashPointState=null;character=regCharacter;document.querySelectorAll('.char').forEach((x,j)=>x.classList.toggle('active',j===character));level=band(regGrade);phase='ready';$('registration').hidden=true;sync();render()};
$('localRecord').onclick=()=>{let rows=readLedger();if(!rows){alert('無法讀取本機點數資料');return}let totals={};for(const r of rows){if(!totals[r.student_id])totals[r.student_id]=new Set();totals[r.student_id].add(r.question_id)}const csv='\ufeff班級座號,累積點數\r\n'+Object.entries(totals).sort().map(([id,ids])=>id+','+ids.size).join('\r\n');let u=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));let a=document.createElement('a');a.href=u;a.download='北美知識大亨_本機集點.csv';a.click();setTimeout(()=>URL.revokeObjectURL(u),1000)};
openReg();
function glide(a,b,stamp){return new Promise(resolve=>{const t0=performance.now();function tick(now){if(session!==stamp){resolve(false);return}const t=Math.min(1,(now-t0)/240);render(a[0]+.5+(b[0]-a[0])*t,a[1]+.5+(b[1]-a[1])*t,Math.sin(t*Math.PI)*24);if(t<1)requestAnimationFrame(tick);else resolve(true)}requestAnimationFrame(tick)})}
$('roll').onclick=async()=>{if(busy||round>=2||!level)return;busy=true;phase="moving";round++;sync();const stamp=session,n=1+Math.floor(Math.random()*6),[a,b]=angles[n-1];globalThis.NASound?.play('roll',{key:`roll:local:${stamp}:${round}`,durationMs:1050,diceCount:1});$('result').style.display='none';$('cube').getAnimations().forEach(a=>a.cancel());$('mover').getAnimations().forEach(a=>a.cancel());$('cube').animate([{transform:'rotateX(0deg) rotateY(0deg)'},{transform:'rotateX(360deg) rotateY(430deg) rotateZ(180deg)'},{transform:`rotateX(${720+a}deg) rotateY(${720+b}deg) rotateZ(360deg)`}],{duration:1050,fill:'forwards',easing:'cubic-bezier(.15,.3,.3,1)'});$('mover').animate([{transform:'translate(0,0)'},{transform:'translate(-55px,-40px)',offset:.22},{transform:'translate(-95px,26px)',offset:.47},{transform:'translate(-35px,-14px)',offset:.68},{transform:'translate(0,0)'}],{duration:1050,fill:'forwards'});await wait(1080);if(stamp!==session)return;$('result').textContent=n+' 點';$('result').style.display='block';if(!await moveSteps(n,stamp))return;await onArrival(stamp);};

const special=new Set([0,5,13,21,29]);const pad=n=>String(n).padStart(2,'0');const knowledge=Array.from({length:32},(_,i)=>i).filter(i=>!special.has(i));
function pick(a){return a[Math.floor(Math.random()*a.length)]}
function shuffle(a){a=a.slice();for(let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]]}return a}
function pickFlashQuestion(pool){
 let candidates=pool.filter(q=>!seen.has(q.id));
 if(student&&!trial&&!document.body.classList.contains('classroom')){
  const total=refreshFlashPointSummary();
  if(total?.ok){
   const credited=new Set(total.questionIds),fresh=candidates.filter(q=>!credited.has(q.id));
   // Keep the tile/event topic even after every question in that topic is credited.
   if(fresh.length)candidates=fresh;
  }
 }
 const q=pick(candidates.length?candidates:pool);seen.add(q.id);return q;
}
function chooseQuestion(tile=null,allowed=null){let a=BANK.filter(q=>q.level===level&&(tile===null||q.tile_id===pad(tile))&&(!allowed||allowed.includes(Number(q.tile_id))));if(!a.length)a=BANK.filter(q=>q.level===level);return pickFlashQuestion(a)}
function makeSpan(cls,txt){let el=document.createElement('span');el.className=cls;if(txt!==undefined)el.textContent=txt;return el}
// Phonetics belong to the younger recess reading mode, never to classroom play.
function usesZhuyin(){return level==='L'&&!document.body?.classList.contains('classroom')&&!document.body?.classList.contains('onlineClassroom')}
function write(el,text,tokens){el.replaceChildren();if(!usesZhuyin()||!Array.isArray(tokens)){el.textContent=text;return}for(const t of tokens){if(!t.zhuyin){el.append(makeSpan('plain',t.text));continue}let u=makeSpan('unit'),han=makeSpan('han',t.text),ph=makeSpan('phon'),sy=makeSpan('syll');let tone=[...t.zhuyin].find(x=>'˙ˊˇˋ'.includes(x));if(tone==='˙')ph.append(makeSpan('light',tone));for(const b of t.zhuyin.replace(/[˙ˊˇˋ]/g,''))sy.append(makeSpan('',b));ph.append(sy);if(tone&&tone!=='˙')ph.append(makeSpan('tone',tone));u.append(han,ph);el.append(u)}}
function openOverlay(title,note){$('overlay').hidden=false;$('questionCard').classList.toggle('low',usesZhuyin());$('qtitle').textContent=title;$('qmeta').textContent=`第 ${recessQuestionNumber()}／${recessQuestionTotal()} 題・答對 ${score} 題`;$('eventNotice').textContent=note||'';$('questionCard').scrollTop=0}
function showQuestion(q,note=''){phase='question';current=q;answered=false;openOverlay(q.tile_name,note);write($('qtitle'),q.tile_name,q.zhuyin?.tile_name);$('eventChoice').hidden=true;$('eventChoice').replaceChildren();$('cardFlip').hidden=true;$('cardFlip').replaceChildren();$('qbody').hidden=false;$('feedback').hidden=true;$('feedback').replaceChildren();$('continue').hidden=true;$('opts').replaceChildren();$('qimages').replaceChildren();
const assets=q.image_assets.map(id=>PHOTO[id]).filter(Boolean);const local=assets.filter(a=>a.embedded);let displayed=0;
function fig(a,url,remote){const f=document.createElement('figure'),im=document.createElement('img'),cap=document.createElement('figcaption');im.alt=a.title;im.referrerPolicy='no-referrer';im.decoding='async';cap.textContent=a.title+(a.kind==='photo_candidate'?'｜展板攝影候選':a.kind==='symbol'?'｜旗幟':a.kind==='reference'?'｜展板參考圖':'｜外部候選圖');f.append(im,cap);if(remote){let credit=makeSpan('photoCredit',(a.credit||'')+'｜'+a.rights);f.append(credit)}im.onerror=()=>{im.remove();cap.textContent=a.title+'｜圖片未載入，請直接閱讀文字';f.classList.add('photoPlaceholder')};im.src=url;$('qimages').append(f);displayed++}
for(const a of assets){if(a.embedded)fig(a,a.embedded,false);else if($('onlinePhotos').checked&&a.online_candidate)fig(a,a.image_url,true)}
$('photoNote').textContent=displayed?(assets.length>displayed?'部分照片尚未取得。':''):'此題尚無可顯示的照片，請依閱讀資料作答。';
// Detailed sources in teacher review, never interrupt the student's timed game.
write($('passage'),q.passage,q.zhuyin?.passage);write($('stem'),q.question,q.zhuyin?.question);$('sourceNote').textContent=q.id+'｜'+q.source;
for(const i of shuffle(q.options.map((_,i)=>i))){const b=document.createElement('button');b.dataset.index=i;write(b,q.options[i],q.zhuyin?.options?.[i]);b.onclick=()=>answer(i);$('opts').append(b)}
globalThis.NAStudentInterface?.refreshQuestion();
}
function answer(i){if(phase!=='question'||answered||!current)return;answered=true;phase='feedback';let q=current,ok=i===q.correct_index;if(!ok||!recessIsFinalQuestion()||globalThis.NAVehicleControls?.isClass())globalThis.NASound?.play(ok?'correct':'wrong',{key:`answer:local:${session}:${recessQuestionNumber()}`});let credit='none';if(ok){score+=q.points;credit=recordPoint(q);}for(const b of $('opts').children){b.disabled=true;if(Number(b.dataset.index)===q.correct_index)b.classList.add('right');else if(Number(b.dataset.index)===i)b.classList.add('wrong')}$('feedback').hidden=false;let strong=document.createElement('strong');strong.textContent=ok?('答對了！'+(credit==='saved'?'本機集點＋1':credit==='duplicate'?'此題已集點，不重複入帳':credit==='failed'?'本機入帳失敗':'試玩＋1分（不集點）')):'正確答案：';$('feedback').append(strong);if(!ok){let d=document.createElement('div');write(d,q.correct_answer,q.zhuyin?.correct_answer);$('feedback').append(d)}let d=document.createElement('div');write(d,q.explanation,q.zhuyin?.explanation);$('feedback').append(d);$('continue').textContent=recessContinueLabel();$('continue').hidden=false;$('qmeta').textContent=`第 ${recessQuestionNumber()}／${recessQuestionTotal()} 題・答對 ${score} 題`;sync();}
// Walking and direct card flights use the same diamond projection as render().
function walkingView(a,b){
 const [x,y]=P(...a),[u,v]=P(...b);
 return u===x?(v<y?3:1):(u<x?2:0);
}
async function moveSteps(count,stamp,sound=true){let sign=count<0?-1:1;for(let j=0;j<Math.abs(count);j++){const next=(pos+sign+32)%32,A=coords[pos],B=coords[next];dir=walkingView(A,B);if(!await glide(A,B,stamp))return false;pos=next;if(sound)globalThis.NASound?.play('step');render();sync()}return session===stamp}
const CHANCE=[{label:'順風旅行',detail:'向前移動3格',step:3,icon:'➜'},{label:'走錯路了',detail:'向後移動2格',step:-2,icon:'↶'},{label:'北美特快車',detail:'前往一個國旗挑戰格',targets:[8,16,24],icon:'🚆'},{label:'乘風而行',detail:'前往隨機知識格',targets:knowledge,icon:'✈'},{label:'荒野探險',detail:'前往荒野公園',targets:[17,18,19,20],icon:'🌲'},{label:'我的旅程',detail:'選擇一個目的地',choice:true,icon:'🧭'}];
const FATE=[{label:'閱讀判斷',detail:'依據閱讀資料選出答案',kind:'truth',icon:'✓'},{label:'火眼金睛',detail:'觀察圖像與文字線索',kind:'image',icon:'◉'},{label:'北美比一比',detail:'比較不同地區的特色',kind:'compare',icon:'↔'},{label:'臺灣連線',detail:'發現臺灣與北美的連結',kind:'taiwan',icon:'🌏'},{label:'時光旅行',detail:'探索歷史與文化的故事',kind:'history',icon:'⌛'},{label:'神祕寶箱',detail:'隨機閱讀挑戰',kind:'random',icon:'🎁'}];
// 命運事件只選取正式題庫原題，保留題幹、選項、答案、解析與注音；不另製是非變體。
function fatePool(kind){let all=BANK.filter(q=>q.level===level);let pool=all.filter(q=>{let t=Number(q.tile_id),words=q.passage+' '+q.question;switch(kind){case 'truth':return q.options.length===2;case 'image':return q.image_assets.some(id=>PHOTO[id]?.embedded)&&!/政治|貨幣/.test(words);case 'compare':return [1,8,16,24,25,26,28,30].includes(t)&&/比較|不同|相同|哪一|哪項|何者|哪個/.test(q.question);case 'taiwan':return /臺灣|台灣|李安|蕭青陽/.test(words);case 'history':return [2,9,10,11,12,14,15,22,23,25,27,30].includes(t);default:return true}});return pool.length?pool:all}
function chooseFate(kind){return pickFlashQuestion(fatePool(kind))}
function eventCard(type,ev){phase='event';openOverlay(type==='chance'?'機會 CHANCE':'命運 COMMUNITY CHEST','');$('qbody').hidden=true;$('eventChoice').hidden=false;$('eventChoice').replaceChildren();const host=$('cardFlip');host.hidden=false;host.replaceChildren();let inner=document.createElement('div');inner.className='flipInner';let front=document.createElement('div');front.className='eventFace '+type;let ftitle=document.createElement('strong');ftitle.textContent=type==='chance'?'機會':'命運';let ficon=document.createElement('b');ficon.textContent=type==='chance'?'?':'🎁';let fl=document.createElement('span');fl.textContent=type==='chance'?'CHANCE':'COMMUNITY CHEST';front.append(ftitle,ficon,fl);let back=document.createElement('div');back.className='eventFace back';let icon=document.createElement('b');icon.textContent=ev.icon;let title=document.createElement('strong');title.textContent=ev.label;let detail=document.createElement('span');detail.textContent=ev.detail;back.append(icon,title,detail);if(ev.bonus){globalThis.NAStudentReading?.label(ftitle,ftitle.textContent);globalThis.NAStudentReading?.label(title,ev.label);globalThis.NAStudentReading?.label(detail,ev.detail)}inner.append(front,back);host.append(inner);return inner}
const RECESS_BONUS_CARD=Object.freeze({label:'多挑戰一題',detail:'完成兩題後，再挑戰一題。',bonus:true,kind:'random',icon:'＋1'});
let usedChance=new Set(),usedFate=new Set();function drawEvent(deck,used){let opts=deck.filter(e=>!used.has(e.label));if(!opts.length){used.clear();opts=deck}let ev=pick(opts);used.add(ev.label);return ev}
async function onArrival(stamp){if(session!==stamp)return;let isChance=pos===5||pos===21,isFate=pos===13||pos===29;if(!isChance&&!isFate){showQuestion(chooseQuestion(pos===0?null:pos),pos===0?'起點｜隨機閱讀挑戰':'');return}
 const extra=drawRecessBonus(isChance?'chance':'fate');const ev=extra?RECESS_BONUS_CARD:isChance?drawEvent(CHANCE,usedChance):drawEvent(FATE,usedFate),note=(isChance?'機會':'命運')+'｜'+ev.label+'：'+ev.detail;const inner=eventCard(isChance?'chance':'fate',ev);await wait(220);if(stamp!==session)return;let anim=inner.animate([{transform:'rotateY(0deg) scale(.95)'},{transform:'rotateY(90deg) scale(1.05)',offset:.5},{transform:'rotateY(180deg) scale(1)'}],{duration:620,fill:'forwards',easing:'ease-in-out'});await anim.finished.catch(()=>{});if(stamp!==session)return;
 if(ev.step<0){
   globalThis.NASound?.play('negativeCard',{character,key:'card:local:'+stamp+':'+round});
   phase='moving';$('overlay').hidden=true;$('cardFlip').hidden=true;
   const vehicles=globalThis.NAVehicleControls;
   const arrived=vehicles?.isClass()?await vehicles.travel(ev.step,stamp,'event'):await moveSteps(ev.step,stamp);
   if(arrived&&session===stamp)showQuestion(chooseQuestion(special.has(pos)?null:pos),note);
   return;
 }
 let dests=isChance&&ev.choice?shuffle(knowledge).slice(0,3):[isChance&&ev.targets?pick(ev.targets):null];for(const dest of dests){let btn=document.createElement('button');btn.textContent=ev.bonus?'繼續挑戰':isChance?(ev.choice?names[dest]:'出發！'):'開始閱讀挑戰';btn.onclick=async()=>{if(phase!=='event'||session!==stamp)return;phase='moving';$('overlay').hidden=true;$('cardFlip').hidden=true;if(ev.bonus){showQuestion(chooseQuestion(),note);return}if(!isChance){showQuestion(chooseFate(ev.kind),note);return}const vehicles=globalThis.NAVehicleControls;if(vehicles?.isClass()){const arrived=dest!==null?await vehicles.travelTo(dest,stamp):await vehicles.travel(ev.step,stamp,'event');if(!arrived||session!==stamp)return;}else if(dest!==null){let start=coords[pos],target=coords[dest]; // animated flight arc instead of instant teleport
 dir=walkingView(start,target);await new Promise(resolve=>{let t0=performance.now();function fly(now){if(session!==stamp){resolve();return}let t=Math.min(1,(now-t0)/640);render(start[0]+.5+(target[0]-start[0])*t,start[1]+.5+(target[1]-start[1])*t,Math.sin(Math.PI*t)*78);if(t<1)requestAnimationFrame(fly);else resolve()}requestAnimationFrame(fly)});if(session!==stamp)return;pos=dest;globalThis.NASound?.play('step');render();sync()}else if(!await moveSteps(ev.step,stamp))return;showQuestion(chooseQuestion(special.has(pos)?null:pos),note)};$('eventChoice').append(btn)}
globalThis.NAStudentInterface?.refreshQuestion();
}
$('continue').onclick=()=>{
 if(phase!=='feedback')return;
 $('overlay').hidden=true;current=null;
 if(round>=2&&recessBonus&&!recessBonusActive){
  recessBonusActive=true;busy=true;
  showQuestion(chooseQuestion(),'加碼挑戰');sync();return;
 }
 busy=false;
 if(round>=2){
  phase='finished';$('summary').hidden=false;
  const total=refreshFlashPointSummary(),totalText=total?.ok?`${total.total} 點`:'暫時無法讀取';
  $('summaryText').textContent=`${student?student.id+'｜':''}${chars[character]}｜答對 ${score}／${recessQuestionTotal()} 題・${trial?'試玩不集點':`本機新增 ${localEarned} 點・本機累積 ${totalText}${pointSaveFailed?'（有儲存失敗）':''}`}`;
  globalThis.NAFeedback?.setResults({
   key:`flash:${session}`,completionSound:'completionApplause',title:'本局冒險完成！',eyebrow:recessBonus?'下課快閃・加碼挑戰':'下課快閃・兩次探索',triggerLabel:'查看本局結果',
   identity:`${student?student.classId+' 班 '+student.seat+' 號｜':'自由試玩｜'}${chars[character]}`,
   stats:trial?[{label:'完成題數',value:`${recessQuestionTotal()} 題`},{label:'答對題數',value:`${score}／${recessQuestionTotal()}`},{label:'試玩得分',value:`${score} 分`}]:[{label:'本局答對',value:`${score}／${recessQuestionTotal()}`},{label:'本機新增點數',value:`${localEarned} 點`},{label:'本機累積點數',value:totalText}],
   message:trial?'本次為自由試玩，不計入書展集點。':pointSaveFailed||!total?.ok?'部分點數未能儲存或讀取；本局新增只計算成功儲存的點數。請保留本頁並請老師協助。':'上方為本機點數；跨裝置累積以畫面中的雲端點數及教師後台為準。同一題只集點一次。',
   primaryLabel:'下一位冒險家',onPrimary:()=>{resetGame(true);globalThis.NASound?.play('confirm')},secondaryLabel:'返回棋盤'
  },{autoOpen:true});
 }else{phase='ready'}
 sync();
};
function resetGame(keepPos){globalThis.NASound?.stopAll();globalThis.NAFeedback?.clearResults();session++;busy=false;round=score=0;recessBonus=null;recessBonusActive=false;level=null;current=null;answered=false;seen.clear();usedChance.clear();usedFate.clear();phase='setup';student=null;trial=false;localEarned=0;pointSaveFailed=false;flashPointState=null;if(!keepPos){pos=0;dir=1}$('overlay').hidden=true;$('cardFlip').hidden=true;$('cardFlip').replaceChildren();$('summary').hidden=true;$('cube').getAnimations().forEach(a=>a.cancel());$('mover').getAnimations().forEach(a=>a.cancel());$('result').style.display='none';sync();render();openReg()}
$('reset').onclick=()=>{if(round>0&&phase!=='finished'&&!confirm('結束本局並重新開始？已儲存的點數不會取消。'))return;resetGame(false)};$('nextPlayer').onclick=()=>{resetGame(true);globalThis.NASound?.play('confirm')};
Promise.all([...imgs.flat(),...land].map(i=>i.complete?Promise.resolve():new Promise(r=>{i.onload=r;i.onerror=r}))).then(()=>{groundReady=false;sync();render()});

function renderReview(){const query=$('assetSearch').value.trim().toLowerCase(),rows=$('assetRows');rows.replaceChildren();let matches=BANK.filter(q=>!query||[q.id,q.tile_name,q.question].join(' ').toLowerCase().includes(query));for(const q of matches){let tr=document.createElement('tr'),td=document.createElement('td'),imgsCell=document.createElement('td');td.textContent=q.id+'｜'+q.question;for(const id of q.image_assets){let a=PHOTO[id];if(!a)continue;let div=document.createElement('div');div.textContent=a.title+'｜'+(a.embedded?(a.kind==='photo_candidate'?'本機攝影候選':'本機參考圖'):(a.online_candidate?'連線候選（未測）':a.source_url?'已定位來源／未下載':'尚缺來源'));if(a.source_url){let link=document.createElement('a');link.href=a.source_url;link.target='_blank';link.rel='noopener noreferrer';link.textContent='來源';link.style.marginLeft='8px';div.append(link)}imgsCell.append(div)}tr.append(td,imgsCell);rows.append(tr)}let local=BANK.filter(q=>q.image_assets.some(id=>PHOTO[id]?.embedded)).length;let source=BANK.filter(q=>q.image_assets.some(id=>PHOTO[id]?.embedded||PHOTO[id]?.source_url)).length;let online=BANK.filter(q=>q.image_assets.some(id=>PHOTO[id]?.online_candidate)).length;$('assetCounts').textContent=`共 ${BANK.length} 題｜本機圖像 ${local} 題（含旗幟、作品等非照片）｜具本機圖或來源 ${source} 題｜外部可嘗試載入 ${online} 題（尚未實測）｜目前篩選 ${matches.length} 題。授權與圖像真實性仍待確認，不使用AI生成照片。`}
$('reviewAssets').onclick=()=>{if(busy)return;$('assetReview').hidden=false;renderReview()};$('closeReview').onclick=()=>$('assetReview').hidden=true;$('assetSearch').oninput=renderReview;
