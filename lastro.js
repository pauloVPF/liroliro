'use strict';
// Experimental extensions. The original encrypted backup format remains compatible.
let undoStack=[],redoStack=[],historyMode=false,selection=null,collapsed=new Set(),hideEmpty=false,privateMode=false,chartRange='all',summaryMonth=null,searchHits=[],searchPos=0;
const baseCommit=commit,baseRefresh=refresh,baseRender=render,baseLock=lock,baseEnter=enter,baseRestore=restore,basePassword=changePassword,baseImport=importExcel;
let dbPromise;
function historyDB(){return dbPromise??=new Promise((resolve,reject)=>{let r=indexedDB.open('liroliro-cloud-encrypted-history-'+CLOUD_CONFIG.url,1);r.onupgradeneeded=()=>r.result.createObjectStore('snapshots',{keyPath:'id'});r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})}
async function dbOp(mode,fn){let db=await historyDB();return new Promise((resolve,reject)=>{let tx=db.transaction('snapshots',mode),r=fn(tx.objectStore('snapshots'));tx.oncomplete=()=>resolve(r?.result);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error)})}
async function snapshot(s,reason){if(!s)return;let item={id:Date.now()+'-'+uid(),date:new Date().toISOString(),reason,raw:s};await dbOp('readwrite',st=>st.put(item));let all=await dbOp('readonly',st=>st.getAll());for(let x of all.sort((a,b)=>b.date.localeCompare(a.date)).slice(30))await dbOp('readwrite',st=>st.delete(x.id));}
function snapshotSafe(s,reason){return snapshot(s,reason).catch(()=>{if(data)notice('Não foi possível salvar o histórico automático. Faça um backup externo.')})}
function clearSession(){undoStack=[];redoStack=[];selection=null;searchHits=[];searchPos=0;collapsed.clear();hideEmpty=false;privateMode=false;document.body.classList.remove('private-mode');summaryMonth=null;chartRange='all'}
lock=function(){clearSession();baseLock()};enter=function(...a){clearSession();baseEnter(...a);snapshotSafe(raw,'Cofre aberto');};
commit=function(mut,action,structural=false){let before,prior,gen=epoch;let result=baseCommit(d=>{before=structuredClone(d);prior=raw;mut(d)},action,structural);return result.then(()=>{if(!historyMode&&before&&data&&gen===epoch){undoStack.push(before);if(undoStack.length>40)undoStack.shift();redoStack=[];}if(prior)snapshotSafe(prior,action);updateUndo();if(data&&gen===epoch)renderMonthly();})};
function updateUndo(){if(el('undo'))el('undo').disabled=!undoStack.length;if(el('redo'))el('redo').disabled=!redoStack.length;}
async function undoRedo(redo=false){if(!data||!closePreview())return;await queue;let from=redo?redoStack:undoStack,to=redo?undoStack:redoStack;if(!data||!from.length)return;let target=from.at(-1),current=structuredClone(data);if(!confirm((redo?'Refazer':'Desfazer')+' a última operação? Isso pode restaurar valores de meses anteriores.'))return;historyMode=true;try{await commit(d=>{for(let k of Object.keys(d))delete d[k];Object.assign(d,structuredClone(target))},redo?'Operação refeita':'Operação desfeita',true);from.pop();to.push(current);}finally{historyMode=false;updateUndo()}}
async function historyDialog(){let list;try{list=(await dbOp('readonly',s=>s.getAll())).sort((a,b)=>b.date.localeCompare(a.date))}catch{notice('Histórico local indisponível.');return}if(!data)return;let profiles=backupProfiles(list.flatMap(x=>{try{return [envelope(x.raw)]}catch{return []}}));dialog('Histórico de backups criptografados',`<p class="wide">Até 30 versões locais. Não substituem uma cópia externa.</p>${select('Versão','id',list.map(x=>[x.id,new Date(x.date).toLocaleString('pt-BR')+' · '+x.reason]),list[0]?.id||'')}${profiles.length?select('Perfil da versão antiga','user',profiles):''}${field('Senha da versão','password','','password','required')}<p class="wide">A restauração substitui o cofre inteiro; a versão atual será preservada no histórico.</p>`,async f=>{let generation=epoch,item=list.find(x=>x.id===f.id);if(!item)throw Error('Escolha uma versão.');let r=envelope(item.raw),k=await openKey(r,f.user,f.password),d=await decrypt(r,k);if(!confirm('Restaurar esta versão?'))throw Error('Cancelado.');await queue;if(!data||epoch!==generation)throw Error('Cofre bloqueado.');await snapshot(raw,'Antes da restauração');if(!data||epoch!==generation)throw Error('Cofre alterado.');await commit(target=>{for(let k of Object.keys(target))delete target[k];Object.assign(target,d)},'Versão restaurada',true);notice('Versão restaurada. A senha atual do cofre foi mantida.')},'Restaurar')}
restore=function(){snapshotSafe(raw,'Antes de restaurar backup');baseRestore()};el('gate-restore').onclick=restore;
changePassword=async function(f){await snapshotSafe(raw,'Antes da troca de senha');await basePassword(f);clearSession();render()};
importExcel=function(){snapshotSafe(raw,'Antes de importar Excel');baseImport()};
backup=function(){download(`liroliro-backup-${localDate()}.reserva`,raw,'application/json');localStorage.setItem('lastro.lastBackup',localDate()); localStorage.setItem('liroliro.lastBackup',localDate());el('backup').textContent='Backup';notice('Backup criptografado exportado. Guarde a senha correspondente.');};
function monthFigures(p){let a=records(p),s=stats(a),paid={income:0,expense:0,investment:0},marked=0,filled=0;for(let c of data.categories){if(c.type==='carry')continue;let n=sum(a.filter(t=>t.category===c.id).map(t=>t.amount));if(n>0){filled++;if(data.cellPaid?.[noteKey(c.id,p)]===n){paid[c.type]+=n;marked++}}}return {s,paid,marked,filled,real:s.carry+paid.income-paid.expense-paid.investment,pending:s.expense+s.investment-paid.expense-paid.investment}}
function renderMonthly(){if(!data||!el('monthly-extra'))return;let i=summaryMonth??(year()===localDate().slice(0,4)?now().getMonth():11),p=mo(i),f=monthFigures(p),s=f.s,days=Array.from({length:i},(_,j)=>monthFigures(mo(j)).s).filter(x=>x.income||x.expense||x.investment).slice(-3),avg=days.length?sum(days.map(x=>x.expense))/days.length:0,ratio=s.income?((s.expense+s.investment)/s.income*100).toFixed(1)+'%':'—',saving=s.income?((s.income-s.expense)/s.income*100).toFixed(1)+'%':'—';let statsRows=[['Receitas previstas',s.income],['Receitas recebidas',f.paid.income],['Saídas previstas',s.expense+s.investment],['Saídas pagas / realizadas',f.paid.expense+f.paid.investment],['Saídas pendentes',f.pending],['Saldo registrado atual*',f.real],['Saldo previsto*',s.balance]];el('monthly-extra').innerHTML=`<div class="panel-head"><h3>Resumo do mês</h3><select id="summary-month" aria-label="Mês do resumo">${options(fullMonths.map((n,j)=>[String(j),n]),String(i))}</select></div><div class="lastro-metrics">${statsRows.map(([n,v])=>`<div><small>${esc(n)}</small><strong class="${v<0?'negative':''}">${money(v)}</strong></div>`).join('')}</div><p class="footnote">* Inclui a sobra anterior informada. Saldo registrado depende das marcações, não representa saldo bancário. ${f.marked} de ${f.filled} células preenchidas confirmadas.</p><div class="lastro-indicators"><span>Renda comprometida: <b>${ratio}</b></span><span>Renda não consumida (antes de aportes): <b>${saving}</b></span><span>${avg?'Despesas de consumo vs. média dos até 3 meses anteriores: '+((s.expense/avg-1)*100).toFixed(1)+'%':'Sem histórico suficiente para comparação'}</span></div>`;el('summary-month').onchange=e=>{summaryMonth=+e.target.value;renderMonthly()}}
function gridTools(){let node=$('#sheet .sheet-bar');if(!node||el('lastro-tools'))return;node.insertAdjacentHTML('afterbegin',`<div id="lastro-tools" class="lastro-tools"><button id="undo" title="Desfazer (Ctrl+Z)" aria-label="Desfazer">↶</button><button id="redo" title="Refazer (Ctrl+Y)" aria-label="Refazer">↷</button><button id="find" title="Ctrl+F">Buscar</button><details class="more-tools menu-left"><summary>Mais opções</summary><div><button id="batch-note">Conferir anotações</button><button id="hide-empty">Ocultar linhas vazias</button><button id="privacy">Ocultar valores</button><button id="fullscreen">Tela cheia</button><button id="export-xlsx">Exportar Excel</button><button id="history">Histórico de versões</button><button id="persist">Solicitar armazenamento persistente</button><label>Largura dos meses <input id="colwidth" type="range" min="100" max="230" value="100"></label></div></details></div>`);let actions={undo:()=>undoRedo(),redo:()=>undoRedo(true),find:findDialog,'batch-note':batchNotes,'hide-empty':()=>{hideEmpty=!hideEmpty;applyRows()},privacy:()=>{privateMode=!privateMode;document.body.classList.toggle('private-mode',privateMode);el('privacy').textContent=privateMode?'Exibir valores':'Ocultar valores'},fullscreen:()=>{if(document.fullscreenElement)document.exitFullscreen();else document.documentElement.requestFullscreen?.().catch(()=>notice('Tela cheia indisponível.'))},'export-xlsx':()=>{if(confirm('O Excel exportado não será criptografado. Continuar?'))exportWorkbook()},history:historyDialog,persist:async()=>{try{notice(await navigator.storage?.persist?.()?'Armazenamento persistente concedido pelo navegador.':'Navegador não concedeu persistência. Mantenha backups externos.')}catch{notice('Persistência indisponível.')}}};for(let [id,fn] of Object.entries(actions))el(id).onclick=fn;el('colwidth').value=Number.parseInt(document.documentElement.style.getPropertyValue('--lastro-col'),10)||100;el('colwidth').oninput=e=>{document.documentElement.style.setProperty('--lastro-col',e.target.value+'px')};for(let tr of document.querySelectorAll('#grid tr.group:not(.totals)')){let b=tr.querySelector('[data-add]');if(!b)continue;let t=document.createElement('button');t.className='mini collapse-group';t.textContent='▾';t.title='Recolher grupo';t.onclick=()=>{let n=b.dataset.add;collapsed.has(n)?collapsed.delete(n):collapsed.add(n);applyRows()};tr.querySelector('th').prepend(t)}updateUndo();applyRows();}
function applyRows(){let name='';for(let tr of document.querySelectorAll('#grid tbody tr')){if(tr.matches('.group:not(.totals)')){name=tr.querySelector('[data-add]')?.dataset.add||'';let b=tr.querySelector('.collapse-group');if(b)b.textContent=collapsed.has(name)?'▸':'▾'}else if(tr.matches('.entry')){let ins=[...tr.querySelectorAll('input[data-id]')];tr.hidden=collapsed.has(name)||(hideEmpty&&ins.every(t=>getCell(t.dataset.id,+t.dataset.m)===null&&!getNote(t.dataset.id,+t.dataset.m)));}}if(el('hide-empty'))el('hide-empty').textContent=hideEmpty?'Mostrar linhas vazias':'Ocultar linhas vazias'}
function findDialog(){dialog('Buscar na planilha',field('Categoria, valor ou anotação','q','','search','required'),async f=>{let q=norm(f.q);searchHits=[];for(let c of data.categories)for(let i=0;i<12;i++){let n=getCell(c.id,i),note=getNote(c.id,i);if(norm(c.name+' '+c.group+' '+(n===null?'':fmt(n))+' '+note).includes(q))searchHits.push({id:c.id,i})}searchPos=0;setTimeout(showSearch,0)},'Buscar')}
function showSearch(){if(!data)return;if(!searchHits.length){notice('Nenhum resultado.');return}let h=searchHits[searchPos];collapsed.delete(cat(h.id).group);hideEmpty=false;applyRows();let t=$(`input[data-id="${CSS.escape(h.id)}"][data-m="${h.i}"]`);t?.scrollIntoView({block:'nearest',inline:'center'});t?.focus();notice(`Resultado ${searchPos+1} de ${searchHits.length} · F3 para próximo.`,);}
function batchNotes(){dialog('Conferir anotações',select('Período','m',[['all','Ano inteiro'],...fullMonths.map((n,i)=>[String(i),n])],String(summaryMonth??now().getMonth())),async f=>{let good=0,bad=[];for(let c of data.categories)for(let i=0;i<12;i++){if(f.m!=='all'&&+f.m!==i)continue;let note=getNote(c.id,i);if(!note)continue;let v=getCell(c.id,i),r=analyzeNote(note,v);if(r.state==='match')good++;else bad.push({c,i,v,r})}setTimeout(()=>dialog('Resultado da conferência',`<div class="wide"><p>${good} conferem · ${bad.length} precisam de revisão. Nenhum dado alterado.</p><div class="lastro-results">${bad.map(({c,i,v,r})=>`<p><strong>${esc(c.name)} · ${fullMonths[i]}</strong><br>${v===null?'Vazia':money(v)} / anotação ${money(r.total)} · ${r.state==='review'?'Inconclusiva':'Divergência'} ${r.difference===null?'':money(Math.abs(r.difference))}</p>`).join('')||'Tudo confere.'}</div></div>`,async()=>{},'Fechar'),80)},'Conferir')}
const originalCharts=renderCharts;
function chartIndices(){if(chartRange==='all')return Array.from({length:12},(_,i)=>i);let [start,count]=chartRange.split(':').map(Number);return Array.from({length:count},(_,i)=>start+i)}
function miniSeries(title,series,idx,suffix='',percent=false){let W=720,H=230,L=82,R=20,T=20,B=35,all=series.flatMap(s=>s.values).filter(v=>v!==null),min=Math.min(0,...all),max=Math.max(percent?1:100,...all);let x=i=>L+(W-L-R)*(i+.5)/idx.length,y=v=>T+(max-v)*(H-T-B)/(max-min||1),format=v=>percent?v.toFixed(1)+'%':money(v),bw=Math.min(28,(W-L-R)/idx.length/(series.length+1));return `<div class="panel chart-wide"><h3>${esc(title)}</h3><div class="svg-scroll"><svg viewBox="0 0 ${W} ${H}">${Array.from({length:5},(_,i)=>{let v=min+(max-min)*i/4;return `<line x1="${L}" x2="${W-R}" y1="${y(v)}" y2="${y(v)}" stroke="currentColor" opacity=".12"/><text class="axis" x="${L-6}" y="${y(v)+4}" text-anchor="end">${esc(format(v))}</text>`}).join('')}${idx.map((i,j)=>`<text class="axis" x="${x(j)}" y="${H-10}" text-anchor="middle">${months[i]}</text>`).join('')}${series.map((s,k)=>s.values.map((v,j)=>v===null?'':`<rect x="${x(j)+(k-series.length/2)*bw}" y="${Math.min(y(v),y(0))}" width="${Math.max(2,bw-2)}" height="${Math.max(1,Math.abs(y(v)-y(0)))}" fill="${color[k%color.length]}" tabindex="0"><title>${esc(s.name+' · '+months[idx[j]]+' · '+format(v))}</title></rect>`).join('')).join('')}</svg></div><div class="legend">${series.map((s,k)=>`<span><i style="background:${color[k%color.length]}"></i>${esc(s.name)}</span>`).join('')}</div><p class="footnote">${esc(suffix)}</p></div>`}
renderCharts=function(m){if(!el('chart-data'))return;let idx=chartIndices(),slice=a=>idx.map(i=>a[i]),f=idx.map(i=>monthFigures(mo(i))),invest=Array.from({length:12},(_,i)=>monthFigures(mo(i)).paid.investment),cum=invest.map((_,i)=>sum(invest.slice(0,i+1)));let periods=[['all','Ano inteiro'],...fullMonths.map((n,i)=>[i+':1',n]),...Array.from({length:4},(_,i)=>[i*3+':3',(i+1)+'º trimestre']),['0:6','1º semestre'],['6:6','2º semestre']];let root=el('chart-data');root.innerHTML=`<div class="lastro-tools"><label>Período <select id="chart-range">${options(periods,chartRange)}</select></label></div>`+(chartRange==='all'?lineChart(m):miniSeries('Rendimentos, despesas e saldo',[{name:'Rendimentos',values:slice(m.inc)},{name:'Despesas',values:slice(m.exp)},{name:'Saldo',values:slice(m.balance)}],idx))+`<div class="chart-grid">${pie('Analisando as despesas',m.gs.filter(g=>!g.cats.some(c=>['income','carry'].includes(c.type))).map(g=>[g.name,sum(slice(g.values))]))}${pie('Rendimentos',data.categories.filter(c=>['income','carry'].includes(c.type)).map(c=>[c.name,sum(idx.map(i=>getCell(c.id,i)||0))]))}</div>`+miniSeries('Comparação de despesas por grupo',m.gs.filter(g=>!g.cats.some(c=>['income','carry'].includes(c.type))).map(g=>({name:g.name,values:slice(g.values)})),idx)+miniSeries('Aportes confirmados acumulados no ano',[{name:'Aportes confirmados',values:slice(cum)}],idx,'Não equivale ao patrimônio: não inclui saldo inicial, resgates ou rendimentos.')+miniSeries('Percentual da renda não consumida',[{name:'Renda menos consumo',values:f.map(({s})=>s.income?(s.income-s.expense)/s.income*100:null)}],idx,'Antes de aportes; meses sem renda ficam sem valor.',true);el('chart-range').onchange=e=>{chartRange=e.target.value;renderCharts(model())}};
function extraIndicators(){let root=el('monthly-extra');if(!root)return;let p=summaryMonth??(year()===localDate().slice(0,4)?now().getMonth():11),s=monthFigures(mo(p)).s,baseline=s.expense,emergency=data.experimental?.reserve??null,plans=(data.plans||[]).filter(x=>x.kind==='inst').flatMap(x=>x.entries.map(e=>({...e,id:x.category}))),pending=sum(plans.filter(e=>e.p>=localDate().slice(0,7)&&!data.cellPaid?.[noteKey(e.id,e.p)]).map(e=>e.amount));root.insertAdjacentHTML('beforeend',`<div class="lastro-indicators"><span>Reserva de emergência: <b>${emergency===null?'Não informada':money(emergency)}</b> ${emergency!==null&&baseline?'· '+(emergency/baseline).toFixed(1)+' meses de despesas do mês selecionado':''}</span><span>Parcelas planejadas ainda não confirmadas (mês atual em diante): <b>${money(pending)}</b></span><button id="reserve-config">Configurar reserva</button></div>`);el('reserve-config').onclick=()=>dialog('Reserva de emergência',field('Saldo disponível para emergências (R$)','reserve',emergency===null?'':fmt(emergency)),async f=>{let v=val(f.reserve);await commit(d=>{d.experimental??={};d.experimental.reserve=v},'Reserva de emergência atualizada')})}
const monthRender=renderMonthly;renderMonthly=function(){monthRender();extraIndicators()};
refresh=function(){baseRefresh();if(!data)return;renderMonthly();};
render=function(){baseRender();if(!data)return;gridTools();el('summary-data').insertAdjacentHTML('beforebegin','<div id="monthly-extra" class="monthly-extra"></div>');renderMonthly();if(!localStorage.getItem('liroliro.lastBackup')&&!localStorage.getItem('lastro.lastBackup')||Date.now()-new Date(localStorage.getItem('liroliro.lastBackup')||localStorage.getItem('lastro.lastBackup')).getTime()>7*86400000){el('saved').title='Lembrete: faça uma cópia externa criptografada';el('backup').textContent='Backup · pendente'}else el('backup').textContent='Backup';};
el('content').addEventListener('pointerdown',e=>{let t=e.target.closest('td.editable')?.querySelector('input[data-id]');if(!t)return;let end={r:+t.dataset.row,m:+t.dataset.m};if(!e.shiftKey||!selection)selection={start:end,end};else selection.end=end;let {start:a,end:b}=selection,vs=[];for(let input of document.querySelectorAll('#grid input[data-id]')){let r=+input.dataset.row,m=+input.dataset.m,inside=r>=Math.min(a.r,b.r)&&r<=Math.max(a.r,b.r)&&m>=Math.min(a.m,b.m)&&m<=Math.max(a.m,b.m)&&!input.closest('tr').hidden;input.closest('td').classList.toggle('range-selected',inside&&e.shiftKey);if(inside){let v=getCell(input.dataset.id,m);if(v!==null)vs.push(v)}}let info=el('selection-info');if(info){let multiple=a.r!==b.r||a.m!==b.m;info.hidden=!multiple;info.textContent=multiple?`${vs.length} valores · Soma ${money(sum(vs))} · Média ${vs.length?money(Math.round(sum(vs)/vs.length)):'—'}`:'';}});
document.addEventListener('keydown',e=>{if(!data||el('dialog').open||view!=='budget')return;let k=e.key.toLowerCase();if((e.ctrlKey||e.metaKey)&&k==='f'){e.preventDefault();findDialog()}else if(e.key==='F3'&&searchHits.length){e.preventDefault();searchPos=(searchPos+1)%searchHits.length;showSearch()}else if((e.ctrlKey||e.metaKey)&&['z','y'].includes(k)&&!e.target.matches('textarea')&&(!e.target.matches('input')||e.target.value===e.target.dataset.original)){e.preventDefault();undoRedo(k==='y'||e.shiftKey)}else if(e.altKey&&k==='p'&&selectedCell){e.preventDefault();togglePaid(selectedCell.id,selectedCell.i)}else if(e.altKey&&k==='n'&&selectedCell){e.preventDefault();editNote(selectedCell.id,selectedCell.i)}});

