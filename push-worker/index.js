import { buildPushPayload } from '@block65/webcrypto-web-push';
import { createRemoteJWKSet, jwtVerify } from 'jose';

const PROJECT = 'analise-de-acoes-531a3';
const APP_URL = 'https://analise-acoes-b3.web.app';
const ORIGINS = new Set([APP_URL, 'https://analise-acoes-b3.firebaseapp.com']);
const DAY = 86400000;
const MINUTE = 60000;
const kinds = new Map([
  ['invoice', ['Fatura do cartão a vencer', 'Fatura do cartão vencida']],
  ['fixed', ['Custo fixo a vencer', 'Custo fixo vencido']],
  ['pending', ['Pagamento programado a vencer', 'Pagamento programado atrasado']],
  ['dividend', ['Provento próximo', null]]
]);
const localDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit'
});
const localHour = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Sao_Paulo', hour: '2-digit', hourCycle: 'h23' });
const SEND_FROM_HOUR = 8;
const SEND_UNTIL_HOUR = 21;
const googleKeys = createRemoteJWKSet(new URL(
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'
));

async function firebaseUid(request) {
  const token = /^Bearer (\S+)$/.exec(request.headers.get('Authorization') || '')?.[1];
  if (!token || token.length > 8192) return null;
  try {
    const { payload } = await jwtVerify(token, googleKeys, {
      algorithms: ['RS256'], issuer: `https://securetoken.google.com/${PROJECT}`, audience: PROJECT,
      requiredClaims: ['exp', 'iat', 'auth_time', 'sub']
    });
    const now = Date.now() / 1000;
    return typeof payload.sub === 'string' && payload.sub.length > 0 && payload.sub.length <= 128
      && Number.isFinite(payload.auth_time) && payload.auth_time <= now && payload.iat <= now ? payload.sub : null;
  } catch {
    return null;
  }
}

function endpoint(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash || url.pathname === '/') return null;
    const host = url.hostname;
    if (host === 'fcm.googleapis.com' || host === 'updates.push.services.mozilla.com' ||
        host.endsWith('.push.apple.com') || host.endsWith('.notify.windows.com')) return url.href;
  } catch {}
  return null;
}

function validKey(value, chars, bytes) {
  return typeof value === 'string' && value.length === chars && /^[A-Za-z0-9_-]+$/.test(value)
    && atob(value.replace(/-/g, '+').replace(/_/g, '/')).length === bytes;
}

function subscription(raw) {
  const url = endpoint(raw?.endpoint);
  const keys = raw?.keys;
  if (!url || !validKey(keys?.p256dh, 87, 65) || !validKey(keys?.auth, 22, 16)) return null;
  return { endpoint: url, expirationTime: null, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

async function deviceId(url) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

// Avisos de vencimento so saem de dia (hora de Brasilia); de madrugada esperam a janela abrir.
export function inSendWindow(now) {
  const hour = Number(localHour.format(now));
  return hour >= SEND_FROM_HOUR && hour < SEND_UNTIL_HOUR;
}

export function isDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value);
}

export function cleanReminders(rows) {
  if (!Array.isArray(rows) || rows.length > 3500) return null;
  const sorted = [];
  const ids = new Set();
  for (const row of rows) {
    if (!/^[A-Za-z0-9_-]{22}$/.test(row?.id || '') || !isDate(row?.date) || !kinds.has(row.kind)) return null;
    if (ids.has(row.id)) continue;
    ids.add(row.id);
    sorted.push({ id: row.id, date: row.date, kind: row.kind });
  }
  return sorted.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}

function isoDay(milliseconds) {
  return new Date(milliseconds).toISOString().slice(0, 10);
}

export function dueReminders(reminders, alreadySent, days, now) {
  const parts = Object.fromEntries(localDay.formatToParts(now).map(({ type, value }) => [type, value]));
  const today = `${parts.year}-${parts.month}-${parts.day}`;
  const timestamp = Date.parse(`${today}T00:00:00Z`);
  const earliest = isoDay(timestamp - 7 * DAY);
  const latest = isoDay(timestamp + days * DAY);
  const sent = new Set(alreadySent);
  const due = [];
  for (const item of reminders) {
    if (item.date < earliest) continue;
    if (item.date > latest) break;
    const overdue = item.date < today;
    const key = `${item.id}/${item.date}/${overdue ? 'late' : 'due'}`;
    const title = kinds.get(item.kind)?.[Number(overdue)];
    if (title && !sent.has(key)) {
      const date = item.date.split('-').reverse().join('/');
      const label = item.kind === 'dividend' ? 'Data-com' : overdue ? 'Venceu' : 'Vence';
      due.push({ key, title, body: `${label} em ${date}. Confira no app.`, tab: item.kind === 'dividend' ? 'calendario' : 'financas' });
    }
  }
  return due;
}

