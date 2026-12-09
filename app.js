/* ── Storage ─────────────────────────────────────────────── */
const STORAGE_KEY = 'debtPlannerData';
const DEBT_COLOR_VALUES = ['#4fd1a0','#60a8f0','#f0c060','#f07070','#c060f0','#f09060','#60d0f0','#90f070'];
function colorValue(idx) { return DEBT_COLOR_VALUES[idx % DEBT_COLOR_VALUES.length]; }


let state = {
  debts: [],
  strategy: 'snowball',
  extraPayment: 0,
  creditScore: null,
  strategyExcluded: [],
  calYear: new Date().getFullYear(),
  calMonth: new Date().getMonth(),
  scheduleDebtId: 'all'
};

function save() {
  const toSave = { debts: state.debts, strategy: state.strategy, extraPayment: state.extraPayment, creditScore: state.creditScore, strategyExcluded: state.strategyExcluded };
  const json = JSON.stringify(toSave);
  localStorage.setItem(STORAGE_KEY, json);
  window.cloudSync?.save(json);
}

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const d = JSON.parse(raw);
    state.debts = d.debts || [];
    state.strategy = d.strategy || 'snowball';
    state.extraPayment = d.extraPayment || 0;
    state.creditScore = d.creditScore || null;
    state.strategyExcluded = d.strategyExcluded || [];
  } catch (e) { /* ignore */ }
}

