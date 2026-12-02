/* Chat com Matemática • E2EE beta • WebCrypto P-256 + HKDF + AES-GCM
 * Integração: configurar window.CHATMAT_E2EE_CONFIG antes deste módulo.
 * A chave privada fica no IndexedDB do navegador e nunca é enviada à API.
 */
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.57.4/+esm';

const cfg=window.CHATMAT_E2EE_CONFIG||{};
const API=(cfg.apiBase||'').replace(/\/$/,'');
const $=s=>document.querySelector(s);
let sb=null,session=null,myProfile=null,myKeys=null,activeConversation=null,activePeer=null,pollHandle=null;
const enc=new TextEncoder(),dec=new TextDecoder();
function b64(buf){return btoa(String.fromCharCode(...new Uint8Array(buf)));}
function unb64(s){return Uint8Array.from(atob(s),c=>c.charCodeAt(0));}
function randomAlias(){return 'Aprendiz-'+String(100+crypto.getRandomValues(new Uint16Array(1))[0]%900);}
async function digest(text){return b64(await crypto.subtle.digest('SHA-256',enc.encode(text)));}
function openDb(){return new Promise((resolve,reject)=>{const r=indexedDB.open('ccm-e2ee-v1',1);r.onupgradeneeded=()=>r.result.createObjectStore('keys');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
async function dbGet(key){const db=await openDb();return new Promise((resolve,reject)=>{const r=db.transaction('keys').objectStore('keys').get(key);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
async function dbPut(key,val){const db=await openDb();return new Promise((resolve,reject)=>{const tx=db.transaction('keys','readwrite');tx.objectStore('keys').put(val,key);tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);});}
async function ensureKeys(){const uid=session.user.id;let stored=await dbGet(uid);if(stored?.privateKey&&stored?.publicJwk){myKeys=stored;return stored;}
 const pair=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
 const publicJwk=await crypto.subtle.exportKey('jwk',pair.publicKey);const privateJwk=await crypto.subtle.exportKey('jwk',pair.privateKey);
 // Reimport the private key as non-extractable before persisting it. The temporary JWK is not stored.
 const privateKey=await crypto.subtle.importKey('jwk',privateJwk,{name:'ECDH',namedCurve:'P-256'},false,['deriveBits']);
 const record={privateKey,publicJwk,createdAt:Date.now()};await dbPut(uid,record);myKeys=record;return record;}
async function api(path,opts={}){if(!API)throw new Error('Configure apiBase do Render em CHATMAT_E2EE_CONFIG.');const token=session?.access_token;if(!token)throw new Error('Faça login para usar o mensageiro.');const r=await fetch(API+path,{...opts,headers:{'Content-Type':'application/json','Authorization':'Bearer '+token,...(opts.headers||{})}});const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error||`HTTP ${r.status}`);return d;}
async function ensureProfile(){await ensureKeys();const fingerprint=(await digest(JSON.stringify(myKeys.publicJwk))).slice(0,22);const existing=await api('/api/e2ee/profile');let alias=existing.profile?.alias||randomAlias();const d=await api('/api/e2ee/profile',{method:'PUT',body:JSON.stringify({alias,publicKey:myKeys.publicJwk,fingerprint})});myProfile=d.profile;}
async function importPub(jwk){return crypto.subtle.importKey('jwk',jwk,{name:'ECDH',namedCurve:'P-256'},false,[]);}
async function envelope(plain,recipientJwk,conversationId,senderId,recipientId){
 const recipient=await importPub(recipientJwk);const ephemeral=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
 const bits=await crypto.subtle.deriveBits({name:'ECDH',public:recipient},ephemeral.privateKey,256);
 const salt=crypto.getRandomValues(new Uint8Array(16));const iv=crypto.getRandomValues(new Uint8Array(12));
 const aad=`ccm-e2ee-v1|${conversationId}|${senderId}|${recipientId}`;
 const material=await crypto.subtle.importKey('raw',bits,'HKDF',false,['deriveKey']);
 const key=await crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt,info:enc.encode(aad)},material,{name:'AES-GCM',length:256},false,['encrypt']);
 const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(aad),tagLength:128},key,enc.encode(plain));
 return {ciphertext:b64(ciphertext),iv:b64(iv),salt:b64(salt),ephemeralPublicKey:await crypto.subtle.exportKey('jwk',ephemeral.publicKey),aad};
}
async function decryptEnvelope(env){
 const ephemeral=await importPub(env.ephemeralPublicKey);const bits=await crypto.subtle.deriveBits({name:'ECDH',public:ephemeral},myKeys.privateKey,256);
 const material=await crypto.subtle.importKey('raw',bits,'HKDF',false,['deriveKey']);
 const key=await crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:unb64(env.salt),info:enc.encode(env.aad)},material,{name:'AES-GCM',length:256},false,['decrypt']);
 const clear=await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(env.iv),additionalData:enc.encode(env.aad),tagLength:128},key,unb64(env.ciphertext));return dec.decode(clear);
}
function shell(){const nav=document.querySelector('.side');if(nav&&!$('#e2eeNav')){const b=document.createElement('button');b.id='e2eeNav';b.className='navbtn';b.innerHTML='<span class="ico">🔐</span> Mensageiro privado E2EE';b.onclick=open;b.style.marginTop='8px';nav.appendChild(b);}const content=$('#content');if(content&&!$('#e2eePanel')){const p=document.createElement('div');p.id='e2eePanel';p.style.display='none';content.appendChild(p);}}
function showPanel(){const p=$('#e2eePanel');p.style.display='block';const c=$('#content');for(const child of [...c.children])if(child!==p)child.style.display='none';requestAnimationFrame(()=>{const sticky=document.querySelector('.top');const offset=(sticky?sticky.getBoundingClientRect().height:80)+12;const top=p.getBoundingClientRect().top+window.scrollY-offset;window.scrollTo({top:Math.max(0,top),behavior:'smooth'});});}
function renderLogin(message=''){
 showPanel();
 $('#e2eePanel').innerHTML=`<section class="section"><div class="sectionhead"><div><h2>🔐 Mensageiro privado — E2EE beta</h2><p class="sub">Entre com Google para abrir suas conversas cifradas.</p></div><span class="roleBadge offlineBadge">● Não conectado</span></div><div class="notice" style="margin:12px 0">O acesso ao mensageiro depende de uma conta Google autenticada e de autorização administrativa.</div><button class="btn" id="e2eeGoogle" style="width:100%;margin:8px 0">Continuar com Google</button><p id="e2eeStatus" class="sub" role="status" style="text-align:center;margin-top:10px">${message||'Você ainda não está conectado ao mensageiro.'}</p></section>`;
 $('#e2eeGoogle').onclick=async()=>{
   const btn=$('#e2eeGoogle');btn.disabled=true;
   $('#e2eeStatus').textContent='Abrindo autenticação segura…';
   try{await signInWithGoogle('messenger');}
   catch(e){console.error('E2EE Google sign-in:',e);$('#e2eeStatus').textContent='Não foi possível iniciar a autenticação. Verifique sua conexão e tente novamente.';btn.disabled=false;}
 };
}
async function renderApp(){showPanel();$('#e2eePanel').innerHTML=`<section class="section"><div class="sectionhead"><div><h2>🔐 Mensageiro privado E2EE</h2><p class="sub" id="e2eeConnectionStatus">Conta autenticada • verificando conexão segura…</p></div><button class="btn ghost" id="e2eeLogout">Sair</button></div><div class="grid2"><div class="callout"><h3>Contatos</h3><div id="e2eeContacts">Carregando…</div></div><div class="callout"><h3>Conversas</h3><div id="e2eeConversations">Carregando…</div></div></div><div id="e2eeChat" class="callout" style="margin-top:12px"><p>Selecione um contato para iniciar uma conversa.</p></div><p class="privacyMini">Fingerprint da chave: ${myProfile?.key_fingerprint||'—'} • Confira por canal independente antes de tratar a conversa como verificada.</p></section>`;
 $('#e2eeLogout').onclick=async()=>{try{await signOut();renderLogin('Você saiu.');}catch(e){renderLogin('Não foi possível encerrar a sessão: '+e.message);}};
 const contacts=await api('/api/e2ee/contacts');const connectionStatus=$('#e2eeConnectionStatus');if(connectionStatus)connectionStatus.textContent='● Conta autenticada • mensageiro conectado';$('#e2eeContacts').innerHTML=contacts.contacts.map(c=>`<div style="display:flex;justify-content:space-between;gap:8px;margin:7px 0"><span>${escapeHtml(c.alias)}</span><button class="btn secondary" data-peer="${c.user_id}">Conversar</button></div>`).join('')||'<p>Sem contatos ativados.</p>';
 document.querySelectorAll('[data-peer]').forEach(b=>b.onclick=()=>startConversation(b.dataset.peer));await loadConversations();}
