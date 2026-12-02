import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL =
  process.env.SUPABASE_URL ||
  process.env.supabase_url;

// E-mails autorizados são configurados exclusivamente no ambiente do Render.
// ALLOWED_EMAILS: libera o mensageiro E2EE.
// ADULT_ALLOWED_EMAILS: registra a autorização separada para a área adulta.
const parseEmails = value => (value || '')
  .split(',')
  .map(email => email.trim().toLowerCase())
  .filter(Boolean);

const ALLOWED_EMAILS = parseEmails(process.env.ALLOWED_EMAILS);
const ADULT_ALLOWED_EMAILS = parseEmails(process.env.ADULT_ALLOWED_EMAILS);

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

app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' }
}));

const allowedOrigins = ALLOWED_ORIGIN
  .split(',')
  .map(origin => origin.trim())
  .filter(Boolean);

app.use(cors({
  origin: allowedOrigins,
  methods: ['GET', 'POST', 'PUT', 'OPTIONS'],
  allowedHeaders: ['Authorization', 'Content-Type']
}));

app.use(express.json({ limit: '64kb' }));

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'chat-com-matematica-e2ee',
    version: '0.2.0-beta'
  });
});

// Valida o token Supabase e sincroniza permissões da allow-list no app_metadata.
// A service_role permanece exclusivamente no servidor (Render).
async function auth(req, res, next) {
  try {
    const token = (req.headers.authorization || '')
      .replace(/^Bearer\s+/i, '');

    if (!token) {
      return res.status(401).json({ error: 'Sessão necessária.' });
    }

    const { data, error } = await supabase.auth.getUser(token);

    if (error || !data?.user) {
      return res.status(401).json({
        error: 'Sessão inválida ou expirada.'
      });
    }

    let user = data.user;
    const email = String(user.email || '').trim().toLowerCase();
    const currentMetadata = user.app_metadata || {};
    const nextMetadata = { ...currentMetadata };
    let metadataChanged = false;

    // A lista E2EE concede apenas a permissão do mensageiro.
    if (
      ALLOWED_EMAILS.includes(email) &&
      nextMetadata.e2ee_allowed !== true
    ) {
      nextMetadata.e2ee_allowed = true;
      metadataChanged = true;
    }

    // A autorização adulta é uma lista independente.
    if (
      ADULT_ALLOWED_EMAILS.includes(email) &&
      nextMetadata.adult_verified !== true
    ) {
      nextMetadata.adult_verified = true;
      metadataChanged = true;
    }

    if (metadataChanged) {
      const { data: updated, error: updateError } =
        await supabase.auth.admin.updateUserById(user.id, {
          app_metadata: nextMetadata
        });

      if (updateError || !updated?.user) {
        console.error(
          'Permission synchronization failed:',
          updateError?.message || 'Unknown Supabase error'
        );

        return res.status(503).json({
          error: 'Não foi possível sincronizar as permissões. Tente novamente.'
        });
      }

      user = updated.user;
    }

    if (user.app_metadata?.e2ee_allowed !== true) {
      return res.status(403).json({
        error: 'Mensageiro ainda não autorizado para esta conta.'
      });
    }

    req.user = user;
    return next();
  } catch (err) {
    console.error(
      'Authentication middleware error:',
      err?.message || err
    );

    return res.status(500).json({
      error: 'Falha interna ao validar a sessão.'
    });
  }
}

function fail(res, error, status = 400) {
  return res.status(status).json({ error });
}

function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    .test(String(value || ''));
}

function safeAlias(value) {
  return String(value || '')
    .trim()
    .replace(/[<>\u0000-\u001f]/g, '')
    .slice(0, 32);
}

async function member(conversationId, userId) {
  const { data, error } = await supabase
    .from('e2ee_conversations')
    .select('id,user_a,user_b')
    .eq('id', conversationId)
    .maybeSingle();

  if (error || !data) return null;

  return (
    data.user_a === userId || data.user_b === userId
  ) ? data : null;
}

// Perfil e chave pública do usuário autenticado.
app.get('/api/e2ee/profile', auth, async (req, res) => {
  const { data, error } = await supabase
    .from('e2ee_profiles')
    .select('user_id,alias,public_key,key_fingerprint,created_at')
    .eq('user_id', req.user.id)
    .maybeSingle();

  if (error) {
    return fail(res, 'Falha ao consultar perfil.', 500);
  }

  return res.json({ profile: data });
});

app.put('/api/e2ee/profile', auth, async (req, res) => {
  const alias = safeAlias(req.body?.alias);
  const publicKey = req.body?.publicKey;
  const fingerprint = String(req.body?.fingerprint || '').slice(0, 128);

  if (
    alias.length < 3 ||
    !publicKey ||
    publicKey.kty !== 'EC' ||
    publicKey.crv !== 'P-256' ||
    !publicKey.x ||
    !publicKey.y ||
    !fingerprint
  ) {
    return fail(res, 'Alias ou chave pública inválida.');
  }

  const row = {
    user_id: req.user.id,
    alias,
    public_key: publicKey,
    key_fingerprint: fingerprint,
    updated_at: new Date().toISOString()
  };

  const { data, error } = await supabase
    .from('e2ee_profiles')
    .upsert(row, { onConflict: 'user_id' })
    .select('user_id,alias,public_key,key_fingerprint')
    .single();

  if (error) {
    return fail(res, 'Não foi possível registrar a chave pública.', 500);
  }

  return res.json({ profile: data });
});

// Contatos que já publicaram suas chaves públicas.
app.get('/api/e2ee/contacts', auth, async (req, res) => {
  const { data, error } = await supabase
    .from('e2ee_profiles')
    .select('user_id,alias,public_key,key_fingerprint')
    .neq('user_id', req.user.id)
    .order('alias')
    .limit(100);

  if (error) {
    return fail(res, 'Falha ao carregar contatos.', 500);
  }

  return res.json({ contacts: data || [] });
});

