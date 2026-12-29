'use strict';
// Cloud transport. Credentials and tokens live only in memory, except when the user asks to stay connected (see below).
let cloudToken=null,cloudRevision=null,cloudUserId=null,cloudFailed=false,cloudPendingCount=0,cloudPoll=null,cloudBusy=false;
// Refresh token also stays in memory only (unless staying connected). Access tokens expire (Supabase default: 1 h) and are renewed automatically.
let cloudRefresh=null,cloudExpiresAt=0,cloudRefreshTimer=null,cloudRefreshing=null;
// Multiusuário: cada família tem o próprio cofre. Sem vault_id (esquema antigo), o cofre é o id 1.
let cloudVaultId=null,cloudRole=null;
// ---------- Ficar conectado neste dispositivo ----------
// Opcional, escolhido no login. Guarda no IndexedDB o refresh token e a chave do cofre como CryptoKey não exportável;
// nenhuma senha é guardada. Quem usa este navegador abre o cofre, por isso a tela de entrada avisa.
// STAY_HINT (localStorage) diz, sem esperar o banco, se a tela de entrada deve reabrir a sessão sozinha.
const STAY_HINT='liroliro.stayConnected';
let stayOn=false;
const stayChannel=typeof BroadcastChannel==='function'?new BroadcastChannel('liroliro-stay'):null;
function stayHint(){try{return localStorage.getItem(STAY_HINT)==='1'}catch{return false}}
let stayDBPromise=null;
function stayDB(){return stayDBPromise??=new Promise((ok,fail)=>{let r=indexedDB.open('liroliro-stay-connected',1);r.onupgradeneeded=()=>r.result.createObjectStore('session');r.onsuccess=()=>ok(r.result);r.onerror=()=>{stayDBPromise=null;fail(r.error)}})}
async function stayStore(mode,fn){let db=await stayDB();return new Promise((ok,fail)=>{let tx=db.transaction('session',mode),r=fn(tx.objectStore('session'));tx.oncomplete=()=>ok(r?.result);tx.onerror=tx.onabort=()=>fail(tx.error)})}
const stayRead=()=>stayStore('readonly',s=>s.get('current'));
// Só atualiza um registro que ainda existe: uma renovação em andamento não ressuscita a sessão depois de Sair.
const stayRotate=(user,refresh)=>stayStore('readwrite',s=>{let r=s.get('current');r.onsuccess=()=>{if(r.result?.userId===user)s.put({...r.result,refresh},'current')}});
async function saveStay(auth,k,salt){await stayStore('readwrite',s=>s.put({userId:auth.user.id,refresh:auth.refresh_token,key:k,salt},'current'));localStorage.setItem(STAY_HINT,'1')}
async function forgetStay(tellOthers=true){
  stayOn=false;try{localStorage.removeItem(STAY_HINT)}catch{}
  if(tellOthers)stayChannel?.postMessage('logout');
  try{await stayStore('readwrite',s=>s.delete('current'))}catch{}
}
const sessionExpired=()=>Object.assign(Error('Sessão expirada. Entre novamente.'),{status:401});
// O refresh token muda a cada uso e é o mesmo para todas as abas: uma renova por vez, sempre a partir do último salvo.
function renewStay(user){
  let run=async()=>{
    let rec=await stayRead(),auth;if(!rec||rec.userId!==user)throw sessionExpired();
    try{auth=await cloudRequest('/auth/v1/token?grant_type=refresh_token',{method:'POST',body:{refresh_token:rec.refresh},token:null,retry:false})}
    catch(err){if(err.status===400||err.status===401)throw sessionExpired();throw err}
    if(!auth?.access_token||!auth.refresh_token||auth.user?.id!==user)throw sessionExpired();
    await stayRotate(user,auth.refresh_token);return auth;
  };
  return navigator.locks?navigator.locks.request('liroliro-stay-renew',run):run();
}
// Sair em uma aba sai em todas as que estavam conectadas.
stayChannel?.addEventListener('message',()=>{if(!stayOn)return;stayOn=false;if(data)lock()});
const CLOUD_DRAFT_PREFIX='liroliro.cloud.draft.';
function configOK(){return /^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(CLOUD_CONFIG.url)&&!CLOUD_CONFIG.url.includes('SEU-PROJETO')&&/^sb_publishable_[A-Za-z0-9_-]{10,}$/.test(CLOUD_CONFIG.publishableKey)&&!CLOUD_CONFIG.publishableKey.includes('COLE_AQUI')}
// Traduz qualquer erro do Supabase para uma mensagem que o cliente entende. Nunca mostra código HTTP.
// O detalhe técnico vai só para o console do navegador (sem tokens nem senhas), para suporte.
const FRIENDLY_ERRORS=[
  // Servidor do app (funções do banco)
  [/revision_conflict/,'Outra pessoa alterou o cofre agora há pouco. Clique em Sincronizar e refaça a alteração.'],
  [/already_member/,'Esta conta já participa de um cofre. Saia e entre novamente.'],
  [/invalid_invite/,'Convite inválido, já usado ou vencido. Peça um novo código para quem te convidou.'],
  [/vault_full/,'Este cofre já atingiu o limite de 5 pessoas.'],
  [/too_many_invites/,'Já existem 5 convites ativos. Espere alguém usar um código ou ele vencer (7 dias).'],
  [/not_owner/,'Só quem criou o cofre pode convidar pessoas.'],
  [/not_member/,'Sua conta ainda não tem um cofre. Saia e entre novamente para criar o seu.'],
  [/invalid_name/,'Informe um nome com até 40 caracteres.'],
  [/payload_too_large/,'O cofre ficou grande demais para salvar (limite de 5 MB).'],
  [/invalid_payload/,'Não foi possível salvar: os dados enviados estão incompletos. Atualize a página e tente de novo.'],
  [/not_authenticated/,'Sua sessão expirou. Entre novamente.'],
  [/cannot_remove_self/,'Você não pode remover a si mesmo do cofre.'],
  [/member_not_found/,'Esta pessoa já não faz parte do cofre.'],
  [/invite_not_found/,'Este convite já foi usado ou cancelado.'],
  [/captcha/i,'A verificação de segurança falhou ou venceu. Confirme a verificação e tente de novo.'],
  [/same_password/,'A nova senha precisa ser diferente da anterior.'],
  [/reauthentication/i,'Por segurança, peça um novo link em “Esqueci a senha da conta”.'],
  [/PGRST202|could not find the function/i,'Este recurso ainda não está disponível no servidor. Tente mais tarde ou fale com o suporte.'],
  // Login e cadastro
  [/invalid_credentials|invalid login/i,'E-mail ou senha da conta incorretos.'],
  [/email_not_confirmed|not confirmed/i,'Confirme o e-mail pelo link que enviamos antes de entrar. Olhe também a caixa de spam.'],
  [/signup_disabled|signups not allowed/i,'Novos cadastros ainda não estão abertos.'],
  [/weak_password|password should/i,'Senha da conta fraca. Use pelo menos 10 caracteres, misturando letras e números.'],
  [/user_already_exists|email_exists|already registered/i,'Este e-mail já tem conta. Use Entrar.'],
  [/email_address_invalid|invalid format|unable to validate email/i,'E-mail inválido. Confira se foi digitado corretamente.'],
  [/email_address_not_authorized/,'Não conseguimos enviar e-mail para este endereço agora. Tente outro e-mail ou fale com o suporte.'],
  [/over_email_send_rate_limit|email rate limit/i,'Muitos e-mails enviados em pouco tempo. Aguarde alguns minutos e tente de novo.'],
  [/over_request_rate_limit|rate limit/i,'Muitas tentativas seguidas. Aguarde alguns minutos e tente de novo.'],
  [/sending.*(confirmation|magic|recovery|email)|smtp/i,'Não conseguimos enviar o e-mail de confirmação agora. Tente novamente em alguns minutos. Se continuar, fale com o suporte.'],
  [/session_not_found|refresh_token_not_found|bad_jwt|jwt expired/i,'Sua sessão expirou. Entre novamente.'],
];
function friendlyCloudError(status,result){
  let text=[result?.error_code,result?.code,result?.message,result?.msg,result?.error_description,result?.error].filter(x=>x!=null).join(' ');
  for(let [re,msg] of FRIENDLY_ERRORS)if(re.test(text))return msg;
  if(status===401)return 'Sua sessão expirou. Entre novamente.';
  if(status===403)return 'Você não tem permissão para fazer isso com esta conta.';
  if(status===404)return 'Este recurso não foi encontrado no servidor. Atualize a página e tente de novo.';
  if(status===408||status===504)return 'O servidor demorou para responder. Tente novamente.';
  if(status===409)return 'Os dados mudaram enquanto você editava. Clique em Sincronizar e tente de novo.';
  if(status===413)return 'Os dados enviados são grandes demais.';
  if(status===422||status===400)return 'Não foi possível concluir: confira os dados informados e tente de novo.';
  if(status===429)return 'Muitas tentativas seguidas. Aguarde alguns minutos e tente de novo.';
  if(status>=500)return 'O servidor está com instabilidade no momento. Tente novamente em alguns minutos.';
  return 'Não foi possível concluir a operação. Tente novamente.';
}
async function cloudRequest(path,{method='GET',body,token=cloudToken,retry=true}={}){
  if(!configOK())throw Error('Preencha cloud-config.js com a URL e a Publishable Key do seu projeto.');
  // Renew shortly before expiry (timers may be delayed while the device sleeps).
  if(retry&&token&&token===cloudToken&&cloudRefresh&&Date.now()>cloudExpiresAt-60000){try{token=await refreshCloudSession()}catch{}}
  const headers={apikey:CLOUD_CONFIG.publishableKey,Accept:'application/json'};
  if(token)headers.Authorization='Bearer '+token;
  if(body!==undefined)headers['Content-Type']='application/json';
  let response;
  try{response=await fetch(CLOUD_CONFIG.url+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body),cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(20000)})}catch(e){throw Object.assign(Error(e?.name==='TimeoutError'?'O servidor demorou para responder. Verifique sua internet e tente de novo.':'Sem conexão com o servidor. Verifique sua internet e tente de novo.'),{status:0,network:true})}
  let result;try{result=await response.json()}catch{result=null}
  if(!response.ok&&response.status===401&&retry&&token&&cloudRefresh){
    // Expired/stale token: renew once and repeat. Writes stay safe because the RPC checks the revision.
    let renewed=null;try{renewed=token===cloudToken?await refreshCloudSession():cloudToken}catch{}
    if(renewed&&renewed!==token)return cloudRequest(path,{method,body,token:renewed,retry:false});
  }
  if(!response.ok){
    let error=Error(friendlyCloudError(response.status,result));
    console.warn('[liroliro] erro do servidor',{caminho:path.split('?')[0],status:response.status,codigo:result?.error_code||result?.code||null,mensagem:result?.message||result?.msg||result?.error_description||null});error.status=response.status;error.conflict=result?.message==='revision_conflict';error.server=String(result?.message||result?.msg||result?.error_description||'');error.serverCode=String(result?.error_code||result?.code||'');throw error}
  return result;
}
function setCloudSession(auth){
  cloudToken=auth.access_token;cloudRefresh=auth.refresh_token||null;
  // expires_at (absoluto) cobre sessões obtidas minutos antes (ex.: etapa de criação do cofre).
  let byIn=Date.now()+Math.max(120,Number(auth.expires_in)||3600)*1000,byAt=Number(auth.expires_at)>0?Number(auth.expires_at)*1000:Infinity;
  cloudExpiresAt=Math.min(byIn,byAt);
  clearTimeout(cloudRefreshTimer);
  if(cloudRefresh)cloudRefreshTimer=setTimeout(()=>refreshCloudSession().catch(()=>{}),Math.max(30000,cloudExpiresAt-Date.now()-120000));
}
function refreshCloudSession(){
  if(cloudRefreshing&&cloudRefreshing.epoch===epoch)return cloudRefreshing;
  if(!cloudRefresh||!cloudToken)return Promise.reject(Object.assign(Error('Sessão expirada. Entre novamente.'),{status:401}));
  let rt=cloudRefresh,gen=epoch,user=cloudUserId;
  cloudRefreshing=(async()=>{
    let auth;
    try{auth=stayOn?await renewStay(user):await cloudRequest('/auth/v1/token?grant_type=refresh_token',{method:'POST',body:{refresh_token:rt},token:null,retry:false})}
    catch(err){if(err.status===400||err.status===401){if(gen===epoch)cloudRefresh=null;throw Object.assign(Error('Sessão expirada. Entre novamente.'),{status:401})}throw err}
    if(gen!==epoch||!cloudToken)throw Error('Cofre bloqueado.');
    if(!auth?.access_token||auth.user?.id!==user)throw Object.assign(Error('Sessão inválida. Entre novamente.'),{status:401});
    setCloudSession(auth);return cloudToken;
  })().finally(()=>{if(cloudRefreshing?.epoch===gen)cloudRefreshing=null});
  cloudRefreshing.epoch=gen;
  return cloudRefreshing;
}
async function cloudRead(token=cloudToken,vaultId=cloudVaultId){let id=Number.isSafeInteger(vaultId)&&vaultId>0?vaultId:1,rows=await cloudRequest(`/rest/v1/liroliro_vault?id=eq.${id}&select=payload,revision,updated_at,updated_by`,{token});if(!Array.isArray(rows)||rows.length!==1||!Number.isSafeInteger(rows[0].revision)||rows[0].revision<0)throw Error('Não foi possível abrir o cofre agora. Atualize a página e tente de novo. Se continuar, fale com o suporte.');return rows[0]}
async function cloudWrite(revision,payload,token=cloudToken){let r=await cloudRequest('/rest/v1/rpc/liroliro_save_vault',{method:'POST',token,body:{p_expected_revision:revision,p_payload:payload}});if(!Number.isSafeInteger(r)||r!==revision+1)throw Error('O servidor respondeu de forma inesperada ao salvar. Clique em Sincronizar para conferir.');return r}
function sameEnvelope(a,b){return !!a&&!!b&&a.v===b.v&&a.salt===b.salt&&a.iv===b.iv&&a.ct===b.ct}
function draftKeys(){return Object.keys(localStorage).filter(k=>k.startsWith(CLOUD_DRAFT_PREFIX+CLOUD_CONFIG.url+'.'))}
function recoveryVisibility(){let n=draftKeys().length;for(let id of ['gate-recovery','cloud-recovery'])if(el(id))el(id).hidden=!n}
function downloadDrafts(){let keys=draftKeys();if(!keys.length)return;for(let k of keys){let s=localStorage.getItem(k);if(s)download('liroliro-edicao-nao-confirmada-'+k.split('.').at(-1)+'.reserva',s,'application/json')}if(confirm('As cópias criptografadas foram solicitadas. Você confirmou que os arquivos foram baixados? Remover as cópias de recuperação deste navegador?'))for(let k of keys)localStorage.removeItem(k);recoveryVisibility()}
function setCloudSaved(text){el('saved').textContent=text}
// Canonical copy is in the database. CAS revision prevents silent overwrites.
commit=function(mut,action,structural=false){
  let gen=epoch;cloudPendingCount++;setCloudSaved('Salvando…');
  let task=queue.then(async()=>{
    if(!data||!key||gen!==epoch||!cloudToken)throw Error('Cofre bloqueado.');
    if(cloudFailed)throw Object.assign(Error('Alteração não salva: o cofre não está sincronizado. Clique em Sincronizar e refaça a alteração.'),{blocked:true});
    let d=structuredClone(data),logs=structuredClone(d.audit),edits=structuredClone(d.lastEdits||{});mut(d);d.audit=logs;d.lastEdits=edits;log(d,action);validate(d);
    let next=await encrypt(d,key,record.salt),s=JSON.stringify(next),revision=cloudRevision,token=cloudToken;
    if(gen!==epoch)throw Error('Cofre bloqueado.');
    if(s.length>5*1024*1024-1024)throw Error('Cofre muito grande (limite de 5 MB).');
    // Write an encrypted recovery copy BEFORE the network operation.
    let draft=CLOUD_DRAFT_PREFIX+CLOUD_CONFIG.url+'.'+uid();
    localStorage.setItem(draft,s);
    try{
      let newRev;
      try{newRev=await cloudWrite(revision,next,token)}catch(err){
        // A response could have been lost after commit. Verify exact ciphertext.
        let row;try{row=await cloudRead(token)}catch{}
        if(row&&row.revision===revision+1&&sameEnvelope(row.payload,next))newRev=row.revision;else throw err;
      }
      localStorage.removeItem(draft);
      if(gen!==epoch)return;
      cloudRevision=newRev;data=d;raw=s;record=next;
      if(structural)render();else refresh();
      setCloudSaved(cloudPendingCount>1?'Salvando…':'Sincronizado ✓');touch();
    }catch(err){if(gen===epoch){cloudFailed=true;setCloudSaved('Não sincronizado');recoveryVisibility();notice(err.message+' A edição tentada foi preservada em uma cópia criptografada. Baixe-a em Recuperar edição e sincronize.');}throw err}
  });
  queue=task.catch(err=>{if(data&&gen===epoch){setCloudSaved('Não salvo');if(!cloudFailed||err.blocked)notice(err.message)}}).finally(()=>{cloudPendingCount=Math.max(0,cloudPendingCount-1)});
  return task;
};
// Avoid replacing a cell while a user is entering a value or editing a note.
// The quick expense fields live outside the sheet and survive a redraw, so focus there does not pause syncing.
function typingInSheet(){return !!document.activeElement?.matches('input:not(#quick-add input),textarea,select')}
function safeToPull(){return !!data&&!cloudPendingCount&&!cloudBusy&&!el('dialog').open&&!el('note-preview')&&!typingInSheet()}
async function cloudPull(force=false){
  if(!data||!cloudToken||cloudBusy||cloudPendingCount)return;
  if(!force&&(!safeToPull()||cloudFailed||document.hidden))return;
  if(force&&cloudFailed&&!confirm('Buscar a versão confirmada no servidor? Edições não confirmadas não serão reaplicadas automaticamente. Baixe a cópia de recuperação se precisar.'))return;
  if(force&&!closePreview())return;
  let gen=epoch,token=cloudToken;cloudBusy=true;
  // serialize reads with writes; subsequent commits operate on the current revision
  let task=queue.then(async()=>{
    // Primeiro só a revisão (poucos bytes); o cofre inteiro só é baixado se mudou.
    let id=Number.isSafeInteger(cloudVaultId)&&cloudVaultId>0?cloudVaultId:1,head=await cloudRequest(`/rest/v1/liroliro_vault?id=eq.${id}&select=revision`,{token});if(gen!==epoch||!data)return;
    if(Array.isArray(head)&&head.length===1&&head[0].revision===cloudRevision&&!cloudFailed){setCloudSaved('Sincronizado ✓');return}
    let row=await cloudRead(token);if(gen!==epoch||!data)return;
    if(!safeToPullAfterRequest()||cloudPendingCount)return;
    if(row.revision===cloudRevision&&!cloudFailed){setCloudSaved('Sincronizado ✓');return}
    if(!row.payload)throw Error('O cofre remoto está vazio.');
    let r=envelope(JSON.stringify(row.payload));if(r.v!==1||r.salt!==record.salt)throw Error('A chave do cofre mudou. Saia e entre novamente.');
    let d=await decrypt(r,key);if(gen!==epoch||!data)return;
    if(!safeToPullAfterRequest()||cloudPendingCount)return;
    if(typeof snapshotSafe==='function')snapshotSafe(raw,'Antes de sincronizar');
    data=d;record=r;raw=JSON.stringify(r);cloudRevision=row.revision;cloudFailed=false;undoStack=[];redoStack=[];selection=null;selectedCell=null;render();setCloudSaved('Sincronizado ✓');notice('Orçamento atualizado pelo servidor.');recoveryVisibility();
  });
  queue=task.catch(err=>{if(data&&gen===epoch){if(err.status===401){clearInterval(cloudPoll);cloudPoll=null;setCloudSaved('Sessão expirada');notice('Sua sessão expirou. Clique em Trocar usuário / sair e entre novamente.')}else{setCloudSaved('Conexão pendente');if(force)notice(err.message)}}}).finally(()=>{cloudBusy=false});
  await queue;
}
function safeToPullAfterRequest(){return !el('dialog').open&&!el('note-preview')&&!typingInSheet()&&!document.hidden}
// Restore through the same revision-checked commit. No plaintext is transmitted.
restore=function(){if(!data)return;pick('.reserva,.json',async file=>{let r=envelope(await file.text()),generation=epoch;dialog('Restaurar backup criptografado',`<p class="wide">Substitui o orçamento compartilhado de todos que usam este cofre. Faça um backup da versão atual antes de restaurar.</p>${r.v===2?select('Perfil do backup antigo','user',backupProfiles([r])):''}${field('Senha do backup','password','','password','required autocomplete="off"')}`,async f=>{let d;try{d=await decrypt(r,await openKey(r,f.user,f.password))}catch{throw Error('Senha ou perfil incorreto, ou backup danificado.')}if(generation!==epoch||!data)throw Error('Cofre bloqueado.');if(!confirm('Substituir o orçamento compartilhado?'))throw Error('Cancelado.');await commit(target=>{for(let k of Object.keys(target))delete target[k];Object.assign(target,d)},'Backup restaurado',true);notice('Backup restaurado e sincronizado.')},'Restaurar')})};
// The original local password change cannot be used with the cloud vault.
changePassword=async()=>{throw Error('A senha compartilhada do cofre ainda não pode ser alterada pelo aplicativo.')};
gate=function(){activeUser=null;el('active-user').textContent='';el('last-edits').replaceChildren();el('unlock-form').reset();el('gate-copy').textContent='Entre com sua conta e a senha compartilhada do cofre.';el('gate').hidden=false;el('shell').hidden=true;recoveryVisibility()};
const cloudBaseLock=lock;
lock=function(){if(cloudPendingCount){queue.then(()=>{if(data)lock()});return}if(stayOn)forgetStay();let token=cloudToken;cloudToken=null;cloudRefresh=null;cloudExpiresAt=0;clearTimeout(cloudRefreshTimer);cloudRefreshTimer=null;cloudUserId=null;cloudVaultId=null;cloudRole=null;activeName=null;householdMembers=[];cloudRevision=null;cloudFailed=false;clearInterval(cloudPoll);cloudPoll=null;cloudBaseLock();if(token)cloudRequest('/auth/v1/logout?scope=local',{method:'POST',token}).catch(()=>{})};
