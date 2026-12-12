const { createHash } = require('node:crypto');
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { defineSecret } = require('firebase-functions/params');
const { onRequest } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { logger } = require('firebase-functions');
const webPush = require('web-push');
const { localClock, dueAlerts, spendingAlerts, targetsFor, marketAlerts, getQuotes } = require('./alerts');

initializeApp();
const db = getFirestore();
const devices = db.collection('b3_push_devices');
const vapidSecret = defineSecret('B3_WEB_PUSH_VAPID');
const project = 'analise-de-acoes-531a3';
const options = {
  region: 'us-central1',
  serviceAccount: `b3-web-push@${project}.iam.gserviceaccount.com`,
  secrets: [vapidSecret]
};
const origin = 'https://analise-acoes-b3.web.app';
const allowedOrigins = [origin, 'https://analise-acoes-b3.firebaseapp.com'];

function normalizeEndpoint(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash || url.pathname === '/') return null;
    const host = url.hostname;
    if (host === 'fcm.googleapis.com' || host === 'updates.push.services.mozilla.com' ||
        host.endsWith('.push.apple.com') || host.endsWith('.notify.windows.com')) return url.href;
  } catch {
    return null;
  }
  return null;
}

function validKey(value, length) {
  return typeof value === 'string' && value.length === Math.ceil(length * 4 / 3)
    && /^[\w-]+$/.test(value) && Buffer.from(value, 'base64url').length === length;
}

function parseSubscription(raw) {
  const endpoint = normalizeEndpoint(raw?.endpoint);
  const keys = raw?.keys;
  if (!endpoint || !validKey(keys?.p256dh, 65) || !validKey(keys?.auth, 16)) return null;
  if (Buffer.from(keys.p256dh, 'base64url')[0] !== 4) return null;
  return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

function getKeys() {
  const { publicKey, privateKey } = JSON.parse(vapidSecret.value());
  return { subject: origin, publicKey, privateKey };
}

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

function hashForDevice(endpoint) {
  return digest(endpoint);
}

async function subjectFromRequest(req) {
  const match = /^Bearer (\S+)$/.exec(req.get('authorization') || '');
  if (!match) return null;
  try {
    return (await getAuth().verifyIdToken(match[1])).uid;
  } catch {
    return null;
  }
}

async function send(subscription, alert, keys) {
  return webPush.sendNotification(subscription, JSON.stringify({
    title: alert.title, body: alert.body, tag: digest(alert.id).slice(0, 24), tab: alert.tab
  }), { vapidDetails: keys, TTL: 3600, timeout: 6500 });
}

function expiredSubscription(error) {
  return error.statusCode === 404 || error.statusCode === 410;
}

exports.notificationDevices = onRequest({ ...options, cors: allowedOrigins, invoker: 'public', maxInstances: 3 }, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (req.method === 'GET') {
    res.json({ publicKey: getKeys().publicKey });
    return;
  }
  if (!['POST', 'DELETE'].includes(req.method)) {
    res.status(405).end();
    return;
  }
  const uid = await subjectFromRequest(req);
  if (!uid) {
    res.status(401).json({ error: 'Entre na sua conta para gerenciar as notificações.' });
    return;
  }
  const body = req.body || {};
  const endpoint = normalizeEndpoint(body.endpoint || body.subscription?.endpoint);
  if (!endpoint) {
    res.status(400).json({ error: 'Inscrição de notificações inválida.' });
    return;
  }
  const ref = devices.doc(hashForDevice(endpoint));
  try {
    if (req.method === 'DELETE') {
      await db.runTransaction(async tx => {
        const current = (await tx.get(ref)).data();
        if (current?.uid === uid) tx.delete(ref);
      });
      res.status(204).end();
      return;
    }
    if (body.action === 'test') {
      const device = await db.runTransaction(async tx => {
        const current = (await tx.get(ref)).data();
        if (current?.uid !== uid || Date.now() - (current.testedAt || 0) < 30000) return null;
        tx.update(ref, { testedAt: Date.now() });
        return current;
      });
      if (!device) {
        res.status(409).json({ error: 'Ative as notificações neste aparelho ou aguarde antes de testar de novo.' });
        return;
      }
      try {
        await send(device.subscription, {
          id: 'test', title: 'Notificações do B3 Ações', body: 'Este aparelho recebeu a notificação de teste.', tab: 'cfg'
        }, getKeys());
      } catch (error) {
        if (!expiredSubscription(error)) throw error;
        await removeSubscription(ref, uid);
        res.status(410).json({ error: 'A inscrição expirou. Ative as notificações novamente.' });
        return;
      }
      res.json({ ok: true });
      return;
    }
    const subscription = parseSubscription(body.subscription);
    const days = Number(body.days);
    if (body.action !== 'register' || !subscription || subscription.endpoint !== endpoint || !Number.isInteger(days) || days < 1 || days > 30) {
      res.status(400).json({ error: 'Inscrição ou antecedência inválida.' });
      return;
    }
    const registered = await db.runTransaction(async tx => {
      const current = (await tx.get(ref)).data();
      if (current && current.uid !== uid && current.subscription.keys.auth !== subscription.keys.auth) return false;
      tx.set(ref, {
        uid, subscription, days, updatedAt: FieldValue.serverTimestamp(),
        sent: current?.uid === uid ? current.sent || [] : [],
        testedAt: current?.uid === uid ? current.testedAt || 0 : 0
      });
      return true;
    });
    if (!registered) {
      res.status(409).json({ error: 'A inscrição deste aparelho precisa ser refeita.' });
      return;
    }
    res.json({ ok: true });
  } catch (error) {
    logger.warn('Falha ao gerenciar notificações', { code: error.code || error.statusCode || 'internal' });
    res.status(503).json({ error: 'O serviço de notificações está indisponível. Tente novamente.' });
  }
});

