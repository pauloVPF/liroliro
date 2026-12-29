'use strict';
// Login, cadastro e criação do cofre. A senha do cofre nunca é enviada ao Supabase.
const VAULT_CACHE_KEY='liroliro.cloud.rememberedVault.v1';
function cacheMap(){try{return JSON.parse(localStorage.getItem(VAULT_CACHE_KEY)||'{}')}catch{return {}}}
function saveCacheMap(map){localStorage.setItem(VAULT_CACHE_KEY,JSON.stringify(map))}
function normalizeMail(v){return String(v||'').trim().toLowerCase()}
async function cacheVaultSecret(email,accountPassword,secret){
  let mail=normalizeMail(email);if(!mail||!accountPassword||!secret)return;
  let salt=random(16),iv=random(12),k=await derive(accountPassword,salt),ct=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encoder.encode('liroliro-remembered-vault|'+mail)},k,encoder.encode(secret));
  let map=cacheMap();map[mail]={salt:b64(salt),iv:b64(iv),ct:b64(new Uint8Array(ct)),savedAt:new Date().toISOString()};saveCacheMap(map)
}
async function readCachedVaultSecret(email,accountPassword){
  let mail=normalizeMail(email),item=cacheMap()[mail];if(!item)return null;
  try{
    let k=await derive(accountPassword,un64(item.salt));
    let pt=await crypto.subtle.decrypt({name:'AES-GCM',iv:un64(item.iv),additionalData:encoder.encode('liroliro-remembered-vault|'+mail)},k,un64(item.ct));
    return decoder.decode(pt)
  }catch{return null}
}
function forgetCachedVaultSecret(email){let mail=normalizeMail(email);if(!mail)return;let map=cacheMap();if(mail in map){delete map[mail];saveCacheMap(map)}}
function refreshVaultUi(){
  let email=normalizeMail(el('cloud-email')?.value),has=!!cacheMap()[email],hint=el('cloud-vault-hint'),forget=el('cloud-forget-secret'),field=el('cloud-vault-password'),wrap=el('unlock-form');
  if(wrap)wrap.classList.toggle('vault-cached',has);
  if(forget)forget.hidden=!has;
  if(field)field.required=false; // no primeiro acesso ainda não existe senha do cofre: validação acontece depois do login
  if(hint)hint.textContent=has?'Este dispositivo já lembra o cofre para este e-mail. Você pode deixar o campo em branco e entrar só com a senha da conta.':'No primeiro acesso, deixe em branco: você cria o cofre logo depois de entrar.'
}
el('cloud-email').addEventListener('input',refreshVaultUi);
el('cloud-forget-secret').addEventListener('click',()=>{forgetCachedVaultSecret(el('cloud-email').value);refreshVaultUi();notice('Cofre salvo removido deste dispositivo.')});

// ---------- Gerador de senha do cofre ----------
// Sem caracteres ambíguos (0/O, 1/l/I), para facilitar digitar em outro aparelho.
// 71 símbolos possíveis: 20 caracteres ≈ 120 bits de entropia.
const SECRET_SETS=['ABCDEFGHJKLMNPQRSTUVWXYZ','abcdefghijkmnopqrstuvwxyz','23456789','!@#$%&*?+=-_.:'];
function randomBelow(n){let limit=Math.floor(0x100000000/n)*n,x=new Uint32Array(1);do crypto.getRandomValues(x);while(x[0]>=limit);return x[0]%n}
function generateVaultSecret(length=20){
  let all=SECRET_SETS.join(''),out=SECRET_SETS.map(s=>s[randomBelow(s.length)]);
  while(out.length<length)out.push(all[randomBelow(all.length)]);
  for(let i=out.length-1;i>0;i--){let j=randomBelow(i+1);[out[i],out[j]]=[out[j],out[i]]}
  return out.join('')
}
function showSecret(on){el('setup-secret').type=on?'text':'password';el('setup-show').textContent=on?'Ocultar':'Mostrar';el('setup-show').setAttribute('aria-pressed',String(on))}
function updateStrength(){
  let s=el('setup-secret').value,h=el('setup-strength');el('setup-copy-secret').disabled=!s;
  if(!s){h.textContent='Mínimo de 20 caracteres.';h.classList.remove('good');return}
  let ok=s.length>=20;h.classList.toggle('good',ok);h.textContent=ok?`✓ ${s.length} caracteres.`:`${s.length} de 20 caracteres.`
}
el('setup-secret').addEventListener('input',updateStrength);
el('setup-show').onclick=()=>showSecret(el('setup-secret').type==='password');
el('setup-generate').onclick=()=>{
  let s=generateVaultSecret(20);el('setup-secret').value=s;el('setup-confirm').value=s;showSecret(true);updateStrength();
  el('setup-strength').textContent='✓ Senha forte gerada: 20 caracteres com letras, números e símbolos. Copie e guarde num gerenciador de senhas.'
};
el('setup-copy-secret').onclick=async()=>{
  let h=el('setup-strength');
  try{await navigator.clipboard.writeText(el('setup-secret').value);h.textContent='✓ Copiada. Cole no seu gerenciador de senhas.'}
  catch{h.textContent='Não foi possível copiar. Clique em Mostrar, selecione a senha e copie manualmente.'}
};

// ---------- Abas da tela inicial ----------
let pendingSetup=null,setupMode='new',setupTimer=null,signupOpen=null;
function gateMode(mode){
  for(let [id,m] of [['unlock-form','login'],['signup-panel','signup'],['vault-setup','setup'],['recover-form','recover'],['reset-form','reset'],['resume-panel','resume']])el(id).hidden=mode!==m;
  el('gate-tabs').hidden=!['login','signup'].includes(mode);
  el('tab-login').setAttribute('aria-selected',String(mode==='login'));
  el('tab-signup').setAttribute('aria-selected',String(mode==='signup'));
  el('gate-copy').textContent={setup:'Último passo: proteja seus dados com a senha do cofre.',signup:'Comece a organizar as finanças do ano.',recover:'Sem problema: vamos te ajudar a voltar.',reset:'Escolha a nova senha da sua conta.',resume:'Este dispositivo está conectado.'}[mode]||'Entre com sua conta e a senha do cofre.';
  el('gate-error').textContent='';
  if(mode==='signup')loadSignupState();
  if(['login','recover'].includes(mode))prepareCaptcha(mode).catch(()=>{});
}

// ---------- CAPTCHA (Cloudflare Turnstile) ----------
// Só fica ativo quando cloud-config.js tem turnstileSiteKey. O token vai para o Supabase
// em gotrue_meta_security.captcha_token (login, cadastro e recuperação de senha).
const CAPTCHA_KEY=typeof CLOUD_CONFIG.turnstileSiteKey==='string'?CLOUD_CONFIG.turnstileSiteKey.trim():'';
let captchaScript=null;const captchaWidgets={};
function loadTurnstile(){
  if(!captchaScript)captchaScript=new Promise((ok,fail)=>{
    let s=document.createElement('script');s.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';s.async=true;
    s.onload=()=>window.turnstile?ok(window.turnstile):fail(Error('Não foi possível carregar a verificação de segurança.'));
    s.onerror=()=>{captchaScript=null;fail(Error('Não foi possível carregar a verificação de segurança. Verifique sua internet e tente de novo.'))};
    document.head.append(s)
  });
  return captchaScript
}
async function prepareCaptcha(name){
  if(!CAPTCHA_KEY)return;
  let slot=document.querySelector(`[data-captcha="${name}"]`);if(!slot||captchaWidgets[name]!==undefined)return;
  let t=await loadTurnstile();if(captchaWidgets[name]!==undefined)return;
  captchaWidgets[name]=t.render(slot,{sitekey:CAPTCHA_KEY,language:'pt-br',size:'flexible',appearance:'interaction-only'});
}
async function captchaBody(name){
  if(!CAPTCHA_KEY)return {};
  await prepareCaptcha(name);
  for(let i=0;i<75;i++){let tok=window.turnstile.getResponse(captchaWidgets[name]);if(tok)return {gotrue_meta_security:{captcha_token:tok}};await new Promise(r=>setTimeout(r,200))}
  throw Error('Confirme a verificação de segurança e tente de novo.')
}
function resetCaptcha(name){if(CAPTCHA_KEY&&window.turnstile&&captchaWidgets[name]!==undefined)try{window.turnstile.reset(captchaWidgets[name])}catch{}}
el('tab-login').onclick=()=>gateMode('login');
el('tab-signup').onclick=()=>gateMode('signup');
async function loadSignupState(){
  if(signupOpen===null){try{let s=await cloudRequest('/auth/v1/settings',{token:null});signupOpen=s?.disable_signup===false}catch{}}
  el('signup-form').hidden=!signupOpen||!el('signup-done').hidden;el('signup-closed').hidden=!!signupOpen;
  if(!el('signup-form').hidden)prepareCaptcha('signup').catch(()=>{});
}
// As mensagens já chegam traduzidas por friendlyCloudError (cloud-core.js).
function authError(err){return err.message}

