import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { createClient } from '@supabase/supabase-js';
const SUPABASE_URL =
  process.env.SUPABASE_URL ||
  process.env.supabase_url;

const ALLOWED_EMAILS = (process.env.ALLOWED_EMAILS || '')
  .split(',')
  .map(email => email.trim().toLowerCase())
  .filter(Boolean);

const SERVICE_ROLE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.supabase_service_role_key;

const ALLOWED_ORIGIN =
  process.env.ALLOWED_ORIGIN ||
  process.env.allowed_origin;

const required = {
  SUPABASE_URL,
  SERVICE_ROLE_KEY,
  ALLOWED_ORIGIN
};

for (const [name, value] of Object.entries(required)) {
  if (!value) {
    throw new Error(`Missing environment variable: ${name}`);
  }
}

const supabase = createClient(
  SUPABASE_URL,
  SERVICE_ROLE_KEY,
  {
    auth: {
      persistSession: false,
      autoRefreshToken: false
    }
  }
);
const app = express();
app.set('trust proxy', 1);
app.use(helmet({ crossOriginResourcePolicy:{ policy:'cross-origin' } }));
app.use(cors({
  origin: ALLOWED_ORIGIN.split(',').map(x => x.trim()),
  methods: ['GET', 'POST', 'PUT', 'OPTIONS'],
  allowedHeaders: ['Authorization', 'Content-Type']
}));
app.use(express.json({ limit:'64kb' }));
app.get('/health', (_req,res)=>res.json({ok:true,service:'chat-com-matematica-e2ee',version:'0.1.0-beta'}));