async function removeSubscription(ref, uid) {
  await db.runTransaction(async tx => {
    if ((await tx.get(ref)).data()?.uid === uid) tx.delete(ref);
  });
}

async function markDelivered(ref, uid, delivered) {
  if (!delivered.length) return;
  await db.runTransaction(async tx => {
    const current = (await tx.get(ref)).data();
    if (current?.uid !== uid) return;
    tx.update(ref, { sent: [...new Set([...(current.sent || []), ...delivered])].slice(-1000) });
  });
}

async function deliverToDevice(doc, device, alerts, keys) {
  const { uid } = device;
  const seen = new Set(device.sent || []);
  const delivered = [];
  // Evita uma sequência muito longa ao ativar o recurso com vários vencimentos.
  const pending = [...new Map(alerts.map(alert => [alert.id, alert])).values()]
    .filter(alert => !seen.has(digest(alert.id)));
  const group = pending.length > 5;
  const batch = group ? [{
    id: pending.map(alert => alert.id).join('|'),
    title: 'Você tem novos alertas no B3 Ações',
    body: `Confira ${pending.length} avisos em Controle Financeiro e Alertas.`,
    tab: pending.some(alert => alert.tab === 'financas') ? 'financas' : pending[0].tab
  }] : pending;
  for (const alert of batch) {
    try {
      await send(device.subscription, alert, keys);
      delivered.push(...(group ? pending.map(item => digest(item.id)) : [digest(alert.id)]));
    } catch (error) {
      if (expiredSubscription(error)) {
        await removeSubscription(doc.ref, uid);
        return;
      }
      logger.warn('Entrega web push recusada', { code: error.code || error.statusCode || 'internal' });
    }
  }
  await markDelivered(doc.ref, uid, delivered);
}

exports.dispatchBackgroundAlerts = onSchedule({
  ...options, schedule: '*/15 * * * *', timeZone: 'America/Sao_Paulo',
  timeoutSeconds: 540, retryCount: 1, maxInstances: 1, concurrency: 1
}, async () => {
  const now = new Date();
  const clock = localClock(now);
  const keys = getKeys();
  const marketOpen = !['Sat', 'Sun'].includes(clock.weekday) && clock.hour >= 10 && clock.hour <= 18;
  const users = new Map();
  for await (const doc of devices.stream()) {
    try {
      const device = doc.data();
      if (!parseSubscription(device.subscription)) continue;
      let user = users.get(device.uid);
      if (user === undefined) {
        // Uma conta com vários aparelhos só precisa de uma leitura e uma consulta de cotação.
        users.set(device.uid, null);
        const data = (await db.collection('b3_sync').doc(device.uid).get()).data();
        if (!data) continue;
        const market = data.pushMarket || {};
        const targets = targetsFor(data, market.ceilings);
        const quotes = marketOpen && targets.length ? await getQuotes(data.brapiToken, targets) : new Map();
        user = { data, market, targets, quotes, spending: spendingAlerts(data, clock.date) };
        users.set(device.uid, user);
      }
      if (!user) continue;
      const alerts = [
        ...dueAlerts(user.data, clock.date, device.days),
        ...user.spending,
        ...marketAlerts(user.data, user.targets, user.quotes, clock.date, now, device.days, user.market.dividends || [])
      ];
      await deliverToDevice(doc, device, alerts, keys);
    } catch (error) {
      logger.warn('Falha ao preparar notificações de um aparelho', { code: error.code || 'internal' });
    }
  }
});

exports.normalizeEndpoint = normalizeEndpoint;
exports.parseSubscription = parseSubscription;