// ---------- Novo usuário (cadastro) ----------
el('signup-form').addEventListener('submit',async e=>{
  e.preventDefault();
  let btn=el('signup-button');if(btn.disabled)return;btn.disabled=true;el('gate-error').textContent='';
  let name=el('signup-name').value.trim(),email=el('signup-email').value.trim(),password=el('signup-password').value,confirmation=el('signup-confirm').value;
  try{
    if(!name||name.length>40)throw Error('Informe seu nome (até 40 caracteres).');
    if(password.length<10)throw Error('A senha da conta precisa de pelo menos 10 caracteres.');
    if(password!==confirmation)throw Error('As senhas da conta não conferem.');
    let res=await cloudRequest('/auth/v1/signup?redirect_to='+encodeURIComponent(location.origin+'/'),{method:'POST',token:null,body:{email,password,data:{display_name:name},...await captchaBody('signup')}});
    el('signup-form').hidden=true;
    let done=el('signup-done');done.hidden=false;
    done.textContent=res?.access_token?'Conta criada. Use Entrar para continuar.':`Se o e-mail ${email} ainda não tiver conta, enviamos um link de confirmação. Confirme e depois use Entrar.`;
    el('cloud-email').value=email;refreshVaultUi();
  }catch(err){el('gate-error').textContent=authError(err)}
  finally{btn.disabled=false;el('signup-password').value='';el('signup-confirm').value='';resetCaptcha('signup')}
});
// Volta do link de confirmação do e-mail: não usamos o token da URL, só limpamos e orientamos.
function consumeAuthRedirect(){
  let h=new URLSearchParams(location.hash.slice(1));
  if(!h.has('access_token')&&!h.has('error')&&!h.has('error_description'))return;
  history.replaceState(null,'',location.pathname+location.search);
  // Link de "Esqueci a senha": guardamos o token só em memória para trocar a senha da conta.
  if(h.get('type')==='recovery'&&h.get('access_token')&&!h.has('error')){recoveryToken=h.get('access_token');gateMode('reset');return}
  // Demais links (confirmação de e-mail): não usamos a sessão; encerramos no servidor (melhor esforço).
  logoutToken(h.get('access_token'));
  if(h.has('error')||h.has('error_description'))el('gate-error').textContent=h.get('type')==='recovery'||/otp|expired/i.test(h.get('error_code')||h.get('error_description')||'')?'Link vencido ou já usado. Peça um novo em “Esqueci a senha da conta”.':'Link inválido ou vencido. Entre com sua conta ou faça o cadastro de novo.';
  else el('gate-copy').textContent='E-mail confirmado! Entre com sua conta para criar o seu cofre.';
}

// ---------- Esqueci a senha da conta ----------
let recoveryToken=null;
el('forgot-link').onclick=()=>{el('recover-email').value=el('cloud-email').value.trim();el('recover-done').hidden=true;gateMode('recover')};
el('recover-back').onclick=()=>gateMode('login');
el('recover-form').addEventListener('submit',async e=>{
  e.preventDefault();
  let btn=el('recover-button');if(btn.disabled)return;btn.disabled=true;el('gate-error').textContent='';
  let email=el('recover-email').value.trim();
  try{
    await cloudRequest('/auth/v1/recover?redirect_to='+encodeURIComponent(location.origin+'/'),{method:'POST',token:null,body:{email,...await captchaBody('recover')}});
    let done=el('recover-done');done.hidden=false;
    done.textContent='Se existir uma conta com este e-mail, enviamos um link para criar uma nova senha. Confira também o spam.';
  }catch(err){el('gate-error').textContent=err.message}
  finally{btn.disabled=false;resetCaptcha('recover')}
});
el('reset-form').addEventListener('submit',async e=>{
  e.preventDefault();
  let btn=el('reset-button');if(btn.disabled)return;btn.disabled=true;el('gate-error').textContent='';
  let password=el('reset-password').value,confirmation=el('reset-confirm').value;
  try{
    if(!recoveryToken)throw Error('Link vencido. Peça um novo em “Esqueci a senha da conta”.');
    if(password.length<10)throw Error('A senha da conta precisa de pelo menos 10 caracteres.');
    if(password!==confirmation)throw Error('As senhas não conferem.');
    let user;
    try{user=await cloudRequest('/auth/v1/user',{method:'PUT',token:recoveryToken,retry:false,body:{password}})}
    catch(err){if(err.status===401)throw Error('Link vencido. Peça um novo em “Esqueci a senha da conta”.');throw err}
    // A senha do cofre lembrada neste aparelho estava protegida pela senha antiga: não serve mais.
    if(user?.email)forgetCachedVaultSecret(user.email);
    // Encerra todas as sessões da conta, inclusive aparelhos que ficaram conectados (ex.: celular perdido).
    logoutToken(recoveryToken,'global');recoveryToken=null;if(stayHint())forgetStay();
    gateMode('login');
    if(user?.email){el('cloud-email').value=user.email;refreshVaultUi()}
    el('gate-copy').textContent='Senha da conta alterada! Entre com a nova senha e com a senha do cofre.';
  }catch(err){el('gate-error').textContent=err.message}
  finally{btn.disabled=false;el('reset-password').value='';el('reset-confirm').value=''}
});

// ---------- Membro e cofre ----------
async function cloudMember(auth){
  let rows=await cloudRequest(`/rest/v1/liroliro_members?user_id=eq.${encodeURIComponent(auth.user.id)}&select=*`,{token:auth.access_token});
  if(!Array.isArray(rows))throw Error('O servidor respondeu de forma inesperada. Tente novamente.');
  if(!rows.length)return null;
  let m=rows[0],vault=m.vault_id==null?null:Number(m.vault_id);
  if(rows.length!==1||m.user_id!==auth.user.id||typeof m.display_name!=='string'||!m.display_name.trim())throw Error('Conta não autorizada no liroliro.');
  if(vault!==null&&!(Number.isSafeInteger(vault)&&vault>0))throw Error('Cofre inválido.');
  return {user_id:m.user_id,display_name:m.display_name.trim().slice(0,40),vault_id:vault,role:typeof m.role==='string'?m.role:null}
}
function cloudRpc(name,body,token=cloudToken){return cloudRequest('/rest/v1/rpc/'+name,{method:'POST',token,body})}
function finishLogin(auth,member,revision,d,k,r){
  setCloudSession(auth);cloudRevision=revision;cloudUserId=auth.user.id;cloudVaultId=member.vault_id??1;cloudRole=member.role;cloudFailed=false;
  activeName=member.display_name;activeUser=userKey(member.display_name);householdMembers=[member];
  enter(d,k,r,JSON.stringify(r));setCloudSaved('Sincronizado ✓');recoveryVisibility();refreshVaultUi();
  clearInterval(cloudPoll);cloudPoll=setInterval(()=>cloudPull(false),8000);
  loadHousehold();
}
// Nomes de quem usa o mesmo cofre (para "Últimas alterações"). No esquema antigo, só o próprio usuário.
async function loadHousehold(){
  let gen=epoch;
  try{
    let rows=await cloudRequest('/rest/v1/liroliro_members?select=user_id,display_name');
    if(gen!==epoch||!data||!Array.isArray(rows)||!rows.length)return;
    householdMembers=rows.filter(m=>typeof m?.display_name==='string'&&m.display_name.trim()).map(m=>({user_id:m.user_id,display_name:m.display_name.trim().slice(0,40)}));
    renderLastEdits()
  }catch{}
}
function logoutToken(token,scope='local'){if(token)cloudRequest('/auth/v1/logout?scope='+scope,{method:'POST',token,retry:false}).catch(()=>{})}