const originalValidate=validate;validate=function(d){originalValidate(d);const validMoney=v=>Number.isSafeInteger(v)&&v>=0&&v<=100000000000;if(d.plans!==undefined){if(!Array.isArray(d.plans))throw Error('Planejamentos inválidos.');for(let p of d.plans){if(!p||!['rec','inst'].includes(p.kind)||!d.categories.some(c=>c.id===p.category)||typeof p.description!=='string'||!Array.isArray(p.entries)||p.entries.some(e=>!validDate(e.p+'-01')||!validMoney(e.amount)))throw Error('Planejamento inválido.')}}if(d.experimental?.reserve!=null&&!validMoney(d.experimental.reserve))throw Error('Reserva inválida.');if(d.experimental?.wealth!==undefined){if(!d.experimental.wealth||typeof d.experimental.wealth!=='object'||Array.isArray(d.experimental.wealth)||Object.entries(d.experimental.wealth).some(([k,v])=>!validDate(k+'-01')||!Number.isSafeInteger(v)||Math.abs(v)>100000000000))throw Error('Patrimônio inválido.')}return d};
const chartWithAportes=renderCharts;renderCharts=function(m){chartWithAportes(m);let idx=chartIndices(),values=idx.map(i=>data.experimental?.wealth?.[mo(i)]??null);el('chart-data').insertAdjacentHTML('beforeend',`<div class="lastro-tools"><button id="wealth-edit">Registrar patrimônio do mês</button><span class="footnote">Informe ativos menos dívidas; não é calculado a partir dos aportes.</span></div>`+miniSeries('Evolução do patrimônio informado',[{name:'Patrimônio líquido',values}],idx,'Meses não informados ficam sem valor.'));el('wealth-edit').onclick=()=>dialog('Patrimônio líquido',select('Mês','m',fullMonths.map((n,i)=>[String(i),n]),String(summaryMonth??now().getMonth()))+field('Ativos (R$)','assets','','text','required')+field('Dívidas (R$)','debts','0','text','required')+'<p class="wide">Registra uma fotografia manual de ativos menos dívidas para o mês escolhido.</p>',async f=>{let a=val(f.assets),b=val(f.debts);if(a===null||b===null)throw Error('Informe os valores.');await commit(d=>{d.experimental??={};d.experimental.wealth??={};d.experimental.wealth[mo(+f.m)]=a-b},'Patrimônio atualizado')})};

