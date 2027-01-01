// Builds each holding from Schwab's positions file. No outside price or dividend lookups.

// Preferreds and baby bonds pay a fixed rate on par, whatever the market price.
// Par is $25 unless listed here.
const PAR_VALUES = { "GOOGN":50, "GOOGM":50, "WFC/PRL":1000 };

// Starting payouts, saved January 1, 2027. Schwab's own payments replace these as soon as
// the transactions file shows enough history. [amount per payment, schedule]
const SAVED = {
  APAM:[1.0075,"q_feb"], AVUV:[0.2843,"q_mar"], BIZD:[0.3838,"q_jan"], NEA:[0.0677,"monthly"],
  NVDA:[0.25,"q_mar"],   SYLD:[0.4208,"q_mar"], AVGO:[0.72,"q_mar"],   BGH:[0.1223,"monthly"],
  ECF:[0.22,"q_mar"],    GOOG:[0.22,"q_mar"],   HRZN:[0.06,"monthly"], IJR:[0.4777,"q_mar"],
  JFR:[0.078,"monthly"], LDP:[0.131,"monthly"], MPT:[0.05,"q_jan"],    O:[0.274,"monthly"],
  OCSL:[0.30,"q_mar"],   PFFA:[0.1725,"monthly"], PFLT:[0.08,"monthly"], PFXF:[0.0811,"monthly"],
  PRU:[1.40,"q_mar"],    UTF:[0.165,"monthly"], UTG:[0.21,"monthly"],  VO:[0.2799,"q_mar"],
};
const NO_DIVIDEND = new Set(["FDN","IBIT"]);
const MONEY_MARKET_RATE = 0.04; // assumed yearly yield

// Reads the rate from Schwab's description, e.g. "FIFTH THIRD B 4.95% PFDPFD SER K".
function couponPayment(ticker, name, price) {
  const m = (name||"").match(/(\d+(?:\.\d+)?)\s*%\s*PFD/i);
  if (!m) return null;
  const rate = +m[1], par = PAR_VALUES[ticker] || 25;
  if (!(rate > 0 && rate <= 15)) return null;
  if (price != null && price > par*1.5) return null; // par is probably not $25
  return rate/100*par/4;
}

// "DUE 05/15/29" means quarterly payments in Feb, May, Aug and Nov.
function couponSchedule(name) {
  const m = (name||"").match(/DUE\s+(\d\d)\/\d\d\/\d\d/i);
  return m ? ["q_mar","q_jan","q_feb"][+m[1]%3] : "q_mar";
}

function assetType(r, isCoupon) {
  const kind = (r.assetType||"").toUpperCase();
  if (isCoupon) return "preferred";
  if (/CASH|MONEY/.test(kind) || r.ticker==="SWVXX") return "cd";
  if (/\bREIT\b/i.test(r.name||"")) return "reit";
  if (/ETF|FUND/.test(kind) || (!kind && /\b(ETF|FUND)\b/i.test(r.name||""))) return "bond";
  return "stock";
}

// The payout FIC would use on its own, before transactions or manual edits.
export function autoPayout(r) {
  const ticker = r.ticker.toUpperCase(), price = r.price>0 ? r.price : null;
  const coupon = couponPayment(ticker, r.name, price);
  const out = { type:assetType(r, coupon!==null), missing:false, special:0, warning:null, lookupError:null, notes:"" };
  if (coupon!==null)           return { ...out, divPerShare:coupon, freqId:couponSchedule(r.name), source:"coupon" };
  if (out.type==="cd")         return { ...out, divPerShare:(price||1)*MONEY_MARKET_RATE/12, freqId:"monthly", source:"assumed" };
  if (NO_DIVIDEND.has(ticker)) return { ...out, divPerShare:0, freqId:"q_mar", source:"none" };
  if (SAVED[ticker])           return { ...out, divPerShare:SAVED[ticker][0], freqId:SAVED[ticker][1], source:"saved" };
  return { ...out, divPerShare:0, freqId:"q_mar", source:"missing", missing:true };
}
