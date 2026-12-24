(function (root) {
  'use strict';
  if (root.NACharacterVoice) return;
  const doc = root.document;
  const lines = root.NACharacterVoiceData || [];
  const listeners = new Set();
  const clips = new Map();
  let selected = -1, state = 'idle', message = '', active = null, generation = 0, timeout = null;
  function visible() { return !doc || (!doc.hidden && doc.visibilityState !== 'hidden'); }
  function isMuted() { return Boolean(root.NASound?.isMuted()); }
  function snapshot() { return { selected, state, message, muted:isMuted(), line:lines[selected] || null }; }
  function notify() { const value=snapshot();for(const listener of listeners){try{listener(value);}catch(_){}} }
  function clearTimer() { if(timeout!==null){root.clearTimeout(timeout);timeout=null;} }
  function stop(reason) {
    generation++;clearTimer();
    const old=active;active=null;
    if(old){
      old.onplaying=old.onended=old.onerror=null;
      try{old.pause();old.currentTime=0;}catch(_){}
    }
    state=reason || (selected<0?'idle':'stopped');
    message='';
    notify();
  }
  function fail(token,kind) {
    if(token!==generation)return;
    stop(kind==='NotAllowedError'?'blocked':'error');
    message=kind==='NotAllowedError'?'請按「重播台詞」啟動聲音。':'語音暫時無法播放，請按「重播台詞」再試一次。';
    notify();
  }
  function select(index) {
    const number=typeof index==='string'?lines.findIndex(line=>line.id===index):index;
    if(!Number.isInteger(number)||number<0||number>=lines.length)return false;
    stop();
    selected=number;
    if(isMuted()){state='muted';message='聲音目前關閉。';notify();return false;}
    if(!visible()){state='stopped';notify();return false;}
    if(typeof root.Audio!=='function'){state='unsupported';message='此瀏覽器無法播放角色語音。';notify();return false;}
    const token=++generation;
    state='loading';message='正在載入角色台詞…';notify();
    let clip;
    try{
      clip=clips.get(number);
      if(!clip || clip.error){
        if(clip&&typeof clip.remove==='function')clip.remove();
        clip=new root.Audio(lines[number].file);clip.preload='auto';clip.hidden=true;
        if(typeof clip.setAttribute==='function'){clip.setAttribute('data-character-voice',lines[number].id);clip.setAttribute('aria-hidden','true');}
        if(doc?.body&&typeof doc.body.appendChild==='function')doc.body.appendChild(clip);
        clips.set(number,clip);
      }
      clip.volume=0.9;clip.loop=false;
      clip.currentTime=0;
      active=clip;
      clip.onplaying=()=>{if(token===generation&&active===clip){clearTimer();state='playing';message='正在播放';notify();}};
      clip.onended=()=>{if(token===generation&&active===clip){clearTimer();active=null;state='ended';message='台詞播放完畢';notify();}};
      clip.onerror=()=>{if(token===generation){clips.delete(number);fail(token,'MediaError');if(typeof clip.remove==='function')clip.remove();}};
      timeout=root.setTimeout(()=>{if(token===generation&&state==='loading')fail(token,'TimeoutError');},10000);
      // Call play synchronously in the user's click handler, before any await.
      // A rejected browser playback promise is visible and can be retried.
      const started=clip.play();
      if(started&&typeof started.then==='function'){
        started.then(()=>{if(token===generation&&active===clip){clearTimer();state='playing';message='正在播放';notify();}})
          .catch(error=>fail(token,error?.name));
      }
      return true;
    }catch(error){fail(token,error?.name);return false;}
  }
  function replay(enableSound) {
    if(selected<0)return false;
    if(enableSound&&isMuted())root.NASound?.setMuted(false);
    if(enableSound)void root.NASound?.unlock();
    return select(selected);
  }
  function clear() { stop();selected=-1;state='idle';message='';notify(); }
  function subscribe(listener) {
    if(typeof listener!=='function')return ()=>{};
    listeners.add(listener);try{listener(snapshot());}catch(_){}
    return ()=>listeners.delete(listener);
  }
  root.NACharacterVoice=Object.freeze({select,replay,stop,clear,subscribe,state:snapshot});
  root.NASound?.subscribe?.(value=>{
    if(value.muted||(value.stopped&&!value.preserveCharacterVoice))stop(value.muted?'muted':'stopped');
    else notify();
  });
  if(doc&&typeof doc.addEventListener==='function'){
    doc.addEventListener('visibilitychange',()=>{if(!visible())stop();});
  }
  if(typeof root.addEventListener==='function')root.addEventListener('pagehide',()=>stop());
})(typeof window!=='undefined'?window:globalThis);
