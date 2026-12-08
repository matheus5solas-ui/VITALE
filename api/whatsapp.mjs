import { createHmac, timingSafeEqual } from 'node:crypto';

const options = [
 ['Fisioterapia', 'Você gostaria de agendar uma avaliação ou tirar uma dúvida sobre o atendimento?'],
 ['Pilates', 'Você quer saber os horários disponíveis, os valores dos planos ou como funciona a primeira aula?'],
 ['Fisio domiciliar', 'Qual é o bairro onde seria o atendimento? Assim nossa equipe pode verificar a disponibilidade.']
];

export function interest(message) {
 const button = message.interactive?.button_reply?.id;
 if (/^vitale_[1-3]$/.test(button)) return Number(button.at(-1));
 const text = (message.text?.body || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
 if (/^[1-3]$/.test(text)) return Number(text);
 const homeCare = /\b(?:fisioterapia|fisio)\s+domi(?:ciliar|cialar)\b/.test(text);
 const matches = [
  /\bfisioterapia\b/.test(text) && !homeCare,
  /\bpilates\b/.test(text),
  homeCare
 ];
 return matches.filter(Boolean).length === 1 ? matches.indexOf(true) + 1 : 0;
}

export function reply(action, now = new Date()) {
 if (action > 0) {
  return { type: 'text', text: { body: options[action - 1][1] + ' Nossa equipe continua o atendimento por aqui.' } };
 }
 const hour = Number(new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Fortaleza', hour: 'numeric', hourCycle: 'h23' }).format(now));
 const greeting = hour < 5 || hour >= 18 ? 'Boa noite' : hour < 12 ? 'Bom dia' : 'Boa tarde';
 return {
  type: 'interactive',
  interactive: {
   type: 'button',
   body: { text: greeting + '! 😊 Aqui é a Vitale Fisioterapia e Pilates. Como podemos ajudar você hoje?' },
   action: { buttons: options.map(([title], index) => ({ type: 'reply', reply: { id: 'vitale_' + (index + 1), title: (index + 1) + " " + title } })) }
  }
 };
}

export function signed(raw, header, secret) {
 if (typeof header !== 'string' || !/^sha256=[a-f0-9]{64}$/.test(header)) return false;
 const expected = createHmac('sha256', secret).update(raw).digest();
 return timingSafeEqual(Buffer.from(header.slice(7), 'hex'), expected);
}

export default async function handler(req, res) {
 res.setHeader('Cache-Control', 'no-store');
 const {
  VITALE_WHATSAPP_VERIFY_TOKEN: verifyToken, VITALE_WHATSAPP_APP_SECRET: appSecret,
  VITALE_WHATSAPP_ACCESS_TOKEN: accessToken, VITALE_WHATSAPP_PHONE_ID: phoneId,
  VITALE_WHATSAPP_TEST_RECIPIENT: testRecipient, VITALE_WHATSAPP_GRAPH_VERSION: version,
  SUPABASE_URL: databaseUrl, SUPABASE_SERVICE_ROLE_KEY: databaseKey
 } = process.env;
 if (req.method === 'GET') {
  if (verifyToken && req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === verifyToken &&
      typeof req.query['hub.challenge'] === 'string' && /^\d+$/.test(req.query['hub.challenge'])) {
   return res.status(200).send(req.query['hub.challenge']);
  }
  return res.status(403).end();
 }
 if (req.method !== 'POST') return res.status(405).end();
 if (!appSecret || !accessToken || !/^\d+$/.test(phoneId) || !/^55\d{10,11}$/.test(testRecipient) ||
     !/^v\d+\.\d+$/.test(version) || !databaseUrl || !databaseKey) return res.status(503).end();

 try {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
   const bytes = Buffer.from(chunk);
   size += bytes.length;
   if (size > 256 * 1024) return res.status(413).end();
   chunks.push(bytes);
  }
  const raw = Buffer.concat(chunks);
  if (!signed(raw, req.headers['x-hub-signature-256'], appSecret)) return res.status(401).end();
  const payload = JSON.parse(raw.toString('utf8'));
  if (payload.object !== 'whatsapp_business_account') return res.status(200).end();
  for (const entry of payload.entry || []) {
   for (const change of entry.changes || []) {
    if (change.field !== 'messages' || change.value?.metadata?.phone_number_id !== phoneId) continue;
    for (const message of change.value.messages || []) {
     if (message.from !== testRecipient || typeof message.id !== 'string') continue;
     const timestamp = Number(message.timestamp) * 1000;
     if (!Number.isFinite(timestamp) || timestamp < Date.now() - 23 * 3600000 || timestamp > Date.now() + 300000) continue;
     const state = await fetch(databaseUrl + '/rest/v1/rpc/claim_vitale_whatsapp_reply', {
      method: 'POST',
      headers: { apikey: databaseKey, Authorization: 'Bearer ' + databaseKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_message: message.id, p_phone: message.from, p_choice: interest(message) }),
      signal: AbortSignal.timeout(5000)
     });
     if (!state.ok) return res.status(502).end();
     const action = await state.json();
     if (action === null) continue;
     const sent = await fetch('https://graph.facebook.com/' + version + '/' + phoneId + '/messages', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to: message.from, ...reply(action) }),
      signal: AbortSignal.timeout(5000)
     });
     if (!sent.ok) {
      console.error('Vitale WhatsApp send rejected', sent.status);
      return res.status(502).end();
     }
    }
   }
  }
  return res.status(200).end();
 } catch {
  return res.status(502).end();
 }
}
