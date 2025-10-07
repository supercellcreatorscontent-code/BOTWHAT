// index.js
require('dotenv').config();
const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const axios = require('axios');

// Config desde .env
const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY;
const OPENROUTER_MODEL = process.env.OPENROUTER_MODEL || 'gpt-4o-mini';
const MAX_AI_TOKENS = Number(process.env.MAX_AI_TOKENS || 800);

// Simple rate limiter por número (para evitar llamadas simultáneas por el mismo chat)
const recentRequests = new Map(); // chatId -> timestamp
const MIN_MS_BETWEEN = 1200; // 1.2s mínimo entre peticiones por chat

if (!OPENROUTER_API_KEY) {
  console.error('ERROR: Pon tu OPENROUTER_API_KEY en .env');
  process.exit(1);
}

// Inicializa cliente de whatsapp-web.js con LocalAuth (persistencia)
const client = new Client({
  authStrategy: new LocalAuth({ clientId: "default" }),
  puppeteer: { headless: true, args: ['--no-sandbox','--disable-setuid-sandbox'] }
});

// Muestra QR (si lo genera)
client.on('qr', (qr) => {
  console.log('QR generado, escanéalo con WhatsApp (Dispositivos → Vincular un dispositivo):');
  qrcode.generate(qr, { small: true });
});

// Eventos de estado
client.on('ready', () => {
  console.log('✅ Cliente listo.');
});
client.on('auth_failure', msg => {
  console.error('❌ Falló autenticación', msg);
});
client.on('disconnected', reason => {
  console.warn('⚠️ Desconectado:', reason);
});

// Handler principal: cuando llega un mensaje
client.on('message', async message => {
  try {
    const chatId = message.from; // puede ser jid de grupo o persona
    const text = message.body || '';

    // Ignorar mensajes vacíos
    if (!text || text.trim().length === 0) return;

    // Simple rate limiting por chat
    const last = recentRequests.get(chatId) || 0;
    const now = Date.now();
    if (now - last < MIN_MS_BETWEEN) {
      // opcional: responder con "espera" o simplemente ignorar
      return;
    }
    recentRequests.set(chatId, now);

    console.log(`📩 Mensaje de ${chatId}: ${text.slice(0,120)}`);

    // Indicar escritura en chat (opcional)
    try {
      await client.sendPresenceAvailable();
      // Nota: whatsapp-web.js no tiene "typing" universal estable; omitimos para robustez.
    } catch(e){ /* no crítico */ }

    // Preparar payload para OpenRouter
    const payload = {
      model: OPENROUTER_MODEL,
      messages: [
        { role: "user", content: text }
      ],
      max_tokens: MAX_AI_TOKENS,
      temperature: 0.7
    };

    // Llamada a OpenRouter
    const resp = await axios.post(
      'https://openrouter.ai/api/v1/chat/completions',
      payload,
      {
        headers: {
          'Authorization': `Bearer ${OPENROUTER_API_KEY}`,
          'Content-Type': 'application/json'
        },
        timeout: 20000
      }
    );

    // Manejo de la respuesta (varía según el modelo/response structure)
    let aiReply = '';
    try {
      // estructura típica: resp.data.choices[0].message.content
      if (resp.data?.choices && resp.data.choices[0]) {
        const ch = resp.data.choices[0];
        if (ch.message && ch.message.content) aiReply = ch.message.content;
        else if (typeof ch.text === 'string') aiReply = ch.text;
      }
      // fallback a text directamente
      if (!aiReply && typeof resp.data?.output === 'string') aiReply = resp.data.output;
      if (!aiReply) aiReply = JSON.stringify(resp.data).slice(0,2000);
    } catch (err) {
      aiReply = 'Lo siento, hubo un error procesando la respuesta del modelo.';
    }

    // Enviar respuesta al chat (reply simple)
    // Si es grupo y quieres mencionar al autor, puedes usar message.author
    await client.sendMessage(chatId, aiReply);

    console.log(`🤖 Respondido a ${chatId} (long: ${aiReply.length})`);
  } catch (err) {
    console.error('Error en handler de mensaje:', err?.response?.data || err.message || err);
    // opcional: notificar al chat del error (con precaución)
    // await client.sendMessage(message.from, 'Error al obtener respuesta del modelo.');
  }
});

// Inicia
client.initialize();