function getVapid(env) {
  const { publicKey, privateKey } = JSON.parse(env.B3_WEB_PUSH_VAPID);
  return { subject: APP_URL, publicKey, privateKey };
}

async function sendPush(device, alert, env, send = fetch) {
  const sub = subscription(JSON.parse(device.subscription));
  if (!sub) return 410;
  const payload = await buildPushPayload({ data: alert, options: { ttl: 3600, urgency: 'high' } }, sub, getVapid(env));
  // redirect 'manual': o Workers nao aceita 'error' sem a flag fetch_redirect_error; o 3xx volta sem ser seguido e conta como falha (status >= 300)
  const response = await send(sub.endpoint, { ...payload, redirect: 'manual', signal: AbortSignal.timeout(6000) });
  await response.body?.cancel();
  return response.status;
}

async function saveSchedule(db, uid, reminders) {
  const result = await db.prepare(`INSERT INTO push_schedules (uid, reminders)
    SELECT ?, ? WHERE EXISTS (SELECT 1 FROM push_devices WHERE uid = ?)
    ON CONFLICT(uid) DO UPDATE SET reminders = excluded.reminders WHERE reminders != excluded.reminders`)
    .bind(uid, JSON.stringify(reminders), uid).run();
  if (result.meta.changes) {
    await db.prepare('UPDATE push_devices SET next_check = 0 WHERE uid = ?').bind(uid).run();
  }
}

async function removeDevice(db, id, uid) {
  await db.batch([
    db.prepare('DELETE FROM push_devices WHERE id = ? AND uid = ?').bind(id, uid),
    db.prepare(`DELETE FROM push_schedules WHERE uid = ?
      AND NOT EXISTS (SELECT 1 FROM push_devices WHERE uid = ?)`).bind(uid, uid)
  ]);
}