// ===== Gráficos interativos (1.4.0) =====
// Fica no fim de lastro.js de propósito: o build do Cloudflare Pages publica uma lista fixa de arquivos,
// e um arquivo .js novo (charts.js) não chegava ao site.
// Gráficos de linha e barras interativos (mesma experiência da pizza "Analisando as despesas"):
// passar o mouse / tocar / focar um mês destaca os valores e mostra um balão com todas as séries;
// a legenda destaca uma série ao passar o mouse e esconde/mostra a série ao clicar.
// Os dados ficam só em memória e são apagados quando o cofre bloqueia (chartsReset).
const chartDefs=new Map(),chartHidden={},chartPinned={};
let chartSeq=0;
const CHART_LINE_COLORS=['#24845f','#c06050','#487ab7'];

function chartsReset(){chartDefs.clear();chartSeq=0;for(let k in chartHidden)delete chartHidden[k];for(let k in chartPinned)delete chartPinned[k]}
function chartTicks(values,percent){
  let all=values.filter(v=>v!==null&&Number.isFinite(v)),min=Math.min(0,...all),max=Math.max(percent?10:100,...all);
  if(max===min)max=min+1;
  let rawStep=(max-min)/5,power=10**Math.floor(Math.log10(rawStep)),step=([1,2,2.5,5,10].find(k=>k*power>=rawStep)||10)*power;
  min=Math.floor(min/step)*step;max=Math.ceil(max/step)*step;
  return {min,max,ticks:Array.from({length:Math.round((max-min)/step)+1},(_,i)=>min+i*step)};
}
function chartFormat(def,v){return v===null||v===undefined||!Number.isFinite(v)?'sem valor':def.percent?v.toFixed(1).replace('.',',')+'%':money(v)}
function chartAxis(def,v){if(!def.percent)return fmt(v);let r=Math.round(v*10)/10;return (Number.isInteger(r)?String(r):r.toFixed(1).replace('.',','))+'%'}