// ---------- Ficar conectado (armazenamento em cloud-core.js) ----------
// Chamado antes de finishLogin, para o bloqueio automático já nascer desligado.
async function applyStay(wanted,auth,k,salt){
  if(!wanted){if(stayHint())await forgetStay();return}
  try{if(!auth.refresh_token)throw Error('sem refresh token');await saveStay(auth,k,salt);stayOn=true}
  catch{await forgetStay(false);setTimeout(()=>{if(data)notice('Este navegador não permitiu ficar conectado (janela anônima?). Você entrou normalmente, mas a senha será pedida da próxima vez.')},0)}
}
let resumeRun=0;
// Reabre a sessão salva. Falha de conexão mantém o aparelho conectado; sessão encerrada volta para o login.
async function resumeStay(){
  let run=++resumeRun,auth=null;const guard=()=>{if(run!==resumeRun)throw Object.assign(Error('Cancelado.'),{cancelled:true})};
  gateMode('resume');el('resume-status').textContent='Abrindo seu cofre…';el('resume-retry').hidden=true;
  const ended=message=>Object.assign(Error(message),{ended:true});
  try{
    let rec=await stayRead();guard();if(!rec?.key||!rec.userId)throw ended('Entre novamente para continuar conectado.');
    try{auth=await renewStay(rec.userId)}catch(err){throw err.status===401?ended('Sua conexão neste dispositivo foi encerrada. Entre novamente.'):err}
    guard();
    let member=await cloudMember(auth);guard();if(!member)throw ended('Sua conta não participa mais deste cofre.');
    let row=await cloudRead(auth.access_token,member.vault_id);guard();
    if(row.payload===null)throw ended('Entre novamente para abrir o cofre.');
    let r=envelope(JSON.stringify(row.payload)),d;
    if(r.v!==1||r.salt!==rec.salt)throw ended('A senha do cofre mudou. Entre novamente.');
    try{d=await decrypt(r,rec.key)}catch{throw ended('Não foi possível abrir o cofre com a chave deste dispositivo. Entre novamente.')}
    guard();stayOn=true;finishLogin(auth,member,row.revision,d,rec.key,r);
  }catch(err){
    if(err.cancelled){logoutToken(auth?.access_token);return}
    if(run!==resumeRun)return;
    if(err.ended){logoutToken(auth?.access_token);await forgetStay();gateMode('login');el('gate-error').textContent=err.message;return}
    el('resume-status').textContent=err.message+' Este dispositivo continua conectado.';el('resume-retry').hidden=false;
  }
}
el('resume-retry').onclick=resumeStay;
el('resume-cancel').onclick=()=>{resumeRun++;forgetStay();gateMode('login')};
window.addEventListener('online',()=>{if(!data&&!el('resume-panel').hidden&&!el('resume-retry').hidden)resumeStay()});
// Outra aba saiu enquanto esta ainda abria.
stayChannel?.addEventListener('message',()=>{if(!data&&!el('resume-panel').hidden){resumeRun++;gateMode('login')}});

// ---------- Entrar ----------
el('unlock-form').addEventListener('submit',async e=>{
  e.preventDefault();
  let btn=el('unlock-button');if(btn.disabled)return;btn.disabled=true;el('gate-error').textContent='';
  let email=el('cloud-email').value.trim(),password=el('cloud-password').value,typedSecret=el('cloud-vault-password').value,remember=el('cloud-remember-secret').checked,stay=el('cloud-stay').checked,token=null;
  // A derivação da chave lembrada (PBKDF2, lenta) roda em paralelo com o CAPTCHA e a rede.
  let cachedSecret=typedSecret?null:readCachedVaultSecret(email,password);
  try{
    if(!crypto.subtle)throw Error('Abra o liroliro pelo endereço seguro: https://liroliro.pages.dev');
    let auth=await cloudRequest('/auth/v1/token?grant_type=password',{method:'POST',body:{email,password,...await captchaBody('login')},token:null});
    if(!auth?.access_token||!auth?.user?.id)throw Error('Login não confirmado.');
    token=auth.access_token;
    let member=await cloudMember(auth);
    // Conta sem cofre (ou cofre ainda vazio): abre a etapa de criação.
    if(!member){openSetup({auth,email,password,member:null,remember,stay});return}
    let row=await cloudRead(token,member.vault_id);
    if(row.payload===null){if(row.revision!==0)throw Error('Cofre em estado inesperado.');openSetup({auth,email,password,member,remember,stay});return}
    let secret=typedSecret||await cachedSecret;
    if(!secret)throw Error('Informe a senha do cofre ou use um dispositivo que já a lembre.');
    let r=envelope(JSON.stringify(row.payload));
    if(r.v!==1)throw Error('Este cofre foi salvo por uma versão diferente do liroliro. Atualize a página (Ctrl+Shift+R).');
    let k=await derive(secret,un64(r.salt)),d;
    try{d=await decrypt(r,k)}catch{throw Error('Senha do cofre incorreta ou cofre danificado.')}
    if(!remember)forgetCachedVaultSecret(email);
    await applyStay(stay,auth,k,r.salt);
    finishLogin(auth,member,row.revision,d,k,r);
    // Só grava quando a senha foi digitada (a lembrada já está salva); fora do caminho do login.
    if(remember&&typedSecret)cacheVaultSecret(email,password,secret).catch(()=>{});
  }catch(err){
    logoutToken(token);
    if(data)lock();else if(stayOn)forgetStay();cloudToken=null;cloudRefresh=null;cloudExpiresAt=0;clearTimeout(cloudRefreshTimer);activeUser=null;activeName=null;el('gate-error').textContent=authError(err)
  }finally{
    btn.disabled=false;resetCaptcha('login');for(let id of ['cloud-password','cloud-vault-password'])el(id).value=''
  }
});