export function createWorker({ authenticate = firebaseUid, send = fetch } = {}) {
  return {
    async fetch(request, env, ctx) {
      const origin = request.headers.get('Origin');
      const headers = { 'Cache-Control': 'no-store', 'Vary': 'Origin' };
      if (ORIGINS.has(origin)) {
        headers['Access-Control-Allow-Origin'] = origin;
        headers['Access-Control-Allow-Headers'] = 'Authorization, Content-Type';
        headers['Access-Control-Allow-Methods'] = 'GET, POST, DELETE, OPTIONS';
      } else if (origin) return new Response(null, { status: 403, headers });
      const json = (value, status = 200) => Response.json(value, { status, headers });
      const { method } = request;
      const fail = (error, status) => { console.warn('push:', method, status, error); return json({ error }, status); };
      if (new URL(request.url).pathname !== '/notifications') return new Response(null, { status: 404, headers });
      if (method === 'OPTIONS') return new Response(null, { status: 204, headers });
      try {
        if (method === 'GET') return json({ publicKey: getVapid(env).publicKey });
        if (!['POST', 'DELETE'].includes(method)) return fail('Método indisponível.', 405);
        const uid = await authenticate(request);
        if (!uid) return fail('Entre na conta do B3 Ações.', 401);
        if (!request.headers.get('Content-Type')?.startsWith('application/json') ||
            Number(request.headers.get('Content-Length')) > 230000) return fail('Dados inválidos.', 400);
        const text = await request.text();
        if (text.length > 230000) return fail('Dados inválidos.', 400);
        let body;
        try { body = JSON.parse(text); } catch { return fail('Dados inválidos.', 400); }
        const db = env.PUSH_DB;
        if (method === 'POST' && ['status', 'schedule'].includes(body?.action)) {
          const enabled = !!await db.prepare('SELECT 1 FROM push_devices WHERE uid = ? LIMIT 1').bind(uid).first();
          if (!enabled || body.action === 'status') return json({ enabled });
          const reminders = cleanReminders(body.reminders);
          if (!reminders) return fail('Vencimentos inválidos.', 400);
          await saveSchedule(db, uid, reminders);
          return json({ enabled });
        }
        const url = endpoint(body?.endpoint || body?.subscription?.endpoint);
        if (!url) return fail('Inscrição inválida.', 400);
        const id = await deviceId(url);
        if (method === 'DELETE') {
          await removeDevice(db, id, uid);
          return new Response(null, { status: 204, headers });
        }
        if (body.action === 'test') {
          const now = Date.now();
          const device = await db.prepare(`UPDATE push_devices SET tested_at = ?
            WHERE id = ? AND uid = ? AND tested_at < ? RETURNING subscription`).bind(now, id, uid, now - 30000).first();
          if (!device) return fail('Ative neste aparelho ou aguarde antes de testar novamente.', 409);
          // delay: o aviso sai depois de alguns segundos, dando tempo de fechar o app para testar o envio em segundo plano
          const delay = Number.isInteger(body.delay) && body.delay >= 5 && body.delay <= 20 ? body.delay : 0;
          const alert = {
            title: '🔔 Teste do B3 Ações', tag: 'b3-teste', tab: 'cfg',
            body: delay ? 'Chegou com o app fechado: o envio em segundo plano está funcionando.' : 'Ativação confirmada neste aparelho.'
          };
          if (delay) {
            const later = (async () => {
              await new Promise(resolve => setTimeout(resolve, delay * 1000));
              const result = await sendPush(device, alert, env, send);
              if ([404, 410].includes(result)) await removeDevice(db, id, uid);
            })().catch(error => console.warn('push: teste adiado falhou', error?.name, error?.message));
            ctx?.waitUntil?.(later);
            return json({ ok: true, delay });
          }
          const status = await sendPush(device, alert, env, send);
          if ([404, 410].includes(status)) {
            await removeDevice(db, id, uid);
            return fail('A inscrição expirou. Ative novamente.', 410);
          }
          return status < 300 ? json({ ok: true }) : fail('O celular não aceitou o teste. Tente novamente.', 503);
        }
        const sub = subscription(body.subscription);
        const reminders = cleanReminders(body.reminders);
        const days = body.days;
        if (body.action !== 'register' || sub?.endpoint !== url || !reminders || !Number.isInteger(days) || days < 1 || days > 30) {
          return fail('Inscrição ou vencimentos inválidos.', 400);
        }
        const stored = await db.prepare(`INSERT INTO push_devices (id, uid, subscription, days) VALUES (?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET subscription = excluded.subscription, days = excluded.days, next_check = 0
          WHERE uid = excluded.uid`).bind(id, uid, JSON.stringify(sub), days).run();
        if (!stored.meta.changes) return fail('A inscrição já está vinculada. Ative novamente neste aparelho.', 409);
        await saveSchedule(db, uid, reminders);
        return json({ ok: true });
      } catch (error) {
        console.error('push: erro', error?.name, error?.message);
        return fail('O serviço de notificações está indisponível. Tente novamente.', 503);
      }
    },

    async scheduled(event, env) {
      const now = new Date(event.scheduledTime);
      const timestamp = now.getTime();
      const db = env.PUSH_DB;
      // Cada execução mantém o volume de criptografia dentro do limite do Workers Free.
      const { results } = await db.prepare(`SELECT d.*, s.reminders FROM push_devices d
        JOIN push_schedules s USING(uid) WHERE next_check <= ? ORDER BY next_check LIMIT 2`).bind(timestamp).all();
      for (const device of results) {
        const { id, uid } = device;
        const retryAt = timestamp + 30 * MINUTE;
        const claim = await db.prepare('UPDATE push_devices SET next_check = ? WHERE id = ? AND uid = ? AND next_check <= ?')
          .bind(retryAt, id, uid, timestamp).run();
        if (!claim.meta.changes) continue;
        if (!inSendWindow(now)) continue;
        try {
          const seen = JSON.parse(device.sent);
          const due = dueReminders(JSON.parse(device.reminders), seen, device.days, now);
          if (due.length) {
            const { title, body, tab } = due.length === 1 ? due[0] : {
              title: 'Você tem novos alertas no B3 Ações', body: `${due.length} avisos de vencimentos ou proventos. Confira no app.`,
              tab: due.every(item => item.tab === 'calendario') ? 'calendario' : 'financas'
            };
            const status = await sendPush(device, { title, body, tag: 'b3-prazos', tab }, env, send);
            if ([404, 410].includes(status)) {
              await removeDevice(db, id, uid);
              continue;
            }
            if (status >= 300) continue;
            seen.push(...due.map(item => item.key));
          }
          // Mantém a data de revisão que uma edição concorrente já tiver atualizado.
          await db.prepare(`UPDATE push_devices SET sent = ?, next_check =
            CASE WHEN next_check = ? THEN ? ELSE next_check END WHERE id = ? AND uid = ?`)
            .bind(JSON.stringify(seen.slice(-1000)), retryAt, timestamp + 6 * 60 * MINUTE, id, uid).run();
        } catch (error) {
          console.warn('Envio push adiado.', error?.name, error?.message);
        }
      }
    }
  };
}

export default createWorker();
