// Reads Schwab's Transaction History CSV and works out what each holding really pays.
// Everything runs in the browser; the file is never sent anywhere.

const INCOME = /^(Pr Yr )?(Cash Div(idend)?|Qualified Dividend|Qual Div|Non-Qual(ified)? Div|Qual Div Reinvest|Div Reinvest|Reinvest Dividend|Bond Interest)$/;
const SPECIAL = /^Special /;
const SHARES_IN = /^(Buy|Reinvest Shares)$/;
const SHARES_OUT = /^(Sell|Full Redemption)$/;
const SHARES_ADJ = /^(Stock Split|Stock Merger|Reverse Split)$/; // quantity is already signed

// Old or alternate symbols in Schwab's history → the symbol in the positions file.
const RENAMED = { "MPW":"MPT", "DCOMP":"DCOM/PR" };

const DAY = 86400000;
const toNum = s => parseFloat(String(s||"0").replace(/[$,\s]/g,"")) || 0;
const median = a => { const s=[...a].sort((x,y)=>x-y), m=s.length>>1; return s.length%2?s[m]:(s[m-1]+s[m])/2; };

// Rows come from parseCSV. Dates may read "02/17/2026 as of 02/15/2026"; the first is the pay date.
export function readTransactions(rows) {
  return rows.map(r=>{
    const m = (r["Date"]||"").match(/^(\d\d)\/(\d\d)\/(\d{4})/);
    if (!m) return null;
    const sym = (r["Symbol"]||"").toUpperCase();
    return { time:Date.UTC(+m[3],m[1]-1,+m[2]), iso:`${m[3]}-${m[1]}-${m[2]}`, action:r["Action"]||"",
      symbol:RENAMED[sym]||sym, qty:toNum(r["Quantity"]), amount:toNum(r["Amount"]) };
  }).filter(Boolean).sort((a,b)=>b.time-a.time);
}

// Walks back from today's share count to find the per-share amount of each past payment.
function paymentHistory(shares, txns) {
  let bal = shares, split = 1;
  const pays = [], specials = [], trades = [];
  for (const t of txns) {
    if (SPECIAL.test(t.action)) { if (bal>0.001) specials.push({...t, per:t.amount/bal*split}); }
    else if (INCOME.test(t.action)) { if (bal>0.001 && t.amount>0) pays.push({...t, per:t.amount/bal*split}); }
    else if (SHARES_IN.test(t.action))  { bal -= t.qty; if (t.action==="Buy") trades.push(t.time); }
    else if (SHARES_OUT.test(t.action)) { bal += t.qty; trades.push(t.time); }
    else if (SHARES_ADJ.test(t.action)) {
      const before = bal - t.qty;
      if (/Split/.test(t.action) && before>0.001 && bal>0.001) split *= before/bal; else trades.push(t.time);
      bal = before;
    }
  }
  // Shares bought between the ex-dividend date and the pay date earn nothing, so the
  // per-share figure is only reliable when nothing traded in the 35 days before.
  pays.forEach(p=>{ p.clean = !trades.some(d=>d<=p.time && d>p.time-35*DAY); });
  return { pays, specials };
}

function paymentsPerYear(pays) {
  if (pays.length<2) return null;
  const gaps = pays.slice(0,6).slice(1).map((p,i)=>(pays[i].time-p.time)/DAY);
  const g = median(gaps);
  return g<45 ? 12 : g<135 ? 4 : g<240 ? 2 : 1;
}

function quarterId(pays) {
  const n = [0,0,0];
  pays.slice(0,4).forEach((p,i)=>{ n[new Date(p.time).getUTCMonth()%3] += 1+(i===0?0.5:0); });
  return ["q_jan","q_feb","q_mar"][n.indexOf(Math.max(...n))];
}

// Returns the fields to change on a holding, or null to leave it as it is.
export function incomeFromTransactions(h, allTxns) {
  if (h.ticker==="SWVXX" || h.source==="edited" || !(h.shares>0) || !allTxns.length) return null;
  const txns = allTxns.filter(t=>t.symbol===h.ticker.toUpperCase());
  const newest = allTxns[0].time;
  const { pays, specials } = paymentHistory(h.shares, txns);
  const recent = pays.filter(p=>p.time>newest-400*DAY);
  if (!recent.length || recent[0].time<newest-135*DAY) return null;

  const out = { lastPaymentDate:recent[0].iso };
  const perYear = paymentsPerYear(recent);

  // Separate one-time payouts: Schwab's "Special" rows, plus any payment at least double the
  // usual one (ECF's year-end payout is labeled as an ordinary dividend).
  const history = pays.filter(p=>p.time>newest-800*DAY);
  const usual = p => { const o=history.filter(x=>x!==p).map(x=>x.per); return o.length>=3 ? median(o) : null; };
  const isSpike = p => { const u=usual(p); return u!==null && p.per>=2*u; };
  const regular = history.filter(p=>!isSpike(p));
  const yearAgo = newest-365*DAY;
  const extra = specials.filter(s=>s.time>yearAgo).reduce((a,s)=>a+s.amount,0)
              + recent.filter(p=>isSpike(p)&&p.time>yearAgo).reduce((a,p)=>a+p.amount*(1-usual(p)/p.per),0);

  if (perYear===12) out.freqId = "monthly";
  else if (perYear===4 || (perYear===null && /^q_/.test(h.freqId))) out.freqId = quarterId(recent);

  // Fixed-rate preferreds: the coupon sets the amount; payments only set the months.
  if (h.source==="coupon") {
    const c = regular.find(p=>p.clean);
    if (c && Math.abs(c.per/h.divPerShare-1)>0.02) out.warning = `Schwab paid $${c.per.toFixed(4)}`;
    return out;
  }

  // Too little history to tell a steady payer from an uneven one: keep the saved figure.
  const n = perYear;
  const clean = regular.filter(p=>p.clean);
  if (!n || clean.length < 4) {
    // Nothing saved for a new holding, so start from its first payment and say so.
    if (h.missing && clean.length) return { ...out, divPerShare:clean[0].per, source:"schwab", missing:false,
      freqId:out.freqId||quarterId(recent), warning:`Only ${clean.length} payment${clean.length>1?"s":""} so far` };
    return out;
  }

  const sample = clean.slice(0,4).map(p=>p.per);
  const uneven = (n===4 && /\bETF\b/i.test(h.name||"")) || Math.max(...sample)/Math.min(...sample) > 1.4;
  if (uneven) {
    // ETFs and variable payers: one payment isn't typical, so average a full year.
    const year = regular.slice(0,n);
    if (year.length<n || year.some(p=>!p.clean)) return out;
    out.divPerShare = year.reduce((a,p)=>a+p.per,0)/n;
  } else {
    out.divPerShare = clean[0].per;
  }
  if (extra>0) out.special = extra; // saved figures may be averages that already include these
  out.source = "schwab"; out.missing = false;
  return out;
}