// Cria ou recupera uma conversa entre dois usuários.
app.post('/api/e2ee/conversations', auth, async (req, res) => {
  const target = req.body?.userId;

  if (!isUuid(target) || target === req.user.id) {
    return fail(res, 'Destinatário inválido.');
  }

  const [userA, userB] = [req.user.id, target].sort();

  const { data: profiles, error: profilesError } = await supabase
    .from('e2ee_profiles')
    .select('user_id')
    .in('user_id', [userA, userB]);

  if (profilesError || profiles?.length !== 2) {
    return fail(
      res,
      'Ambos precisam ativar o mensageiro e publicar uma chave.',
      404
    );
  }

  const { data: existing, error: existingError } = await supabase
    .from('e2ee_conversations')
    .select('id,user_a,user_b,created_at')
    .eq('user_a', userA)
    .eq('user_b', userB)
    .maybeSingle();

  if (existingError) {
    return fail(res, 'Falha ao consultar conversa.', 500);
  }

  if (existing) {
    return res.json({ conversation: existing });
  }

  const { data, error } = await supabase
    .from('e2ee_conversations')
    .insert({ user_a: userA, user_b: userB })
    .select('id,user_a,user_b,created_at')
    .single();

  if (error) {
    return fail(res, 'Não foi possível iniciar conversa.', 500);
  }

  return res.json({ conversation: data });
});

// Lista conversas e dados públicos dos respectivos contatos.
app.get('/api/e2ee/conversations', auth, async (req, res) => {
  const userId = req.user.id;

  const { data, error } = await supabase
    .from('e2ee_conversations')
    .select('id,user_a,user_b,created_at')
    .or(`user_a.eq.${userId},user_b.eq.${userId}`)
    .order('created_at', { ascending: false })
    .limit(100);

  if (error) {
    return fail(res, 'Falha ao carregar conversas.', 500);
  }

  const contactIds = [
    ...new Set(
      (data || [])
        .flatMap(conversation => [
          conversation.user_a,
          conversation.user_b
        ])
        .filter(id => id !== userId)
    )
  ];

  const { data: profiles } = contactIds.length
    ? await supabase
        .from('e2ee_profiles')
        .select('user_id,alias,public_key,key_fingerprint')
        .in('user_id', contactIds)
    : { data: [] };

  const profilesById = new Map(
    (profiles || []).map(profile => [profile.user_id, profile])
  );

  return res.json({
    conversations: (data || []).map(conversation => ({
      ...conversation,
      peer: profilesById.get(
        conversation.user_a === userId
          ? conversation.user_b
          : conversation.user_a
      ) || null
    }))
  });
});

// Recupera mensagens cifradas de uma conversa da qual o usuário participa.
app.get('/api/e2ee/messages/:conversationId', auth, async (req, res) => {
  const conversationId = req.params.conversationId;

  if (!isUuid(conversationId)) {
    return fail(res, 'Conversa inválida.');
  }

  if (!await member(conversationId, req.user.id)) {
    return fail(res, 'Acesso negado.', 403);
  }

  const before = req.query.before;

  let query = supabase
    .from('e2ee_messages')
    .select(
      'id,conversation_id,sender_id,recipient_id,cipher_for_recipient,cipher_for_sender,created_at'
    )
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: true })
    .limit(100);

  if (before) {
    query = query.lt('created_at', String(before));
  }

  const { data, error } = await query;

  if (error) {
    return fail(res, 'Falha ao carregar mensagens.', 500);
  }

  return res.json({ messages: data || [] });
});

// Armazena somente os envelopes criptográficos enviados pelo cliente.
app.post('/api/e2ee/messages', auth, async (req, res) => {
  const {
    conversationId,
    recipientId,
    cipherForRecipient,
    cipherForSender
  } = req.body || {};

  if (
    !isUuid(conversationId) ||
    !isUuid(recipientId) ||
    recipientId === req.user.id
  ) {
    return fail(res, 'Dados de conversa inválidos.');
  }

  const conversation = await member(conversationId, req.user.id);

  if (!conversation) {
    return fail(res, 'Acesso negado.', 403);
  }

  const expectedRecipient = conversation.user_a === req.user.id
    ? conversation.user_b
    : conversation.user_a;

  if (recipientId !== expectedRecipient) {
    return fail(res, 'Destinatário não pertence a esta conversa.', 403);
  }

  const validEnvelope = envelope =>
    envelope &&
    typeof envelope === 'object' &&
    typeof envelope.ciphertext === 'string' &&
    envelope.ciphertext.length < 12000 &&
    typeof envelope.iv === 'string' &&
    envelope.ephemeralPublicKey &&
    typeof envelope.ephemeralPublicKey === 'object';

  if (!validEnvelope(cipherForRecipient) || !validEnvelope(cipherForSender)) {
    return fail(res, 'Envelope criptográfico inválido.');
  }

  const row = {
    conversation_id: conversationId,
    sender_id: req.user.id,
    recipient_id: recipientId,
    cipher_for_recipient: cipherForRecipient,
    cipher_for_sender: cipherForSender
  };

  const { data, error } = await supabase
    .from('e2ee_messages')
    .insert(row)
    .select(
      'id,conversation_id,sender_id,recipient_id,cipher_for_recipient,cipher_for_sender,created_at'
    )
    .single();

  if (error) {
    return fail(res, 'Falha ao armazenar mensagem cifrada.', 500);
  }

  return res.status(201).json({ message: data });
});

const port = Number(process.env.PORT || 10000);

app.listen(port, '0.0.0.0', () => {
  console.log(`E2EE API listening on port ${port}`);
});