// ---------- Criar cofre / entrar com convite ----------
const SETUP_COPY={
  new:'A senha do cofre criptografa seus dados neste navegador. Ela nunca vai para o servidor e <strong>não pode ser recuperada</strong>. Guarde-a num gerenciador de senhas. Quem for usar o cofre com você vai precisar dela.',
  join:'Digite o código do convite e a <strong>senha do cofre</strong> que a pessoa que convidou passou para você.'
};
function openSetup(ctx){
  pendingSetup=ctx;clearTimeout(setupTimer);setupTimer=setTimeout(()=>cancelSetup('Tempo esgotado. Entre novamente.'),15*60000);
  el('vault-setup').reset();showSecret(false);
  el('setup-choice').hidden=!!ctx.member;
  el('setup-name-wrap').hidden=!!ctx.member;
  el('setup-name').value=ctx.member?'':String(ctx.auth.user?.user_metadata?.display_name||'').trim().slice(0,40);
  el('setup-remember').checked=ctx.remember!==false;
  setSetupMode('new');gateMode('setup');updateStrength();
  (el('setup-name-wrap').hidden||el('setup-name').value?el('setup-generate'):el('setup-name')).focus();
}
function setSetupMode(mode){
  setupMode=mode;let join=mode==='join',joined=join&&!!pendingSetup?.member;
  el('setup-tab-new').setAttribute('aria-selected',String(!join));el('setup-tab-join').setAttribute('aria-selected',String(join));
  document.querySelector('#vault-setup .setup-title').textContent=join?'Entrar num cofre existente':'Criar seu cofre';
  el('setup-copy').innerHTML=SETUP_COPY[join?'join':'new'];
  el('setup-code-wrap').hidden=!join||joined;el('setup-code').required=join&&!joined;
  el('setup-name').required=!el('setup-name-wrap').hidden;
  for(let id of ['setup-generator','setup-confirm-wrap','setup-saved-wrap'])el(id).hidden=join;
  el('setup-confirm').required=!join;el('setup-saved').required=!join;
  el('setup-secret').minLength=join?1:20;el('setup-secret').autocomplete=join?'off':'new-password';
  el('setup-button').textContent=join?'Entrar no cofre':'Criar cofre';
  el('gate-copy').textContent=join?'Último passo: abra o cofre compartilhado com você.':'Último passo: proteja seus dados com a senha do cofre.';
  el('gate-error').textContent='';
}
el('setup-tab-new').onclick=()=>setSetupMode('new');
el('setup-tab-join').onclick=()=>setSetupMode('join');
function cancelSetup(message=''){
  clearTimeout(setupTimer);let ctx=pendingSetup;pendingSetup=null;
  logoutToken(ctx?.auth?.access_token);
  el('vault-setup').reset();showSecret(false);updateStrength();gateMode('login');el('gate-error').textContent=message;
}
el('setup-cancel').onclick=()=>cancelSetup();
function setupError(err){return err.message}
el('vault-setup').addEventListener('submit',async e=>{
  e.preventDefault();
  let btn=el('setup-button');if(btn.disabled||!pendingSetup)return;btn.disabled=true;el('gate-error').textContent='';
  let ctx=pendingSetup,token=ctx.auth.access_token,join=setupMode==='join',secret=el('setup-secret').value,remember=el('setup-remember').checked,name=el('setup-name').value.trim();
  // Se a etapa for cancelada (botão, tempo esgotado ou bloqueio) durante uma espera, nada mais acontece.
  const guard=()=>{if(pendingSetup!==ctx)throw Object.assign(Error('Cancelado.'),{cancelled:true})};
  el('setup-cancel').disabled=true;
  try{
    if(!ctx.member&&(!name||name.length>40))throw Error('Informe seu nome (até 40 caracteres).');
    let member=ctx.member,d,k,r,revision;
    if(join){
      if(!member){
        let code=el('setup-code').value.replace(/[^0-9a-z]/gi,'').toUpperCase();
        if(code.length!==16)throw Error('Código de convite inválido. Ele tem 16 letras e números.');
        if(!secret)throw Error('Informe a senha do cofre que você recebeu.');
        await cloudRpc('liroliro_join_vault',{p_code:code,p_display_name:name},token);guard();
        member=await cloudMember(ctx.auth);guard();if(!member)throw Error('Não foi possível entrar no cofre.');
        // Já é membro: se a senha do cofre estiver errada, basta tentar de novo.
        ctx.member=member;el('setup-code-wrap').hidden=true;el('setup-code').required=false;el('setup-name-wrap').hidden=true;el('setup-name').required=false;el('setup-choice').hidden=true;
      }
      let row=await cloudRead(token,member.vault_id);guard();
      if(row.payload===null)throw Error('Quem convidou ainda não criou o cofre. Tente mais tarde em Entrar.');
      r=envelope(JSON.stringify(row.payload));if(r.v!==1)throw Error('Este cofre foi salvo por uma versão diferente do liroliro. Atualize a página (Ctrl+Shift+R).');
      k=await derive(secret,un64(r.salt));guard();
      try{d=await decrypt(r,k)}catch{throw Error('Senha do cofre incorreta. Confira com quem convidou e tente de novo.')}
      guard();revision=row.revision;
    }else{
      if(secret.length<20)throw Error('A senha do cofre precisa de pelo menos 20 caracteres. Use “Gerar senha forte”.');
      if(secret!==el('setup-confirm').value)throw Error('As senhas do cofre não conferem.');
      if(secret===ctx.password)throw Error('A senha do cofre deve ser diferente da senha da conta.');
      if(!el('setup-saved').checked)throw Error('Confirme que guardou a senha do cofre em local seguro.');
      if(!member){
        await cloudRpc('liroliro_create_vault',{p_display_name:name},token);guard();
        member=await cloudMember(ctx.auth);guard();if(!member)throw Error('Não foi possível criar o cofre.');ctx.member=member;
      }
      let row=await cloudRead(token,member.vault_id);guard();
      if(row.payload!==null||row.revision!==0)throw Error('Este cofre já foi criado. Entre com a senha do cofre.');
      let salt=b64(random(16));k=await derive(secret,un64(salt));guard();d=fresh();r=await encrypt(d,k,salt);guard();
      revision=await cloudWrite(0,r,token);guard();
    }
    guard();
    if(remember)await cacheVaultSecret(ctx.email,ctx.password,secret);else forgetCachedVaultSecret(ctx.email);
    if(pendingSetup!==ctx){if(remember)forgetCachedVaultSecret(ctx.email);guard()}
    await applyStay(ctx.stay,ctx.auth,k,r.salt);
    if(pendingSetup!==ctx){if(stayOn)forgetStay();guard()}
    clearTimeout(setupTimer);pendingSetup=null;el('vault-setup').reset();showSecret(false);updateStrength();
    finishLogin(ctx.auth,member,revision,d,k,r);
  }catch(err){if(!err.cancelled&&pendingSetup===ctx)el('gate-error').textContent=setupError(err)}
  finally{btn.disabled=false;el('setup-cancel').disabled=false}
});

// ---------- Convite (dono do cofre, esquema multiusuário) ----------
async function createInvite(){
  if(cloudRole!=='owner'||!cloudToken||!data)return;
  try{
    let code=await cloudRpc('liroliro_create_invite',{});
    if(typeof code!=='string'||!/^[0-9A-F]{4}(-[0-9A-F]{4}){3}$/.test(code))throw Error('O servidor respondeu de forma inesperada. Tente novamente.');
    dialog('Convidar pessoa para o cofre',`<div class="wide"><p>Envie este código para a pessoa. Ele vale por 7 dias e só pode ser usado uma vez.</p><span class="invite-code">${esc(code)}</span><ol class="gate-steps"><li>Ela cria a conta em <strong>Novo usuário</strong> e confirma o e-mail.</li><li>Ela entra, escolhe <strong>Tenho um convite</strong> e digita o código.</li><li>Ela também precisa da <strong>senha do cofre</strong>. Passe a senha por outro canal, nunca junto com o código.</li></ol></div>`,async()=>{},'Fechar');
    el('cancel-dialog').hidden=true;
  }catch(err){notice(setupError(err))}
}