/* ── Utilities ───────────────────────────────────────────── */
function fmt(n) {
  return '$' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function fmtMonth(m) {
  if (m === 1) return '1 month';
  if (m < 12) return m + ' months';
  const y = Math.floor(m / 12), mo = m % 12;
  return y + 'yr' + (mo ? ' ' + mo + 'mo' : '');
}
function uid() { return Math.random().toString(36).slice(2, 10); }
function todayISO() {
  const n = new Date();
  return n.getFullYear() + '-' + String(n.getMonth() + 1).padStart(2, '0') + '-' + String(n.getDate()).padStart(2, '0');
}
function esc(t) { return String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

/* ── Ledger: every balance change is stored on the debt ──
   payments:    [{date, amount, note?}]            reduce the balance
   charges:     [{date, amount, note?}]            increase the balance
   adjustments: [{date, amount (signed), note?}]   manual balance edits   */
function debtLedger(debt) {
  const out = [];
  (debt.payments    || []).forEach((p, i) => out.push({ kind: 'payment', idx: i, date: p.date, amount: p.amount, delta: -p.amount, note: p.note || '', debtId: debt.id, debtName: debt.name }));
  (debt.charges     || []).forEach((p, i) => out.push({ kind: 'charge',  idx: i, date: p.date, amount: p.amount, delta:  p.amount, note: p.note || '', debtId: debt.id, debtName: debt.name }));
  (debt.adjustments || []).forEach((p, i) => out.push({ kind: 'adjust',  idx: i, date: p.date, amount: p.amount, delta:  p.amount, note: p.note || '', debtId: debt.id, debtName: debt.name }));
  return out;
}
function allLedger(debtId) {
  const debts = debtId && debtId !== 'all' ? state.debts.filter(d => d.id === debtId) : state.debts;
  return debts.flatMap(debtLedger).sort((a, b) => b.date.localeCompare(a.date));
}
/* Balance at the end of `endDate` (YYYY-MM-DD), derived by undoing later activity */
function balanceAsOf(debts, endDate) {
  return debts.reduce((sum, d) => {
    const later = debtLedger(d).filter(e => e.date > endDate).reduce((s, e) => s + e.delta, 0);
    return sum + d.balance - later;
  }, 0);
}


/* ── Core calculations ───────────────────────────────────── */
function totalBalance() { return state.debts.reduce((s, d) => s + d.balance, 0); }
function totalMinPayment() { return state.debts.reduce((s, d) => s + d.minPayment, 0); }
function totalLimit() { return state.debts.filter(d => d.limit > 0).reduce((s, d) => s + d.limit, 0); }
function paidThisMonth() {
  const prefix = new Date().toISOString().slice(0, 7);
  return state.debts.reduce((sum, d) =>
    sum + (d.payments || []).filter(p => p.date.startsWith(prefix)).reduce((s, p) => s + p.amount, 0), 0);
}
/* Personal loans are repaid on their own schedule: never part of the snowball/avalanche. */
const isStrategyExcluded = d => d.type === 'personal_loan' || state.strategyExcluded.includes(d.id);
const nonLoanDebts = () => state.debts.filter(d => d.type !== 'personal_loan');
/* Minimums of debts already paid off stay in the snowball/avalanche and go to the current target. */
const freedMinimums = debts => debts.filter(d => !isStrategyExcluded(d) && d.balance <= 0.005 && ((d.originalBalance || 0) > 0.005 || (d.payments || []).length)).reduce((s, d) => s + d.minPayment, 0);
const parseISODate = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const fmtShortDate = s => parseISODate(s).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
/* A debt with a first-payment date has no payments due before that date. */
const dueOnOrAfterFirst = (d, date) => !d.firstPaymentDate || date >= parseISODate(d.firstPaymentDate);
function dueLabel(d) {
  const future = d.firstPaymentDate && parseISODate(d.firstPaymentDate) > new Date();
  return future ? { label: 'First payment', text: fmtShortDate(d.firstPaymentDate) } : { label: 'Due', text: 'Day ' + d.dueDay };
}

function toggleStrategyExclusion(id) {
  const debt = state.debts.find(d => d.id === id);
  if (debt && debt.type === 'personal_loan') { showToast('Personal loans are repaid on their own schedule, not the snowball.'); return; }
  const idx = state.strategyExcluded.indexOf(id);
  if (idx >= 0) state.strategyExcluded.splice(idx, 1);
  else state.strategyExcluded.push(id);
  save();
  renderStrategy();
}
function totalUtilization() {
  const lim = totalLimit();
  if (!lim) return null;
  const bal = state.debts.filter(d => d.limit > 0).reduce((s, d) => s + d.balance, 0);
  return (bal / lim) * 100;
}

function calcPayoffSchedule(debtsInput, extraPayment, strategy) {
  if (!debtsInput.length) return { payoffOrder: [], totalMonths: 0, totalInterest: 0 };

  let debts = debtsInput.map(d => ({ ...d }));

  if (strategy === 'snowball') {
    debts.sort((a, b) => a.balance - b.balance);
  } else {
    debts.sort((a, b) => b.apr - a.apr);
  }

  const startBalances = {};
  debts.forEach(d => startBalances[d.id] = d.balance);

  const payoffOrder = [];
  let month = 0;
  let rolledOver = 0;   // only minimums freed during the projection roll forward; the pot starts as just the strategy amount
  let totalInterest = 0;
  const paidIds = new Set();

  while (debts.some(d => d.balance > 0.005) && month < 600) {
    month++;
    const priorityIdx = debts.findIndex(d => d.balance > 0.005);

    for (let i = 0; i < debts.length; i++) {
      const d = debts[i];
      if (d.balance <= 0.005) { d.balance = 0; continue; }

      const monthlyRate = d.apr / 100 / 12;
      const interest = d.balance * monthlyRate;
      totalInterest += interest;
      d.balance += interest;

      let payment;
      if (i === priorityIdx) {
        payment = Math.min(d.minPayment + extraPayment + rolledOver, d.balance);
      } else {
        payment = Math.min(d.minPayment, d.balance);
      }

      d.balance = Math.max(0, d.balance - payment);

      if (d.balance < 0.005 && !paidIds.has(d.id)) {
        d.balance = 0;
        paidIds.add(d.id);
        payoffOrder.push({ id: d.id, name: d.name, month, startBalance: startBalances[d.id], order: payoffOrder.length + 1 });
        rolledOver += d.minPayment;
      }
    }
  }

  return { payoffOrder, totalMonths: month, totalInterest };
}

function calcStrategySchedule(debtsInput, extraPayment, strategy) {
  let debts = debtsInput.map(d => ({ ...d }));
  if (strategy === 'snowball') debts.sort((a, b) => a.balance - b.balance);
  else debts.sort((a, b) => b.apr - a.apr);

  const months = [];
  let rolledOver = 0;   // only minimums freed during the projection roll forward; the pot starts as just the strategy amount
  const paidIds = new Set();

  while (debts.some(d => d.balance > 0.005) && months.length < 600) {
    let pool = extraPayment + rolledOver;   // extra beyond what the focus debt needs spills to the next target
    const priorityIdx = debts.findIndex(d => !paidIds.has(d.id) && d.balance > 0.005);
    const snap = { month: months.length + 1, focusId: debts[priorityIdx]?.id, focusName: debts[priorityIdx]?.name, perDebt: [], totalMinDue: 0, totalInterest: 0, totalBalance: 0, paidOffThis: [] };

    for (let i = 0; i < debts.length; i++) {
      const d = debts[i];
      if (d.balance <= 0.005) { snap.perDebt.push({ id: d.id, name: d.name, payment: 0, interest: 0, principal: 0, balance: 0, extra: 0 }); continue; }
      const monthlyRate = d.apr / 100 / 12;
      const interest = d.balance * monthlyRate;
      d.balance += interest;
      const extra = i >= priorityIdx ? Math.max(0, Math.min(pool, d.balance - d.minPayment)) : 0;
      pool -= extra;
      const payment = Math.min(d.minPayment + extra, d.balance);
      const minDue = Math.min(d.minPayment, d.balance);
      const principal = payment - interest;
      d.balance = Math.max(0, d.balance - payment);
      snap.perDebt.push({ id: d.id, name: d.name, payment, interest, principal, balance: d.balance, extra, minDue });
      snap.totalMinDue += minDue;
      snap.totalInterest += interest;
      snap.totalBalance += d.balance;
      if (d.balance < 0.005 && !paidIds.has(d.id)) {
        d.balance = 0;
        paidIds.add(d.id);
        rolledOver += d.minPayment;
        snap.paidOffThis.push(d.name);
      }
    }
    months.push(snap);
  }
  return months;
}

function calcAmortization(debt, extraPayment = 0) {
  const rows = [];
  let balance = debt.balance;
  let month = 0;
  const monthlyRate = debt.apr / 100 / 12;
  let totalInterest = 0;

  while (balance > 0.005 && month < 600) {
    month++;
    const interest = balance * monthlyRate;
    totalInterest += interest;
    balance += interest;
    const payment = Math.min(debt.minPayment + extraPayment, balance);
    const principal = payment - interest;
    balance = Math.max(0, balance - payment);

    rows.push({ month, payment, principal, interest, balance, totalInterest });
  }
  return rows;
}

function renderAmortizationChart(months, debts, today) {
  if (!months.length || !debts.length) return '';

  const w = 640, h = 240, padL = 46, padR = 12, padT = 12, padB = 26;
  const innerW = w - padL - padR, innerH = h - padT - padB;
  const maxBalance = Math.max(...debts.map(d => d.balance), 1);
  const n = months.length;
  const xFor = i => padL + (n === 1 ? 0 : (i / (n - 1)) * innerW);
  const yFor = v => padT + innerH - (Math.max(0, v) / maxBalance) * innerH;

  const lines = debts.map((d, idx) => {
    const pts = months.map((m, i) => {
      const entry = m.perDebt.find(p => p.id === d.id);
      return `${xFor(i).toFixed(1)},${yFor(entry ? entry.balance : 0).toFixed(1)}`;
    }).join(' ');
    return `<polyline points="${pts}" fill="none" stroke="${colorValue(idx)}" stroke-width="2" />`;
  }).join('');

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map(f => {
    const val = maxBalance * f;
    const y = yFor(val);
    return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-width="1" />
            <text x="${padL - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end" font-size="9" fill="var(--muted-2)">${fmt(val).replace(/\.00$/, '')}</text>`;
  }).join('');

  const xTickCount = Math.min(6, n);
  const xTicks = Array.from({ length: xTickCount }, (_, k) => {
    const i = xTickCount === 1 ? 0 : Math.round((k / (xTickCount - 1)) * (n - 1));
    const date = new Date(today.getFullYear(), today.getMonth() + i + 1, 1);
    return `<text x="${xFor(i).toFixed(1)}" y="${h - padB + 14}" text-anchor="middle" font-size="9" fill="var(--muted-2)">${date.toLocaleDateString('en-US', { month: 'short', year: '2-digit' })}</text>`;
  }).join('');

  const legend = debts.map((d, idx) => `
    <span style="display:inline-flex;align-items:center;gap:5px;margin-right:14px;font-size:0.78rem;color:var(--muted)">
      <span style="width:10px;height:10px;border-radius:2px;background:${colorValue(idx)};display:inline-block"></span>${d.name}
    </span>`).join('');

  return `
  <div class="card" style="margin-top:16px">
    <h2 style="margin-bottom:4px">Balance Over Time</h2>
    <p style="font-size:0.8rem;color:var(--muted);margin-bottom:12px">Projected monthly balance per debt as payments are applied under your ${state.strategy === 'snowball' ? 'Snowball' : 'Avalanche'} strategy.</p>
    <svg viewBox="0 0 ${w} ${h}" style="width:100%;height:auto;display:block">
      ${yTicks}
      ${xTicks}
      ${lines}
    </svg>
    <div style="margin-top:10px">${legend}</div>
  </div>`;
}

function calcSavingsProjection(monthlyFreed, months) {
  const rates = [0.04, 0.06, 0.08];
  return rates.map(r => {
    let total = 0;
    for (let m = 0; m < months; m++) {
      total = total * (1 + r / 12) + monthlyFreed;
    }
    return { rate: r * 100, total };
  });
}

/* ── Tab routing ─────────────────────────────────────────── */
let activeTab = 'overview';

function switchTab(id) {
  activeTab = id;
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === id));
  const activeBtn = document.querySelector(`.tab-btn[data-tab="${id}"]`);
  if (activeBtn) activeBtn.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  document.querySelectorAll('.tab-pane').forEach(p => p.classList.toggle('active', p.id === 'pane-' + id));
  renderActiveTab();
}

function renderActiveTab() {
  switch (activeTab) {
    case 'overview':  renderOverview(); break;
    case 'debts':     renderDebts(); break;
    case 'strategy':  renderStrategy(); break;
    case 'schedule':  renderSchedule(); break;
    case 'calendar':  renderCalendar(); break;
    case 'history':   renderHistory(); break;
    case 'credit':    renderCredit(); break;
  }
}

/* ── Overview ────────────────────────────────────────────── */
function renderOverview() {
  const pane = document.getElementById('pane-overview');
  const total = totalBalance();
  const minPay = totalMinPayment();
  const { payoffOrder, totalMonths, totalInterest } = calcPayoffSchedule(nonLoanDebts(), state.extraPayment, state.strategy);
  const util = totalUtilization();

  const strategyLabel = state.strategy === 'snowball' ? 'Snowball' : 'Avalanche';

  let nextDue = null;
  const today = new Date();
  state.debts.forEach(d => {
    if (!d.dueDay) return;
    let due = new Date(today.getFullYear(), today.getMonth(), d.dueDay);
    if (due < today) due = new Date(today.getFullYear(), today.getMonth() + 1, d.dueDay);
    if (d.firstPaymentDate && due < parseISODate(d.firstPaymentDate)) due = parseISODate(d.firstPaymentDate);
    if (!nextDue || due < nextDue.date) nextDue = { date: due, name: d.name, amount: d.minPayment };
  });

  const paidOff = payoffOrder.length > 0 ? payoffOrder[payoffOrder.length - 1] : null;
  const payoffDate = totalMonths > 0 ? new Date(today.getFullYear(), today.getMonth() + totalMonths, 1) : null;

  pane.innerHTML = `
    ${state.debts.length === 0 ? `
      <div class="empty-state">
        <div class="empty-icon">💳</div>
        <div class="empty-title">No debts added yet</div>
        <p>Add your credit cards and loans to get started.</p>
        <br>
        <button class="btn btn-primary" onclick="switchTab('debts')">+ Add your first debt</button>
      </div>
    ` : `
      <h2 class="section-title">Overview</h2>
      <p class="section-sub">Your complete debt picture at a glance.</p>

      <div class="card-grid">
        <div class="stat-card">
          <div class="stat-label">Total Debt</div>
          <div class="stat-value danger">${fmt(total)}</div>
          <div class="stat-sub">${state.debts.length} account${state.debts.length !== 1 ? 's' : ''}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Min Monthly Payment</div>
          <div class="stat-value">${fmt(minPay)}</div>
          <div class="stat-sub">across all debts</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Payoff Time (${strategyLabel})</div>
          <div class="stat-value ${totalMonths > 0 ? 'warn' : 'good'}">${totalMonths > 0 ? fmtMonth(totalMonths) : '—'}</div>
          <div class="stat-sub">${state.extraPayment > 0 ? fmt(state.extraPayment) + '/mo extra' : 'minimums only'}</div>
        </div>
        ${payoffDate ? `
        <div class="stat-card">
          <div class="stat-label">Projected Payoff Date</div>
          <div class="stat-value" style="font-size:1.2rem">${payoffDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}</div>
          <div class="stat-sub">${strategyLabel} strategy${state.extraPayment > 0 ? ' + ' + fmt(state.extraPayment) + '/mo extra' : ''}</div>
        </div>
        ` : ''}
        <div class="stat-card">
          <div class="stat-label">Total Interest</div>
          <div class="stat-value danger">${fmt(totalInterest)}</div>
          <div class="stat-sub">if paid as scheduled</div>
        </div>
        ${util !== null ? `
        <div class="stat-card">
          <div class="stat-label">Credit Utilization</div>
          <div class="stat-value ${util < 10 ? 'good' : util < 30 ? 'warn' : 'danger'}">${util.toFixed(1)}%</div>
          <div class="stat-sub">${util < 10 ? 'Excellent' : util < 30 ? 'Good — aim for <30%' : 'High — aim for <30%'}</div>
        </div>
        ` : ''}
        ${nextDue ? `
        <div class="stat-card">
          <div class="stat-label">Next Payment Due</div>
          <div class="stat-value" style="font-size:1.2rem">${nextDue.date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</div>
          <div class="stat-sub">${nextDue.name} — ${fmt(nextDue.amount)}</div>
        </div>
        ` : ''}
      </div>

      ${state.debts.length > 0 ? `
      <div class="card">
        <h2 style="margin-bottom:14px">Debt Progress</h2>
        ${state.debts.map((d, i) => {
          const orig = Math.max(d.balance, d.originalBalance || d.balance);
          const pct = Math.min(100, ((orig - d.balance) / orig) * 100);
          return `
          <div style="margin-bottom:14px">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px">
              <span style="font-size:0.88rem;font-weight:600">${d.name}</span>
              <span style="font-size:0.85rem;color:var(--muted)">${fmt(d.balance)} <span style="color:var(--muted-2);font-size:0.78rem">@ ${d.apr}% APR</span></span>
            </div>
            <div class="progress-wrap">
              <div class="progress-bar ${colorValue(i)}" style="width:${pct}%;background:var(--accent)"></div>
            </div>
          </div>`;
        }).join('')}
      </div>
      ` : ''}

      ${renderAmortizationChart(calcStrategySchedule(nonLoanDebts(), state.extraPayment, state.strategy), nonLoanDebts(), today)}

      ${paidOff && totalMonths > 0 ? `
      <div class="savings-projection">
        <h3>🎉 What if you saved those payments after payoff?</h3>
        <p style="font-size:0.85rem;color:var(--muted)">
          After ${fmtMonth(totalMonths)}, you'll free up ${fmt(minPay + state.extraPayment)}/mo.
          Here's what that could grow to investing it:
        </p>
        <div class="savings-grid">
          ${calcSavingsProjection(minPay + state.extraPayment, 60).map(s => `
            <div class="savings-item">
              <div class="val">${fmt(s.total)}</div>
              <div class="lbl">${s.rate}% return · 5 yrs</div>
            </div>
          `).join('')}
          ${calcSavingsProjection(minPay + state.extraPayment, 120).map(s => `
            <div class="savings-item">
              <div class="val">${fmt(s.total)}</div>
              <div class="lbl">${s.rate}% return · 10 yrs</div>
            </div>
          `).join('')}
        </div>
      </div>
      ` : ''}
    `}
  `;
}

/* ── Debts tab ───────────────────────────────────────────── */
function renderDebts() {
  const pane = document.getElementById('pane-debts');
  pane.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;margin-bottom:20px">
      <div>
        <h2 class="section-title">My Debts</h2>
        <p class="section-sub" style="margin:0">Track all your credit cards, loans, and lines of credit.</p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        ${state.debts.length ? `<button class="btn btn-secondary" onclick="pickBalanceFile()">Update balances from a file</button>` : ''}
        <button class="btn btn-primary" onclick="openDebtModal()">+ Add Debt</button>
      </div>
    </div>

    ${state.debts.length === 0 ? `
      <div class="empty-state">
        <div class="empty-icon">💳</div>
        <div class="empty-title">No debts added yet</div>
        <p>Add a credit card or loan to start planning your payoff.</p>
      </div>
    ` : `
      <div class="debt-list">
        ${state.debts.map((d, i) => {
          const util = d.limit > 0 ? (d.balance / d.limit) * 100 : null;
          const utilClass = util === null ? '' : util < 10 ? 'util-good' : util < 30 ? 'util-warn' : 'util-bad';
          const utilLabel = util === null ? '' : util.toFixed(0) + '% used';
          return `
          <div class="debt-item">
            <div class="debt-color-bar" style="background:${colorValue(i)}"></div>
            <div class="debt-info">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                <span class="debt-name">${d.name}</span>
                <span style="font-size:0.75rem;color:var(--muted);background:var(--surface-2);padding:2px 8px;border-radius:99px">${d.type.replace('_',' ')}</span>
                ${util !== null ? `<span class="debt-utilization ${utilClass}">${utilLabel}</span>` : ''}
              </div>
              <div class="debt-meta">
                <span>APR: <strong style="color:var(--text)">${d.apr}%</strong></span>
                <span>Min: <strong style="color:var(--text)">${fmt(d.minPayment)}/mo</strong></span>
                ${d.dueDay ? `<span>${dueLabel(d).label}: <strong style="color:var(--text)">${dueLabel(d).text}</strong></span>` : ''}
                ${d.limit > 0 ? `<span>Limit: <strong style="color:var(--text)">${fmt(d.limit)}</strong></span>` : ''}
                ${d.payments && d.payments.length > 0 ? `<span>Last paid: <strong style="color:var(--green)">${fmt(d.payments[d.payments.length-1].amount)} on ${d.payments[d.payments.length-1].date}</strong></span>` : ''}
              </div>
            </div>
            <div class="debt-side">
              <span class="debt-balance">${fmt(d.balance)}</span>
              <div class="debt-actions">
                <button class="btn-icon" title="Make Payment" onclick="openPaymentModal('${d.id}')">💳</button>
                <button class="btn-icon" title="Add to Balance (new charge)" onclick="openChargeModal('${d.id}')">➕</button>
                <button class="btn-icon" title="Edit" onclick="openDebtModal('${d.id}')">✏️</button>
                <button class="btn-icon danger" title="Delete" onclick="deleteDebt('${d.id}')">🗑️</button>
              </div>
            </div>
          </div>
          `;
        }).join('')}
      </div>

      <div class="card" style="margin-top:20px;display:flex;flex-wrap:wrap;gap:20px;justify-content:space-between;align-items:center">
        <div>
          <span style="font-size:0.8rem;color:var(--muted);text-transform:uppercase;letter-spacing:.05em">Total Balance</span>
          <div style="font-size:1.6rem;font-weight:700;color:var(--red)">${fmt(totalBalance())}</div>
        </div>
        <div>
          <span style="font-size:0.8rem;color:var(--muted);text-transform:uppercase;letter-spacing:.05em">Monthly Minimums</span>
          <div style="font-size:1.6rem;font-weight:700">${fmt(totalMinPayment())}</div>
        </div>
        <div>
          <span style="font-size:0.8rem;color:var(--muted);text-transform:uppercase;letter-spacing:.05em">Total Monthly Payments</span>
          <div style="font-size:1.6rem;font-weight:700;color:var(--accent)">${fmt(totalMinPayment() + state.extraPayment)}</div>
          <div style="font-size:0.75rem;color:var(--muted)">${fmt(totalMinPayment())} min${state.extraPayment > 0 ? ' + ' + fmt(state.extraPayment) + ' extra' : ''}</div>
        </div>
        ${paidThisMonth() > 0 ? `
        <div>
          <span style="font-size:0.8rem;color:var(--muted);text-transform:uppercase;letter-spacing:.05em">Paid This Month</span>
          <div style="font-size:1.6rem;font-weight:700;color:var(--green)">${fmt(paidThisMonth())}</div>
        </div>
        ` : ''}
        ${totalUtilization() !== null ? `
        <div>
          <span style="font-size:0.8rem;color:var(--muted);text-transform:uppercase;letter-spacing:.05em">Overall Utilization</span>
          <div style="font-size:1.6rem;font-weight:700;color:${totalUtilization() < 30 ? 'var(--accent)' : 'var(--red)'}">${totalUtilization().toFixed(1)}%</div>
        </div>
        ` : ''}
      </div>
    `}
  `;
}

/* ── Strategy tab ────────────────────────────────────────── */
function renderPayoffBlock(debts, extraPayment, strategy, label) {
  const { payoffOrder: snowOrder, totalMonths: snowMonths, totalInterest: snowInt } = calcPayoffSchedule(debts, extraPayment, 'snowball');
  const { payoffOrder: avaOrder, totalMonths: avaMonths, totalInterest: avaInt } = calcPayoffSchedule(debts, extraPayment, 'avalanche');
  const currentOrder = strategy === 'snowball' ? snowOrder : avaOrder;
  const currentMonths = strategy === 'snowball' ? snowMonths : avaMonths;
  const currentInt = strategy === 'snowball' ? snowInt : avaInt;
  const activeMin = debts.reduce((s, d) => s + d.minPayment, 0);
  if (currentOrder.length === 0) return '';
  return `
    <div class="card" style="margin-top:16px${label ? ';border:1px dashed var(--border)' : ''}">
      <h2 style="margin-bottom:4px">${label || 'Payoff Order'}</h2>
      <p style="font-size:0.83rem;color:var(--muted);margin-bottom:16px">
        ${strategy === 'snowball' ? 'Smallest balance first — roll each minimum payment forward.' : 'Highest APR first — minimizes total interest paid.'}
        Total: <strong>${fmtMonth(currentMonths)}</strong> · <strong>${fmt(currentInt)}</strong> in interest
      </p>
      <div class="payoff-timeline">
        ${currentOrder.map(item => {
          const debtObj = debts.find(d => d.id === item.id);
          return `
          <div class="payoff-row">
            <div class="payoff-num done">${item.order}</div>
            <div class="payoff-detail">
              <span class="payoff-name">${item.name}</span>
              <span class="payoff-meta">${debtObj ? debtObj.apr + '% APR · min ' + fmt(debtObj.minPayment) : ''}</span>
            </div>
            <div class="payoff-bal">
              <div class="amount">${fmt(item.startBalance)}</div>
              <div class="month">paid off ${fmtMonth(item.month)}</div>
            </div>
          </div>`;
        }).join('')}
      </div>
    </div>
    <div class="savings-projection" style="margin-top:16px">
      <h3>💰 After these debts are paid off…</h3>
      <p style="font-size:0.85rem;color:var(--muted)">
        Redirect your ${fmt(activeMin + extraPayment)}/mo into savings or investments:
      </p>
      <div class="savings-grid">
        ${calcSavingsProjection(activeMin + extraPayment, 60).map(s => `
          <div class="savings-item"><div class="val">${fmt(s.total)}</div><div class="lbl">${s.rate}% · 5 yrs</div></div>
        `).join('')}
        ${calcSavingsProjection(activeMin + extraPayment, 120).map(s => `
          <div class="savings-item"><div class="val">${fmt(s.total)}</div><div class="lbl">${s.rate}% · 10 yrs</div></div>
        `).join('')}
      </div>
    </div>`;
}

function renderStrategy() {
  const pane = document.getElementById('pane-strategy');
  const activeDebts = state.debts.filter(d => !isStrategyExcluded(d));
  const excludedDebts = state.debts.filter(d => isStrategyExcluded(d));

  const { totalMonths: snowMonths, totalInterest: snowInt } = calcPayoffSchedule(activeDebts, state.extraPayment, 'snowball');
  const { totalMonths: avaMonths, totalInterest: avaInt } = calcPayoffSchedule(activeDebts, state.extraPayment, 'avalanche');

  pane.innerHTML = `
    <h2 class="section-title">Payoff Strategy</h2>
    <p class="section-sub">Choose your method and see your personalized payoff roadmap.</p>

    <div class="card" style="margin-bottom:16px">
      <div style="font-weight:600;font-size:0.9rem;margin-bottom:4px">Debt Scope</div>
      <p style="font-size:0.8rem;color:var(--muted);margin-bottom:12px">Click a debt to exclude it from strategy calculations. Excluded debts keep paying minimums but aren't targeted.</p>
      <div style="display:flex;flex-wrap:wrap;gap:8px">
        ${state.debts.map(d => {
          const excluded = isStrategyExcluded(d);
          return `<button onclick="toggleStrategyExclusion('${d.id}')" style="padding:5px 12px;border-radius:99px;border:1px solid ${excluded ? 'var(--border)' : 'var(--accent)'};background:${excluded ? 'var(--surface-2)' : 'rgba(79,209,160,0.12)'};color:${excluded ? 'var(--muted)' : 'var(--accent)'};font-size:0.8rem;cursor:pointer;text-decoration:${excluded ? 'line-through' : 'none'}">
            ${d.name}
          </button>`;
        }).join('')}
      </div>
      ${excludedDebts.length > 0 ? `<p style="font-size:0.78rem;color:var(--muted);margin-top:10px;margin-bottom:0">${excludedDebts.length} debt${excludedDebts.length > 1 ? 's' : ''} excluded — still paying minimums, just not targeted.</p>` : ''}
    </div>

    <div class="strategy-toggle">
      <button class="strategy-btn ${state.strategy === 'snowball' ? 'active' : ''}" onclick="setStrategy('snowball')">
        <div class="s-title">❄️ Debt Snowball</div>
        <div class="s-desc">Pay off smallest balance first. Quick wins keep you motivated.${snowMonths > 0 ? ' <strong>'+fmtMonth(snowMonths)+'</strong>' : ''}</div>
      </button>
      <button class="strategy-btn ${state.strategy === 'avalanche' ? 'active' : ''}" onclick="setStrategy('avalanche')">
        <div class="s-title">🏔️ Debt Avalanche</div>
        <div class="s-desc">Pay off highest APR first. Saves the most interest.${avaMonths > 0 ? ' <strong>'+fmtMonth(avaMonths)+'</strong>' : ''}</div>
      </button>
    </div>

    ${avaMonths > 0 && snowMonths > 0 ? `
    <div class="card" style="margin-bottom:20px;display:flex;flex-wrap:wrap;gap:20px">
      <div>
        <span style="font-size:0.78rem;color:var(--muted)">Interest saved with Avalanche vs Snowball</span>
        <div style="font-size:1.3rem;font-weight:700;color:var(--accent)">${fmt(Math.max(0, snowInt - avaInt))}</div>
      </div>
      <div>
        <span style="font-size:0.78rem;color:var(--muted)">Time difference</span>
        <div style="font-size:1.3rem;font-weight:700;color:var(--yellow)">${Math.abs(snowMonths - avaMonths)} months</div>
      </div>
    </div>
    ` : ''}

    <div class="card">
      <div class="extra-input-row">
        <div class="form-group">
          <label>Extra monthly payment ($)</label>
          <input type="number" id="extraPayInput" min="0" step="10" value="${state.extraPayment}" placeholder="0.00" />
        </div>
        <button class="btn btn-primary" onclick="applyExtra()">Apply</button>
      </div>
      ${state.extraPayment > 0 ? `
        <p style="font-size:0.83rem;color:var(--accent);margin-top:-8px">
          ✓ ${fmt(state.extraPayment)}/mo extra applied to ${state.strategy === 'snowball' ? 'smallest' : 'highest-APR'} active debt
        </p>
      ` : `
        <p style="font-size:0.83rem;color:var(--muted);margin-top:-8px">
          Even $50–$100 extra per month can save thousands in interest.
        </p>
      `}
    </div>

    ${activeDebts.length === 0 ? `
      <div class="empty-state">
        <div class="empty-icon">🎯</div>
        <div class="empty-title">All debts excluded</div>
        <p>Re-include at least one debt above to see a payoff plan.</p>
      </div>
    ` : renderPayoffBlock(activeDebts, state.extraPayment, state.strategy, '')}

    ${excludedDebts.length > 0 ? renderPayoffBlock(state.debts, state.extraPayment, state.strategy, 'Full Payoff — All Debts') : ''}
  `;
}

/* ── Schedule helpers ────────────────────────────────────── */
function renderStrategyScheduleTable(now, monthNames) {
  const activeDebts = state.debts.filter(d => !isStrategyExcluded(d));
  const months = calcStrategySchedule(activeDebts, state.extraPayment, state.strategy);
  if (!months.length) return '<div class="empty-state"><div class="empty-icon">📅</div><div class="empty-title">No debts to schedule</div></div>';
  const totalInt = months.reduce((s, m) => s + m.totalInterest, 0);
  let cumInt = 0;

  return `
    <div style="font-size:0.83rem;color:var(--muted);margin-bottom:12px">
      ${months.length} months · ${fmt(totalInt)} total interest · ${state.extraPayment > 0 ? fmt(state.extraPayment) + '/mo extra applied' : 'minimums only'}
    </div>
    <div class="card">
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>Date</th>
              <th>Focus Debt</th>
              <th>Focus Payment</th>
              <th>Focus Principal</th>
              <th>Focus Balance</th>
              <th>Min. Due (all bills)</th>
              <th>Total Balance</th>
            </tr>
          </thead>
          <tbody>
            ${months.slice(0, 180).map(m => {
              const dt = new Date(now.getFullYear(), now.getMonth() + m.month - 1, 1);
              const label = monthNames[dt.getMonth()] + ' ' + dt.getFullYear();
              const focus = m.perDebt.find(p => p.id === m.focusId);
              cumInt += m.totalInterest;
              const activeDebtsThisMonth = m.perDebt.filter(p => p.payment > 0 && p.id !== m.focusId);
              const subRows = activeDebtsThisMonth.map(p => `
                <tr style="background:var(--surface-2)">
                  <td></td>
                  <td></td>
                  <td style="padding-left:20px;font-size:0.78rem;color:${p.id === m.focusId ? 'var(--accent)' : 'var(--muted)'}">
                    ${p.id === m.focusId ? '▶' : '·'} ${p.name}
                  </td>
                  <td style="font-size:0.78rem">
                    ${fmt(p.payment)}
                    ${p.extra > 0 ? `<span style="font-size:0.72rem;color:var(--accent)"> (+${fmt(p.extra)} extra)</span>` : ''}
                  </td>
                  <td style="font-size:0.78rem" class="td-green">${fmt(Math.max(0, p.principal))}</td>
                  <td style="font-size:0.78rem">${fmt(p.balance)}</td>
                  <td></td>
                  <td></td>
                </tr>`).join('');
              const projectedRow = m.paidOffThis.length > 0
                ? `<tr style="background:rgba(79,209,160,0.08)"><td colspan="8" style="text-align:center;font-size:0.8rem;color:var(--accent);padding:6px">🎯 Projected payoff: ${m.paidOffThis.join(', ')} — payment rolls to next target</td></tr>`
                : '';
              return `
              <tr style="border-top:1px solid var(--border)">
                <td class="td-muted">${m.month}</td>
                <td>${label}</td>
                <td style="font-weight:600;color:var(--accent)">${m.focusName || '—'}</td>
                <td>
                  ${focus ? fmt(focus.payment) : '—'}
                  ${focus && focus.extra > 0 ? `<span style="font-size:0.75rem;color:var(--accent);margin-left:4px">(+${fmt(focus.extra)} extra)</span>` : ''}
                </td>
                <td class="td-green">${focus ? fmt(Math.max(0, focus.principal)) : '—'}</td>
                <td>${focus ? fmt(focus.balance) : '—'}</td>
                <td>${fmt(m.totalMinDue)}</td>
                <td><strong>${fmt(m.totalBalance)}</strong></td>
              </tr>
              ${subRows}
              ${projectedRow}`;
            }).join('')}
            ${months.length > 180 ? `<tr><td colspan="8" style="text-align:center;color:var(--muted);padding:14px">… ${months.length - 180} more months not shown</td></tr>` : ''}
          </tbody>
        </table>
      </div>
    </div>`;
}

function renderSingleDebtTable(now, monthNames) {
  const debt = state.debts.find(d => d.id === state.scheduleDebtId);
  if (!debt) return '';
  const rows = calcAmortization(debt, state.extraPayment);
  let cumInt = 0;
  return `
    <div style="font-size:0.83rem;color:var(--muted);margin-bottom:12px">
      ${rows.length} months · ${fmt(rows.reduce((s,r)=>s+r.interest,0))} total interest
    </div>
    <div class="card">
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>Date</th>
              <th>Payment</th>
              <th>Principal</th>
              <th>Interest</th>
              <th>Remaining Balance</th>
              <th>Cumulative Interest</th>
            </tr>
          </thead>
          <tbody>
            ${rows.slice(0, 180).map(r => {
              const d = new Date(now.getFullYear(), now.getMonth() + r.month - 1, 1);
              const label = monthNames[d.getMonth()] + ' ' + d.getFullYear();
              cumInt += r.interest;
              return `
              <tr>
                <td class="td-muted">${r.month}</td>
                <td>${label}</td>
                <td>${fmt(r.payment)}</td>
                <td class="td-green">${fmt(Math.max(0, r.principal))}</td>
                <td class="td-red">${fmt(r.interest)}</td>
                <td><strong>${fmt(r.balance)}</strong></td>
                <td class="td-muted">${fmt(cumInt)}</td>
              </tr>`;
            }).join('')}
            ${rows.length > 180 ? `<tr><td colspan="7" style="text-align:center;color:var(--muted);padding:14px">… ${rows.length - 180} more months not shown</td></tr>` : ''}
          </tbody>
        </table>
      </div>
    </div>`;
}

/* ── Schedule tab ────────────────────────────────────────── */
function renderSchedule() {
  const pane = document.getElementById('pane-schedule');

  const debtOptions = state.debts.map(d => `<option value="${d.id}" ${state.scheduleDebtId === d.id ? 'selected' : ''}>${d.name}</option>`).join('');

  if (state.debts.length === 0) {
    pane.innerHTML = `<div class="empty-state"><div class="empty-icon">📅</div><div class="empty-title">No debts to schedule</div><p>Add debts first.</p></div>`;
    return;
  }

  const monthNames = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const now = new Date();
  const isAll = state.scheduleDebtId === 'all' || !state.scheduleDebtId;

  pane.innerHTML = `
    <h2 class="section-title">Amortization Schedule</h2>
    <p class="section-sub">Month-by-month payment breakdown.</p>

    <div class="schedule-controls">
      <div class="form-group" style="min-width:200px">
        <label>Select debt</label>
        <select onchange="state.scheduleDebtId=this.value;renderSchedule()">
          <option value="all" ${isAll ? 'selected' : ''}>All Debts — ${state.strategy === 'snowball' ? 'Snowball' : 'Avalanche'} Strategy</option>
          ${debtOptions}
        </select>
      </div>
    </div>

    ${isAll ? renderStrategyScheduleTable(now, monthNames) : renderSingleDebtTable(now, monthNames)}
  `;
}

/* ── Calendar tab ────────────────────────────────────────── */
function renderCalendar() {
  const pane = document.getElementById('pane-calendar');
  const year = state.calYear;
  const month = state.calMonth;
  const monthNames = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  const dayNames = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];

  const today = new Date();
  const firstDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();

  // Map due days to debts
  const paymentsByDay = {};
  state.debts.forEach((d, i) => {
    if (!d.dueDay) return;
    const day = Math.min(d.dueDay, daysInMonth);
    if (!dueOnOrAfterFirst(d, new Date(year, month, day))) return;   // loan's first payment is still ahead
    if (!paymentsByDay[day]) paymentsByDay[day] = [];
    paymentsByDay[day].push({ name: d.name, amount: d.minPayment, color: colorValue(i), colorStr: colorValue(i) });
  });

  const dueInView = state.debts.filter(d => d.dueDay && dueOnOrAfterFirst(d, new Date(year, month, Math.min(d.dueDay, daysInMonth))));

  // Build calendar cells
  let cells = [];
  for (let i = 0; i < firstDay; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);


  pane.innerHTML = `
    <h2 class="section-title">Payment Calendar</h2>
    <p class="section-sub">See all your payment due dates at a glance.</p>

    <div class="card">
      <div class="cal-nav">
        <button class="btn btn-ghost btn-sm" onclick="calNav(-1)">‹ Prev</button>
        <span class="cal-month-label">${monthNames[month]} ${year}</span>
        <button class="btn btn-ghost btn-sm" onclick="calNav(1)">Next ›</button>
      </div>

      <div class="cal-grid">
        ${dayNames.map(n => `<div class="cal-day-header">${n}</div>`).join('')}
        ${cells.map(day => {
          if (!day) return `<div class="cal-day empty"></div>`;
          const isToday = year === today.getFullYear() && month === today.getMonth() && day === today.getDate();
          const events = paymentsByDay[day] || [];
          return `
          <div class="cal-day ${isToday ? 'today' : ''}">
            <div class="cal-day-num">${day}</div>
            <div class="cal-events">
              ${events.map(e => `
                <div class="cal-event" style="background:${e.colorStr}22;color:${e.colorStr};border:1px solid ${e.colorStr}44" title="${e.name}: ${fmt(e.amount)}">
                  ${e.name}
                </div>
              `).join('')}
            </div>
          </div>
          `;
        }).join('')}
      </div>
    </div>

    ${dueInView.length === 0 ? `
      <div style="text-align:center;padding:20px;color:var(--muted);font-size:0.88rem">
        No payments due this month. Edit your debts to add due dates.
      </div>
    ` : `
      <div class="card" style="margin-top:16px">
        <h2 style="margin-bottom:14px">This Month's Payments</h2>
        ${dueInView.slice().sort((a,b) => a.dueDay - b.dueDay).map((d, i) => `
          <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 0;border-bottom:1px solid var(--border)">
            <div style="display:flex;align-items:center;gap:10px">
              <div style="width:8px;height:8px;border-radius:50%;background:${colorValue(i)}"></div>
              <div>
                <div style="font-weight:600">${d.name}</div>
                <div style="font-size:0.8rem;color:var(--muted)">Due day ${d.dueDay} · ${d.type.replace('_',' ')}</div>
              </div>
            </div>
            <div style="font-weight:700">${fmt(d.minPayment)}</div>
          </div>
        `).join('')}
        <div style="display:flex;justify-content:space-between;align-items:center;padding:12px 0 0">
          <strong>Total due this month</strong>
          <strong style="font-size:1.1rem">${fmt(dueInView.reduce((s,d)=>s+d.minPayment,0))}</strong>
        </div>
      </div>
    `}
  `;
}

function calNav(dir) {
  state.calMonth += dir;
  if (state.calMonth < 0) { state.calMonth = 11; state.calYear--; }
  if (state.calMonth > 11) { state.calMonth = 0; state.calYear++; }
  renderCalendar();
}

/* ── Credit Health tab ───────────────────────────────────── */
function openCreditTipsModal() { document.getElementById('creditTipsModal').style.display = 'flex'; }
function closeCreditTipsModal() { document.getElementById('creditTipsModal').style.display = 'none'; }

function renderCredit() {
  const pane = document.getElementById('pane-credit');
  const score = state.creditScore;
  const util = totalUtilization();

  const scoreInfo = s => {
    if (!s) return { label: '—', cls: '', color: 'var(--muted)' };
    if (s < 580) return { label: 'Poor',      cls: 'danger', color: '#f07070' };
    if (s < 670) return { label: 'Fair',      cls: 'warn',   color: '#f0a060' };
    if (s < 740) return { label: 'Good',      cls: '',       color: '#f0d060' };
    if (s < 800) return { label: 'Very Good', cls: 'good',   color: '#a0d060' };
    return             { label: 'Excellent',  cls: 'good',   color: '#4fd1a0' };
  };
  const si = scoreInfo(score);

  /* ── Score factor current values ── */
  const revolving = state.debts.filter(d => d.limit > 0);
  const installment = state.debts.filter(d => ['personal_loan','auto_loan','student_loan'].includes(d.type) && d.balance > 0);
  const hasMortgage = state.debts.some(d => d.name.toLowerCase().includes('mortgage') && d.balance > 0);
  const mixTypes = [revolving.length > 0, installment.length > 0, hasMortgage].filter(Boolean).length;

  const utilStatus  = util === null ? null : util < 10 ? 'great' : util < 30 ? 'good' : util < 50 ? 'fair' : 'poor';
  const utilColor   = util === null ? 'var(--muted)' : util < 10 ? 'var(--accent)' : util < 30 ? 'var(--yellow)' : 'var(--red)';
  const mixColor    = mixTypes >= 2 ? 'var(--accent)' : mixTypes === 1 ? 'var(--yellow)' : 'var(--muted)';
  const mixLabel    = mixTypes >= 2 ? `${mixTypes} types — good mix` : mixTypes === 1 ? '1 type — limited' : 'Unknown';

  const factors = [
    { name: 'Payment History',      weight: 35, value: 'Check credit report',
      color: 'var(--muted)', desc: 'Pay every bill on time' },
    { name: 'Credit Utilization',   weight: 30,
      value: util !== null ? `${util.toFixed(1)}% — ${utilStatus === 'great' ? 'Excellent' : utilStatus === 'good' ? 'Good' : utilStatus === 'fair' ? 'High' : 'Very High'}` : 'No revolving credit',
      color: utilColor, desc: 'Keep revolving balances below 30%' },
    { name: 'Credit History Length',weight: 15, value: 'Check credit report',
      color: 'var(--muted)', desc: 'Older accounts = better' },
    { name: 'New Credit',           weight: 10, value: 'Check recent inquiries',
      color: 'var(--muted)', desc: 'Limit hard inquiries' },
    { name: 'Credit Mix',           weight: 10, value: mixLabel,
      color: mixColor, desc: 'Cards + loans is ideal' },
  ];

  /* ── Installment loan rows ── */
  const loanRows = installment.map(d => {
    const orig = d.originalBalance || d.balance;
    const pct = orig > 0 ? (d.balance / orig) * 100 : 0;
    const barColor = pct < 30 ? 'var(--accent)' : pct < 60 ? 'var(--yellow)' : 'var(--red)';
    return `
      <div class="util-card">
        <div class="util-card-name">${d.name} <span style="font-size:0.75rem;color:var(--muted);font-weight:400">(installment)</span></div>
        <div class="util-bar-wrap">
          <div class="util-bar" style="width:${Math.min(100,pct)}%;background:${barColor}"></div>
        </div>
        <div class="util-pct">${fmt(d.balance)} remaining${orig !== d.balance ? ` of ${fmt(orig)}` : ''} · <strong style="color:${barColor}">${pct.toFixed(1)}% owed</strong></div>
      </div>`;
  }).join('');

  pane.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:4px">
      <h2 class="section-title" style="margin:0">Credit Health</h2>
      <button class="btn" style="font-size:0.8rem;padding:6px 12px;background:var(--surface-2);color:var(--text)" onclick="openCreditTipsModal()">💡 8 Ways to Improve</button>
    </div>
    <p class="section-sub">Track your score and understand what's driving it.</p>

    <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:20px">
      <div class="card">
        <h2 style="margin-bottom:12px">My Credit Score</h2>
        <div style="display:flex;gap:12px;align-items:flex-end;margin-bottom:14px">
          <div class="form-group" style="flex:1">
            <label>Current score (300–850)</label>
            <input type="number" id="scoreInput" min="300" max="850" value="${score || ''}" placeholder="e.g. 680" />
          </div>
          <button class="btn btn-primary" onclick="saveScore()">Save</button>
        </div>
        ${score ? `
          <div class="score-gauge">
            <div class="score-number ${si.cls}" style="color:${si.color}">${score}</div>
            <div class="score-label" style="color:${si.color}">${si.label}</div>
          </div>
          <div class="score-range">
            <div class="score-range-seg poor"></div><div class="score-range-seg fair"></div>
            <div class="score-range-seg good"></div><div class="score-range-seg vgood"></div>
            <div class="score-range-seg excell"></div>
          </div>
          <div class="score-labels">
            <span>300</span><span>Poor</span><span>Fair</span><span>Good</span><span>V.Good</span><span>850</span>
          </div>
        ` : `<p style="font-size:0.85rem">Enter your score to see personalized guidance. Check Credit Karma or your bank app.</p>`}
      </div>

      <div class="card">
        <h2 style="margin-bottom:14px">Score Factors</h2>
        <div class="factor-list">
          ${factors.map(f => `
          <div class="factor-item" style="align-items:flex-start;gap:8px">
            <div style="flex:1;min-width:0">
              <div class="factor-name">${f.name}</div>
              <div style="font-size:0.75rem;color:${f.color};font-weight:600;margin-top:2px">${f.value}</div>
            </div>
            <div class="factor-weight" style="flex-shrink:0">${f.weight}%</div>
          </div>`).join('')}
        </div>
      </div>
    </div>

    ${revolving.length > 0 || installment.length > 0 ? `
    <div class="card" style="margin-bottom:16px">
      <div style="display:flex;align-items:baseline;gap:12px;margin-bottom:4px">
        <h2 style="margin:0">Amounts Owed Breakdown</h2>
        ${util !== null ? `<span style="font-size:0.85rem;color:${utilColor};font-weight:600">Revolving: ${util.toFixed(1)}%</span>` : ''}
      </div>
      <p style="font-size:0.83rem;color:var(--muted);margin-bottom:16px">Aim for revolving cards under 30% · Paying down installment loans improves your score over time</p>
      <div class="util-summary">
        ${revolving.map(d => {
          const u = (d.balance / d.limit) * 100;
          const barColor = u < 10 ? 'var(--accent)' : u < 30 ? 'var(--yellow)' : 'var(--red)';
          return `
          <div class="util-card">
            <div class="util-card-name">${d.name}</div>
            <div class="util-bar-wrap"><div class="util-bar" style="width:${Math.min(100,u)}%;background:${barColor}"></div></div>
            <div class="util-pct">${fmt(d.balance)} / ${fmt(d.limit)} · <strong style="color:${barColor}">${u.toFixed(1)}%</strong></div>
          </div>`;
        }).join('')}
        ${loanRows}
      </div>
    </div>
    ` : ''}
  `;
}

/* ── Debt modal ──────────────────────────────────────────── */
/* Personal loans can be added to the Budget Planner balance as income (the Budget Planner reads
   debt.proceeds = { include, amount, date } and keeps one matching deposit). */
let proceedsAmtTouched = false;
function updateProceedsUI() {
  const isLoan = document.getElementById('debtType').value === 'personal_loan';
  document.getElementById('dueDayRow').style.display = isLoan ? 'none' : '';
  document.getElementById('firstPayRow').style.display = isLoan ? '' : 'none';
  const on = document.getElementById('debtProceeds').checked;
  document.getElementById('proceedsRow').style.display = isLoan ? '' : 'none';
  document.getElementById('proceedsFields').style.display = isLoan && on ? '' : 'none';
  if (isLoan && on && !proceedsAmtTouched) {
    document.getElementById('debtProceedsAmt').value = document.getElementById('debtBalance').value;   // follows the loan amount until edited
  }
}

function openDebtModal(id) {
  const debt = id ? state.debts.find(d => d.id === id) : null;
  const modal = document.getElementById('debtModal');
  const form = document.getElementById('debtModalForm');

  document.getElementById('modalTitle').textContent = debt ? 'Edit Debt' : 'Add Debt';
  document.getElementById('debtId').value = debt ? debt.id : '';
  document.getElementById('debtName').value = debt ? debt.name : '';
  document.getElementById('debtType').value = debt ? debt.type : 'credit_card';
  document.getElementById('debtBalance').value = debt ? debt.balance : '';
  document.getElementById('debtLimit').value = debt ? (debt.limit || '') : '';
  document.getElementById('debtAPR').value = debt ? debt.apr : '';
  document.getElementById('debtMin').value = debt ? debt.minPayment : '';
  document.getElementById('debtDueDay').value = debt ? (debt.dueDay || '') : '';

  /* New personal loans default to "add to balance"; existing debts keep whatever they had (no retroactive income). */
  const pr = debt && debt.proceeds;
  document.getElementById('debtProceeds').checked = debt ? !!(pr && pr.include) : true;
  document.getElementById('debtProceedsAmt').value = pr && pr.amount ? pr.amount : (debt ? (debt.originalBalance || debt.balance || '') : '');
  document.getElementById('debtProceedsDate').value = pr && pr.date ? pr.date : todayISO();
  proceedsAmtTouched = !!debt;
  /* Personal loans get a calendar for the first payment (monthly after that). New loans default to a month from today. */
  const firstPay = document.getElementById('debtFirstPay');
  const inAMonth = new Date(); inAMonth.setMonth(inAMonth.getMonth() + 1);
  const iso = x => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  firstPay.value = debt ? (debt.firstPaymentDate || '') : iso(inAMonth);
  firstPay.min = debt ? '' : todayISO();
  updateProceedsUI();

  modal.style.display = 'flex';
  document.getElementById('debtName').focus();
}

function closeDebtModal() {
  document.getElementById('debtModal').style.display = 'none';
}

function saveDebt() {
  const id = document.getElementById('debtId').value;
  const name = document.getElementById('debtName').value.trim();
  const type = document.getElementById('debtType').value;
  const balance = parseFloat(document.getElementById('debtBalance').value) || 0;
  const limit = parseFloat(document.getElementById('debtLimit').value) || 0;
  const apr = parseFloat(document.getElementById('debtAPR').value) || 0;
  const minPayment = parseFloat(document.getElementById('debtMin').value) || 0;
  let dueDay = parseInt(document.getElementById('debtDueDay').value) || 0;
  const isLoanType = type === 'personal_loan';
  const firstPay = isLoanType ? document.getElementById('debtFirstPay').value : '';
  if (isLoanType && firstPay) dueDay = Number(firstPay.slice(8, 10));   // monthly on that day

  if (!name || balance < 0 || minPayment <= 0) {
    showToast('Please fill in name and minimum payment.');
    return;
  }

  if (isLoanType && !id && !firstPay) {
    showToast('Pick the date of the first payment.');
    return;
  }
  const addProceeds = type === 'personal_loan' && document.getElementById('debtProceeds').checked;
  const pAmt = parseFloat(document.getElementById('debtProceedsAmt').value) || 0;
  const pDate = document.getElementById('debtProceedsDate').value;
  if (addProceeds && (pAmt <= 0 || !pDate)) {
    showToast('Enter the amount and date you received the loan, or uncheck the box.');
    return;
  }

  if (id) {
    const idx = state.debts.findIndex(d => d.id === id);
    if (idx >= 0) {
      const old = state.debts[idx];
      const diff = Math.round((balance - old.balance) * 100) / 100;
      state.debts[idx] = { ...old, name, type, balance, limit, apr, minPayment, dueDay };
      if (isLoanType && firstPay) state.debts[idx].firstPaymentDate = firstPay;
      else if (!isLoanType) delete state.debts[idx].firstPaymentDate;
      if (addProceeds) state.debts[idx].proceeds = { include: true, amount: pAmt, date: pDate };
      else if (old.proceeds) state.debts[idx].proceeds = { ...old.proceeds, include: false };   // un-checked: Budget Planner removes its deposit
      if (diff !== 0) {
        state.debts[idx].adjustments = [...(old.adjustments || []), { date: todayISO(), amount: diff, note: 'Manual balance edit' }];
      }
    }
  } else {
    state.debts.push({ id: uid(), name, type, balance, limit, apr, minPayment, dueDay, originalBalance: balance,
      ...(isLoanType && firstPay ? { firstPaymentDate: firstPay } : {}),
      ...(addProceeds ? { proceeds: { include: true, amount: pAmt, date: pDate } } : {}) });
  }

  save();
  closeDebtModal();
  renderActiveTab();
  showToast(id ? 'Debt updated.' : 'Debt added.');
}

/* ── Update balances from a file ─────────────────────────────
   File: { "accounts": [ { "name", "balance", "minPayment"?, "limit"?, "asOf"? } ] }
   Nothing changes until the matches are reviewed and applied. */
let balanceRows = [];
const escapeHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function parseBalanceFile(text) {
  const list = JSON.parse(text).accounts;
  const money = v => typeof v === 'number' && isFinite(v) && v >= 0;
  if (!Array.isArray(list) || !list.length || !list.every(a => a && a.name && money(a.balance))) throw new Error('bad file');
  return list.map(a => ({ name: String(a.name), balance: a.balance, asOf: a.asOf ? String(a.asOf) : '',
    minPayment: money(a.minPayment) && a.minPayment > 0 ? a.minPayment : null, limit: money(a.limit) ? a.limit : 0 }));
}

/* Preselects a debt only when one is clearly the best match (same limit counts most, then shared words in the name). */
function matchBalanceRows(rows, debts) {
  const words = s => String(s).toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2 && !['card', 'bank', 'loan', 'credit'].includes(w));
  const score = (a, d) => (a.limit > 0 && (d.limit === a.limit || d.originalBalance === a.limit) ? 10 : 0)
    + words(a.name).filter(w => words(d.name).includes(w)).length;
  const pairs = [];
  rows.forEach((a, r) => debts.forEach(d => { const s = score(a, d); if (s > 0) pairs.push({ r, id: d.id, s }); }));
  const result = rows.map(() => '');
  const used = new Set();
  pairs.sort((x, y) => y.s - x.s).forEach(p => {
    if (result[p.r] || used.has(p.id)) return;
    if (pairs.some(q => q !== p && q.s === p.s && (q.r === p.r || q.id === p.id) && !used.has(q.id) && !result[q.r])) return;   // a tie: let the user choose
    result[p.r] = p.id; used.add(p.id);
  });
  return result;
}

function pickBalanceFile() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json,application/json';
  input.onchange = async () => {
    if (!input.files[0]) return;
    try { balanceRows = parseBalanceFile(await input.files[0].text()); }
    catch (e) { showToast('That file is not a balance update file.'); return; }
    openBalanceReview();
  };
  input.click();
}

function closeBalanceReview() { document.getElementById('balanceModal')?.remove(); }

function openBalanceReview() {
  closeBalanceReview();
  const matches = matchBalanceRows(balanceRows, state.debts);
  const el = document.createElement('div');
  el.id = 'balanceModal';
  el.className = 'modal-overlay';
  el.style.display = 'flex';
  el.innerHTML = `
    <div class="modal" style="max-height:90vh;overflow-y:auto">
      <div class="modal-header">
        <span class="modal-title">Review balance updates</span>
        <button class="btn-icon" onclick="closeBalanceReview()">✕</button>
      </div>
      ${balanceRows.map((a, i) => `
        <div class="form-group" style="margin-bottom:14px">
          <label>${escapeHtml(a.name)}: ${fmt(a.balance)}${a.minPayment ? ', min ' + fmt(a.minPayment) : ''}${a.asOf ? ' (as of ' + escapeHtml(a.asOf) + ')' : ''}</label>
          <select data-row="${i}">
            <option value="">Skip</option>
            ${state.debts.map(d => `<option value="${escapeHtml(d.id)}" ${matches[i] === d.id ? 'selected' : ''}>${escapeHtml(d.name)} (now ${fmt(d.balance)}, min ${fmt(d.minPayment)})</option>`).join('')}
          </select>
        </div>`).join('')}
      <div class="modal-footer">
        <button class="btn btn-ghost" onclick="closeBalanceReview()">Cancel</button>
        <button class="btn btn-primary" onclick="applyBalanceReview()">Apply</button>
      </div>
    </div>`;
  document.body.appendChild(el);
}

function applyBalanceReview() {
  const picks = [...document.querySelectorAll('#balanceModal select')].filter(s => s.value)
    .map(s => ({ row: balanceRows[s.dataset.row], id: s.value }));
  if (new Set(picks.map(p => p.id)).size !== picks.length) { showToast('The same debt is picked twice.'); return; }
  let changed = 0;
  picks.forEach(({ row, id }) => {
    const d = state.debts.find(x => x.id === id);
    if (!d) return;
    const diff = Math.round((row.balance - d.balance) * 100) / 100;
    const minChanged = row.minPayment && row.balance > 0 && row.minPayment !== d.minPayment;   // a paid-off debt keeps its minimum for the snowball
    if (diff === 0 && !minChanged) return;
    if (diff !== 0) d.adjustments = [...(d.adjustments || []), { date: todayISO(), amount: diff, note: 'Balance file update' }];
    d.balance = row.balance;
    if (minChanged) d.minPayment = row.minPayment;
    changed++;
  });
  if (changed) save();
  closeBalanceReview();
  renderActiveTab();
  showToast(changed ? `Updated ${changed} debt${changed > 1 ? 's' : ''}.` : 'Nothing to change.');
}

function deleteDebt(id) {
  if (!confirm('Delete this debt?')) return;
  state.debts = state.debts.filter(d => d.id !== id);
  save();
  renderActiveTab();
  showToast('Debt removed.');
}

/* ── Payment modal ───────────────────────────────────────── */
function openPaymentModal(id) {
  const debt = state.debts.find(d => d.id === id);
  if (!debt) return;
  document.getElementById('paymentDebtId').value = id;
  document.getElementById('paymentDebtName').textContent = debt.name;
  document.getElementById('paymentDebtBalance').textContent = 'Current balance: ' + fmt(debt.balance);
  document.getElementById('paymentAmount').value = debt.minPayment || '';
  document.getElementById('paymentDate').value = new Date().toISOString().slice(0, 10);
  document.getElementById('paymentNote').value = '';
  document.getElementById('paymentModal').style.display = 'flex';
  document.getElementById('paymentAmount').focus();
}

function closePaymentModal() {
  document.getElementById('paymentModal').style.display = 'none';
}

function savePayment() {
  const id = document.getElementById('paymentDebtId').value;
  const amount = parseFloat(document.getElementById('paymentAmount').value);
  const date = document.getElementById('paymentDate').value;
  const note = document.getElementById('paymentNote').value.trim();

  if (!amount || amount <= 0) { showToast('Enter a valid payment amount.'); return; }
  if (!date) { showToast('Enter a payment date.'); return; }

  const idx = state.debts.findIndex(d => d.id === id);
  if (idx < 0) return;

  const debt = state.debts[idx];
  const newBalance = Math.max(0, Math.round((debt.balance - amount) * 100) / 100);
  const payment = { date, amount };
  if (note) payment.note = note;

  state.debts[idx] = {
    ...debt,
    balance: newBalance,
    payments: [...(debt.payments || []), payment]
  };

  save();
  closePaymentModal();
  renderDebts();
  showToast(`Payment of ${fmt(amount)} recorded. New balance: ${fmt(newBalance)}`);
}


/* ── Charge modal (add to balance) ───────────────────────── */
function openChargeModal(id) {
  const debt = state.debts.find(d => d.id === id);
  if (!debt) return;
  document.getElementById('chargeDebtId').value = id;
  document.getElementById('chargeDebtName').textContent = debt.name;
  document.getElementById('chargeDebtBalance').textContent = 'Current balance: ' + fmt(debt.balance);
  document.getElementById('chargeAmount').value = '';
  document.getElementById('chargeDate').value = todayISO();
  document.getElementById('chargeNote').value = '';
  document.getElementById('chargeModal').style.display = 'flex';
  document.getElementById('chargeAmount').focus();
}
function closeChargeModal() { document.getElementById('chargeModal').style.display = 'none'; }

function saveCharge() {
  const id = document.getElementById('chargeDebtId').value;
  const amount = parseFloat(document.getElementById('chargeAmount').value);
  const date = document.getElementById('chargeDate').value;
  const note = document.getElementById('chargeNote').value.trim();
  if (!amount || amount <= 0) { showToast('Enter a valid amount to add.'); return; }
  if (!date) { showToast('Enter a date.'); return; }
  const idx = state.debts.findIndex(d => d.id === id);
  if (idx < 0) return;
  const debt = state.debts[idx];
  const newBalance = Math.round((debt.balance + amount) * 100) / 100;
  const charge = { date, amount };
  if (note) charge.note = note;
  state.debts[idx] = { ...debt, balance: newBalance, charges: [...(debt.charges || []), charge] };
  save();
  closeChargeModal();
  renderActiveTab();
  showToast(`Added ${fmt(amount)}. New balance: ${fmt(newBalance)}`);
}

/* ── History & statements ────────────────────────────────── */
let historyDebtId = 'all';
const KIND_LABEL = { payment: 'Payment', charge: 'Charge', adjust: 'Adjustment' };

function setHistoryDebt(id) { historyDebtId = id; renderHistory(); }

function deleteLedgerEntry(debtId, kind, idx) {
  if (!confirm('Delete this entry? The debt balance will be reversed accordingly.')) return;
  const di = state.debts.findIndex(d => d.id === debtId);
  if (di < 0) return;
  const debt = { ...state.debts[di] };
  const key = kind === 'payment' ? 'payments' : kind === 'charge' ? 'charges' : 'adjustments';
  const list = [...(debt[key] || [])];
  const entry = list[idx];
  if (!entry) return;
  const delta = kind === 'payment' ? -entry.amount : entry.amount;
  list.splice(idx, 1);
  debt[key] = list;
  debt.balance = Math.max(0, Math.round((debt.balance - delta) * 100) / 100);
  state.debts[di] = debt;
  save();
  renderHistory();
  showToast('Entry deleted, balance updated.');
}

function monthLabel(ym) {
  const [y, m] = ym.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' });
}

function renderHistory() {
  const pane = document.getElementById('pane-history');
  if (historyDebtId !== 'all' && !state.debts.some(d => d.id === historyDebtId)) historyDebtId = 'all';
  const debts = historyDebtId === 'all' ? state.debts : state.debts.filter(d => d.id === historyDebtId);
  const ledger = allLedger(historyDebtId);

  const header = `
    <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;margin-bottom:20px">
      <div>
        <h2 class="section-title">History &amp; Statements</h2>
        <p class="section-sub" style="margin:0">Every payment, new charge, and balance edit, with a monthly statement.</p>
      </div>
      <select onchange="setHistoryDebt(this.value)" style="max-width:260px">
        <option value="all">All Debts</option>
        ${state.debts.map(d => `<option value="${d.id}" ${d.id === historyDebtId ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}
      </select>
    </div>`;

  if (state.debts.length === 0 || ledger.length === 0) {
    pane.innerHTML = header + `<div class="empty-state"><div class="empty-icon">🧾</div><div class="empty-title">No activity yet</div><p>Payments, charges, and balance edits will show up here. Payments made in Budget Planner are recorded automatically.</p></div>`;
    return;
  }

  // Statements: one row per month from first activity through this month
  const months = [...new Set(ledger.map(e => e.date.slice(0, 7)))];
  const curYM = todayISO().slice(0, 7);
  if (!months.includes(curYM)) months.push(curYM);
  months.sort().reverse();

  const statements = months.map(ym => {
    const [y, m] = ym.split('-').map(Number);
    const end = ym + '-' + String(new Date(y, m, 0).getDate()).padStart(2, '0');
    const prevEnd = new Date(y, m - 1, 0);
    const start = prevEnd.getFullYear() + '-' + String(prevEnd.getMonth() + 1).padStart(2, '0') + '-' + String(prevEnd.getDate()).padStart(2, '0');
    const items = ledger.filter(e => e.date.startsWith(ym));
    const sum = k => items.filter(e => e.kind === k).reduce((s, e) => s + e.amount, 0);
    const adj = sum('adjust');
    return { ym, opening: balanceAsOf(debts, start), closing: balanceAsOf(debts, end), payments: sum('payment'), charges: sum('charge'), adj, count: items.length };
  });

  const stmtHtml = statements.map(s => `
    <tr>
      <td><strong>${monthLabel(s.ym)}</strong></td>
      <td>${fmt(s.opening)}</td>
      <td style="color:var(--green)">${s.payments > 0 ? '−' + fmt(s.payments) : '—'}</td>
      <td style="color:var(--red)">${s.charges > 0 ? '+' + fmt(s.charges) : '—'}</td>
      <td style="color:var(--muted)">${s.adj !== 0 ? (s.adj > 0 ? '+' : '−') + fmt(s.adj) : '—'}</td>
      <td><strong>${fmt(s.closing)}</strong></td>
    </tr>`).join('');

  const txHtml = ledger.map(e => {
    const isPay = e.kind === 'payment';
    const sign = e.delta < 0 ? '−' : '+';
    const color = isPay ? 'var(--green)' : e.kind === 'charge' ? 'var(--red)' : 'var(--muted)';
    const src = /^Budget Planner/.test(e.note) ? '<span style="font-size:0.7rem;background:var(--surface-2);padding:1px 6px;border-radius:99px;margin-left:6px">Budget Planner</span>' : '';
    return `
    <tr>
      <td>${esc(e.date)}</td>
      ${historyDebtId === 'all' ? `<td>${esc(e.debtName)}</td>` : ''}
      <td>${KIND_LABEL[e.kind]}${src}</td>
      <td style="color:var(--muted)">${esc(e.note.replace(/^Budget Planner( \(auto\))?$/, e.note.includes('auto') ? 'Auto-recorded' : ''))}</td>
      <td style="color:${color};text-align:right"><strong>${sign}${fmt(e.amount)}</strong></td>
      <td style="text-align:right"><button class="btn-icon danger" title="Delete entry" onclick="deleteLedgerEntry('${e.debtId}','${e.kind}',${e.idx})">🗑️</button></td>
    </tr>`;
  }).join('');

  pane.innerHTML = header + `
    <div class="card" style="margin-bottom:20px;overflow-x:auto">
      <h3 style="margin-bottom:12px">Monthly Statements</h3>
      <table class="data-table" style="width:100%">
        <thead><tr><th>Month</th><th>Opening</th><th>Payments</th><th>New Charges</th><th>Adjustments</th><th>Closing</th></tr></thead>
        <tbody>${stmtHtml}</tbody>
      </table>
      <p style="font-size:0.75rem;color:var(--muted);margin-top:10px">Interest isn't tracked automatically — if your lender adds interest, use ➕ Add to Balance so statements stay accurate.</p>
    </div>
    <div class="card" style="overflow-x:auto">
      <h3 style="margin-bottom:12px">Transactions</h3>
      <table class="data-table" style="width:100%">
        <thead><tr><th>Date</th>${historyDebtId === 'all' ? '<th>Debt</th>' : ''}<th>Type</th><th>Note</th><th style="text-align:right">Amount</th><th></th></tr></thead>
        <tbody>${txHtml}</tbody>
      </table>
    </div>`;
}


/* ── Actions ─────────────────────────────────────────────── */
function setStrategy(s) {
  state.strategy = s;
  save();
  renderStrategy();
}

function applyExtra() {
  const val = parseFloat(document.getElementById('extraPayInput').value) || 0;
  state.extraPayment = val;
  save();
  renderStrategy();
}

function saveScore() {
  const val = parseInt(document.getElementById('scoreInput').value) || null;
  state.creditScore = val;
  save();
  renderCredit();
  showToast('Score saved.');
}

/* ── Toast ───────────────────────────────────────────────── */
function showToast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('show'), 2800);
}

/* ── Init ────────────────────────────────────────────────── */
document.addEventListener('DOMContentLoaded', () => {
  load();
  switchTab('overview');

  // Close modals on overlay click
  document.getElementById('debtModal').addEventListener('click', (e) => {
    if (e.target === document.getElementById('debtModal')) closeDebtModal();
  });
  document.getElementById('paymentModal').addEventListener('click', (e) => {
    if (e.target === document.getElementById('paymentModal')) closePaymentModal();
  });
  document.getElementById('chargeModal').addEventListener('click', (e) => {
    if (e.target === document.getElementById('chargeModal')) closeChargeModal();
  });
});
