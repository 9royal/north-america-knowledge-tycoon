/* Google Identity Services: never keep ID tokens in local/session storage. */
(function(){
  'use strict';
  const $=id=>document.getElementById(id);
  let flight=null, ready=false, generation=0;
  const status=(message)=>{const node=$('googleLoginStatus');if(node)node.textContent=message;};
  async function json(path,options={}){
    const response=await fetch(path,{...options,credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json',...(options.headers||{})}});
    const data=await response.json();
    if(!response.ok||data.ok!==true)throw Error(data.error?.message||'暫時無法完成登入。');
    return data;
  }
  let library;
  function loadGoogle(){
    if(window.google?.accounts?.id)return Promise.resolve();
    if(!library)library=new Promise((resolve,reject)=>{
      const script=document.createElement('script');script.src='https://accounts.google.com/gsi/client';script.async=true;
      const timer=setTimeout(()=>{script.remove();reject(Error('Google 登入服務連線逾時，請重試。'));},12000);
      script.onload=()=>{clearTimeout(timer);window.google?.accounts?.id?resolve():reject(Error('Google 登入服務未成功載入。'));};
      script.onerror=()=>{clearTimeout(timer);script.remove();reject(Error('無法連線 Google 登入服務，請檢查網路。'));};
      document.head.append(script);
    }).catch(err=>{library=null;throw err;});
    return library;
  }
  function prepare(force=false){
    if(flight&&!force)return flight;
    if(ready&&!force)return Promise.resolve();
    const epoch=++generation;ready=false;status('正在準備 Google 教師登入…');
    const box=$('googleLoginButton'),retry=$('googleLoginRetry');if(!box)return Promise.resolve();
    box.replaceChildren();if(retry)retry.hidden=true;
    flight=(async()=>{
      try{
        const [{clientId,nonce}]=await Promise.all([json('/api/auth/config'),loadGoogle()]);
        if(epoch!==generation)return;
        window.google.accounts.id.initialize({client_id:clientId,nonce,ux_mode:'popup',auto_select:false,callback:async response=>{
          if(epoch!==generation||!response?.credential)return;
          box.replaceChildren();status('正在驗證教師身分…');
          try{
            await json('/api/auth/google',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({credential:response.credential})});
            status('教師身分驗證成功。');window.location.reload();
          }catch(error){ready=false;status(error.message||'無法完成登入。');if(retry)retry.hidden=false;}
        }});
        window.google.accounts.id.renderButton(box,{theme:'outline',size:'large',text:'signin_with',shape:'rectangular'});
        ready=true;status('請使用已授權的 Google 教師帳號。');
        if(retry)retry.hidden=false;
      }catch(error){if(epoch===generation){status(error.message||'登入暫時無法使用。');if(retry)retry.hidden=false;}}
      finally{if(epoch===generation)flight=null;}
    })();return flight;
  }
  async function logout(){
    const button=$('signOut');if(button)button.disabled=true;
    try{await json('/api/auth/logout',{method:'POST'});window.google?.accounts?.id?.disableAutoSelect();window.location.reload();}
    catch(error){if(button)button.disabled=false;const node=$('noticeText');if(node){node.textContent=error.message;$('notice').hidden=false;}}
  }
  $('googleLoginRetry')?.addEventListener('click',()=>prepare(true));
  $('signinTop')?.addEventListener('click',event=>{event.preventDefault();prepare(true);$('authPanel')?.scrollIntoView({block:'nearest'});});
  $('signOut')?.addEventListener('click',logout);
  window.NAGoogleLogin={prepare,logout,authenticated(value){if($('signOut'))$('signOut').hidden=!value;if(!value)prepare();}};
})();