// ---------- Pessoas do cofre (dono) ----------
const shortDate=x=>{let d=new Date(x);return isNaN(d)?'—':d.toLocaleDateString('pt-BR')};
async function openPeople(){
  if(cloudRole!=='owner'||!cloudToken||!data)return;
  try{
    let [members,invites]=await Promise.all([cloudRequest('/rest/v1/liroliro_members?select=user_id,display_name,role'),cloudRpc('liroliro_list_invites',{})]);
    if(!Array.isArray(members)||!Array.isArray(invites))throw Error('O servidor respondeu de forma inesperada. Tente novamente.');
    let people=members.map(m=>{let me=m.user_id===cloudUserId;return `<li><span><strong>${esc(m.display_name)}</strong>${m.role==='owner'?' · dono':''}${me?' (você)':''}</span>${me?'':`<button type="button" class="secondary" data-remove-member="${esc(m.user_id)}" data-name="${esc(m.display_name)}">Remover</button>`}</li>`}).join('');
    let inv=invites.length?invites.map(i=>`<li><span>Criado em ${esc(shortDate(i.created_at))} · vence em ${esc(shortDate(i.expires_at))}</span><button type="button" class="secondary" data-revoke-invite="${esc(i.id)}">Cancelar</button></li>`).join(''):'<li><span class="muted">Nenhum convite ativo.</span></li>';
    dialog('Pessoas do cofre',`<div class="wide people"><h3>Quem usa este cofre</h3><ul class="people-list">${people}</ul><h3>Convites ativos</h3><ul class="people-list">${inv}</ul><button type="button" id="new-invite" class="secondary">Gerar novo convite</button><p class="small muted">Quem for removido perde o acesso ao cofre na hora, mas pode ter guardado arquivos que já baixou.</p></div>`,async()=>{},'Fechar');
    el('cancel-dialog').hidden=true;
  }catch(err){notice(err.message)}
}
el('dialog-fields').addEventListener('click',async e=>{
  let b=e.target.closest('button');if(!b||!cloudToken)return;
  if(b.id==='new-invite'){el('dialog').close();createInvite();return}
  let remove=b.dataset.removeMember,revoke=b.dataset.revokeInvite;if(!remove&&!revoke)return;
  if(remove&&!confirm(`Remover ${b.dataset.name} deste cofre? A pessoa perde o acesso na hora.`))return;
  b.disabled=true;el('dialog-error').textContent='';
  try{
    if(remove)await cloudRpc('liroliro_remove_member',{p_user_id:remove});
    else await cloudRpc('liroliro_revoke_invite',{p_id:revoke});
    el('dialog').close();notice(remove?`${b.dataset.name} foi removido(a) do cofre.`:'Convite cancelado.');loadHousehold();openPeople();
  }catch(err){el('dialog-error').textContent=err.message;b.disabled=false}
});

el('cloud-sync').onclick=()=>cloudPull(true);
el('cloud-recovery').onclick=downloadDrafts;el('gate-recovery').onclick=downloadDrafts;
window.addEventListener('beforeunload',e=>{if(cloudPendingCount||cloudFailed){e.preventDefault();e.returnValue=''}});
window.addEventListener('online',()=>cloudPull(false));
const cloudGateBase=gate;
gate=function(){cloudGateBase();if(pendingSetup)cancelSetup();else gateMode(stayHint()?'resume':'login')};
try{gate();refreshVaultUi();consumeAuthRedirect();if(stayHint()&&!recoveryToken)resumeStay();if(!configOK())el('gate-error').textContent='Configuração necessária: edite cloud-config.js antes de entrar.'}catch{el('gate-error').textContent='Armazenamento local indisponível.';el('unlock-button').disabled=true}

