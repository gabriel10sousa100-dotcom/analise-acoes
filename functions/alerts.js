const LOCAL_CLOCK = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', hourCycle: 'h23', weekday: 'short'
});
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SYMBOL = /^[A-Z0-9]{4,12}$/;

function localClock(now) {
  const parts = Object.fromEntries(LOCAL_CLOCK.formatToParts(now).map(({ type, value }) => [type, value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour), weekday: parts.weekday };
}

function addDays(date, days) {
  const when = new Date(`${date}T00:00:00Z`);
  when.setUTCDate(when.getUTCDate() + days);
  return when.toISOString().slice(0, 10);
}

function addMonths(month, months) {
  const when = new Date(`${month}-01T00:00:00Z`);
  when.setUTCMonth(when.getUTCMonth() + months);
  return when.toISOString().slice(0, 7);
}

function monthDay(month, day) {
  if (!Number.isInteger(day) || day < 1 || day > 31) return '';
  const lastDay = addDays(`${addMonths(month, 1)}-01`, -1).slice(-2);
  return `${month}-${String(Math.min(day, Number(lastDay))).padStart(2, '0')}`;
}

function dateLabel(date) {
  return date.split('-').reverse().join('/');
}

function invoiceCycle(card, date) {
  const month = date.slice(0, 7);
  return date >= monthDay(month, Number(card.closingDay)) ? addMonths(month, 1) : month;
}

function dueAlerts(data, today, days) {
  const transactions = data.financeTransactions || [];
  const month = today.slice(0, 7);
  const horizon = addDays(today, days);
  const alerts = [];
  const add = (id, due, soon, late) => {
    if (!DATE.test(due) || due > horizon) return;
    const overdue = due < today;
    alerts.push({
      id: `${id}-${overdue ? 'overdue' : 'soon'}`,
      title: overdue ? late : soon,
      body: `${overdue ? 'Venceu' : 'Vence'} em ${dateLabel(due)}. Confira no app.`,
      tab: 'financas'
    });
  };
  for (const cost of data.financeFixedCosts || []) {
    if (!cost.active) continue;
    for (const cycle of new Set([month, horizon.slice(0, 7)])) {
      if ((cost.paidMonths || []).includes(cycle)) continue;
      add(`fixed-${cost.id}-${cycle}`, monthDay(cycle, Number(cost.dueDay)), 'Custo fixo a vencer', 'Custo fixo vencido');
    }
  }
  for (const tx of transactions) {
    if (tx.pending) add(`pending-${tx.id}`, tx.date, 'Pagamento programado', 'Pagamento programado atrasado');
  }
  for (const card of data.financeAccounts || []) {
    if (card.archived || card.type !== 'credit_card' || !monthDay(month, Number(card.closingDay))) continue;
    const cycle = addMonths(invoiceCycle(card, today), -1);
    if ((card.paidInvoiceMonths || []).includes(cycle)) continue;
    const anchor = card.balanceAnchor;
    const anchorCycle = anchor?.cycle || (DATE.test(anchor?.date) ? invoiceCycle(card, anchor.date) : '');
    const balance = transactions.reduce((total, tx) => {
      if (tx.accountId !== card.id || tx.invoiceMonth !== cycle) return total;
      if (cycle < anchorCycle || (cycle === anchorCycle && tx.date <= anchor.date)) return total;
      return total + (Number(tx.amount) || 0);
    }, cycle === anchorCycle ? Number(anchor?.amount) || 0 : 0);
    if (balance <= 0) continue;
    const dueMonth = Number(card.dueDay) <= Number(card.closingDay) ? addMonths(cycle, 1) : cycle;
    add(`invoice-${card.id}-${cycle}`, monthDay(dueMonth, Number(card.dueDay)), 'Fatura do cartão a vencer', 'Fatura do cartão vencida');
  }
  return alerts;
}

function spendingAlerts(data, today) {
  const month = today.slice(0, 7);
  const first = addMonths(month, -3);
  const totals = new Map();
  const tags = new Map();
  const sum = (map, key, value) => map.set(key, (map.get(key) || 0) + value);
  for (const tx of data.financeTransactions || []) {
    const cycle = tx.isCardPurchase && tx.invoiceMonth ? tx.invoiceMonth : tx.date?.slice(0, 7);
    if (tx.type !== 'expense' || tx.ignored || tx.pending || !cycle || cycle < first || cycle > month) continue;
    const category = tx.categoryId || '';
    const amount = Number(tx.amount) || 0;
    if (!totals.has(cycle)) totals.set(cycle, new Map());
    sum(totals.get(cycle), category, amount);
    if (cycle !== month) continue;
    const normalized = new Set((tx.tags || []).map(tag => String(tag || '').normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()).filter(Boolean));
    for (const tag of normalized) sum(tags, `tag:${tag}`, amount);
  }
  const current = totals.get(month) || new Map();
  const historical = [1, 2, 3].map(n => totals.get(addMonths(month, -n)));
  const alerts = [];
  const budgets = data.financeBudgets || {};
  for (const [key, value] of Object.entries(budgets.months?.[month] || budgets.default || {})) {
    const limit = Number(value);
    const used = (key.startsWith('tag:') ? tags : current).get(key) || 0;
    if (!(limit > 0) || used < limit * 0.8) continue;
    const reached = used >= limit;
    alerts.push({
      id: `budget-${key}-${month}-${reached ? 100 : 80}`,
      title: reached ? 'Limite do orçamento atingido' : 'Perto do limite do orçamento',
      body: 'Confira seus limites no Controle Financeiro.',
      tab: 'financas'
    });
  }
  for (const [category, amount] of current) {
    const average = historical.reduce((sum, values) => sum + (values?.get(category) || 0), 0) / 3;
    if (amount < 50 || average <= 0 || amount < average * 1.5) continue;
    alerts.push({
      id: `unusual-${category}-${month}`, title: 'Gasto acima da média',
      body: 'Confira a comparação mensal no Controle Financeiro.', tab: 'financas'
    });
  }
  return alerts;
}

function targetsFor(data, ceilingTargets = {}) {
  const priceTargets = (data.priceAlerts || []).filter(target => target.active || target.triggeredAt).map(target => ({
    id: `price-${target.id}`,
    symbol: String(target.ticker || '').toUpperCase(),
    price: Number(target.targetPrice),
    direction: target.direction,
    triggered: !target.active && target.triggeredAt
  })).filter(target => SYMBOL.test(target.symbol) && target.price > 0 && ['above', 'below'].includes(target.direction));
  const watched = new Set([...(data.favorites || []), ...(data.trades || []).map(tx => tx.symbol)]
    .map(symbol => String(symbol).toUpperCase()));
  const ceilings = [...watched].filter(symbol => SYMBOL.test(symbol) && Number(ceilingTargets[symbol]) > 0)
    .map(symbol => ({ symbol, price: Number(ceilingTargets[symbol]), direction: 'below' }));
  return [...priceTargets, ...ceilings];
}

function marketAlerts(data, targets, quotes, date, now, days, dividendCalendar) {
  const year = date.slice(0, 4);
  const week = Math.ceil((new Date(`${date}T00:00:00Z`) - new Date(`${year}-01-01T00:00:00Z`)) / (7 * 86400000));
  const horizon = addDays(date, days);
  const alerts = [];
  for (const target of targets) {
    const price = quotes.get(target.symbol);
    const triggerAge = target.triggered ? now.getTime() - Date.parse(target.triggered) : Infinity;
    const matched = target.triggered ? triggerAge >= 0 && triggerAge < 86400000
      : price > 0 && (target.direction === 'above' ? price >= target.price : price <= target.price);
    if (!matched) continue;
    alerts.push({
      id: target.id || `ceiling-${target.symbol}-${year}-${week}`,
      title: target.id ? `${target.symbol} atingiu o preço-alvo` : `${target.symbol} abaixo do preço teto`,
      body: 'Confira o alerta de preço no B3 Ações.', tab: 'cfg'
    });
  }
  const watched = new Set([...(data.favorites || []), ...(data.fiiFavorites || []), ...(data.trades || []).map(tx => tx.symbol)]);
  for (const event of dividendCalendar) {
    if (!watched.has(event.symbol) || event.dateCom < date || event.dateCom > horizon) continue;
    alerts.push({
      id: `div-${event.id}`, title: `Provento próximo: ${event.symbol}`,
      body: `Data-com em ${dateLabel(event.dateCom)}.`, tab: 'calendario'
    });
  }
  return alerts;
}

async function getQuotes(token, targets, fetchQuotes = fetch) {
  const prices = new Map();
  const symbols = [...new Set(targets.filter(target => !target.triggered).map(target => target.symbol))];
  const load = async batch => {
    const url = new URL(`https://brapi.dev/api/quote/${batch.join(',')}`);
    if (token) url.searchParams.set('token', token);
    try {
      const response = await fetchQuotes(url, { redirect: 'error', signal: AbortSignal.timeout(7000) });
      if (!response.ok) return response.status;
      for (const quote of (await response.json()).results || []) {
        const price = Number(quote.regularMarketPrice);
        if (batch.includes(quote.symbol) && price > 0) prices.set(quote.symbol, price);
      }
    } catch {
      // Cotações indisponíveis não interrompem os lembretes de vencimento.
    }
    return null;
  };
  for (let start = 0; start < symbols.length; start += 20) {
    const batch = symbols.slice(start, start + 20);
    const status = await load(batch);
    if (status === 429 || status === 401) break;
    // Alguns planos da API aceitam apenas um ticker por consulta.
    if (batch.length > 1 && [400, 403, 404, 422].includes(status)) {
      for (const symbol of batch) {
        const fallback = await load([symbol]);
        if (fallback === 429 || fallback === 401) return prices;
      }
    }
  }
  return prices;
}

module.exports = { localClock, dueAlerts, spendingAlerts, targetsFor, marketAlerts, getQuotes };