function escapeHtml(s){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
async function loadConversations(){const d=await api('/api/e2ee/conversations');$('#e2eeConversations').innerHTML=d.conversations.map(c=>`<button class="btn ghost" style="display:block;margin:5px 0;width:100%;text-align:left" data-conv="${c.id}" data-peer="${c.peer?.user_id||''}">${escapeHtml(c.peer?.alias||'Contato')}</button>`).join('')||'<p>Nenhuma conversa ainda.</p>';document.querySelectorAll('[data-conv]').forEach(b=>b.onclick=()=>openConversation(b.dataset.conv,b.dataset.peer));}
async function startConversation(peerId){const d=await api('/api/e2ee/conversations',{method:'POST',body:JSON.stringify({userId:peerId})});await loadConversations();await openConversation(d.conversation.id,peerId);}
async function openConversation(id,peerId){activeConversation=id;activePeer=peerId;const d=await api('/api/e2ee/contacts');const peer=d.contacts.find(c=>c.user_id===peerId);$('#e2eeChat').innerHTML=`<h3>Conversa com ${escapeHtml(peer?.alias||'contato')}</h3><p class="privacyMini">Fingerprint da chave pública do contato: <b>${escapeHtml(peer?.key_fingerprint||'indisponível')}</b><br>Compare por um canal independente antes de compartilhar informações sensíveis.</p><div id="e2eeMsgs" class="feed" style="max-height:360px;overflow:auto"></div><div class="chatInput"><input id="e2eeText" class="field" maxlength="2000" placeholder="Digite uma mensagem…"><button class="btn" id="e2eeSend">Enviar</button></div>`;$('#e2eeSend').onclick=sendMessage;$('#e2eeText').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();sendMessage();}};await refreshMessages();if(pollHandle)clearInterval(pollHandle);pollHandle=setInterval(()=>refreshMessages().catch(()=>{}),5000);}
async function refreshMessages(){if(!activeConversation)return;const d=await api(`/api/e2ee/messages/${activeConversation}`);const list=[];for(const m of d.messages){try{const env=m.sender_id===session.user.id?m.cipher_for_sender:m.cipher_for_recipient;list.push({id:m.id,own:m.sender_id===session.user.id,text:await decryptEnvelope(env),at:new Date(m.created_at).toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'})});}catch{list.push({id:m.id,own:m.sender_id===session.user.id,text:'🔒 Não foi possível decifrar esta mensagem neste dispositivo.',at:''});}}
 const box=$('#e2eeMsgs');if(!box)return;box.innerHTML=list.map(m=>`<div class="post" style="margin:${m.own?'0 0 0 18%':'0 18% 0 0'};background:${m.own?'#eaf5ff':'#f4fbf6'}"><p>${escapeHtml(m.text)}</p><small>${m.own?'Você':'Contato'} ${m.at}</small></div>`).join('')||'<p>Envie a primeira mensagem cifrada.</p>';box.scrollTop=box.scrollHeight;}
async function sendMessage(){const input=$('#e2eeText'),text=input.value.trim();if(!text||!activeConversation||!activePeer)return;const btn=$('#e2eeSend');btn.disabled=true;try{const contacts=await api('/api/e2ee/contacts');const peer=contacts.contacts.find(c=>c.user_id===activePeer);if(!peer)throw new Error('Chave pública do contato não encontrada.');const cipherForRecipient=await envelope(text,peer.public_key,activeConversation,session.user.id,activePeer);const cipherForSender=await envelope(text,myKeys.publicJwk,activeConversation,session.user.id,session.user.id);await api('/api/e2ee/messages',{method:'POST',body:JSON.stringify({conversationId:activeConversation,recipientId:activePeer,cipherForRecipient,cipherForSender})});input.value='';await refreshMessages();}catch(e){alert(e.message);}finally{btn.disabled=false;}}
function getSupabaseClient(){
 if(!cfg.supabaseUrl||!cfg.supabaseAnonKey)return null;
 if(!sb)sb=createClient(cfg.supabaseUrl,cfg.supabaseAnonKey,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}});
 return sb;
}
async function getSessionInfo(){
 const client=getSupabaseClient();
 if(!client)return {session:null,user:null,configured:false};
 const {data,error}=await client.auth.getSession();
 if(error)throw error;
 session=data.session||null;
 return {session,user:session?.user||null,configured:true};
}
async function signInWithGoogle(returnTo='adult'){
 const client=getSupabaseClient();
 if(!client)throw new Error('Configuração Supabase incompleta.');
 const redirect=new URL(location.href);
 redirect.searchParams.set('auth_return',returnTo==='messenger'?'messenger':'adult');
 const {error}=await client.auth.signInWithOAuth({
   provider:'google',
   options:{redirectTo:redirect.href,queryParams:{prompt:'select_account'}}
 });
 if(error)throw error;
}
async function signOut(){
 const client=getSupabaseClient();
 if(!client)return;
 if(pollHandle)clearInterval(pollHandle);
 pollHandle=null;activeConversation=null;activePeer=null;myProfile=null;myKeys=null;session=null;
 const {error}=await client.auth.signOut();
 if(error)throw error;
}
export async function open(){
 shell();
 if(!API||!cfg.supabaseUrl||!cfg.supabaseAnonKey){
   renderLogin('Configuração pendente: API Render, URL Supabase e chave publishable/anon.');
   return;
 }
 const info=await getSessionInfo();
 session=info.session;
 if(!session){renderLogin();return;}
 try{await ensureProfile();await renderApp();}catch(e){console.error('E2EE open:',e);const msg=/403|forbidden|not authorized|unauthorized|autoriz/i.test(String(e.message))?'Sua conta está autenticada, mas o acesso ao mensageiro ainda não foi autorizado. Solicite liberação ao administrador.':'Não foi possível conectar ao mensageiro. Verifique sua conexão e tente novamente.';renderLogin(msg);}
}
window.ChatMathE2EE={open,getSessionInfo,signInWithGoogle,signOut};
document.dispatchEvent(new Event('chatmath-e2ee-ready'));
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',shell);else shell();
const authReturn=window.__CCM_AUTH_RETURN||new URLSearchParams(location.search).get('auth_return');
if(authReturn==='messenger'){window.__CCM_AUTH_RETURN=null;setTimeout(()=>open().catch(e=>{console.error('E2EE open after OAuth:',e);renderLogin('Não foi possível abrir o mensageiro após a autenticação. Tente novamente.')}),250);}
