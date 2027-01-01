// Estimates how each holding's income is taxed. The 1099-DIV has the final word.

export const TAX_GROUPS = {
  qualified: { label:"Qualified",      color:"#10b981" },
  ordinary:  { label:"Non-Qualified",  color:"#3b82f6" },
  reit:      { label:"199A / REIT",    color:"#f59e0b" },
  exempt:    { label:"Tax-Exempt",     color:"#06b6d4" },
  mixed:     { label:"Mixed / unsure", color:"#94a3b8" },
};

// Lenders (BDCs) and loan or bond funds: nearly all of their income is interest.
const INTEREST_PAYERS = new Set(["HRZN","OCSL","PFLT","BIZD","BGH","JFR","SWVXX",
  "ARCC","MAIN","HTGC","MRCC","OBDC","FSK","GBDC","TSLX","PNNT","PSEC","BXSL"]);
// Funds that pay a blend. Only the year-end 1099 gives the split.
const MIXED_FUNDS = new Set(["ECF","LDP","PFFA","PFXF","UTF","UTG","IJR","VO","AVUV","SYLD"]);
// Preferreds issued by REITs are taxed like REIT dividends, not as qualified.
const REIT_PREFERRED = /^RLJ[/-]/;

// Schwab marks most company dividends "Qualified" or "Non-Qualified"; funds just say "Cash Dividend".
function schwabLabel(ticker, txns) {
  const t = txns.find(x=>x.symbol===ticker && /^(Pr Yr )?(Qualified Dividend|Qual Div|Non-Qual)/.test(x.action));
  return !t ? null : /Non-Qual/.test(t.action) ? "ordinary" : "qualified";
}

export function taxGroup(h, txns) {
  const t = h.ticker.toUpperCase(), name = (h.name||"").toUpperCase();
  if (/\bREIT\b/.test(name) || REIT_PREFERRED.test(t)) return "reit";
  if (/\bMUNI/.test(name)) return "exempt";
  if (/%\s*PFD\s+DUE/.test(name)) return "ordinary";  // baby bonds (KKRT, PRS) pay interest
  if (/%\s*PFD/.test(name)) return "qualified";       // bank, insurance and company preferreds
  if (INTEREST_PAYERS.has(t)) return "ordinary";
  if (MIXED_FUNDS.has(t) || h.type==="bond") return "mixed";
  return schwabLabel(t, txns) || "mixed";
}

// rows: [{h, annual}] → groups with a total and their holdings, largest first
export function taxBreakdown(rows, txns) {
  const g = {};
  rows.filter(r=>r.annual>0).forEach(r=>{
    const k = taxGroup(r.h, txns);
    (g[k] = g[k] || { key:k, ...TAX_GROUPS[k], value:0, items:[] }).value += r.annual;
    g[k].items.push(r);
  });
  return Object.keys(TAX_GROUPS).filter(k=>g[k]).map(k=>({...g[k], items:g[k].items.sort((a,b)=>b.annual-a.annual)}));
}