// ---------- Cenário da tela de entrada ----------
// Ilustração interativa atrás do cartão: dia no tema claro, noite no escuro. É redesenhada
// quando a tela muda de tamanho (a largura do desenho acompanha a proporção da tela, então
// nada fica cortado em ultrawide ou celular) e quando o tema muda. Tudo nela reage ao
// mouse/toque; é decorativa (aria-hidden) e "reduzir movimento" desliga animação e paralaxe.
(()=>{
const NS='http://www.w3.org/2000/svg',gateEl=el('gate'),card=gateEl.querySelector('.gate-card'),still=matchMedia('(prefers-reduced-motion: reduce)');
const PAL={
  light:{sky:['#e6f6e9','#bde3c7'],line:'#123a28',hills:['#a8d9b4','#76be8d','#46955f','#24573e'],cloud:'#fff',slime:'#8fe06a',shade:'#5fbf45',leaf:['#4fa86a','#3d8a5c'],trunk:'#7a5a3a',coin:'#f6c945',coinEdge:'#b98a12',sun:'#ffd95e',ray:'#ffc94a',star:'#fff6b0',petals:['#ff9fb8','#ffe27a','#ffffff','#b9a6ff'],bugs:['#ffd95e','#ff9fb8','#8fd3ff'],rain:'#5fb4ff'},
  dark:{sky:['#06120c','#143a29'],line:'#020a06',hills:['#1f4c36','#183f2c','#123323','#0b2318'],cloud:'#2a5a43',slime:'#5fd07a',shade:'#2f9a52',leaf:['#2d6b48','#24583b'],trunk:'#3d2c1c',coin:'#e9c04a',coinEdge:'#8a6510',moon:'#f3f0c8',crater:'#ddd9a8',star:'#d9ffe6',cap:'#ff7a6b',rain:'#9fd9ff'}
};
// Colinas do fundo para a frente: base, amplitude, frequência e fase de duas ondas.
const HILLS=[[640,34,.0042,1.3,16,.011],[738,30,.0051,4.1,13,.013],[836,24,.0047,2.2,11,.017],[930,13,.0063,.7,7,.021]];
const hy=(i,x)=>{let[b,a,f,p,a2,f2]=HILLS[i];return b+a*Math.sin(x*f+p)+a2*Math.sin(x*f2+p*2)};
const CLOUD='M0 50a32 32 0 0 1 34-36a44 44 0 0 1 80-8a34 34 0 0 1 56 26a26 26 0 0 1 2 52H6A26 26 0 0 1 0 50z';
const STAR='M0 -14Q2 -2 14 0Q2 2 0 14Q-2 2 -14 0Q-2 -2 0 -14z',SPARK='M0 -7Q1 -1 7 0Q1 1 0 7Q-1 1 -7 0Q-1 -1 0 -7z';
const scene=document.createElement('div');scene.className='gate-scene';scene.setAttribute('aria-hidden','true');gateEl.prepend(scene);
let svg=null,fxl=null,W=0,night=false,c,ln,lt,seed=1,layers=[],lookers=[],critters=[],ptr=null,norm=null,focusPt=null,par={x:0,y:0},raf=0;
const rnd=()=>(seed=seed*16807%2147483647)/2147483647,n1=v=>v.toFixed(1);

// ---- peças do desenho (strings SVG; quem anima por CSS é sempre um <g> interno sem transform) ----
const layer=(k,h)=>`<g class="gs-layer" data-k="${k}">${h}</g>`;
const face=(o,x,y,r=5)=>`<g class="gs-open"><g class="gs-look" data-x="${n1(x)}" data-y="${n1(y)}" data-r="${r}"><ellipse cx="${-o}" cy="-10" rx="7" ry="10" fill="${c.line}"/><ellipse cx="${o}" cy="-10" rx="7" ry="10" fill="${c.line}"/><circle cx="${3-o}" cy="-14" r="3" fill="#fff"/><circle cx="${o+3}" cy="-14" r="3" fill="#fff"/></g></g><path class="gs-shut" d="M${-o-8} -9q8 7 16 0M${o-8} -9q8 7 16 0" fill="none" ${lt}/><path class="gs-squint" d="M${-o-7} -16l12 6-12 6M${o+7} -16l-12 6 12 6" fill="none" ${lt}/><path class="gs-smile" d="M-8 8q8 8 16 0" fill="none" ${lt}/><path class="gs-frown" d="M-8 15q8-8 16 0" fill="none" ${lt}/><path class="gs-grin" d="M-11 5q11 17 22 0z" fill="#7a2335" ${lt}/><ellipse class="gs-blush" cx="${-o-16}" cy="6" rx="8" ry="5"/><ellipse class="gs-blush" cx="${o+16}" cy="6" rx="8" ry="5"/>`;
const slime=(x,y,s,i)=>`<g transform="translate(${n1(x)} ${n1(y)}) scale(${s})"><ellipse cy="38" rx="58" ry="9" fill="${c.line}" opacity=".2"/><g class="gs-slime${night?' gs-sleepy':''}" data-act="slime" style="animation-delay:${n1(i*1.9)}s"><g class="gs-body"><path d="M-56 34C-62 -10 -38 -50 0 -52C38 -50 62 -10 56 34Q0 44 -56 34z" fill="${c.slime}" ${ln}/><path d="M-44 28C-46 8 -40 -6 -30 -14" fill="none" stroke="${c.shade}" stroke-width="7" stroke-linecap="round"/><ellipse cx="-24" cy="-32" rx="11" ry="7" fill="#fff" opacity=".55" transform="rotate(-25 -24 -32)"/>${face(14,x,y-10*s)}<g class="gs-zz" fill="#d9ffe6" font-family="system-ui,sans-serif" font-weight="800"><text x="36" y="-48" font-size="22">z</text><text x="52" y="-70" font-size="16">z</text></g></g></g></g>`;
const sun=(x,y)=>`<g transform="translate(${n1(x)} ${y})"><g class="gs-sun" data-act="sky"><title>Clique para anoitecer</title><g class="gs-rays">${Array.from({length:12},(_,i)=>`<rect x="-7" y="-124" width="14" height="34" rx="7" fill="${c.ray}" ${lt} transform="rotate(${i*30})"/>`).join('')}</g><circle r="76" fill="${c.sun}" ${ln}/><circle cx="-28" cy="-30" r="15" fill="#fff" opacity=".4"/><g transform="translate(0 12) scale(1.35)">${face(15,x,y+12,6)}</g></g></g>`;
const moon=(x,y)=>`<g transform="translate(${n1(x)} ${y})"><circle r="150" fill="url(#gs-halo)"/><g class="gs-sun gs-moon" data-act="sky"><title>Clique para amanhecer</title><circle r="68" fill="${c.moon}" ${ln}/><circle cx="-34" cy="-28" r="11" fill="${c.crater}"/><circle cx="38" cy="-22" r="7" fill="${c.crater}"/><circle cx="30" cy="36" r="9" fill="${c.crater}"/><g class="gs-sleepy" transform="translate(0 10) scale(1.25)">${face(15,x,y+10,6)}</g></g></g>`;
const star=(x,y,s)=>`<g transform="translate(${n1(x)} ${n1(y)}) scale(${s.toFixed(2)})"><g class="gs-star" data-act="star" style="animation-delay:-${n1(rnd()*3)}s;animation-duration:${n1(2+rnd()*2.5)}s"><circle r="24" fill="transparent"/><path d="${STAR}" fill="${c.star}"${night?'':` stroke="${c.line}" stroke-width="2.5"`}/></g></g>`;
const cloud=(x,y,s)=>`<g transform="translate(${n1(x)} ${n1(y)}) scale(${s.toFixed(2)})"><g class="gs-drift" style="--dx:${Math.round(140+rnd()*180)}px;animation-duration:${n1(16+rnd()*14)}s;animation-delay:-${n1(rnd()*20)}s"><g class="gs-cloud" data-act="cloud"><use href="#gs-cl"/></g></g></g>`;
const bird=y=>`<g transform="translate(0 ${n1(y)})"><g class="gs-bird" data-act="bird" style="--fly:${W+160}px;animation-duration:${n1(26+rnd()*14)}s;animation-delay:-${n1(rnd()*26)}s"><rect x="-22" y="-16" width="44" height="26" fill="transparent"/><path d="M-18 0q9 -11 18 0q9 -11 18 0" fill="none" ${lt}/></g></g>`;
const coinArt=r=>`<circle r="${r}" fill="${c.coin}" ${ln}/><circle r="${n1(r*.68)}" fill="none" stroke="${c.coinEdge}" stroke-width="3"/><text y="${n1(r*.36)}" text-anchor="middle" font-family="system-ui,sans-serif" font-weight="800" font-size="${r}" fill="${c.coinEdge}">$</text>`;
const coin=(x,y,r)=>`<g transform="translate(${n1(x)} ${n1(y)})"><g class="gs-coin" data-act="coin" style="animation-delay:-${n1(rnd()*4)}s"><g class="gs-spin" style="animation-delay:${n1(rnd()*5)}s">${coinArt(Math.round(r))}</g></g></g>`;
const plant=(x,y)=>`<g transform="translate(${n1(x)} ${n1(y)})"><g class="gs-plant" data-act="plant" style="animation-delay:-${n1(rnd()*3)}s"><path d="M0 0C2 -30 -4 -52 0 -78" fill="none" ${ln}/><path d="M0 -34C-26 -40 -36 -58 -34 -64C-16 -64 -2 -52 0 -34z" fill="${c.leaf[0]}" ${lt}/><path d="M0 -48C22 -56 32 -74 30 -80C12 -80 0 -66 0 -48z" fill="${c.leaf[0]}" ${lt}/><g transform="translate(0 -98)"><g class="gs-bud">${coinArt(20)}</g></g></g></g>`;
const tree=(x,y,s,pine)=>`<g transform="translate(${n1(x)} ${n1(y)}) scale(${s.toFixed(2)})"><g class="gs-tree" data-act="tree" style="animation-delay:-${n1(rnd()*5)}s"><rect x="-7" y="-30" width="14" height="36" rx="3" fill="${c.trunk}" ${lt}/>${pine?`<path d="M0 -132L34 -66H18L44 -24H-44L-18 -66H-34z" fill="${c.leaf[1]}" ${ln}/>`:`<circle cy="-66" r="42" fill="${c.leaf[0]}" ${ln}/><circle cx="-15" cy="-80" r="11" fill="#fff" opacity=".22"/>`}</g></g>`;
const flower=(x,y,s)=>`<g transform="translate(${n1(x)} ${n1(y)}) scale(${s.toFixed(2)})"><g class="gs-flower" data-act="flower">${night
  ?`<circle cy="-24" r="34" fill="url(#gs-glow)" class="gs-pulse" style="animation-delay:-${n1(rnd()*2)}s"/><rect x="-5" y="-18" width="10" height="20" rx="4" fill="#d9e8d0" ${lt}/><path d="M-20 -16Q-20 -40 0 -40Q20 -40 20 -16z" fill="${c.cap}" ${lt}/><circle cx="-7" cy="-29" r="3" fill="#fff" opacity=".75"/><circle cx="7" cy="-24" r="2.5" fill="#fff" opacity=".75"/>`
  :`<path d="M0 2Q-3 -14 0 -30" fill="none" ${lt}/>${(p=>[0,72,144,216,288].map(a=>`<circle cy="-9" r="7" fill="${p}" ${lt} transform="translate(0 -32) rotate(${a})"/>`).join(''))(c.petals[Math.floor(rnd()*4)])}<circle cy="-32" r="6" fill="#ffd95e" ${lt}/>`}</g></g>`;
const bug=(x,y)=>{let v=()=>Math.round((rnd()-.5)*170),col=night?'':c.bugs[Math.floor(rnd()*3)];return `<g transform="translate(${n1(x)} ${n1(y)})"><g class="gs-follow" data-x="${n1(x)}" data-y="${n1(y)}"><g class="gs-wander" style="animation-duration:${n1(9+rnd()*8)}s;animation-delay:-${n1(rnd()*9)}s;--a:${v()}px;--b:${v()}px;--c:${v()}px;--d:${v()}px;--e:${v()}px;--f:${v()}px"><g class="gs-critter" data-act="bug"><circle r="30" fill="transparent"/>${night
  ?`<circle r="24" fill="url(#gs-glow)" class="gs-pulse" style="animation-delay:-${n1(rnd()*2)}s"/><circle r="5" fill="#f2ff9e"/>`
  :`<g class="gs-wings"><path d="M0 0C-18 -22 -34 -6 -22 6C-30 16 -12 22 0 4z" fill="${col}" ${lt}/><path d="M0 0C18 -22 34 -6 22 6C30 16 12 22 0 4z" fill="${col}" ${lt}/></g><ellipse cy="2" rx="3.5" ry="11" fill="${c.line}"/>`}</g></g></g></g>`};
const hill=i=>{let d=`M-120 1120L-120 ${n1(hy(i,-120))}`;for(let x=-100;x<=W+120;x+=20)d+=`L${x} ${n1(hy(i,x))}`;return `<path d="${d}L${W+120} 1120Z" fill="${c.hills[i]}" ${ln}/>`};

function build(){
  let w=gateEl.clientWidth,h=gateEl.clientHeight;if(!w||!h)return;
  let dark=document.body.dataset.theme==='dark',nW=Math.max(560,Math.round(1000*w/h)),swap=!!svg&&dark!==night;
  if(svg&&!swap&&Math.abs(nW-W)<W*.02)return;
  night=dark;W=nW;c=PAL[night?'dark':'light'];seed=11;
  ln=`stroke="${c.line}" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"`;lt=ln.replace('"5"','"3.5"');
  // Faixa visível do desenho e área atrás do cartão, em unidades do SVG (altura sempre 1000).
  let u=1000/h,off=(W-w*u)/2,g=gateEl.getBoundingClientRect(),r=card.getBoundingClientRect(),v0=off+30,v1=off+w*u-30,zl=(r.left-g.left)*u+off-24,zr=(r.right-g.left)*u+off+24;
  let iv=[[v0,zl],[zr,v1]].filter(([a,b])=>b-a>90);if(!iv.length)iv=[[v0,v1]];
  let free=iv.reduce((s,[a,b])=>s+b-a,0);
  // n posições espalhadas pelas laterais livres (fora do cartão), com um pouco de acaso.
  const spots=n=>Array.from({length:n},(_,i)=>{let t=Math.min(free-1,Math.max(0,(i+.5+(rnd()-.5)*.6)/n*free));for(let[a,b]of iv){if(t<=b-a)return a+t;t-=b-a}return v1});
  let sky=[],fly=[],coins=[],L=[[],[],[],[]],bugs=[],sx=v1-zr>320?zr+(v1-zr)*.62:v1-150;
  for(let i=0,n=night?Math.round(W/45):6;i<n;i++)sky.push(star(v0+rnd()*(v1-v0),night?40+rnd()*420:110+rnd()*380,night?.4+rnd()*.5:.6+rnd()*.4));
  for(let i=0,n=Math.max(3,Math.round(W/420));i<n;i++)sky.push(cloud(v0-60+(i+rnd()*.6)/n*(v1-v0),70+rnd()*260,.55+rnd()*.6));
  sky.push(night?moon(sx,190):sun(sx,200));
  if(night)sky.push(`<g transform="translate(${n1(v0+(v1-v0)*.8)} 70)"><path class="gs-shoot" d="M0 0l110 -60" stroke="#fff" stroke-width="4" stroke-linecap="round"/></g>`);
  else for(let i=0;i<2;i++)fly.push(bird(140+rnd()*200));
  for(let x of spots(Math.max(4,Math.round(free/300))))coins.push(coin(x,380+rnd()*190,16+rnd()*14));
  for(let x of spots(Math.round(free/240)))L[0].push(tree(x,hy(0,x)+4,.5+rnd()*.2,rnd()<.4));
  for(let x of spots(Math.round(free/330)))L[1].push(tree(x,hy(1,x)+4,.7+rnd()*.2,rnd()<.3));
  // Na colina da frente, plantas de moeda e árvores se alternam para não se sobreporem.
  spots(Math.max(4,Math.round(free/300))).forEach((x,i)=>L[2].push(i%2?tree(x,hy(2,x)+4,.85+rnd()*.2,false):plant(x,hy(2,x)+6)));
  for(let x of spots(Math.round(free/150)))L[3].push(flower(x,hy(3,x)+6,.8+rnd()*.4));
  spots(free>1500?4:2).forEach((x,i)=>{let s=i%2?.95:1.25;L[3].push(slime(x,hy(3,x)-38*s+8,s,i))});
  L[3].push(slime(W/2,985,.55,3));
  for(let x of spots(Math.max(3,Math.round(free/420))))bugs.push(bug(x,520+rnd()*260));
  scene.innerHTML=`<svg xmlns="${NS}" viewBox="0 0 ${W} 1000" preserveAspectRatio="xMidYMax slice"><defs><linearGradient id="gs-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c.sky[0]}"/><stop offset="1" stop-color="${c.sky[1]}"/></linearGradient><radialGradient id="gs-glow"><stop offset="0" stop-color="#eaff8a" stop-opacity=".9"/><stop offset="1" stop-color="#eaff8a" stop-opacity="0"/></radialGradient><radialGradient id="gs-halo"><stop offset=".4" stop-color="#f3f0c8" stop-opacity=".35"/><stop offset="1" stop-color="#f3f0c8" stop-opacity="0"/></radialGradient><path id="gs-cl" d="${CLOUD}" fill="${c.cloud}" ${ln}/></defs><rect x="-120" y="-120" width="${W+240}" height="1240" fill="url(#gs-sky)"/>${layer(.1,sky.join(''))}${layer(.25,fly.join(''))}${layer(.3,coins.join(''))}${L.map((items,i)=>layer(.35+i*.22,hill(i)+items.join(''))).join('')}${layer(.9,bugs.join(''))}<g class="gs-fxl"></g></svg>`;
  svg=scene.firstChild;fxl=svg.querySelector('.gs-fxl');
  layers=[...svg.querySelectorAll('.gs-layer')].map(e=>({el:e,k:+e.dataset.k}));
  lookers=[...svg.querySelectorAll('.gs-look')].map(e=>({el:e,x:+e.dataset.x,y:+e.dataset.y,r:+e.dataset.r,o:{x:0,y:0}}));
  critters=[...svg.querySelectorAll('.gs-follow')].map(e=>({el:e,x:+e.dataset.x,y:+e.dataset.y,o:{x:0,y:0},flee:0}));
  scene.classList.remove('fade');if(swap){void scene.offsetWidth;scene.classList.add('fade')}
  kick();
}

// ---- movimento que segue o ponteiro: paralaxe, olhos e bichinhos (só roda enquanto há o que mover) ----
function tick(){
  raf=0;let busy=false,now=performance.now(),calm=still.matches,look=ptr||focusPt;
  const go=(o,tx,ty,k)=>{o.x+=(tx-o.x)*k;o.y+=(ty-o.y)*k;if(Math.abs(tx-o.x)+Math.abs(ty-o.y)>.05)busy=true;else{o.x=tx;o.y=ty}};
  go(par,calm||!norm?0:-norm.x*50,calm||!norm?0:-norm.y*20,.08);
  for(let l of layers)l.el.setAttribute('transform',`translate(${n1(par.x*l.k)} ${n1(par.y*l.k)})`);
  for(let e of lookers){let tx=0,ty=0;if(look){let dx=look.x-e.x,dy=look.y-e.y,d=Math.hypot(dx,dy)||1,m=Math.min(e.r,d/25);tx=dx/d*m;ty=dy/d*m}go(e.o,tx,ty,.25);e.el.setAttribute('transform',`translate(${e.o.x.toFixed(2)} ${e.o.y.toFixed(2)})`)}
  for(let b of critters){let tx=0,ty=0,fleeing=b.flee>now;
    if(!calm&&fleeing){tx=b.fx;ty=b.fy;busy=true}
    else if(!calm&&ptr){let dx=ptr.x-b.x,dy=ptr.y-b.y,d=Math.hypot(dx,dy);if(d<420){let m=Math.min(.6,220/(d||1));tx=dx*m;ty=dy*m}}
    go(b.o,tx,ty,fleeing?.12:.045);b.el.setAttribute('transform',`translate(${n1(b.o.x)} ${n1(b.o.y)})`)}
  if(busy)raf=requestAnimationFrame(tick);
}
function kick(){if(!raf&&svg)raf=requestAnimationFrame(tick)}
const toSvg=(x,y)=>{let m=svg?.getScreenCTM();return m?new DOMPoint(x,y).matrixTransform(m.inverse()):null};
const box=t=>{let r=t.getBoundingClientRect(),a=toSvg(r.left,r.top),b=toSvg(r.right,r.bottom);return {x:(a.x+b.x)/2,y:a.y,w:b.x-a.x,h:b.y-a.y}};

// ---- reações ao clique/toque ----
const fx=(x,y,h,ms=1400)=>{let g=document.createElementNS(NS,'g');g.setAttribute('transform',`translate(${n1(x)} ${n1(y)})`);g.innerHTML=h;fxl.append(g);setTimeout(()=>g.remove(),ms)};
const play=(t,cls,ms)=>{t.classList.remove(cls);void t.getBoundingClientRect();t.classList.add(cls);clearTimeout(t['gs_'+cls]);t['gs_'+cls]=setTimeout(()=>t.classList.remove(cls),ms)};
const up=(h,i=0,dx=0)=>`<g transform="translate(${dx} 0)"><g class="gs-up" style="animation-delay:${i*.12}s">${h}</g></g>`;
const HEART='<path d="M0 8C-16 -4 -10 -18 0 -9C10 -18 16 -4 0 8z" fill="#ff6b8a" stroke="#123a28" stroke-width="3" stroke-linejoin="round"/>';
const PLUS='<text text-anchor="middle" font-family="system-ui,sans-serif" font-weight="900" font-size="30" fill="#ffd95e" stroke="#123a28" stroke-width="6" paint-order="stroke">+1</text>';
const collect=t=>{if(t.classList.contains('got'))return;let b=box(t);t.classList.remove('pop');t.classList.add('got');fx(b.x,b.y,up(PLUS));setTimeout(()=>{t.classList.remove('got');play(t,'pop',600)},2600)};
const ACT={
  slime(t){play(t,'jump',900);play(t,'gs-happy',1000);if(t.classList.contains('gs-sleepy')||t.gs_z){t.classList.remove('gs-sleepy');clearTimeout(t.gs_z);t.gs_z=setTimeout(()=>{t.classList.add('gs-sleepy');t.gs_z=0},4500)}let b=box(t);fx(b.x,b.y,up(HEART,0,-22)+up(HEART,1,4)+up(HEART,2,26))},
  sky(t){t.classList.add('set');setTimeout(toggleTheme,260)},
  cloud(t){let b=box(t);fx(b.x,b.y+b.h*.75,Array.from({length:9},(_,i)=>`<g transform="translate(${Math.round((i/8-.5)*b.w*.8)} 0)"><line class="gs-drop" y2="16" stroke="${c.rain}" stroke-width="4" stroke-linecap="round" style="animation-delay:${(i%3*.15+Math.random()*.2).toFixed(2)}s"/></g>`).join(''),1600)},
  star(t){let b=box(t);fx(b.x,b.y+b.h/2,`<path class="gs-shot" d="M0 0l110 -60" stroke="${night?'#fff':c.line}" stroke-width="4" stroke-linecap="round"/>`,1000)},
  coin:collect,
  plant(t){play(t,'shake',700);collect(t.querySelector('.gs-bud'))},
  tree(t){play(t,'shake',700);let b=box(t);fx(b.x,b.y+b.h*.3,[0,1,2].map(i=>`<g transform="translate(${Math.round((Math.random()-.5)*b.w*.7)} ${Math.round(Math.random()*b.h*.3)})"><path class="gs-fall" style="--fx:${Math.round((Math.random()-.5)*120)}px;animation-delay:${i*.15}s" d="M0 0C6 -9 15 -7 18 0C11 7 5 7 0 0z" fill="${c.leaf[0]}" ${lt}/></g>`).join(''),2200)},
  flower(t){play(t,'boing',650);let b=box(t);fx(b.x,b.y,[0,1,2,3].map(i=>up(`<circle r="4" fill="${night?'#eaff8a':'#fff6b0'}" stroke="${c.line}" stroke-width="2"/>`,i,(i-1.5)*12)).join(''))},
  bug(t,p){let b=critters.find(o=>o.el.contains(t));if(b&&p){let dx=b.x+b.o.x-p.x,dy=b.y+b.o.y-p.y,d=Math.hypot(dx,dy)||1;b.fx=b.o.x+dx/d*240;b.fy=b.o.y+dy/d*170;b.flee=performance.now()+1100;kick()}if(night){let r=box(t);fx(r.x,r.y+r.h/2,'<circle r="40" fill="url(#gs-glow)" class="gs-flash"/>',800)}},
  bird(t){let b=box(t);fx(b.x,b.y,up(`<text text-anchor="middle" font-size="30" font-weight="800" fill="${c.line}">♪</text>`)+up(`<text x="20" text-anchor="middle" font-size="22" font-weight="800" fill="${c.line}">♫</text>`,2),1500)}
};
scene.addEventListener('click',e=>{
  if(!svg)return;let t=e.target.closest('[data-act]'),p=toSvg(e.clientX,e.clientY);
  if(t)ACT[t.dataset.act]?.(t,p);
  else if(p)fx(p.x,p.y,Array.from({length:7},(_,i)=>`<g transform="rotate(${i*51})"><path class="gs-burst" d="${SPARK}" fill="${c.star}" stroke="${c.line}" stroke-width="1.5"/></g>`).join(''),800);
});
gateEl.addEventListener('pointermove',e=>{if(!svg)return;ptr=toSvg(e.clientX,e.clientY);norm={x:e.clientX/innerWidth-.5,y:e.clientY/innerHeight-.5};kick()},{passive:true});
gateEl.addEventListener('pointerleave',()=>{ptr=norm=null;kick()});
// Olham para o campo em foco e fecham os olhos enquanto a senha é digitada.
gateEl.addEventListener('focusin',e=>{let t=e.target;scene.classList.toggle('peek',t.type==='password');if(t.matches('input')){let r=t.getBoundingClientRect();focusPt=toSvg(r.left+r.width/2,r.top+r.height/2)}kick()});
gateEl.addEventListener('focusout',e=>{if(!gateEl.contains(e.relatedTarget)){scene.classList.remove('peek');focusPt=null;kick()}});
// Ficam tristes quando aparece um erro no login.
new MutationObserver(()=>{if(el('gate-error').textContent.trim()){scene.classList.add('sad');clearTimeout(scene.gs_sad);scene.gs_sad=setTimeout(()=>scene.classList.remove('sad'),3000)}}).observe(el('gate-error'),{childList:true,characterData:true,subtree:true});
let pending=0;new ResizeObserver(()=>{clearTimeout(pending);pending=setTimeout(build,100)}).observe(gateEl);
new MutationObserver(()=>build()).observe(document.body,{attributes:true,attributeFilter:['data-theme']});
build();
})();

// ---------- Fundo do app (Orçamento, Objetivos e Gráficos) ----------
// Curvas de nível abstratas: a silhueta do slime repetida em escalas cada vez maiores, só em linhas finas.
// Estático, sem cliques; as cores de cada tema ficam no fim de style.css.
(()=>{
const box=document.createElement('div');box.className='app-scene';box.setAttribute('aria-hidden','true');
// As linhas somem conforme se afastam do centro.
const rings=Array.from({length:16},(_,i)=>i+1).map(k=>`<path transform="scale(${(k*1.9).toFixed(2)})" stroke-opacity="${(1-k*.05).toFixed(2)}" d="M-57 2C-60 -28 -37 -52 0 -52C37 -52 60 -28 57 2z"/>`).join('');
box.innerHTML=`<svg viewBox="0 0 1 1">${rings}</svg>`;
el('shell').prepend(box);
})();