// def: {title, kind:'line'|'bar', labels, full, series:[{name,values,color}], percent, footnote}
function seriesChart(def){
  let id='c'+(++chartSeq);chartDefs.set(id,def);
  return `<div class="panel chart-wide interactive-chart" data-chart="${id}">${chartInner(id,def)}</div>`;
}
function chartInner(id,def){
  let hidden=chartHidden[def.title]||new Set(),shown=def.series.map((s,k)=>({...s,k})).filter(s=>!hidden.has(s.name));
  let scale=chartTicks((shown.length?shown:def.series).flatMap(s=>s.values),def.percent);
  let n=def.labels.length,W=1040,H=def.kind==='line'?292:270,L=84,R=22,T=18,B=40;
  let x=def.kind==='line'?(i=>n<2?(L+W-R)/2:L+(W-L-R)*i/(n-1)):(i=>L+(W-L-R)*(i+.5)/n);
  let y=v=>T+(scale.max-v)*(H-T-B)/(scale.max-scale.min),band=(W-L-R)/Math.max(n,1);
  // Área de cada mês: barras = faixa do mês; linha = do meio entre o ponto anterior até o meio com o próximo.
  let area=def.kind==='line'?(i=>[i===0?L-12:(x(i-1)+x(i))/2,i===n-1?W-R+12:(x(i)+x(i+1))/2]):(i=>[L+band*i,L+band*(i+1)]);
  let grid=scale.ticks.map(v=>`<line x1="${L}" y1="${y(v)}" x2="${W-R}" y2="${y(v)}" class="chart-gridline"/><text x="${L-9}" y="${y(v)+4}" text-anchor="end" class="axis">${esc(chartAxis(def,v))}</text>`).join('');
  let labels=def.labels.map((t,i)=>`<text x="${x(i)}" y="${H-13}" text-anchor="middle" class="axis chart-month" data-i="${i}">${esc(t)}</text>`).join('');
  let marks='';
  if(def.kind==='line'){
    marks=shown.map(s=>{
      let pts=s.values.map((v,i)=>v===null?null:`${x(i)},${y(v)}`),segs=[],cur=[];
      for(let p of pts){if(p)cur.push(p);else if(cur.length){segs.push(cur);cur=[]}}if(cur.length)segs.push(cur);
      return `<g class="chart-series" data-s="${s.k}">${segs.map(sg=>`<polyline points="${sg.join(' ')}" fill="none" stroke="${s.color}" stroke-width="2.8" stroke-linejoin="round"/>`).join('')}${s.values.map((v,i)=>v===null?'':`<circle class="chart-pt" data-i="${i}" cx="${x(i)}" cy="${y(v)}" r="4" fill="${s.color}"/>`).join('')}</g>`}).join('');
  }else{
    let bw=Math.min(30,band/(shown.length+1));
    marks=shown.map((s,j)=>`<g class="chart-series" data-s="${s.k}">${s.values.map((v,i)=>v===null?'':`<rect class="chart-bar" data-i="${i}" x="${x(i)+(j-shown.length/2)*bw}" y="${Math.min(y(v),y(0))}" width="${Math.max(2,bw-2)}" height="${Math.max(1,Math.abs(y(v)-y(0)))}" rx="2" fill="${s.color}"/>`).join('')}</g>`).join('');
  }
  // Um único ponto de Tab por gráfico; as setas andam entre os meses.
  let hits=def.labels.map((t,i)=>{
    let [a,b]=area(i),summary=shown.map(s=>s.name+' '+chartFormat(def,s.values[i])).join(', ');
    return `<rect class="chart-hit" data-i="${i}" data-cx="${x(i)}" x="${a}" y="${T}" width="${b-a}" height="${H-T-B}" tabindex="${i===0?0:-1}" role="button" aria-label="${esc(def.full[i]+': '+(summary||'nenhuma série visível'))}"/>`}).join('');
  let legend=def.series.map((s,k)=>{let off=hidden.has(s.name);return `<button type="button" class="chart-key${off?' off':''}" data-key="${k}" aria-pressed="${!off}" title="${off?'Mostrar':'Esconder'} ${esc(s.name)}"><i style="background:${s.color}"></i>${esc(s.name)}</button>`}).join('');
  let table=`<details class="chart-values"><summary>Ver valores</summary><div class="chart-table"><table class="small-table"><thead><tr><th>Mês</th>${def.series.map(s=>`<th>${esc(s.name)}</th>`).join('')}</tr></thead><tbody>${def.full.map((m,i)=>`<tr><th>${esc(m)}</th>${def.series.map(s=>`<td>${esc(chartFormat(def,s.values[i]))}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details>`;
  return `<h3>${esc(def.title)}</h3><p class="chart-hint">Passe o mouse ou toque em um mês para ver os valores. Clique na legenda para esconder ou mostrar uma série.</p><div class="svg-scroll"><div class="chart-visual"><svg viewBox="0 0 ${W} ${H}" role="group" aria-label="${esc(def.title)}" data-w="${W}"><line class="chart-guide" x1="0" x2="0" y1="${T}" y2="${H-B}"/>${grid}${labels}${marks}${hits}</svg><div class="chart-tooltip" aria-hidden="true" hidden></div>${shown.length?'':'<p class="chart-empty">Todas as séries estão escondidas. Clique na legenda para mostrar.</p>'}</div></div><div class="legend chart-legend">${legend}</div>${def.footnote?`<p class="footnote">${esc(def.footnote)}</p>`:''}${table}`;
}
function setChartActive(panel,i){
  let def=chartDefs.get(panel.dataset.chart);if(!def)return;
  let active=i===null||i===undefined?null:String(i),svg=panel.querySelector('svg'),tip=panel.querySelector('.chart-tooltip'),guide=panel.querySelector('.chart-guide');
  panel.classList.toggle('has-active',active!==null);
  for(let e of panel.querySelectorAll('.chart-pt,.chart-bar,.chart-month,.chart-hit'))e.classList.toggle('active',e.dataset.i===active);
  tip.replaceChildren();tip.hidden=active===null;
  if(active===null)return;
  let hit=panel.querySelector(`.chart-hit[data-i="${active}"]`);if(!hit)return;
  let cx=+hit.dataset.cx,W=+svg.dataset.w;
  guide.setAttribute('x1',cx);guide.setAttribute('x2',cx);
  let hidden=chartHidden[def.title]||new Set(),head=document.createElement('strong');head.textContent=def.full[+active];tip.append(head);
  for(let s of def.series){if(hidden.has(s.name))continue;let row=document.createElement('span'),dot=document.createElement('i'),name=document.createElement('em'),val=document.createElement('b');dot.style.background=s.color;name.textContent=s.name;val.textContent=chartFormat(def,s.values[+active]);row.append(dot,name,val);tip.append(row)}
  // O balão fica ao lado do mês ativo (à direita na primeira metade, à esquerda na segunda), sem cobrir as barras.
  tip.style.left=(cx/W*100)+'%';tip.classList.toggle('to-left',cx/W>=.5);
}
function setChartHighlight(panel,k){
  panel.classList.toggle('has-highlight',k!==null);
  for(let g of panel.querySelectorAll('.chart-series'))g.classList.toggle('hl',g.dataset.s===k);
}
function pinChart(panel,i){let id=panel.dataset.chart,same=chartPinned[id]===i;chartPinned[id]=same?null:i;setChartActive(panel,same?null:i)}
function chartPanelOf(t){return t?.closest?.('.interactive-chart')}
function chartHitOf(t){return t?.closest?.('.chart-hit')}
el('content').addEventListener('pointerover',e=>{
  let hit=chartHitOf(e.target),panel=chartPanelOf(e.target);if(!panel)return;
  if(hit&&!chartPinned[panel.dataset.chart])setChartActive(panel,hit.dataset.i);
  let key=e.target.closest('.chart-key');if(key)setChartHighlight(panel,key.dataset.key);
});
el('content').addEventListener('pointerout',e=>{
  let panel=chartPanelOf(e.target);if(!panel)return;
  if(e.target.closest('.chart-key')&&!e.relatedTarget?.closest?.('.chart-key'))setChartHighlight(panel,null);
  if(chartHitOf(e.target)&&!chartHitOf(e.relatedTarget)&&!chartPinned[panel.dataset.chart])setChartActive(panel,null);
});
el('content').addEventListener('click',e=>{
  let panel=chartPanelOf(e.target);if(!panel)return;
  let id=panel.dataset.chart,hit=chartHitOf(e.target),key=e.target.closest('.chart-key');
  // Clique/toque fixa o mês (útil no celular); clicar de novo no mesmo mês solta.
  if(hit){pinChart(panel,hit.dataset.i);return}
  if(key){
    let def=chartDefs.get(id);if(!def)return;let name=def.series[+key.dataset.key].name,set=chartHidden[def.title]??=new Set();
    set.has(name)?set.delete(name):set.add(name);
    let pinned=chartPinned[id],open=!!panel.querySelector('details.chart-values')?.open;panel.innerHTML=chartInner(id,def);
    if(open)panel.querySelector('details.chart-values').open=true;
    if(pinned!=null)setChartActive(panel,pinned);
    panel.querySelector(`.chart-key[data-key="${key.dataset.key}"]`)?.focus();
  }
});
el('content').addEventListener('focusin',e=>{let hit=chartHitOf(e.target),panel=chartPanelOf(e.target);if(hit&&panel)setChartActive(panel,hit.dataset.i)});
el('content').addEventListener('focusout',e=>{let hit=chartHitOf(e.target),panel=chartPanelOf(e.target);if(hit&&panel&&!chartHitOf(e.relatedTarget))setChartActive(panel,chartPinned[panel.dataset.chart]??null)});
el('content').addEventListener('keydown',e=>{
  let hit=chartHitOf(e.target);if(!hit)return;let panel=chartPanelOf(hit),i=+hit.dataset.i,n=panel.querySelectorAll('.chart-hit').length,next=null;
  if(e.key==='ArrowRight')next=Math.min(n-1,i+1);else if(e.key==='ArrowLeft')next=Math.max(0,i-1);else if(e.key==='Home')next=0;else if(e.key==='End')next=n-1;
  else if(e.key==='Enter'||e.key===' '){e.preventDefault();pinChart(panel,hit.dataset.i);return}
  else if(e.key==='Escape'){chartPinned[panel.dataset.chart]=null;setChartActive(panel,null);hit.blur();return}
  if(next===null)return;e.preventDefault();
  let to=panel.querySelector(`.chart-hit[data-i="${next}"]`);if(!to)return;hit.tabIndex=-1;to.tabIndex=0;to.focus();
});
// Toque fora de um gráfico solta o mês fixado.
document.addEventListener('pointerdown',e=>{for(let panel of document.querySelectorAll('.interactive-chart.has-active'))if(!panel.contains(e.target)){chartPinned[panel.dataset.chart]=null;setChartActive(panel,null)}});

// Substitui os gráficos antigos (só com dica nativa) pelos interativos.
lineChart=function(m){
  return seriesChart({title:'Rendimentos e Despesas ao Longo do Ano',kind:'line',labels:months,full:fullMonths,
    series:[['Rendimentos',m.inc],['Despesas',m.exp],['Saldo do mês',m.balance]].map(([name,values],k)=>({name,values,color:CHART_LINE_COLORS[k]}))});
};
miniSeries=function(title,series,idx,suffix='',percent=false){
  return seriesChart({title,kind:'bar',labels:idx.map(i=>months[i]),full:idx.map(i=>fullMonths[i]),percent,footnote:suffix,
    series:series.map((s,k)=>({name:s.name,values:s.values,color:color[k%color.length]}))});
};
const chartsBase=renderCharts;
renderCharts=function(m){chartDefs.clear();chartSeq=0;for(let k in chartPinned)delete chartPinned[k];chartsBase(m)};
// Ao bloquear o cofre (sair, trocar usuário ou inatividade), apaga os valores dos gráficos da memória.
const chartsLockBase=lock;
lock=function(...a){chartsReset();return chartsLockBase.apply(this,a)};

// ===== Divisão da renda em potes (1.6.0) =====
// data.split é uma lista de versões {from,base,buckets,map}: cada mês usa a última versão com from <= mês ('' = desde
// sempre). Assim, mudar os percentuais daqui para a frente não altera os meses passados.
// buckets: {id,name,pct,kind}; kind 'spend' é um teto de gasto e 'save', um mínimo a guardar.
// map: id da categoria -> id do pote ('' = fora da divisão). Categoria sem escolha usa a sugestão de splitGuess().
const SPLIT_COLORS=['#2f8f63','#d0873a','#4477b5','#8875b1','#32929a','#b8699f'],SPLIT_MAX=6;
const SPLIT_FUN=/lazer|restaurante|delivery|ifood|\bbar(es)?\b|cafe|sorvet|cinema|show|passeio|viage|jogo|game|livro|presente|streaming|assinatura|eletronic|roupa|sapato|cabeleireir|manicure|hobby|divers/;
let splitMonth=null;const splitOpen=new Set();
const splitDefault=()=>({from:'',base:'all',buckets:[{id:'need',name:'Essenciais',pct:30,kind:'spend'},{id:'fun',name:'Diversão',pct:20,kind:'spend'},{id:'save',name:'Investimento',pct:50,kind:'save'}],map:{}});
function splitGuess(c){return c.type==='investment'?'save':SPLIT_FUN.test(norm(c.name)+' '+norm(c.group))?'fun':'need'}
function splitFor(p){return (data.split||[]).filter(v=>v.from<=p).sort((a,b)=>a.from<b.from?-1:1).at(-1)||data.split?.[0]||splitDefault()}
function splitBucket(cfg,c){let id=Object.hasOwn(cfg.map,c.id)?cfg.map[c.id]:splitGuess(c);return cfg.buckets.some(b=>b.id===id)?id:''}
const splitCategories=()=>data.categories.filter(c=>c.type==='expense'||c.type==='investment');
const splitPct=v=>(Math.round(v*10)/10).toString().replace('.',',')+'%';
function splitIndex(){return splitMonth??(year()===localDate().slice(0,4)?now().getMonth():0)}
function splitFigures(p){
  let cfg=splitFor(p),f=monthFigures(p),income=cfg.base==='received'?f.paid.income:f.s.income,rows=splitCategories().map(c=>({c,v:cellAt(c.id,p)||0,to:splitBucket(cfg,c)}));
  let pots=cfg.buckets.map((b,i)=>{let items=rows.filter(r=>r.to===b.id).sort((x,y)=>y.v-x.v),used=sum(items.map(r=>r.v)),goal=Math.round(income*b.pct/100);return {...b,color:SPLIT_COLORS[i%SPLIT_COLORS.length],items,used,goal}});
  return {cfg,income,pots,outside:rows.filter(r=>!r.to&&r.v>0),total:sum(cfg.buckets.map(b=>b.pct))};
}
// Situação em palavras: a cor nunca é a única pista.
function splitStatus(b,income){
  let left=b.goal-b.used;
  if(!income)return ['none','Sem renda no mês'];
  if(b.kind==='save')return left>0?['todo','Faltam '+money(left)]:['good',left<0?'Meta batida, '+money(-left)+' a mais':'Meta batida'];
  if(left<0)return ['over','Passou '+money(-left)];
  return b.goal&&b.used/b.goal>=.8?['near','Atenção: restam '+money(left)]:['good','Restam '+money(left)];
}
function splitBar(label,parts,whole){return `<div class="split-line"><span>${label}</span><div class="split-stack">${parts.filter(x=>x.v>0).map(x=>{let w=x.v/whole*100;return `<i style="width:${w}%;background:${x.color}" title="${esc(x.name)}: ${splitPct(x.show)}">${w>=7?splitPct(x.show):''}</i>`}).join('')}</div></div>`}
function renderSplit(){
  let root=el('split-data');if(!root||!data)return;
  let i=splitIndex(),p=mo(i),{cfg,income,pots,outside,total}=splitFigures(p),used=sum(pots.map(b=>b.used)),share=v=>income?v/income*100:0;
  let notes=[];
  if(!data.split?.length)notes.push('Esta é uma divisão sugerida. Ajuste os percentuais e confira o que entra em cada pote.');
  if(!income)notes.push(cfg.base==='received'?`Nenhuma renda marcada como recebida em ${monthName(p)}.`:`Nenhuma renda lançada em ${monthName(p)}. Lance a renda no Orçamento para calcular os valores.`);
  if(total!==100)notes.push(total<100?`Os potes somam ${splitPct(total)}: ${splitPct(100-total)} da renda está sem destino.`:`Os potes somam ${splitPct(total)}: é mais do que a renda.`);
  let card=b=>{let [state,text]=splitStatus(b,income),pct=b.goal?b.used/b.goal*100:0;return `<article class="panel split-card" style="--pot:${b.color}"><header><h3><i></i>${esc(b.name)}</h3><b>${splitPct(b.pct)}</b></header><strong class="split-state ${state}">${text}</strong><div class="split-track" role="img" aria-label="${b.goal?splitPct(pct)+' de '+money(b.goal):'sem valor de referência'}"><span class="${state}" style="width:${Math.min(100,pct)}%"></span></div><p>${money(b.used)} ${b.kind==='save'?'guardados':'gastos'} de ${money(b.goal)}${b.goal?' · '+splitPct(pct):''}</p><details data-pot="${esc(b.id)}" ${splitOpen.has(b.id)?'open':''}><summary>O que entra aqui (${b.items.length})</summary><ul>${b.items.map(r=>`<li class="${r.v?'':'zero'}"><span>${esc(r.c.name)}</span><span>${money(r.v)}</span></li>`).join('')||'<li class="zero">Nenhuma categoria.</li>'}</ul></details></article>`};
  root.innerHTML=`<div class="split-head"><label>Mês<select id="split-month">${options(fullMonths.map((n,j)=>[String(j),n]),String(i))}</select></label><div class="split-income"><small>${cfg.base==='received'?'Renda recebida':'Renda do mês'}</small><strong>${money(income)}</strong></div><button type="button" id="split-edit" class="primary">Ajustar percentuais</button><button type="button" id="split-cats">Escolher o que entra em cada pote</button></div>${notes.map(n=>`<p class="split-note">${esc(n)}</p>`).join('')}<div class="panel split-compare">${splitBar('Plano',pots.map(b=>({name:b.name,color:b.color,v:b.pct,show:b.pct})),Math.max(100,total))}${income?splitBar('Na prática',pots.map(b=>({name:b.name,color:b.color,v:b.used,show:share(b.used)})),Math.max(income,used)):''}${income?`<p>${used<=income?`Dos ${money(income)}, ${money(income-used)} (${splitPct(share(income-used))}) ainda não foram para nenhum pote.`:`As saídas passaram a renda em ${money(used-income)}.`}</p>`:''}</div><div class="split-cards">${pots.map(card).join('')}</div>${outside.length?`<p class="split-note">Fora da divisão: ${outside.map(r=>esc(r.c.name)+' ('+money(r.v)+')').join(', ')}.</p>`:''}`;
  el('split-month').onchange=e=>{splitMonth=+e.target.value;renderSplit();el('split-month').focus()};
  el('split-edit').onclick=()=>splitEdit(p);el('split-cats').onclick=()=>splitAssign(p);
  for(let d of root.querySelectorAll('[data-pot]'))d.ontoggle=()=>{d.open?splitOpen.add(d.dataset.pot):splitOpen.delete(d.dataset.pot)};
}
// Na primeira vez vale para todos os meses; depois a pessoa escolhe se muda também o passado.
function splitScope(p){return data.split?.length?`<div class="wide">${select('Valer para','scope',[['from',monthName(p)+' em diante (meses anteriores não mudam)'],['all','Todos os meses']],'from')}</div>`:''}
function splitSave(p,scope,change,action){
  return commit(d=>{let next=change(structuredClone(splitFor(p)));next.from=scope==='from'?p:'';d.split=scope==='from'?[...(d.split||[]).filter(v=>v.from<p),next]:[next]},action+(scope==='from'?' · '+monthName(p)+' em diante':''));
}
function splitEdit(p){
  let cfg=splitFor(p),row=(b,i)=>`<div class="split-row" data-id="${esc(b.id)}"><i style="background:${SPLIT_COLORS[i%SPLIT_COLORS.length]}"></i><input data-f="name" aria-label="Nome do pote" maxlength="40" value="${esc(b.name)}" required><span class="split-pct"><input data-f="pct" aria-label="Percentual" type="number" min="0" max="100" step="0.5" value="${b.pct}" required>%</span><select data-f="kind" aria-label="Tipo do pote">${options([['spend','Gastar até'],['save','Guardar pelo menos']],b.kind)}</select><button type="button" data-remove aria-label="Remover pote" title="Remover pote">×</button></div>`;
  dialog('Ajustar percentuais',`<div class="wide split-editor"><div class="split-presets"><span>Modelos:</span>${[[30,20,50],[50,30,20],[60,20,20]].map(a=>`<button type="button" data-preset="${a}">${a.join(' / ')}</button>`).join('')}</div><div class="split-rows">${cfg.buckets.map(row).join('')}</div><button type="button" data-add-pot>+ Novo pote</button><p class="split-total" role="status"></p></div><div class="wide">${select('Calcular sobre','base',[['all','Toda a renda lançada no mês'],['received','Só a renda marcada como recebida']],cfg.base)}</div>${splitScope(p)}`,async f=>{
    let buckets=read();if(!buckets.length)throw Error('Crie pelo menos um pote.');
    if(buckets.some(b=>!b.name))throw Error('Dê um nome para cada pote.');
    if(buckets.some(b=>!(b.pct>=0&&b.pct<=100)))throw Error('Use percentuais de 0 a 100.');
    await splitSave(p,f.scope,v=>({...v,base:f.base,buckets}),'Divisão da renda ajustada');
  });
  let box=el('dialog-fields').querySelector('.split-editor'),list=box.querySelector('.split-rows'),add=box.querySelector('[data-add-pot]');
  const read=()=>[...list.children].map(r=>({id:r.dataset.id,name:r.querySelector('[data-f=name]').value.trim(),pct:r.querySelector('[data-f=pct]').value===''?NaN:+r.querySelector('[data-f=pct]').value,kind:r.querySelector('[data-f=kind]').value}));
  const update=()=>{
    let t=sum(read().map(b=>b.pct||0)),out=box.querySelector('.split-total');out.classList.toggle('bad',t!==100);
    out.textContent=t===100?'✓ Total: 100%':t<100?`Total: ${splitPct(t)}. Faltam ${splitPct(100-t)} (pode salvar assim; essa parte fica sem destino).`:`Total: ${splitPct(t)}. Passou ${splitPct(t-100)} da renda.`;
    [...list.children].forEach((r,i)=>r.querySelector('i').style.background=SPLIT_COLORS[i%SPLIT_COLORS.length]);
    add.hidden=list.children.length>=SPLIT_MAX;box.querySelector('.split-presets').hidden=list.children.length!==3;
  };
  box.addEventListener('input',update);
  box.addEventListener('click',e=>{let b=e.target.closest('button');if(!b)return;
    if(b.dataset.preset)b.dataset.preset.split(',').forEach((v,i)=>{list.children[i].querySelector('[data-f=pct]').value=v});
    else if('remove' in b.dataset)b.closest('.split-row').remove();
    else{list.insertAdjacentHTML('beforeend',row({id:uid(),name:'',pct:0,kind:'spend'},list.children.length));list.lastElementChild.querySelector('input').focus()}
    update()});
  update();
}
function splitAssign(p){
  let cfg=splitFor(p),pots=[...cfg.buckets.map(b=>[b.id,b.name]),['','Fora da divisão']];
  dialog('O que entra em cada pote',`<div class="wide split-assign"><p>Já deixamos uma sugestão. Troque o que for diferente para você.</p>${Object.entries(groupBy(splitCategories(),c=>c.group)).map(([g,cs])=>`<fieldset><legend>${esc(g)}</legend>${cs.map(c=>`<label><span>${esc(c.name)}</span><select data-cat="${esc(c.id)}">${options(pots,splitBucket(cfg,c))}</select></label>`).join('')}</fieldset>`).join('')}</div>${splitScope(p)}`,async f=>{
    let map=Object.fromEntries([...el('dialog-fields').querySelectorAll('[data-cat]')].map(s=>[s.dataset.cat,s.value]));
    await splitSave(p,f.scope,v=>({...v,map}),'Categorias da divisão ajustadas');
  });
}
const splitBaseRefresh=refresh;refresh=function(){splitBaseRefresh();renderSplit()};
const splitBaseLock=lock;lock=function(...a){splitMonth=null;splitOpen.clear();return splitBaseLock.apply(this,a)};
const splitBaseValidate=validate;validate=function(d){
  splitBaseValidate(d);if(d.split===undefined)return d;
  const bad=()=>{throw Error('Divisão da renda inválida.')},str=x=>typeof x==='string';
  if(!Array.isArray(d.split))bad();
  for(let v of d.split){
    if(!v||!str(v.from)||v.from&&!validDate(v.from+'-01')||!['all','received'].includes(v.base)||!Array.isArray(v.buckets)||!v.buckets.length||v.buckets.length>SPLIT_MAX||!v.map||typeof v.map!=='object'||Array.isArray(v.map)||Object.values(v.map).some(x=>!str(x)))bad();
    if(v.buckets.some(b=>!b||!str(b.id)||!b.id||!str(b.name)||!Number.isFinite(b.pct)||b.pct<0||b.pct>100||!['spend','save'].includes(b.kind)))bad();
  }
  return d;
};

// ===== Objetivos (1.7.0) =====
// goal: {id,name,target,blankTarget,items:[{name,amount}],saved,deposits:[{id,date,amount}],deadline,cover,photo,notes,year,linkedCategory,linkStart}
// Com etapas (items), o custo é a soma delas. saved = saldo inicial + deposits; com categoria vinculada, vale o que foi confirmado no Orçamento.
const GOAL_PHOTO=/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/,GOAL_PHOTO_MAX=84000,GOAL_PHOTOS_MAX=2000000;
const GOAL_COVERS={
  broto:['Plantinha','<path fill="#e6ecd4" d="M0 0h400v240H0z"/><circle cx="200" cy="112" r="88" fill="#d3dfb6"/><path fill="#8a5a3c" d="M152 168h96l-12 54h-72z"/><path fill="#a56d4a" d="M144 154h112v20H144z"/><path d="M200 156V86" stroke="#3f7a54" stroke-width="7"/><path fill="#4f9a68" d="M200 112q-8-44-60-46 6 46 60 46z"/><path fill="#2f7a50" d="M200 92q4-46 62-52-4 50-62 52z"/>'],
  praia:['Viagem','<path fill="#f8c283" d="M0 0h400v240H0z"/><circle cx="285" cy="92" r="30" fill="#fff3d6"/><path fill="#7d9f94" d="M0 126 70 78l60 34 62-50 74 64z"/><path fill="#54806f" d="M210 126l70-28 60 18 60-30v40z"/><path fill="#2b8a9c" d="M0 124h400v66H0z"/><path fill="#57b0b8" d="M0 158q100-16 200 0t200 0v40H0z"/><path fill="#f0d8a6" d="M0 190q110-26 230-6t170-6v62H0z"/><path d="M76 226q-6-66 22-112" stroke="#6b4a2d" stroke-width="7" fill="none"/><path fill="#2f6f4d" d="M98 114q-44-28-66 10 34-14 66-10zm0 0q-30-48-62-34 38 4 62 34zm0 0q6-50 46-44-32 8-46 44zm0 0q46-26 66 14-32-18-66-14zm0 0q30 4 34 44-12-30-34-44z"/>'],
  casa:['Casa','<path fill="#a9cfe3" d="M0 0h400v240H0z"/><path fill="#c6dae0" d="M0 110h46V74h44v60h30V92h40v148H0zM300 240V84h42v30h58v126z"/><path fill="#c96f4a" d="M130 42h116v198H130z"/><path fill="#a95638" d="M246 66h52v174h-52z"/><path fill="#fdeec2" d="M146 60h24v26h-24zM206 60h24v26h-24zM146 104h24v26h-24zM206 104h24v26h-24zM146 148h24v26h-24zM206 148h24v26h-24zM260 86h24v20h-24zM260 124h24v20h-24zM260 162h24v20h-24z"/><path fill="#5d3323" d="M174 194h28v46h-28z"/><path fill="#4f8a62" d="M0 222h400v18H0z"/><path fill="#6b4a2d" d="M89 210h6v22h-6zM327 212h6v20h-6z"/><circle cx="92" cy="196" r="27" fill="#3f7a54"/><circle cx="330" cy="200" r="24" fill="#3f7a54"/>'],
  carro:['Carro','<path fill="#f1dfd2" d="M0 0h400v240H0z"/><path fill="#8b8f94" d="M0 180h400v60H0z"/><path fill="#b8473f" d="M70 178v-34q4-16 34-20l34-38h92l44 38q50 4 56 26v28z"/><path fill="#e9f3f6" d="M122 124l24-27h36v27zM192 124V97h34l30 27z"/><circle cx="124" cy="180" r="23" fill="#2c2f33"/><circle cx="276" cy="180" r="23" fill="#2c2f33"/><circle cx="124" cy="180" r="10" fill="#d5d8da"/><circle cx="276" cy="180" r="10" fill="#d5d8da"/>'],
  note:['Eletrônico','<path fill="#d8def0" d="M0 0h400v240H0z"/><path fill="#b6c0e0" d="M0 180h400v60H0z"/><rect x="118" y="56" width="164" height="112" rx="9" fill="#37446e"/><path fill="#7f96dc" d="M128 66h144v92H128z"/><path fill="#a9bbf0" d="M128 66h86l-50 92h-36z"/><path fill="#52608f" d="M92 168h216l14 18H78z"/>'],
  formatura:['Formatura','<path fill="#e9dff0" d="M0 0h400v240H0z"/><circle cx="200" cy="120" r="94" fill="#d6c6e3"/><path fill="#43335f" d="M146 118v46q54 34 108 0v-46z"/><path fill="#5c4780" d="M200 58l104 44-104 44L96 102z"/><path d="M200 102l76 20v42" stroke="#e0aa3e" stroke-width="5" fill="none"/><path fill="#e0aa3e" d="M268 160h16l5 30h-26z"/>'],
  alianca:['Casamento','<path fill="#f6e3df" d="M0 0h400v240H0z"/><circle cx="168" cy="136" r="52" fill="none" stroke="#d9a441" stroke-width="13"/><circle cx="234" cy="136" r="52" fill="none" stroke="#b98227" stroke-width="13"/><path fill="#8fc3d6" d="M150 52h36l14 18-32 28-32-28z"/><path fill="#c3e2ec" d="M150 52h36l-18 46z"/>'],
  reserva:['Reserva','<path fill="#dcebdc" d="M0 0h400v240H0z"/><circle cx="200" cy="120" r="96" fill="#c5dfc8"/><path fill="#2f8f63" d="M200 44l66 24v50q0 54-66 82-66-28-66-82V68z"/><path fill="#24573e" d="M200 44l66 24v50q0 54-66 82z"/><path d="M172 122l20 21 38-44" stroke="#fff" stroke-width="11" fill="none" stroke-linecap="round" stroke-linejoin="round"/>']
};
let goalOpen=null;const goalShown=new Map();
function goalGuess(name){let n=norm(name);return [['praia',/viage|viaja|passag|praia|ferias|turism|cruzeiro|intercamb/],['formatura',/formatura|faculdade|curso|estudo|pos-grad/],['alianca',/casament|noiv|alianca|lua de mel/],['casa',/casa\b|apart|\bape\b|reforma|imovel|mudanca|movei/],['carro',/carro|moto\b|veiculo|\bcnh\b/],['note',/notebook|computador|celular|iphone|\bpc\b|camera|videogame|\btv\b|tablet/],['reserva',/reserva|emergenc/]].find(x=>x[1].test(n))?.[0]||'broto'}
const goalArt=(g,k)=>g.photo?`<img class="${k}" src="${g.photo}" alt="">`:`<svg class="${k}" viewBox="0 0 400 240" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${(Object.hasOwn(GOAL_COVERS,g.cover||'')?GOAL_COVERS[g.cover]:GOAL_COVERS[goalGuess(g.name)])[1]}</svg>`;
const goalIndex=p=>+p.slice(0,4)*12+ +p.slice(5,7)-1,goalMonth=i=>months[i%12].toLowerCase()+'/'+Math.floor(i/12);
const goalNeed=(rest,deadline)=>Math.ceil(rest/Math.max(1,goalIndex(deadline)-goalIndex(localDate())));
function goalFigures(g){
  let total=g.items?.length?sum(g.items.map(i=>i.amount||0)):g.target||0,linked=cat(g.linkedCategory),today=goalIndex(localDate()),history,saved,start=0;
  if(linked){
    let by=new Map();for(let t of data.transactions)if(t.category===linked.id){let p=t.date.slice(0,7);by.set(p,(by.get(p)||0)+t.amount)}
    history=[...by].filter(([p,v])=>v&&(!g.linkStart||p>=g.linkStart)&&data.cellPaid?.[noteKey(linked.id,p)]===v).map(([p,v])=>({date:p,amount:v}));saved=sum(history.map(h=>h.amount));
  }else{history=[...(g.deposits||[])];saved=g.saved||0;start=saved-sum(history.map(h=>h.amount))}
  history=history.map((h,i)=>[h,i]).sort((a,b)=>a[0].date<b[0].date?-1:a[0].date>b[0].date?1:a[1]-b[1]).map(x=>x[0]);
  let rest=Math.max(0,total-saved),done=total>0&&saved>=total,pct=total?Math.min(100,done?100:Math.min(99,Math.floor(Math.max(0,saved)/total*100))):0;
  // Ritmo: média mensal dos últimos 3 meses, contando a partir do primeiro valor guardado.
  let recent=history.filter(h=>goalIndex(h.date)>today-3&&goalIndex(h.date)<=today),pace=history.length?Math.round(sum(recent.map(h=>h.amount))/Math.min(3,Math.max(1,today-goalIndex(history[0].date)+1))):0;
  let late=!done&&!!g.deadline&&goalIndex(g.deadline)<today,need=g.deadline&&rest&&!late?goalNeed(rest,g.deadline):0,doneAt=null;
  if(done){let acc=start;for(let h of history){acc+=h.amount;if(acc>=total&&!doneAt)doneAt=h.date;else if(acc<total)doneAt=null}}
  let when=g.deadline?goalMonth(goalIndex(g.deadline)):'';
  let tag=done?['done','✓ Concluído']:!total?['todo','Falta o valor']:late?['late','Prazo passou']:!g.deadline?['','Sem prazo']:!history.length?['','Até '+when]:pace>=need?['','No prazo']:['late','Ritmo abaixo'];
  let hint=done?(doneAt?'Concluído em '+goalMonth(goalIndex(doneAt))+'.':'Objetivo alcançado.'):!total?'Diga quanto custa para acompanhar o progresso.':late?`O prazo era ${when}. Faltam ${money(rest)}.`:need?`Guarde ${money(need)} por mês para chegar lá em ${when}.`:pace>0?`Faltam ${money(rest)}. No ritmo atual, fica pronto em ${goalMonth(today+Math.ceil(rest/pace))}.`:`Faltam ${money(rest)}.`;
  // O dinheiro guardado preenche as etapas na ordem da lista.
  let left=Math.max(0,saved),steps=(g.items||[]).map(i=>{let v=i.amount||0,got=Math.min(v,left);left-=got;return {name:i.name,amount:i.amount,got,done:v>0&&got===v}});
  return {g,total,saved,start,history,linked,rest,done,pct,tag,hint,steps};
}
function goalCover(f,frame){
  let from=goalShown.get(f.g.id)??0;goalShown.set(f.g.id,f.pct);
  return `<div class="goal-cover${frame&&f.g.photo?' can-frame':''}" style="--px:${f.g.px??50}%;--py:${f.g.py??50}%;--to:${100-f.pct}%;--from:${100-from}%;--at:${f.pct}%;--was:${from}%">${f.pct<100?goalArt(f.g,'off'):''}${f.pct?goalArt(f.g,'on'):''}${f.pct&&f.pct<100?'<i></i>':''}<span class="goal-tag ${f.tag[0]}">${f.tag[1]}</span>${frame&&f.g.photo?'<span class="goal-frame-tip">Arraste a foto para enquadrar</span>':''}</div>`;
}
const goalAmount=f=>f.total?`${money(f.saved)} de ${money(f.total)}`:f.saved?money(f.saved)+' guardados':'Sem valor definido';
function goalAction(f){let id=esc(f.g.id);return !f.total?`<button type="button" class="primary" data-goal-edit="${id}">Definir valor</button>`:f.linked?'<button type="button" class="primary" data-goal-budget>Lançar no Orçamento</button>':`<button type="button" class="${f.done?'':'primary'}" data-goal-save="${id}">${f.done?'Ajustar valor guardado':'Guardar dinheiro'}</button>`}
// Quadro: até alguém mexer, a ordem é por prazo e o primeiro fica grande. Ao mover ou redimensionar, vale a ordem de
// data.goals e os tamanhos g.w (1–4 colunas) e g.h (1–3 linhas), com data.goalBoard=true.
const GOAL_ROW=330,GOAL_GAP=12,GOAL_VIEW='liroliro.goalView';
const goalList=()=>localStorage.getItem(GOAL_VIEW)==='list';
function goalOrdered(){
  let all=data.goals.map(goalFigures),rank=f=>f.done?2:f.g.deadline?0:1;
  if(data.goalBoard)return all.map(f=>({...f,w:f.g.w||1,h:f.g.h||1}));
  return all.map((f,i)=>[f,i]).sort(([a,i],[b,j])=>rank(a)-rank(b)||(rank(a)?0:a.g.deadline<b.g.deadline?-1:a.g.deadline>b.g.deadline?1:0)||i-j).map(([f],i)=>({...f,w:i||f.done?1:4,h:1}));
}
function goalArrange(change,action,focus){
  let shown=goalOrdered().map(f=>({id:f.g.id,w:f.w,h:f.h}));change(shown);
  return commit(d=>{let at=new Map(shown.map((x,i)=>[x.id,i]));for(let g of d.goals){let x=shown[at.get(g.id)];if(x)Object.assign(g,{w:x.w,h:x.h})}d.goals.sort((a,b)=>(at.get(a.id)??1e9)-(at.get(b.id)??1e9));d.goalBoard=true},action).then(()=>{if(focus)el('goal-data')?.querySelector(focus)?.focus()}).catch(()=>renderGoals());
}
function goalGallery(){
  let all=goalOrdered(),list=goalList();
  if(!all.length)return `<div class="panel goal-empty"><div class="goal-cover"><svg class="on" viewBox="0 0 400 240" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${GOAL_COVERS.broto[1]}</svg></div><div><h3>Qual é o próximo plano de vocês?</h3><p>Escolha uma foto, diga quanto custa e veja a imagem ganhar cor conforme o dinheiro é guardado.</p><button type="button" class="primary" data-goal-new>+ Novo objetivo</button></div></div>`;
  let total=sum(all.map(f=>f.total)),done=all.filter(f=>f.done).length;
  let grip=f=>`<button type="button" class="goal-grip" data-grip aria-label="Mover ${esc(f.g.name)} (setas do teclado também funcionam)" title="Arraste para mover">⠿</button>`,name=f=>`<h3><button type="button" class="goal-link" data-goal-open="${esc(f.g.id)}">${esc(f.g.name)}</button></h3>`;
  let card=f=>`<article class="goal-card" data-goal="${esc(f.g.id)}" data-w="${f.w}" data-h="${f.h}"><div class="goal-in">${goalCover(f)}<div class="goal-body">${name(f)}<strong>${f.pct}%</strong><span>${goalAmount(f)}</span><span>${f.hint}</span><div class="goal-actions">${f.done?'':goalAction(f)}</div></div></div>${goalTrash(f)}${grip(f)}<button type="button" class="goal-size" data-size aria-label="Tamanho de ${esc(f.g.name)}: ${f.w} por ${f.h} (use as setas do teclado)" title="Puxe para mudar o tamanho"></button></article>`;
  let row=f=>`<article class="goal-line" data-goal="${esc(f.g.id)}">${grip(f)}${goalCover(f)}<div class="goal-body">${name(f)}<span class="goal-bar"><span style="width:${f.pct}%"></span></span></div><div class="goal-nums"><strong>${f.pct}%</strong><span>${goalAmount(f)}</span></div><span class="goal-tag ${f.tag[0]}">${f.tag[1]}</span>${goalTrash(f)}</article>`;
  return `<div class="goal-top"><div><small>Guardado em todos os objetivos</small><p><strong>${money(sum(all.map(f=>f.saved)))}</strong> de ${money(total)}${done?` · ${done} de ${all.length} concluído${done>1?'s':''}`:''}</p></div><div class="goal-tools">${data.goalBoard?'<button type="button" data-goal-auto title="Volta à ordem por prazo e aos tamanhos originais">Arrumar por prazo</button>':''}<div class="goal-switch" role="group" aria-label="Modo de ver"><button type="button" data-goal-view="board" aria-pressed="${!list}">▦ Quadro</button><button type="button" data-goal-view="list" aria-pressed="${list}">☰ Lista</button></div><button type="button" class="primary" data-goal-new>+ Novo objetivo</button></div></div><div class="${list?'goal-lines':'goal-board'}" data-sort>${all.map(list?row:card).join('')}</div><p class="goal-tip">${list?'Arraste uma linha para mudar a ordem.':'Arraste um cartão para mudar de lugar. Puxe o canto de baixo para mudar o tamanho.'}</p>`;
}
// Arrastar para ordenar (mouse em qualquer parte do item; toque só pela alça, para não atrapalhar a rolagem).
let goalDragStop=null;
function goalDrag(e,item,drop){
  let box=item.parentNode,x0=e.clientX,y0=e.clientY,x=x0,y=y0,ghost=null,r,last=null,busy=0,late=false,timer=0,home=[...box.children],calm=matchMedia('(prefers-reduced-motion: reduce)').matches;
  const lift=()=>{r=item.getBoundingClientRect();ghost=item.cloneNode(true);ghost.classList.add('goal-ghost');ghost.style.cssText+=`;width:${r.width}px;height:${r.height}px;left:${r.left}px;top:${r.top}px`;(item.closest('dialog,#goal-data')||document.body).append(ghost);ghost.inert=true;item.classList.add('goal-hole');document.body.classList.add('goal-dragging');timer=setInterval(()=>{let s=y<70?-14:y>innerHeight-70?14:0;if(s&&!item.closest('dialog')){scrollBy(0,s);place()}else if(late)place()},16)};
  const place=()=>{
    ghost.style.transform=`translate(${x-x0}px,${y-y0}px) scale(1.02)`;late=performance.now()<busy;if(late)return;
    let over=[...box.children].find(c=>{let b=c.getBoundingClientRect();return c!==item&&x>=b.left&&x<=b.right&&y>=b.top&&y<=b.bottom});
    if(over===last)return;last=over||null;if(!over)return;
    let kids=[...box.children],old=kids.map(c=>c.getBoundingClientRect());
    kids.indexOf(over)>kids.indexOf(item)?over.after(item):over.before(item);
    if(!calm){busy=performance.now()+170;kids.forEach((c,i)=>{let n=c.getBoundingClientRect(),dx=old[i].left-n.left,dy=old[i].top-n.top;if(c!==item&&(dx||dy))c.animate([{transform:`translate(${dx}px,${dy}px)`},{transform:'none'}],{duration:160,easing:'ease-out'})})}
  };
  const move=v=>{if(v.pointerId!==e.pointerId)return;x=v.clientX;y=v.clientY;if(!ghost){if(Math.hypot(x-x0,y-y0)<6)return;lift()}v.preventDefault();place()};
  const end=keep=>{
    removeEventListener('pointermove',move);removeEventListener('pointerup',up);removeEventListener('pointercancel',cancel);removeEventListener('keydown',esc1,true);clearInterval(timer);goalDragStop=null;document.body.classList.remove('goal-dragging');
    if(!ghost)return;ghost.remove();item.classList.remove('goal-hole');
    // O clique que vem depois de soltar não deve abrir o cartão.
    let eat=c=>{c.preventDefault();c.stopPropagation()};addEventListener('click',eat,true);setTimeout(()=>removeEventListener('click',eat,true),0);
    if(!item.isConnected)return;let now=[...box.children];if(!keep)box.append(...home);else if(now.some((c,i)=>c!==home[i]))drop(now);
  };
  const up=v=>{if(v.pointerId!==e.pointerId)return;if(ghost&&late){busy=0;place()}end(true)},cancel=v=>{if(v.pointerId===e.pointerId)end(false)},esc1=k=>{if(k.key==='Escape'&&ghost){k.preventDefault();k.stopPropagation();end(false)}};
  addEventListener('pointermove',move);addEventListener('pointerup',up);addEventListener('pointercancel',cancel);addEventListener('keydown',esc1,true);goalDragStop=()=>end(false);
}
// Acompanha o ponteiro até soltar; step recebe o deslocamento e done diz se valeu.
function goalPull(e,step,done){
  const move=v=>{if(v.pointerId===e.pointerId){v.preventDefault();step(v.clientX-e.clientX,v.clientY-e.clientY)}},end=ok=>{removeEventListener('pointermove',move);removeEventListener('pointerup',up);removeEventListener('pointercancel',no);goalDragStop=null;document.body.classList.remove('goal-dragging');done(ok)},up=v=>{if(v.pointerId===e.pointerId)end(true)},no=v=>{if(v.pointerId===e.pointerId)end(false)};
  document.body.classList.add('goal-dragging');addEventListener('pointermove',move);addEventListener('pointerup',up);addEventListener('pointercancel',no);goalDragStop=()=>end(false);
}
const goalClamp=(n,a,b)=>Math.min(b,Math.max(a,n));
function goalResize(e,card){
  let board=card.parentNode,cols=getComputedStyle(board).gridTemplateColumns.split(' ').length,unit=(board.clientWidth+GOAL_GAP)/cols,id=card.dataset.goal,w0=+card.dataset.w,h0=+card.dataset.h,seen=Math.min(w0,cols),w=w0,h=h0,tip=document.createElement('span');
  tip.className='goal-dims';tip.textContent=`${seen} × ${h}`;card.append(tip);card.classList.add('sizing');
  goalPull(e,(dx,dy)=>{let n=goalClamp(Math.round(seen+dx/unit),1,cols);w=n===seen?w0:n;h=goalClamp(Math.round(h0+dy/(GOAL_ROW+GOAL_GAP)),1,3);card.dataset.w=w;card.dataset.h=h;tip.textContent=`${n} × ${h}`},ok=>{
    tip.remove();card.classList.remove('sizing');if(!ok){card.dataset.w=w0;card.dataset.h=h0}else if(w!==w0||h!==h0)goalArrange(a=>Object.assign(a.find(x=>x.id===id),{w,h}),'Tamanho de objetivo alterado');
  });
}
// Enquadrar a foto: arrasta dentro da capa no objetivo aberto (g.px e g.py, em %).
function goalFrame(e,cover){
  let img=cover.querySelector('img'),g=data.goals.find(x=>x.id===goalOpen);if(!img?.naturalWidth||!g)return;e.preventDefault();
  let b=cover.getBoundingClientRect(),k=Math.max(b.width/img.naturalWidth,b.height/img.naturalHeight),fx=img.naturalWidth*k-b.width,fy=img.naturalHeight*k-b.height,x0=g.px??50,y0=g.py??50,px=x0,py=y0,set=()=>{cover.style.setProperty('--px',px+'%');cover.style.setProperty('--py',py+'%')};
  goalPull(e,(dx,dy)=>{if(fx>1)px=Math.round(goalClamp(x0-dx/fx*100,0,100));if(fy>1)py=Math.round(goalClamp(y0-dy/fy*100,0,100));set()},ok=>{if(!ok){px=x0;py=y0;set()}else if(px!==x0||py!==y0)commit(d=>{Object.assign(d.goals.find(x=>x.id===g.id),{px,py})},'Foto do objetivo enquadrada').catch(()=>renderGoals())});
}
el('content').addEventListener('pointerdown',e=>{
  if(!data||e.button||!e.isPrimary||goalDragStop||!e.target.closest('#goal-data'))return;
  let t=e.target,size=t.closest('[data-size]');if(size){e.preventDefault();size.focus();return goalResize(e,size.closest('[data-goal]'))}
  let frame=t.closest('.goal-cover.can-frame');if(frame)return goalFrame(e,frame);
  let item=t.closest('[data-sort]>*'),grip=t.closest('[data-grip]');if(!item||!grip&&(e.pointerType!=='mouse'||t.closest('.goal-actions button')))return;
  let steps=item.matches('[data-step]');
  goalDrag(e,item,now=>steps?goalStepOrder(now.map(c=>+c.dataset.step)):goalArrange(a=>{let at=now.map(c=>c.dataset.goal);a.sort((x,y)=>at.indexOf(x.id)-at.indexOf(y.id))},'Ordem dos objetivos alterada'));
});
const goalCalm=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
// O cartão cresce até virar a tela do objetivo; ao voltar, a lista rola até ele e o destaca.
function goalEnter(id,card){
  let a=card?.getBoundingClientRect();goalOpen=id;renderGoals();window.scrollTo(0,0);
  let root=el('goal-data'),page=root.querySelector('.goal-detail');root.querySelector('[data-goal-back]').focus({preventScroll:true});
  if(!a||goalCalm())return;let b=page.getBoundingClientRect();page.style.transformOrigin='0 0';
  page.animate([{transform:`translate(${a.left-b.left}px,${a.top-b.top}px) scale(${a.width/b.width})`,opacity:.5},{transform:'none',opacity:1}],{duration:380,easing:'cubic-bezier(.2,.8,.2,1)'});
}
function goalLeave(){
  let id=goalOpen;goalOpen=null;renderGoals();window.scrollTo(0,0);let card=el('goal-data').querySelector(`[data-goal="${CSS.escape(id)}"]`);if(!card)return;
  card.querySelector('[data-goal-open]').focus({preventScroll:true});card.scrollIntoView({block:'nearest'});
  if(!goalCalm())card.parentNode.animate([{opacity:0,transform:'scale(.98)'},{opacity:1,transform:'none'}],{duration:240,easing:'ease-out'});
}
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&data&&view==='goals'&&goalOpen&&!goalDragStop&&!el('dialog').open&&!e.defaultPrevented)goalLeave()});
el('content').addEventListener('dragstart',e=>{if(e.target.closest?.('#goal-data'))e.preventDefault()});
function goalStepOrder(order,focus){let id=goalOpen;return commit(d=>{let g=d.goals.find(x=>x.id===id);g.items=order.map(i=>g.items[i])},'Ordem das etapas alterada').then(()=>{if(focus!==undefined)el('goal-data').querySelectorAll('.goal-steps [data-grip]')[focus]?.focus()}).catch(()=>renderGoals())}
el('content').addEventListener('keydown',e=>{
  let b=e.target.closest?.('#goal-data [data-grip],#goal-data [data-size]'),d={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];if(!b||!d||!data)return;e.preventDefault();
  let item=b.closest('[data-sort]>*'),i=[...item.parentNode.children].indexOf(item),j=i+d[0]+d[1],n=item.parentNode.children.length,id=item.dataset.goal;
  if('size' in b.dataset){let x=goalOrdered().find(f=>f.g.id===id),w=goalClamp(x.w+d[0],1,4),h=goalClamp(x.h+d[1],1,3);if(w!==x.w||h!==x.h)goalArrange(a=>Object.assign(a.find(y=>y.id===id),{w,h}),'Tamanho de objetivo alterado',`[data-goal="${CSS.escape(id)}"] [data-size]`)}
  else if(j<0||j>=n)return;
  else if(item.matches('[data-step]')){let o=Array.from({length:n},(_,k)=>k);o.splice(j,0,...o.splice(i,1));goalStepOrder(o,j)}
  else goalArrange(a=>a.splice(j,0,...a.splice(i,1)),'Ordem dos objetivos alterada',`[data-goal="${CSS.escape(id)}"] [data-grip]`);
});
const goalTrash=f=>`<button type="button" class="goal-del" data-goal-del="${esc(f.g.id)}" aria-label="Excluir ${esc(f.g.name)}" title="Excluir objetivo"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg></button>`;
async function goalDelete(id){
  let g=data.goals.find(x=>x.id===id);if(!g||!confirm('Excluir o objetivo “'+g.name+'”?'+(g.photo||g.saved?' A foto e o histórico também serão apagados.':'')))return;
  await commit(d=>{d.goals=d.goals.filter(x=>x.id!==id)},'Objetivo excluído · '+g.name).then(()=>{notice('Objetivo excluído: '+g.name);window.scrollTo(0,0)}).catch(()=>{});
}
function goalDetail(f){
  let id=esc(f.g.id),manual=!f.linked,rows=[...f.history].reverse().map(h=>`<li><span>${h.date.length>7?fmtDate(h.date):goalMonth(goalIndex(h.date))}</span><b class="${h.amount<0?'neg':''}">${h.amount<0?'− ':''}${money(Math.abs(h.amount))}</b>${manual?`<button type="button" data-goal-drop="${esc(h.id)}" aria-label="Apagar ${money(h.amount)} de ${fmtDate(h.date)}" title="Apagar">×</button>`:''}</li>`);
  if(manual&&f.start)rows.push(`<li><span>Saldo inicial</span><b>${money(f.start)}</b></li>`);
  return `<div class="goal-nav"><button type="button" class="primary" data-goal-back>← Voltar aos objetivos</button><span><button type="button" data-goal-edit="${id}">Editar</button><button type="button" class="goal-del-text" data-goal-del="${id}">Excluir</button></span></div><article class="goal-detail"><div class="goal-banner">${goalCover(f,true)}<div class="goal-title"><h2>${esc(f.g.name)}</h2><strong>${f.pct}%</strong></div></div><div class="goal-cols"><div><p class="goal-big">${goalAmount(f)}</p><p class="muted">${f.hint}</p>${f.steps.length?`<h4>Etapas</h4><ul class="goal-steps" data-sort>${f.steps.map((s,i)=>`<li data-step="${i}" class="${s.done?'done':''}">${f.steps.length>1?`<button type="button" class="goal-grip" data-grip aria-label="Mover ${esc(s.name)} (setas do teclado também funcionam)" title="Arraste para mover">⠿</button>`:''}<i aria-hidden="true">${s.done?'✓':''}</i><div>${esc(s.name)}${s.got&&!s.done?`<span class="goal-bar"><span style="width:${s.got/s.amount*100}%"></span></span>`:''}</div><span>${s.amount===null||s.amount===undefined?'Sem valor':s.done?money(s.amount):money(s.got)+' de '+money(s.amount)}</span></li>`).join('')}</ul><small class="muted">O dinheiro guardado preenche as etapas na ordem da lista. Arraste para mudar.</small>`:''}${f.g.notes?`<h4>Observação</h4><p class="goal-notes">${esc(f.g.notes)}</p>`:''}</div><div><header><h4>Guardado</h4>${goalAction(f)}</header>${f.linked?`<p class="muted">Conta os aportes confirmados em “${esc(f.linked.name)}” no Orçamento${f.g.linkStart?', desde '+goalMonth(goalIndex(f.g.linkStart)):''}.</p>`:''}${rows.length?`<ul class="goal-history">${rows.slice(0,6).join('')}</ul>${rows.length>6?`<details><summary>Ver todos (${rows.length})</summary><ul class="goal-history">${rows.slice(6).join('')}</ul></details>`:''}`:`<p class="muted">Nada guardado ainda.</p>`}</div></div></article>`;
}
function renderGoals(){
  let root=el('goal-data');if(!root||!data)return;
  let g=goalOpen&&data.goals.find(x=>x.id===goalOpen);if(!g)goalOpen=null;
  // Objetivo aberto é outra tela: sai o título da página e entra a barra de voltar.
  $('.heading').hidden=!!g&&view==='goals';
  root.innerHTML=g?goalDetail(goalFigures(g)):goalGallery();
}
function goalSave(id){
  let g=data.goals.find(x=>x.id===id),f=goalFigures(g);
  dialog('Guardar dinheiro',`<p class="wide"><strong>${esc(g.name)}</strong><br>${goalAmount(f)}${f.rest?` · faltam ${money(f.rest)}`:''}</p>${field('Valor (R$)','amount','','text','required inputmode="decimal" autocomplete="off" placeholder="0,00"')}${field('Data','date',localDate(),'date','required')}<div class="wide">${select('O que aconteceu','kind',[['in','Guardei este valor'],['out','Tirei este valor']],f.done?'out':'in')}</div><p class="wide muted">Atualiza só o objetivo. Não lança nada no Orçamento.</p>`,async v=>{
    let n=val(v.amount);if(!n||n<0)throw Error('Informe um valor maior que zero.');if(!validDate(v.date))throw Error('Informe a data.');
    let amount=v.kind==='out'?-n:n;if(g.saved+amount<0)throw Error('Só há '+money(g.saved)+' guardados.');
    await commit(d=>{let x=d.goals.find(x=>x.id===id);if(!x||x.saved+amount<0)throw Error('O objetivo mudou. Tente de novo.');x.saved+=amount;(x.deposits??=[]).push({id:uid(),date:v.date,amount})},(amount<0?'Retirada de objetivo · ':'Valor guardado · ')+g.name);
    let now=data?.goals.find(x=>x.id===id);if(now&&!f.done&&goalFigures(now).done)notice('🎉 Objetivo concluído: '+g.name);
  });
  el('dialog-fields').querySelector('[name=amount]').focus();
}
async function goalDrop(id,dep){
  let x=data.goals.find(x=>x.id===id)?.deposits?.find(h=>h.id===dep);if(!x||!confirm('Apagar este registro do histórico? O valor guardado será recalculado.'))return;
  if(data.goals.find(g=>g.id===id).saved<x.amount)return notice('Não dá para apagar: o valor guardado ficaria negativo.');
  await commit(d=>{let g=d.goals.find(g=>g.id===id),h=g?.deposits?.find(h=>h.id===dep);if(!h)return;g.saved-=h.amount;g.deposits=g.deposits.filter(y=>y!==h)},'Registro de objetivo apagado').catch(()=>{});
}
// Reduz a foto no próprio navegador: até 800 px de largura e cerca de 60 KB.
async function goalShrink(file){
  let bmp;try{bmp=await createImageBitmap(file)}catch{throw Error('Não foi possível abrir essa imagem. Use uma foto JPG ou PNG.')}
  try{
    for(let width of [800,640,480]){
      let k=Math.min(1,width/bmp.width,width/bmp.height),c=document.createElement('canvas');c.width=Math.max(1,Math.round(bmp.width*k));c.height=Math.max(1,Math.round(bmp.height*k));
      let x=c.getContext('2d');x.fillStyle='#fff';x.fillRect(0,0,c.width,c.height);x.imageSmoothingQuality='high';x.drawImage(bmp,0,0,c.width,c.height);
      for(let q of [.8,.68,.55,.42]){let s=c.toDataURL('image/jpeg',q);if(s.length<=GOAL_PHOTO_MAX&&GOAL_PHOTO.test(s))return s}
    }
  }finally{bmp.close()}
  throw Error('Não foi possível reduzir essa foto. Tente outra.');
}
function goalEdit(id){
  let g=data.goals.find(x=>x.id===id),f=g&&goalFigures(g),photo=g?.photo||'',cover=g?.cover||'',y0=+localDate().slice(0,4),dy=g?.deadline?.slice(0,4)||'',investments=data.categories.filter(c=>c.type==='investment');
  let years=[...new Set([...Array.from({length:16},(_,i)=>String(y0+i)),...(dy?[dy]:[])])].sort();
  let step=(i={})=>`<div class="goal-row"><button type="button" class="goal-grip" data-up aria-label="Mover etapa (setas do teclado também funcionam)" title="Arraste para mover">⠿</button><input data-f="name" aria-label="Nome da etapa" maxlength="120" placeholder="Ex.: Passagens" value="${esc(i.name||'')}"><input data-f="amount" aria-label="Valor da etapa" inputmode="decimal" placeholder="R$" value="${i.amount===null||i.amount===undefined?'':fmt(i.amount)}"><button type="button" data-remove aria-label="Remover etapa" title="Remover">×</button></div>`;
  dialog(g?'Editar objetivo':'Novo objetivo',`<div class="wide goal-form"><span class="goal-label">Capa</span><div class="goal-picks"></div><p class="error" data-photo-error role="alert"></p></div><div class="wide">${field('Nome','name',g?.name||'','text','required maxlength="120" placeholder="Ex.: Viagem para a praia"')}</div><div class="goal-two">${select('Prazo','dm',[['','Sem prazo'],...fullMonths.map((n,i)=>[String(i+1).padStart(2,'0'),n])],g?.deadline?.slice(5,7)||'')}${select('Ano','dy',years.map(y=>[y,y]),dy||String(y0+1))}</div><div data-target>${field('Quanto custa (R$)','target',g?.target?fmt(g.target):'','text','inputmode="decimal" autocomplete="off" placeholder="0,00"')}</div><div class="wide goal-form"><span class="goal-label">Etapas <small>(opcional: divida o custo em partes)</small></span><div class="goal-rows">${(g?.items||[]).map(step).join('')}</div><button type="button" data-add-step>+ Etapa</button></div><div data-start>${field(g?'Saldo inicial (R$)':'Já tem guardado (R$)','start',f&&!f.linked&&f.start?fmt(f.start):g?.linkedCategory&&g.saved?fmt(g.saved-sum((g.deposits||[]).map(h=>h.amount))):'','text','inputmode="decimal" autocomplete="off" placeholder="0,00"')}</div><p class="wide goal-sum" role="status"></p><details class="wide" ${g?.linkedCategory||g?.notes?'open':''}><summary>Mais opções</summary><div class="form-grid"><div class="wide">${select('De onde vem o valor guardado','link',[['','Eu registro aqui no objetivo'],...investments.map(c=>[c.id,'Aportes confirmados em '+c.name])],g?.linkedCategory||'')}</div><div data-from>${field('Contar aportes desde','from',g?.linkStart||year()+'-01','month','placeholder="AAAA-MM"')}</div><label class="wide">Observação<textarea name="notes" rows="2">${esc(g?.notes||'')}</textarea></label></div></details>`,async v=>{
    let name=v.name.trim();if(!name)throw Error('Informe o nome.');
    let items=steps().filter(s=>s.name||s.text.trim()).map(s=>{if(!s.name)throw Error('Dê um nome para cada etapa.');return {name:s.name,amount:positive(s.text)}}),target=items.length?null:positive(v.target),start=positive(v.start)||0;
    if(v.link&&(!validDate(v.from+'-01')))throw Error('Informe desde quando contar os aportes (AAAA-MM).');
    if(v.link&&data.goals.some(x=>x.id!==id&&x.linkedCategory===v.link))throw Error('Essa categoria já está ligada a outro objetivo.');
    if(photo&&sum(data.goals.filter(x=>x.id!==id).map(x=>(x.photo||'').length))+photo.length>GOAL_PHOTOS_MAX)throw Error('O cofre já tem fotos demais. Use uma capa pronta ou troque a foto de outro objetivo.');
    if(start+sum((g?.deposits||[]).map(h=>h.amount))<0)throw Error('Com esse saldo inicial, o valor guardado ficaria negativo.');
    await commit(d=>{
      let old=d.goals.find(x=>x.id===id);if(id&&!old)throw Error('Este objetivo foi excluído.');
      let n={...old,id:id||uid(),year:old?.year||year(),name,items,target:items.length?old?.target||0:target??0,blankTarget:!items.length&&target===null,saved:start+sum((old?.deposits||[]).map(h=>h.amount)),notes:v.notes,deadline:v.dm?v.dy+'-'+v.dm:'',cover,linkedCategory:v.link,linkStart:v.link?v.from:old?.linkStart||''};
      if(photo)n.photo=photo;else delete n.photo;
      if(photo!==old?.photo){delete n.px;delete n.py}
      if(old)d.goals[d.goals.indexOf(old)]=n;else d.goals.push(n);
    },(id?'Objetivo alterado · ':'Objetivo criado · ')+name);
  });
  let root=el('dialog-fields'),$f=q=>root.querySelector(q),rows=$f('.goal-rows'),picks=$f('.goal-picks');
  const positive=t=>{let n=val(t);if(n!==null&&n<0)throw Error('Use valores positivos.');return n};
  const steps=()=>[...rows.children].map(r=>({name:r.querySelector('[data-f=name]').value.trim(),text:r.querySelector('[data-f=amount]').value}));
  const soft=t=>{try{return val(t)||0}catch{return 0}};
  const drawPicks=()=>{let now=photo?'':cover||goalGuess($f('[name=name]').value);picks.innerHTML=`<button type="button" data-photo aria-pressed="${!!photo}">${photo?`<img src="${photo}" alt=""><span>Trocar foto</span>`:'<span>+ Enviar foto</span>'}</button>`+Object.entries(GOAL_COVERS).map(([k,[label,art]])=>`<button type="button" data-cover="${k}" aria-pressed="${k===now}" aria-label="${label}" title="${label}"><svg viewBox="0 0 400 240" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${art}</svg></button>`).join('')};
  const update=()=>{
    let parts=steps(),has=parts.some(s=>s.name||s.text.trim()),total=has?sum(parts.map(s=>soft(s.text))):soft($f('[name=target]').value),link=$f('[name=link]').value,dm=$f('[name=dm]').value,when=$f('[name=dy]').value+'-'+dm;
    let saved=link?(f&&g.linkedCategory===link?f.saved:0):soft($f('[name=start]').value)+sum((g?.deposits||[]).map(h=>h.amount)),rest=total-saved;
    $f('[data-target]').hidden=has;$f('[data-start]').hidden=!!link;$f('[data-from]').hidden=!link;$f('[name=dy]').closest('label').hidden=!dm;
    $f('.goal-sum').textContent=(has?`Custo total: ${money(total)}. `:'')+(total&&rest<=0?'Já está completo.':total&&dm&&goalIndex(when)<goalIndex(localDate())?'Esse prazo já passou.':total&&dm?`Para chegar lá: ${money(goalNeed(rest,when))} por mês.`:'');
  };
  root.firstElementChild.addEventListener('input',e=>{if(e.target.name==='name'&&!photo&&!cover)drawPicks();update()});
  root.firstElementChild.addEventListener('click',e=>{let b=e.target.closest('button');if(!b)return;
    if(b.dataset.cover){cover=b.dataset.cover;photo='';drawPicks();picks.querySelector(`[data-cover="${cover}"]`).focus()}
    else if('photo' in b.dataset)pick('image/*',async file=>{let err=$f('[data-photo-error]');if(!err)return;err.textContent='Preparando a foto…';try{let s=await goalShrink(file);if(!picks.isConnected)return;photo=s;err.textContent='';drawPicks()}catch(x){err.textContent=x.message}});
    else if('addStep' in b.dataset){rows.insertAdjacentHTML('beforeend',step());rows.lastElementChild.querySelector('input').focus();update()}
    else if('remove' in b.dataset){b.closest('.goal-row').remove();update()}});
  rows.addEventListener('pointerdown',e=>{let b=e.target.closest('[data-up]');if(b&&!e.button&&e.isPrimary&&!goalDragStop)goalDrag(e,b.closest('.goal-row'),()=>{})});
  rows.addEventListener('keydown',e=>{let b=e.target.closest('[data-up]'),r=b?.closest('.goal-row');if(!b||!['ArrowUp','ArrowDown'].includes(e.key))return;e.preventDefault();e.key==='ArrowUp'?r.previousElementSibling?.before(r):r.nextElementSibling?.after(r);b.focus()});
  drawPicks();update();if(!g)$f('[name=name]').focus();
}
el('content').addEventListener('click',e=>{
  let b=e.target.closest('#goal-data button');if(!b||!data)return;let d=b.dataset;
  if('goalNew' in d)goalEdit();else if(d.goalEdit)goalEdit(d.goalEdit);else if(d.goalSave)goalSave(d.goalSave);else if(d.goalDrop)goalDrop(goalOpen,d.goalDrop);
  else if('goalBudget' in d)switchView('budget');
  else if(d.goalView){localStorage.setItem(GOAL_VIEW,d.goalView);renderGoals();el('goal-data').querySelector(`[data-goal-view="${d.goalView}"]`).focus()}
  else if('goalAuto' in d)commit(x=>{delete x.goalBoard;for(let g of x.goals){delete g.w;delete g.h}},'Objetivos arrumados por prazo').catch(()=>{});
  else if(d.goalDel)goalDelete(d.goalDel);
  else if(d.goalOpen)goalEnter(d.goalOpen,b.closest('[data-goal]'));
  else if('goalBack' in d)goalLeave();
});
const goalBaseRefresh=refresh;refresh=function(){goalBaseRefresh();if(view==='goals')renderGoals()};
// Os objetivos valem para todos os anos: o seletor de ano some nesta página.
const goalBaseView=updateView;updateView=function(){goalBaseView();yearBox.hidden=view==='goals';if(view==='goals')renderGoals();else{goalOpen=null;$('.heading').hidden=false;if(el('goal-data'))el('goal-data').innerHTML=''}};
const goalBaseLock=lock;lock=function(...a){goalDragStop?.();$('.heading').hidden=false;goalOpen=null;goalShown.clear();return goalBaseLock.apply(this,a)};
const goalBaseValidate=validate;validate=function(d){
  goalBaseValidate(d);
  for(let g of d.goals){
    let ok=g.photo===undefined||typeof g.photo==='string'&&g.photo.length<=GOAL_PHOTO_MAX&&GOAL_PHOTO.test(g.photo);
    ok&&=g.cover===undefined||typeof g.cover==='string';
    ok&&=!g.deadline||typeof g.deadline==='string'&&validDate(g.deadline+'-01');
    ok&&=g.deposits===undefined||Array.isArray(g.deposits)&&g.deposits.every(h=>h&&typeof h.id==='string'&&typeof h.date==='string'&&validDate(h.date)&&Number.isSafeInteger(h.amount)&&Math.abs(h.amount)<=100000000000);
    const within=(v,a,b,whole)=>v===undefined||Number.isFinite(v)&&v>=a&&v<=b&&(!whole||Number.isInteger(v));
    ok&&=within(g.w,1,4,true)&&within(g.h,1,3,true)&&within(g.px,0,100)&&within(g.py,0,100);
    if(!ok)throw Error('Objetivo inválido.');
  }
  return d;
};