async function auth(req,res,next){
  const token=(req.headers.authorization||'').replace(/^Bearer\s+/i,'');
  if(!token)return res.status(401).json({error:'Sessão necessária.'});
  const {data,error}=await supabase.auth.getUser(token);
  if(error||!data?.user)return res.status(401).json({error:'Sessão inválida ou expirada.'});
  if(data.user.app_metadata?.e2ee_allowed!==true)return res.status(403).json({error:'Mensageiro habilitado somente para contas adultas verificadas e autorizadas pelo administrador.'});
  req.user=data.user; next();
}
function fail(res,error,status=400){return res.status(status).json({error});}
function isUuid(v){return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(v||''));}
function safeAlias(v){return String(v||'').trim().replace(/[<>\u0000-\u001f]/g,'').slice(0,32);}
async function member(conversationId,userId){
  const {data,error}=await supabase.from('e2ee_conversations').select('id,user_a,user_b').eq('id',conversationId).maybeSingle();
  if(error||!data)return null;
  return data.user_a===userId||data.user_b===userId?data:null;
}
app.get('/api/e2ee/profile',auth,async(req,res)=>{
  const {data,error}=await supabase.from('e2ee_profiles').select('user_id,alias,public_key,key_fingerprint,created_at').eq('user_id',req.user.id).maybeSingle();
  if(error)return fail(res,'Falha ao consultar perfil.',500); res.json({profile:data});
});
app.put('/api/e2ee/profile',auth,async(req,res)=>{
  const alias=safeAlias(req.body?.alias), publicKey=req.body?.publicKey, fingerprint=String(req.body?.fingerprint||'').slice(0,128);
  if(alias.length<3||!publicKey||publicKey.kty!=='EC'||publicKey.crv!=='P-256'||!publicKey.x||!publicKey.y||!fingerprint)return fail(res,'Alias ou chave pública inválida.');
  const row={user_id:req.user.id,alias,public_key:publicKey,key_fingerprint:fingerprint,updated_at:new Date().toISOString()};
  const {data,error}=await supabase.from('e2ee_profiles').upsert(row,{onConflict:'user_id'}).select('user_id,alias,public_key,key_fingerprint').single();
  if(error)return fail(res,'Não foi possível registrar a chave pública.',500);res.json({profile:data});
});
app.get('/api/e2ee/contacts',auth,async(req,res)=>{
  const {data,error}=await supabase.from('e2ee_profiles').select('user_id,alias,public_key,key_fingerprint').neq('user_id',req.user.id).order('alias').limit(100);
  if(error)return fail(res,'Falha ao carregar contatos.',500);res.json({contacts:data||[]});
});
app.post('/api/e2ee/conversations',auth,async(req,res)=>{
  const target=req.body?.userId;if(!isUuid(target)||target===req.user.id)return fail(res,'Destinatário inválido.');
  const [a,b]=[req.user.id,target].sort();
  const {data:profiles,error:pe}=await supabase.from('e2ee_profiles').select('user_id').in('user_id',[a,b]);
  if(pe||profiles?.length!==2)return fail(res,'Ambos precisam ativar o mensageiro e publicar uma chave.',404);
  const {data:existing,error:ee}=await supabase.from('e2ee_conversations').select('id,user_a,user_b,created_at').eq('user_a',a).eq('user_b',b).maybeSingle();
  if(ee)return fail(res,'Falha ao consultar conversa.',500);
  if(existing)return res.json({conversation:existing});
  const {data,error}=await supabase.from('e2ee_conversations').insert({user_a:a,user_b:b}).select('id,user_a,user_b,created_at').single();
  if(error)return fail(res,'Não foi possível iniciar conversa.',500);res.json({conversation:data});
});
app.get('/api/e2ee/conversations',auth,async(req,res)=>{
  const uid=req.user.id;
  const {data,error}=await supabase.from('e2ee_conversations').select('id,user_a,user_b,created_at').or(`user_a.eq.${uid},user_b.eq.${uid}`).order('created_at',{ascending:false}).limit(100);
  if(error)return fail(res,'Falha ao carregar conversas.',500);
  const ids=[...new Set((data||[]).flatMap(c=>[c.user_a,c.user_b]).filter(id=>id!==uid))];
  const {data:profiles}=ids.length?await supabase.from('e2ee_profiles').select('user_id,alias,public_key,key_fingerprint').in('user_id',ids):{data:[]};
  const byId=new Map((profiles||[]).map(p=>[p.user_id,p]));
  res.json({conversations:(data||[]).map(c=>({...c,peer:byId.get(c.user_a===uid?c.user_b:c.user_a)||null}))});
});
app.get('/api/e2ee/messages/:conversationId',auth,async(req,res)=>{
  if(!isUuid(req.params.conversationId))return fail(res,'Conversa inválida.');
  if(!await member(req.params.conversationId,req.user.id))return fail(res,'Acesso negado.',403);
  const before=req.query.before;
  let q=supabase.from('e2ee_messages').select('id,conversation_id,sender_id,recipient_id,cipher_for_recipient,cipher_for_sender,created_at').eq('conversation_id',req.params.conversationId).order('created_at',{ascending:true}).limit(100);
  if(before)q=q.lt('created_at',String(before));
  const {data,error}=await q;if(error)return fail(res,'Falha ao carregar mensagens.',500);res.json({messages:data||[]});
});
app.post('/api/e2ee/messages',auth,async(req,res)=>{
  const {conversationId,recipientId,cipherForRecipient,cipherForSender}=req.body||{};
  if(!isUuid(conversationId)||!isUuid(recipientId)||recipientId===req.user.id)return fail(res,'Dados de conversa inválidos.');
  const conversation=await member(conversationId,req.user.id);
  if(!conversation)return fail(res,'Acesso negado.',403);
  const expectedRecipient=conversation.user_a===req.user.id?conversation.user_b:conversation.user_a;
  if(recipientId!==expectedRecipient)return fail(res,'Destinatário não pertence a esta conversa.',403);
  if(![cipherForRecipient,cipherForSender].every(x=>x&&typeof x==='object'&&typeof x.ciphertext==='string'&&x.ciphertext.length<12000&&typeof x.iv==='string'&&typeof x.ephemeralPublicKey==='object'))return fail(res,'Envelope criptográfico inválido.');
  const row={conversation_id:conversationId,sender_id:req.user.id,recipient_id:recipientId,cipher_for_recipient:cipherForRecipient,cipher_for_sender:cipherForSender};
  const {data,error}=await supabase.from('e2ee_messages').insert(row).select('id,conversation_id,sender_id,recipient_id,cipher_for_recipient,cipher_for_sender,created_at').single();
  if(error)return fail(res,'Falha ao armazenar mensagem cifrada.',500);res.status(201).json({message:data});
});
const port=Number(process.env.PORT||10000);
app.listen(port,'0.0.0.0',()=>console.log(`E2EE API listening on ${port}`));
