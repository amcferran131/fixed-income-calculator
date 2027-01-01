import { useState, useEffect, useRef } from "react";
import { readTransactions, incomeFromTransactions } from "./transactions.js";
import { taxBreakdown } from "./tax.js";
import { autoPayout } from "./payouts.js";
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, PieChart, Pie, Cell, AreaChart, Area, CartesianGrid } from "recharts";

// ── Constants ──────────────────────────────────────────────────────────────
const SEC_TYPES = {
  stock:     { label: "Equity Stock",    color: "#3b82f6", bg: "#3b82f615" },
  reit:      { label: "Other",           color: "#8b5cf6", bg: "#8b5cf615" },
  bond:      { label: "Fund / ETF",             color: "#06b6d4", bg: "#06b6d415" },
  preferred: { label: "Preferred Stock", color: "#10b981", bg: "#10b98115" },
  cd:        { label: "Other",           color: "#f59e0b", bg: "#f59e0b15" },
};

const FREQ = [
  { id:"monthly",    label:"Monthly",                     months:[1,2,3,4,5,6,7,8,9,10,11,12] },
  { id:"q_jan",      label:"Quarterly (Jan-Apr-Jul-Oct)",  months:[1,4,7,10] },
  { id:"q_feb",      label:"Quarterly (Feb-May-Aug-Nov)",  months:[2,5,8,11] },
  { id:"q_mar",      label:"Quarterly (Mar-Jun-Sep-Dec)",  months:[3,6,9,12] },
  { id:"semi_jan",   label:"Semi-Annual (Jan + Jul)",      months:[1,7] },
  { id:"semi_feb",   label:"Semi-Annual (Feb + Aug)",      months:[2,8] },
  { id:"semi_mar",   label:"Semi-Annual (Mar + Sep)",      months:[3,9] },
  { id:"semi_apr",   label:"Semi-Annual (Apr + Oct)",      months:[4,10] },
  { id:"semi_may",   label:"Semi-Annual (May + Nov)",      months:[5,11] },
  { id:"semi_jun",   label:"Semi-Annual (Jun + Dec)",      months:[6,12] },
  { id:"annual_jan", label:"Annual (January)",            months:[1] },
  { id:"annual_feb", label:"Annual (February)",           months:[2] },
  { id:"annual_mar", label:"Annual (March)",              months:[3] },
  { id:"annual_apr", label:"Annual (April)",              months:[4] },
  { id:"annual_may", label:"Annual (May)",                months:[5] },
  { id:"annual_jun", label:"Annual (June)",               months:[6] },
  { id:"annual_jul", label:"Annual (July)",               months:[7] },
  { id:"annual_aug", label:"Annual (August)",             months:[8] },
  { id:"annual_sep", label:"Annual (September)",          months:[9] },
  { id:"annual_oct", label:"Annual (October)",            months:[10] },
  { id:"annual_nov", label:"Annual (November)",           months:[11] },
  { id:"annual_dec", label:"Annual (December)",           months:[12] },
];

const MN = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

const fmt = (n, d=0) => n == null ? "--" :
  new Intl.NumberFormat("en-US",{style:"currency",currency:"USD",minimumFractionDigits:d,maximumFractionDigits:d}).format(n);

const fmtDate = s => { if(!s) return null; const p=s.split('-'); return MN[+p[1]-1]+' '+p[2]; };
const parseNum = s => parseFloat(String(s||"0").replace(/[$,%\s,"()]/g,"")) || 0;

// ── CSV Parsing ────────────────────────────────────────────────────────────
function splitLine(line) {
  const out = []; let cur = "", inQ = false;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') { inQ = !inQ; }
    else if (line[i] === "," && !inQ) { out.push(cur.trim()); cur = ""; }
    else { cur += line[i]; }
  }
  out.push(cur.trim());
  return out;
}

function parseCSV(text) {
  const lines = text.replace(/\r/g,"").split("\n").filter(l => l.trim());
  let hi = 0;
  for (let i = 0; i < Math.min(15, lines.length); i++) {
    const low = lines[i].replace(/"/g,"").toLowerCase();
    if (low.startsWith("symbol") || low.startsWith("ticker") || low.startsWith("instrument") || low.includes(",symbol,")) {
      hi = i; break;
    }
  }
  const headers = splitLine(lines[hi]).map(h => h.replace(/"/g,"").trim());
  const rows = [];
  for (let i = hi+1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const vals = splitLine(lines[i]);
    const row = {};
    headers.forEach((h,j) => { row[h] = (vals[j]||"").replace(/"/g,"").trim(); });
    const sym = row["Symbol"] || row["symbol"] || row["Ticker"] || "";
    if (!sym || sym === "--" || sym.toLowerCase().includes("total") || sym.toLowerCase().includes("cash")) continue;
    rows.push(row);
  }
  return rows;
}

function getShares(row) {
  const key = Object.keys(row).find(k => /qty|quantity|shares/i.test(k));
  return key ? row[key] : "0";
}

// Where each holding's payout figure came from
const SOURCES = { coupon:"Coupon", schwab:"Schwab paid", saved:"Saved 1/27", assumed:"Assumes 4%", edited:"Edited", yahoo:"Yahoo avg" };

// ── Saved data (this browser only) ─────────────────────────────────────────
const store = {
  get(k)   { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k,v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  clear()  { try { ["fic_v1","fic_txns_v1","fic_loaded_v1"].forEach(k=>localStorage.removeItem(k)); } catch {} },
};
const today = () => new Date().toLocaleDateString("en-US",{month:"short",day:"numeric",year:"numeric"});

// Yields at or above this are flagged for a second look
const HIGH_YIELD = 18;

// ── Calc helpers ───────────────────────────────────────────────────────────
function calcMonthly(holdings) {
  const t = Array(12).fill(0);
  holdings.forEach(h => {
    const f = FREQ.find(f=>f.id===h.freqId)||FREQ[0];
    f.months.forEach(m => { t[m-1] += (h.shares||0)*(h.divPerShare||0); });
  });
  return t;
}

function calcTypes(holdings) {
  const map = {};
  holdings.forEach(h => {
    const f = FREQ.find(f=>f.id===h.freqId)||FREQ[0];
    const a = (h.shares||0)*(h.divPerShare||0)*f.months.length;
    map[h.type] = (map[h.type]||0)+a;
  });
  return Object.entries(map).map(([type,value])=>({
    type,value,label:SEC_TYPES[type]?.label||type,color:SEC_TYPES[type]?.color
  })).filter(d=>d.value>0).sort((a,b)=>b.value-a.value);
}

// ══════════════════════════════════════════════════════════════════════════
// STEP 1 — Welcome / Upload
// ══════════════════════════════════════════════════════════════════════════
function StepUpload({onFile, fileRef}) {
  return (
    <div className="step-screen">
      <div className="step-badge">Step 1 of 3</div>
      <div className="fic-logo">FIC</div>
      <h1 className="fic-title">Fixed Income Calculator</h1>
      <p className="fic-sub">Upload your Schwab positions CSV to calculate your portfolio's dividend and interest income.</p>
      <button className="upload-btn" onClick={()=>fileRef.current&&fileRef.current.click()}>
        Upload Positions CSV →
      </button>
      <p className="privacy-note">Your data never leaves your browser. Nothing is stored on any server.</p>
      <div style={{width:"100%",maxWidth:420,marginTop:20,display:"flex",flexDirection:"column",gap:0}}>
        <div className="step-card step-card-dim">
          <div className="step-num step-num-dim">2</div>
          <div><strong>Confirm Dividends</strong><span>Payouts come from coupons and your Schwab payments</span></div>
        </div>
        <div className="step-card step-card-dim">
          <div className="step-num step-num-dim">3</div>
          <div><strong>View Income</strong><span>See your full annual income dashboard</span></div>
        </div>
      </div>
    </div>
  );
}

// ══════════════════════════════════════════════════════════════════════════
// STEP 1b — Import Preview Modal
// ══════════════════════════════════════════════════════════════════════════
function ImportModal({rows, onConfirm, onClose}) {
  const [sel, setSel] = useState(rows.map(r=>({...r,_on:true})));
  const tog = i => setSel(p=>p.map(r=>r._idx===i?{...r,_on:!r._on}:r));
  const inc = sel.filter(r=>r._on);
  return (
    <div className="overlay" onClick={e=>e.target===e.currentTarget&&onClose()}>
      <div className="mbox" style={{maxWidth:580}}>
        <div className="mhdr"><h3>Review Positions — {inc.length} selected</h3><button className="xbtn" onClick={onClose}>✕</button></div>
        <p style={{fontSize:12,color:"#64748b",marginBottom:12}}>Uncheck any positions to exclude. All others will be loaded with Schwab's prices.</p>
        <div style={{maxHeight:340,overflowY:"auto",border:"1px solid #e2e8f0",borderRadius:8,marginBottom:16}}>
          <table style={{width:"100%",borderCollapse:"collapse",fontSize:12}}>
            <thead><tr style={{background:"#f8fafc",position:"sticky",top:0}}>
              <th style={{padding:"8px 10px",textAlign:"left",borderBottom:"1px solid #e2e8f0",fontFamily:"monospace",fontSize:10,textTransform:"uppercase"}}></th>
              <th style={{padding:"8px 10px",textAlign:"left",borderBottom:"1px solid #e2e8f0",fontFamily:"monospace",fontSize:10,textTransform:"uppercase"}}>Ticker</th>
              <th style={{padding:"8px 10px",textAlign:"left",borderBottom:"1px solid #e2e8f0",fontFamily:"monospace",fontSize:10,textTransform:"uppercase"}}>Name</th>
              <th style={{padding:"8px 10px",textAlign:"right",borderBottom:"1px solid #e2e8f0",fontFamily:"monospace",fontSize:10,textTransform:"uppercase"}}>Shares</th>
            </tr></thead>
            <tbody>
              {sel.map(r=>(
                <tr key={r._idx} style={{opacity:r._on?1:0.35,borderBottom:"1px solid #f1f5f9"}}>
                  <td style={{padding:"7px 10px"}}><input type="checkbox" checked={r._on} onChange={()=>tog(r._idx)}/></td>
                  <td style={{padding:"7px 10px",fontFamily:"monospace",fontWeight:600}}>{r.ticker}</td>
                  <td style={{padding:"7px 10px",color:"#64748b",maxWidth:200,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{r.name}</td>
                  <td style={{padding:"7px 10px",fontFamily:"monospace",textAlign:"right"}}>{r.shares}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mftr">
          <button className="cbtn" onClick={onClose}>Cancel</button>
          <button className="sbtn" onClick={()=>onConfirm(inc)}>
            Confirm {inc.length} Positions — Load →
          </button>
        </div>
      </div>
    </div>
  );
}

// ══════════════════════════════════════════════════════════════════════════
// STEP 3b — All Clear (no problems)
// ══════════════════════════════════════════════════════════════════════════
function StepAllClear({count, onGoToDashboard}) {
  return (
    <div className="step-screen">
      <div className="step-badge">Step 3 of 3</div>
      <div style={{fontSize:72,marginBottom:8,animation:"popIn .4s ease"}}>✅</div>
      <h1 className="fic-title" style={{color:"#10b981"}}>All Positions Ready</h1>
      <p className="fic-sub">{count} positions loaded. Your income data is ready.</p>

      <div className="step-card step-card-done">
        <div className="step-num step-num-done">✓</div>
        <div><strong>CSV Uploaded</strong><span>{count} positions imported</span></div>
      </div>
      <div className="step-card step-card-done">
        <div className="step-num step-num-done">✓</div>
        <div><strong>Dividends Confirmed</strong><span>Every position has a payout</span></div>
      </div>
      <button className="upload-btn" style={{background:"#10b981",fontSize:17,padding:"16px 40px",marginTop:8,animation:"popIn .5s ease .1s both"}} onClick={onGoToDashboard}>
        View Income Dashboard →
      </button>
    </div>
  );
}

// ══════════════════════════════════════════════════════════════════════════
// Payment Schedule
// ══════════════════════════════════════════════════════════════════════════
function PaymentSchedule({holdings}) {
  const now = new Date();
  const thisM = now.getMonth();
  const nextM = (thisM+1)%12;
  const payersFor = mi =>
    holdings
      .filter(h=>{const f=FREQ.find(f=>f.id===h.freqId);return f?.months.includes(mi+1)&&h.divPerShare>0;})
      .map(h=>({...h,amount:h.shares*h.divPerShare,estDay:h.lastPaymentDate?+h.lastPaymentDate.split('-')[2]:null}))
      .sort((a,b)=>{
        if(a.estDay!==null&&b.estDay!==null)return a.estDay-b.estDay;
        if(a.estDay!==null)return -1;
        if(b.estDay!==null)return 1;
        return b.amount-a.amount;
      });

  function MonthCard({label,mi,accent}) {
    const list=payersFor(mi);
    const total=list.reduce((s,h)=>s+h.amount,0);
    return (
      <div className="card" style={accent?{borderColor:"#3b82f6",borderWidth:2}:{}}>
        <div className="chdr">
          <span className="ctit" style={accent?{color:"#3b82f6"}:{}}>{label}</span>
          {list.length>0&&<span style={{fontFamily:"'DM Mono',monospace",fontSize:14,fontWeight:500,color:"#10b981"}}>{fmt(total)}</span>}
        </div>
        {list.length===0
          ?<div style={{textAlign:"center",color:"#94a3b8",fontSize:12,padding:"20px 0"}}>No payments this month</div>
          :<table className="tbl">
            <thead><tr><th>Ticker</th><th>Name</th><th>Type</th><th>Est. Date</th><th style={{textAlign:"right"}}>Amount</th></tr></thead>
            <tbody>
              {list.map(h=>{
                const ti=SEC_TYPES[h.type];
                const estDate=h.estDay?`${MN[mi]}/${String(h.estDay).padStart(2,"0")}`:"--";
                return(
                  <tr key={h.id}>
                    <td><div style={{display:"flex",alignItems:"center",gap:5}}><span style={{width:6,height:6,borderRadius:"50%",background:ti?.color,display:"inline-block",flexShrink:0}}/><span style={{fontFamily:"monospace",fontWeight:600,fontSize:11}}>{h.ticker}</span></div></td>
                    <td><div style={{fontSize:10,color:"#64748b",maxWidth:220,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{h.name}</div></td>
                    <td><span style={{background:ti?.bg,color:ti?.color,fontFamily:"monospace",fontSize:9,padding:"2px 6px",borderRadius:20}}>{ti?.label}</span></td>
                    <td style={{fontFamily:"monospace",fontSize:11,color:"#64748b"}}>{estDate}</td>
                    <td style={{fontFamily:"monospace",fontSize:11,color:"#10b981",textAlign:"right"}}>{fmt(h.amount)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        }
      </div>
    );
  }

  return (
    <div style={{display:"flex",flexDirection:"column",gap:14}}>
      <MonthCard label={`This Month — ${MN[thisM]} ${now.getFullYear()}`} mi={thisM} accent={true}/>
      <MonthCard label={`Next Month — ${MN[nextM]} ${nextM<thisM?now.getFullYear()+1:now.getFullYear()}`} mi={nextM} accent={false}/>
      <div className="card">
        <div className="chdr"><span className="ctit">Full Year Payment Schedule</span><span className="cbdg">Estimated dates based on last known payment</span></div>
        <div style={{display:"flex",flexDirection:"column",gap:20}}>
          {MN.map((m,i)=>{
            const list=payersFor(i);
            const total=list.reduce((s,h)=>s+h.amount,0);
            const isCur=i===thisM;
            return(
              <div key={m}>
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"baseline",paddingBottom:6,marginBottom:8,borderBottom:`2px solid ${isCur?"#bfdbfe":"#f1f5f9"}`}}>
                  <span style={{fontFamily:"'DM Mono',monospace",fontWeight:700,fontSize:12,color:isCur?"#3b82f6":"#1e293b"}}>{m}{isCur?" ← now":""}</span>
                  {list.length>0
                    ?<span style={{fontFamily:"'DM Mono',monospace",fontSize:11,color:"#10b981"}}>{fmt(total)} · {list.length} payer{list.length!==1?"s":""}</span>
                    :<span style={{fontFamily:"'DM Mono',monospace",fontSize:10,color:"#cbd5e1"}}>no payments</span>
                  }
                </div>
                {list.length>0&&(
                  <div style={{display:"flex",flexDirection:"column",gap:5}}>
                    {list.map(h=>{
                      const ti=SEC_TYPES[h.type];
                      const estDate=h.estDay?`${m}/${String(h.estDay).padStart(2,"0")}`:"--";
                      return(
                        <div key={h.id} style={{display:"flex",alignItems:"center",gap:10,padding:"5px 8px",background:isCur?"#eff6ff":"#f8fafc",borderRadius:6,border:`1px solid ${isCur?"#bfdbfe":"#f1f5f9"}`}}>
                          <span style={{width:6,height:6,borderRadius:"50%",background:ti?.color,flexShrink:0}}/>
                          <span style={{fontFamily:"monospace",fontWeight:600,fontSize:11,width:64,flexShrink:0}}>{h.ticker}</span>
                          <span style={{flex:1,fontSize:10,color:"#64748b",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{h.name}</span>
                          <span style={{fontFamily:"monospace",fontSize:10,color:"#94a3b8",width:52,flexShrink:0,textAlign:"right"}}>{estDate}</span>
                          <span style={{fontFamily:"monospace",fontSize:11,color:"#10b981",width:68,textAlign:"right",flexShrink:0}}>{fmt(h.amount)}</span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ══════════════════════════════════════════════════════════════════════════
// HoldingModal
// ══════════════════════════════════════════════════════════════════════════
function HoldingModal({holding, onSave, onClose}) {
  const [f, setF] = useState(holding||{ticker:"",name:"",type:"stock",shares:"",divPerShare:"",freqId:"q_mar",notes:""});
  const s = (k,v) => setF(p=>({...p,[k]:v}));
  // Drop any typed-in payout and go back to the coupon, Schwab payments or saved figure
  const auto = () => setF(p=>({...p,...autoPayout({...p,price:+p.price||null})}));
  const valid = f.ticker && +f.shares >= 0 && +f.divPerShare >= 0;
  const prev = +f.shares * +f.divPerShare * (FREQ.find(x=>x.id===f.freqId)?.months.length||12);
  return (
    <div className="overlay" onClick={e=>e.target===e.currentTarget&&onClose()}>
      <div className="mbox">
        <div className="mhdr"><h3>{holding?"Edit Holding":"Add Holding"}</h3><button className="xbtn" onClick={onClose}>✕</button></div>
        <div className="lrow">
          <input className="inp tkr" placeholder="TICKER" value={f.ticker} onChange={e=>s("ticker",e.target.value.toUpperCase())}/>
          <button className="aibtn" onClick={auto} disabled={!f.ticker}>Use automatic</button>
        </div>
        <div className="fgrid">
          <div className="fi full"><label>Security Name</label><input className="inp" value={f.name} onChange={e=>s("name",e.target.value)}/></div>
          <div className="fi"><label>Type</label>
            <select className="inp" value={f.type} onChange={e=>s("type",e.target.value)}>
              {Object.entries(SEC_TYPES).map(([k,v])=><option key={k} value={k}>{v.label}</option>)}
            </select>
          </div>
          <div className="fi"><label>Shares</label><input className="inp" type="number" min="0" step="0.01" value={f.shares} onChange={e=>s("shares",e.target.value)}/></div>
          <div className="fi"><label>Div per Payment ($)</label><input className="inp" type="number" min="0" step="0.0001" value={f.divPerShare} onChange={e=>setF(p=>({...p,divPerShare:e.target.value,source:"edited"}))}/></div>
          <div className="fi"><label>Frequency</label>
            <select className="inp" value={f.freqId} onChange={e=>setF(p=>({...p,freqId:e.target.value,source:"edited"}))}>
              {FREQ.map(x=><option key={x.id} value={x.id}>{x.label}</option>)}
            </select>
          </div>
          <div className="fi full"><label>Price ($)</label><input className="inp" type="number" min="0" step="0.01" value={f.price??""} onChange={e=>s("price",e.target.value)}/></div>
          <div className="fi full"><label>Notes</label><input className="inp" value={f.notes||""} onChange={e=>s("notes",e.target.value)}/></div>
        </div>
        {+f.shares>0&&+f.divPerShare>0&&<div className="prev">Annual: <strong>{fmt(prev)}</strong></div>}
        <div className="mftr">
          <button className="cbtn" onClick={onClose}>Cancel</button>
          <button className="sbtn" disabled={!valid} onClick={()=>onSave({...f,shares:+f.shares,divPerShare:+f.divPerShare,price:+f.price||null,id:holding?.id||Date.now()})}>
            {holding?"Save Changes":"Add Holding"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ══════════════════════════════════════════════════════════════════════════
// MAIN APP
// ══════════════════════════════════════════════════════════════════════════
export default function App() {
  // appState: "upload" | "allclear" | "dashboard"
  const [appState, setAppState]   = useState("upload");
  const [holdings, setHoldings]   = useState([]);
  const [view, setView]           = useState("dashboard");
  const [modal, setModal]         = useState(null);
  const [impModal, setImpModal]   = useState(null);
  const [active, setActive]       = useState(null);
  const [rdy, setRdy]             = useState(false);
  const [bulkStatus, setBulkStatus]   = useState("");
  const fileRef = useRef();
  const txnRef  = useRef();
  const txns    = useRef([]);
  const [taxOpen, setTaxOpen] = useState(null);
  const [loaded, setLoaded] = useState(""); // when Schwab wrote the positions file

  // Reload whatever was saved last time
  useEffect(()=>{
    const saved = store.get("fic_v1");
    txns.current = store.get("fic_txns_v1") || [];
    setLoaded(store.get("fic_loaded_v1") || "");
    if (Array.isArray(saved) && saved.length>0) { setHoldings(saved); setAppState("dashboard"); }
    setRdy(true);
  },[]);

  useEffect(()=>{ if(rdy && holdings.length) store.set("fic_v1",holdings); },[holdings,rdy]);

  const resetAll = () => {
    if (!window.confirm("Clear all holdings, transactions and edits saved in this browser?")) return;
    store.clear(); txns.current=[]; setLoaded(""); setHoldings([]); setAppState("upload");
  };

  // Use what Schwab actually paid, where the transactions file shows it
  const withTransactions = list => !txns.current.length ? list
    : list.map(h=>({...h,special:0,warning:null,...(incomeFromTransactions(h,txns.current)||{})}));

  const loadTransactions = rows => {
    txns.current = readTransactions(rows);
    store.set("fic_txns_v1", txns.current);
    const updated = withTransactions(holdings);
    setHoldings(updated);
    const n = updated.filter(h=>h.source==="schwab").length;
    setBulkStatus("Schwab payments through "+fmtDate(txns.current[0].iso)+" — "+n+" holdings updated");
    setTimeout(()=>setBulkStatus(""),12000);
  };

  const handleFile = e => {
    const file = e.target.files[0]; if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => {
      try {
        const isTxn = /^\W*Date\W+Action\W/i.test(ev.target.result);
        const rows = parseCSV(ev.target.result);
        if (isTxn) {
          if (!holdings.length) { alert("That is the Schwab transactions file. Upload your portfolio (positions) CSV first, then import transactions from the dashboard."); return; }
          loadTransactions(rows); return;
        }
        if (e.target===txnRef.current) { alert("That is not a Schwab transactions file. In Schwab, use Transaction History, then Export as CSV."); return; }
        const mapped = rows.map((r,i)=>({
          _idx:i,
          ticker:(r["Symbol"]||r["symbol"]||r["Ticker"]||"").replace(/\s/g,"").toUpperCase(),
          name:(r["Description"]||r["description"]||r["Name"]||r["Investment Name"]||"").trim(),
          shares:parseNum(getShares(r)),
          price:parseNum(r["Price"])||null,
          assetType:r["Asset Type"]||"",
        })).filter(r=>r.ticker&&r.ticker.length>=1&&r.ticker.length<=12&&r.shares>0);
        if (mapped.length===0){alert("No positions found. Please use a CSV positions export from your brokerage.");return;}
        const asOf = ev.target.result.match(/as of .*?(\d{4})\/(\d\d)\/(\d\d)/i);
        mapped.asOf = asOf ? MN[+asOf[2]-1]+" "+(+asOf[3])+", "+asOf[1] : today();
        setImpModal(mapped);
      } catch(err){alert("Could not read file: "+err.message);}
    };
    reader.readAsText(file);
    e.target.value="";
  };

  const confirmImport = rows => {
    // Keep figures typed in by hand when a fresh positions file is loaded
    const edits = {};
    holdings.filter(h=>h.source==="edited").forEach(h=>{ edits[h.ticker]={divPerShare:h.divPerShare,freqId:h.freqId,source:"edited",missing:false}; });
    const next = withTransactions(rows.map((r,i)=>({
      id:Date.now()+i, ticker:r.ticker, name:r.name||r.ticker, shares:r.shares, price:r.price, assetType:r.assetType,
      ...autoPayout(r), ...edits[r.ticker],
    })));
    setHoldings(next);
    setLoaded(impModal.asOf); store.set("fic_loaded_v1", impModal.asOf);
    setImpModal(null); setView("dashboard");
    setAppState(next.some(h=>h.missing) ? "dashboard" : "allclear");
  };

  const saveH  = h0 => {const [h]=withTransactions([{...h0,missing:h0.missing&&!(h0.divPerShare>0)}]);setHoldings(p=>modal?.id?p.map(x=>x.id===h.id?h:x):[...p,h]);setModal(null);};
  const delH   = id => setHoldings(p=>p.filter(h=>h.id!==id));
  const updS   = (id,v) => setHoldings(p=>p.map(h=>h.id===id?{...h,shares:Math.max(0,+v||0)}:h));

  const mo = calcMonthly(holdings);
  const types = calcTypes(holdings);
  const taxes = taxBreakdown(holdings.map(h=>({h,annual:(h.shares||0)*(h.divPerShare||0)*((FREQ.find(f=>f.id===h.freqId)||FREQ[0]).months.length)})), txns.current);
  const ann = mo.reduce((a,b)=>a+b,0);
  const avg = ann/12;
  const mx  = Math.max(...mo,1);
  const bst = mo.indexOf(Math.max(...mo));
  const nowM = new Date().getMonth();
  const missing = holdings.filter(h=>h.missing).length;
  const mktVal = holdings.reduce((a,h)=>a+(h.price||0)*h.shares,0);
  const barD = MN.map((m,i)=>({month:m,income:+mo[i].toFixed(2)}));
  const cumD = MN.map((m,i)=>({month:m,actual:+mo.slice(0,i+1).reduce((a,b)=>a+b,0).toFixed(2)}));
  const payers = mi => holdings.filter(h=>{const f=FREQ.find(f=>f.id===h.freqId);return f?.months.includes(mi+1)&&h.divPerShare>0;});

  if (!rdy) return <div style={{minHeight:"100vh",background:"#f1f5f9"}}/>;

  // ── Route by appState ──
  if (appState==="upload") return (
    <>
      <style>{CSS}</style>
      <input ref={fileRef} type="file" accept=".csv" style={{display:"none"}} onChange={handleFile}/>
      <StepUpload onFile={handleFile} fileRef={fileRef}/>
      {impModal&&<ImportModal rows={impModal} onConfirm={confirmImport} onClose={()=>setImpModal(null)}/>}
    </>
  );

  if (appState==="allclear") return (
    <>
      <style>{CSS}</style>
      <StepAllClear count={holdings.length} onGoToDashboard={()=>{setView("dashboard");setAppState("dashboard");}}/>
    </>
  );

  // ── Dashboard ──
  return (
    <>
      <style>{CSS}</style>
      <input ref={fileRef} type="file" accept=".csv" style={{display:"none"}} onChange={handleFile}/>
      <input ref={txnRef} type="file" accept=".csv" style={{display:"none"}} onChange={handleFile}/>
      <div className="app">

        <header className="hdr">
          <div className="hleft">
            <div className="logo">FIC</div>
            <div>
              <div className="title">Fixed Income Calculator</div>
              <div className="sub">{holdings.length} positions{loaded&&" — prices from "+loaded}</div>
            </div>
            <div className="navtabs">
              <button className={"ntab"+(view==="dashboard"?" active":"")} onClick={()=>setView("dashboard")}>Dashboard</button>
              <button className={"ntab"+(view==="schedule"?" active":"")} onClick={()=>setView("schedule")}>Payment Schedule</button>
            </div>
          </div>
          <div className="hright">
            {missing>0&&<span className="bstat" style={{color:"#b45309",background:"#fffbeb",borderColor:"#fcd34d"}}>{missing} need{missing===1?"s":""} a payout</span>}
            {bulkStatus&&<span className="bstat">{bulkStatus}</span>}
            <button className="ibtn" onClick={()=>fileRef.current&&fileRef.current.click()}>Import Positions</button>
            <button className="ibtn" onClick={()=>txnRef.current&&txnRef.current.click()}>Import Transactions</button>
            <button className="abtn" onClick={()=>setModal("add")}>+ Add</button>
            <button className="rbtn" onClick={resetAll}>Reset</button>
          </div>
        </header>

        {view==="schedule"&&<PaymentSchedule holdings={holdings}/>}


        {view==="dashboard"&&<>
          <div className="kpis">
            {[
              {l:"Annual Income", v:fmt(ann),        s:"projected",       c:"#1e293b"},
              {l:"Monthly Avg",   v:fmt(avg),        s:"per month",       c:"#1e293b"},
              {l:"Best Month",    v:MN[bst],         s:fmt(Math.max(...mo))+" est", c:"#8b5cf6"},
              {l:"Holdings",      v:holdings.length, s:"positions",       c:"#1e293b"},
              {l:"Market Value",  v:mktVal>0?fmt(mktVal):"--", s:"at Schwab's prices", c:"#1e293b"},
            ].map((k,i)=>(
              <div key={i} className="kpi">
                <div className="klbl">{k.l}</div>
                <div className="kval" style={{color:k.c}}>{k.v}</div>
                <div className="ksub">{k.s}</div>
              </div>
            ))}
          </div>

          <div className="card">
            <div className="chdr"><span className="ctit">Monthly Income Forecast</span><span className="cbdg">Click a bar to see payers</span></div>
            <ResponsiveContainer width="100%" height={220}>
              <BarChart data={barD} margin={{top:8,right:16,left:8,bottom:0}}
                onClick={d=>d?.activeTooltipIndex!=null&&setActive(active===d.activeTooltipIndex?null:d.activeTooltipIndex)}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false}/>
                <XAxis dataKey="month" tick={{fill:"#94a3b8",fontSize:11}} axisLine={false} tickLine={false}/>
                <YAxis tick={{fill:"#94a3b8",fontSize:10}} axisLine={false} tickLine={false} tickFormatter={v=>"$"+(v>=1000?(v/1000).toFixed(1)+"k":v)}/>
                <Tooltip contentStyle={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:8,fontFamily:"monospace"}} formatter={v=>[fmt(v),"Income"]} cursor={{fill:"#3b82f608"}}/>
                <Bar dataKey="income" radius={[4,4,0,0]}>
                  {barD.map((_,i)=><Cell key={i} fill={i===active?"#3b82f6":i===nowM?"#10b98166":"#3b82f633"} stroke={i===active?"#3b82f6":"transparent"}/>)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
            <div className="hint">Monthly average: {fmt(avg)} | Blue = selected | Green = current month</div>
            {active!==null&&(
              <div className="mdet">
                <div className="mdhdr"><strong>{MN[active]} — {payers(active).length} payers</strong><span style={{color:"#3b82f6",fontFamily:"monospace"}}>{fmt(mo[active])}</span></div>
                <div className="chips">
                  {payers(active).sort((a,b)=>(b.shares*b.divPerShare)-(a.shares*a.divPerShare)).map(h=>(
                    <div key={h.id} className="chip">
                      <span style={{width:6,height:6,borderRadius:"50%",background:SEC_TYPES[h.type]?.color,display:"inline-block"}}/>
                      <span style={{fontFamily:"monospace",fontWeight:600,fontSize:11}}>{h.ticker}</span>
                      <span style={{fontFamily:"monospace",fontSize:10,color:"#10b981"}}>{fmt(h.shares*h.divPerShare)}</span>
                      {h.lastPaymentDate&&<span style={{fontFamily:"monospace",fontSize:9,color:"#94a3b8"}}>est.{fmtDate(h.lastPaymentDate)}</span>}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="midrow">
            <div className="card">
              <div className="chdr"><span className="ctit">Holdings</span><span className="cbdg">{holdings.length} positions — edit shares inline</span></div>
              <div style={{overflowX:"auto"}}>
                <table className="tbl">
                  <thead><tr><th>Ticker</th><th>Name</th><th>Type</th><th>Shares</th><th>Price</th><th>Mkt Value</th><th>Div/Pmt</th><th>Frequency</th><th>Annual</th><th>Yield</th><th></th></tr></thead>
                  <tbody>
                    {holdings.map(h=>{
                      const fr=FREQ.find(f=>f.id===h.freqId);
                      const an=h.shares*h.divPerShare*(fr?.months.length||12);
                      const ti=SEC_TYPES[h.type];
                      const hasErr=!!h.missing;
                      const mv=h.price!=null?h.price*h.shares:null;
                      const yl=an>0&&mv>0?an/mv*100:0;
                      return(
                        <tr key={h.id} style={{background:hasErr?"#fffbeb":""}}>
                          <td><div style={{display:"flex",alignItems:"center",gap:5}}>
                            <span style={{width:6,height:6,borderRadius:"50%",background:hasErr?"#ef4444":ti?.color,display:"inline-block",flexShrink:0}}/>
                            <span style={{fontFamily:"monospace",fontWeight:600,fontSize:11}}>{h.ticker}
                              {hasErr&&<span style={{color:"#ef4444",fontSize:9,marginLeft:2}}>✕</span>}
                            </span>
                          </div></td>
                          <td><div className="nm">{h.name}</div></td>
                          <td><span style={{background:ti?.bg,color:ti?.color,fontFamily:"monospace",fontSize:9,padding:"2px 6px",borderRadius:20}}>{ti?.label}</span></td>
                          <td><input className="sinp" type="number" min="0" step="0.01" value={h.shares} onChange={e=>updS(h.id,e.target.value)}/></td>
                          <td style={{fontFamily:"monospace",fontSize:10,color:"#64748b"}}>{h.price!=null?fmt(h.price,2):"--"}</td>
                          <td style={{fontFamily:"monospace",fontSize:10}}>{mv!=null?fmt(mv):"--"}</td>
                          <td style={{fontFamily:"monospace",fontSize:10}}>{h.divPerShare>0?fmt(h.divPerShare,4):"--"}</td>
                          <td style={{fontSize:9,color:"#64748b",whiteSpace:"nowrap"}}>{fr?.label.split(" (")[0]}
                            <div style={{fontFamily:"monospace",fontSize:8,color:h.warning?"#d97706":h.source==="schwab"?"#10b981":"#94a3b8"}}>{h.warning||SOURCES[h.source]||""}</div></td>
                          <td style={{fontFamily:"monospace",fontSize:10,color:an>0?"#10b981":hasErr?"#ef4444":"#94a3b8"}}>
                            {an>0?fmt(an):hasErr?"Enter payout":"No Dividend"}
                            {h.special>0&&<div style={{fontSize:8,color:"#d97706",whiteSpace:"nowrap"}}>+{fmt(h.special)} special</div>}
                          </td>
                          <td style={{fontFamily:"monospace",fontSize:10,color:yl>=HIGH_YIELD?"#d97706":"#64748b",fontWeight:yl>=HIGH_YIELD?700:400}}>
                            {yl>0?yl.toFixed(2)+"%":"--"}
                            {yl>=HIGH_YIELD&&<div style={{fontSize:8}}>⚠ Check</div>}
                          </td>
                          <td><div style={{display:"flex",gap:3}}>
                            {hasErr&&<button className="rb" style={{color:"#ef4444",borderColor:"#fca5a5"}} onClick={()=>setModal(h)}>Enter</button>}
                            <button className="rb" onClick={()=>setModal(h)}>Edit</button>
                            <button className="rb del" onClick={()=>delH(h.id)}>✕</button>
                          </div></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
            <div style={{display:"flex",flexDirection:"column",gap:14}}>
              <div className="card">
                <div className="chdr"><span className="ctit">By Type</span></div>
                {types.length>0?(
                  <>
                    <ResponsiveContainer width="100%" height={150}>
                      <PieChart><Pie data={types} dataKey="value" nameKey="label" cx="50%" cy="50%" innerRadius={38} outerRadius={62} paddingAngle={3}>
                        {types.map((d,i)=><Cell key={i} fill={d.color} stroke="transparent"/>)}
                      </Pie><Tooltip formatter={v=>fmt(v)} contentStyle={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:8,fontFamily:"monospace",fontSize:11}}/></PieChart>
                    </ResponsiveContainer>
                    <div style={{marginTop:8,display:"flex",flexDirection:"column",gap:5}}>
                      {types.map(d=>(
                        <div key={d.type} style={{display:"flex",alignItems:"center",gap:7,fontSize:11}}>
                          <span style={{width:7,height:7,borderRadius:"50%",background:d.color,flexShrink:0}}/>
                          <span style={{flex:1,color:"#64748b",fontFamily:"monospace",fontSize:10}}>{d.label}</span>
                          <span style={{fontFamily:"monospace"}}>{fmt(d.value)}</span>
                          <span style={{color:"#94a3b8",fontFamily:"monospace",fontSize:10}}>{(d.value/ann*100).toFixed(0)}%</span>
                        </div>
                      ))}
                    </div>
                  </>
                ):<div style={{textAlign:"center",color:"#94a3b8",fontSize:12,padding:20}}>Add dividend rates to see breakdown</div>}
              </div>
              <div className="card">
                <div className="chdr"><span className="ctit">Cumulative Income</span></div>
                <ResponsiveContainer width="100%" height={120}>
                  <AreaChart data={cumD} margin={{top:8,right:12,left:0,bottom:0}}>
                    <defs><linearGradient id="cg" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#3b82f6" stopOpacity={0.2}/><stop offset="100%" stopColor="#3b82f6" stopOpacity={0}/></linearGradient></defs>
                    <XAxis dataKey="month" tick={{fill:"#94a3b8",fontSize:9}} axisLine={false} tickLine={false}/>
                    <YAxis hide/>
                    <Tooltip formatter={v=>fmt(v)} contentStyle={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:8,fontFamily:"monospace",fontSize:10}}/>
                    <Area type="monotone" dataKey="actual" stroke="#3b82f6" strokeWidth={2} fill="url(#cg)" dot={false} name="Actual"/>
                  </AreaChart>
                </ResponsiveContainer>
                <div className="hint" style={{marginTop:4}}>Running total for the year</div>
              </div>

              <div className="card">
                <div className="chdr"><span className="ctit">By Tax Treatment</span><span className="cbdg">Estimated — tap a row</span></div>
                <ResponsiveContainer width="100%" height={150}>
                  <PieChart><Pie data={taxes} dataKey="value" nameKey="label" cx="50%" cy="50%" innerRadius={38} outerRadius={62} paddingAngle={3}>
                    {taxes.map((d,i)=><Cell key={i} fill={d.color} stroke="transparent"/>)}
                  </Pie><Tooltip formatter={v=>fmt(v)} contentStyle={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:8,fontFamily:"monospace",fontSize:11}}/></PieChart>
                </ResponsiveContainer>
                <div style={{marginTop:8,display:"flex",flexDirection:"column",gap:5}}>
                  {taxes.map(d=>(
                    <div key={d.key} style={{cursor:"pointer"}} onClick={()=>setTaxOpen(taxOpen===d.key?null:d.key)}>
                      <div style={{display:"flex",alignItems:"center",gap:7,fontSize:11}}>
                        <span style={{width:7,height:7,borderRadius:"50%",background:d.color,flexShrink:0}}/>
                        <span style={{flex:1,color:"#64748b",fontFamily:"monospace",fontSize:10}}>{d.label} {taxOpen===d.key?"▾":"▸"}</span>
                        <span style={{fontFamily:"monospace"}}>{fmt(d.value)}</span>
                        <span style={{color:"#94a3b8",fontFamily:"monospace",fontSize:10}}>{Math.round(d.value/ann*100)}%</span>
                      </div>
                      {taxOpen===d.key&&<div style={{margin:"5px 0 6px 14px",paddingLeft:8,borderLeft:`2px solid ${d.color}55`}}>
                        {d.items.map(({h,annual})=>(
                          <div key={h.id} style={{display:"flex",justifyContent:"space-between",fontFamily:"monospace",fontSize:10,color:"#64748b",padding:"1px 0"}}>
                            <span>{h.ticker}</span><span>{fmt(annual)}</span>
                          </div>
                        ))}
                      </div>}
                    </div>
                  ))}
                </div>
                <div className="hint" style={{marginTop:8}}>Your 1099-DIV has the final split</div>
              </div>
            </div>
          </div>

          <div className="card">
            <div className="chdr"><span className="ctit">Income Calendar</span><span className="cbdg">Click month for detail | Green = at or above your average month</span></div>
            <div className="calgrid">
              {MN.map((m,i)=>{
                const pc=mo[i]/mx; const at=mo[i]>=avg; const p=payers(i);
                return(
                  <div key={m} className={"cal"+(active===i?" cala":"")+(i===nowM?" caln":"")} onClick={()=>setActive(active===i?null:i)}>
                    <div style={{fontFamily:"monospace",fontSize:9,color:"#94a3b8",textTransform:"uppercase"}}>{m}</div>
                    <div style={{flex:1,width:16,background:"#e2e8f0",borderRadius:3,position:"relative",minHeight:26,overflow:"hidden"}}>
                      <div style={{position:"absolute",bottom:0,left:0,right:0,borderRadius:3,background:at?"#10b981":"#3b82f6",height:(pc*100)+"%",transition:"height .4s"}}/>
                    </div>
                    <div style={{fontFamily:"monospace",fontSize:9,fontWeight:600}}>{mo[i]>0?fmt(mo[i]):"--"}</div>
                    <div style={{fontSize:8,color:"#94a3b8"}}>{p.length>0?p.length+"p":""}</div>
                  </div>
                );
              })}
            </div>
          </div>
        </>}

        <div className="footer">Fixed Income Calculator | {holdings.length} positions | {fmt(ann)} projected annual income | Your data stays in your browser</div>
      </div>

      {impModal&&<ImportModal rows={impModal} onConfirm={confirmImport} onClose={()=>setImpModal(null)}/>}
      {modal&&<HoldingModal holding={modal==="add"?null:modal} onSave={saveH} onClose={()=>setModal(null)}/>}
    </>
  );
}

// ── CSS ────────────────────────────────────────────────────────────────────
const CSS = `
@import url('https://fonts.googleapis.com/css2?family=DM+Mono:ital,wght@0,300;0,400;0,500&family=Outfit:wght@300;400;500;600;700;800&display=swap');
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
body{background:#f1f5f9;color:#1e293b;font-family:'Outfit',sans-serif;}

/* Step screens */
.step-screen{min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:40px 20px;background:linear-gradient(135deg,#f8faff,#f1f5f9,#eef2ff);}
.step-badge{background:#3b82f6;color:#fff;font-family:'DM Mono',monospace;font-size:10px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;padding:4px 12px;border-radius:99px;margin-bottom:20px;}
.fic-logo{font-size:48px;font-weight:900;color:#3b82f6;letter-spacing:-.04em;font-family:'Outfit',sans-serif;margin-bottom:8px;}
.fic-title{font-size:30px;font-weight:800;text-align:center;line-height:1.2;margin-bottom:8px;letter-spacing:-.02em;}
.fic-sub{font-size:14px;color:#64748b;text-align:center;max-width:420px;line-height:1.6;margin-bottom:28px;}
.step-card{display:flex;align-items:center;gap:14px;background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:14px 18px;width:100%;max-width:420px;margin-bottom:10px;}
.step-card strong{display:block;font-weight:700;font-size:14px;margin-bottom:2px;}
.step-card span{font-size:12px;color:#64748b;}
.step-card-dim{opacity:.45;}
.step-card-done{border-color:#86efac;background:#f0fdf4;}
.step-card-active{border-color:#3b82f6;border-width:2px;background:#eff6ff;}
.step-num{width:30px;height:30px;border-radius:50%;background:#3b82f6;color:#fff;font-weight:700;font-size:13px;display:flex;align-items:center;justify-content:center;flex-shrink:0;}
.step-num-dim{background:#cbd5e1;}
.step-num-done{background:#10b981;}
.upload-btn{background:#3b82f6;color:#fff;border:none;border-radius:12px;padding:14px 32px;font-family:'Outfit',sans-serif;font-weight:700;font-size:15px;cursor:pointer;transition:all .2s;margin-top:8px;width:100%;max-width:420px;}
.upload-btn:hover{background:#2563eb;transform:translateY(-1px);box-shadow:0 4px 14px #3b82f633;}
.privacy-note{font-size:11px;color:#94a3b8;margin-top:14px;text-align:center;}

/* Processing */
.processing-box{background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:28px 32px;display:flex;flex-direction:column;align-items:center;gap:14px;width:100%;max-width:420px;margin-bottom:24px;box-shadow:0 4px 20px #0000000a;}
.spinner{width:44px;height:44px;border:4px solid #e2e8f0;border-top:4px solid #3b82f6;border-radius:50%;animation:spin 1s linear infinite;}
@keyframes spin{to{transform:rotate(360deg)}}
@keyframes popIn{from{transform:scale(.7);opacity:0}to{transform:scale(1);opacity:1}}
.processing-msg{font-family:'DM Mono',monospace;font-size:18px;color:#3b82f6;letter-spacing:.06em;font-weight:500;}
.processing-ticker{font-size:13px;color:#64748b;}
.processing-ticker strong{color:#1e293b;font-family:'DM Mono',monospace;}
.progress-bar-wrap{width:100%;height:8px;background:#e2e8f0;border-radius:99px;overflow:hidden;}
.progress-bar-fill{height:100%;background:linear-gradient(90deg,#3b82f6,#10b981);border-radius:99px;transition:width .4s ease;}
.progress-label{font-family:'DM Mono',monospace;font-size:11px;color:#94a3b8;}

/* Dashboard */
.app{max-width:1300px;margin:0 auto;padding:16px 16px 40px;display:flex;flex-direction:column;gap:14px;}
.hdr{display:flex;align-items:center;justify-content:space-between;padding:14px 0 4px;border-bottom:2px solid #e2e8f0;flex-wrap:wrap;gap:10px;}
.hleft{display:flex;align-items:center;gap:12px;}
.logo{font-size:22px;font-weight:900;color:#3b82f6;letter-spacing:-.04em;}
.title{font-size:18px;font-weight:800;letter-spacing:-.02em;}
.sub{font-size:11px;color:#64748b;margin-top:1px;}
.hright{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}
.navtabs{display:flex;gap:3px;background:#f1f5f9;border-radius:8px;padding:3px;margin-left:8px;}
.ntab{background:none;border:none;border-radius:6px;padding:5px 13px;font-family:'Outfit',sans-serif;font-size:12px;font-weight:600;cursor:pointer;color:#64748b;transition:all .15s;white-space:nowrap;display:flex;align-items:center;gap:5px;}
.ntab.active{background:#fff;color:#1e293b;box-shadow:0 1px 3px #0000001a;}
.ntab:hover:not(.active){color:#1e293b;}
.ntab-warn{color:#dc2626;}
.pbadge{background:#ef4444;color:#fff;font-size:9px;font-weight:700;border-radius:99px;padding:1px 6px;font-family:'DM Mono',monospace;}
.abtn{background:#3b82f6;color:#fff;border:none;border-radius:8px;padding:8px 14px;font-family:'Outfit',sans-serif;font-weight:700;font-size:12px;cursor:pointer;}
.ibtn{background:#fff;color:#1e293b;border:1px solid #cbd5e1;border-radius:8px;padding:7px 12px;font-family:'Outfit',sans-serif;font-weight:600;font-size:12px;cursor:pointer;}
.ibtn:hover{border-color:#3b82f6;color:#3b82f6;}
.rbtn{background:#fff;color:#94a3b8;border:1px solid #e2e8f0;border-radius:8px;padding:7px 12px;font-family:'Outfit',sans-serif;font-size:12px;cursor:pointer;}
.lbtn{background:#fef3c7;color:#92400e;border:1px solid #fcd34d;border-radius:8px;padding:7px 12px;font-family:'Outfit',sans-serif;font-weight:600;font-size:12px;cursor:pointer;}
.bstat{font-family:'DM Mono',monospace;font-size:11px;color:#10b981;background:#f0fdf4;border:1px solid #bbf7d0;padding:4px 9px;border-radius:8px;}
.kpis{display:grid;grid-template-columns:repeat(5,1fr);gap:10px;}
@media(max-width:700px){.kpis{grid-template-columns:repeat(3,1fr);}}
@media(max-width:500px){.kpis{grid-template-columns:repeat(2,1fr);}}
.kpi{background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:12px 14px;}
.klbl{font-family:'DM Mono',monospace;font-size:9px;text-transform:uppercase;letter-spacing:.1em;color:#94a3b8;margin-bottom:5px;}
.kval{font-family:'DM Mono',monospace;font-size:16px;font-weight:500;}
.ksub{font-size:10px;color:#94a3b8;margin-top:3px;}
.card{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:18px;box-shadow:0 1px 3px #0000000a;}
.chdr{display:flex;align-items:center;justify-content:space-between;margin-bottom:14px;flex-wrap:wrap;gap:6px;}
.ctit{font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;}
.cbdg{font-family:'DM Mono',monospace;font-size:10px;background:#f8fafc;border:1px solid #e2e8f0;color:#94a3b8;padding:3px 8px;border-radius:20px;}
.hint{font-family:'DM Mono',monospace;font-size:10px;color:#94a3b8;text-align:center;}
.mdet{margin-top:12px;border-top:1px solid #f1f5f9;padding-top:11px;}
.mdhdr{display:flex;justify-content:space-between;align-items:center;font-size:11px;color:#64748b;margin-bottom:9px;font-family:'DM Mono',monospace;}
.mdhdr strong{color:#1e293b;}
.chips{display:flex;flex-wrap:wrap;gap:6px;}
.chip{display:flex;align-items:center;gap:5px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:20px;padding:3px 9px;}
.midrow{display:grid;grid-template-columns:minmax(0,1fr) 275px;gap:14px;}
.nm{font-size:10px;color:#64748b;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
@media(max-width:1300px){.nm{max-width:118px;}.midrow .tbl th,.midrow .tbl tr td{padding-left:4px;padding-right:4px;}.midrow .card{padding:14px;}}
@media(max-width:900px){.midrow{grid-template-columns:minmax(0,1fr);}}
.tbl{width:100%;border-collapse:collapse;font-size:11px;}
.tbl th{font-family:'DM Mono',monospace;font-size:9px;text-transform:uppercase;letter-spacing:.1em;color:#94a3b8;text-align:left;padding:5px 7px;border-bottom:2px solid #f1f5f9;white-space:nowrap;}
.tbl tr td{padding:7px 7px;border-bottom:1px solid #f8fafc;vertical-align:middle;}
.tbl tr:last-child td{border-bottom:none;}
.tbl tr:hover td{background:#f8fafc;}
.sinp{background:#f8fafc;border:1px solid #e2e8f0;border-radius:5px;color:#1e293b;font-family:'DM Mono',monospace;font-size:11px;padding:3px 6px;width:85px;text-align:right;}
.sinp:focus{outline:none;border-color:#3b82f6;}
.rb{background:none;border:1px solid #e2e8f0;border-radius:5px;color:#94a3b8;cursor:pointer;padding:2px 8px;font-size:10px;font-family:'Outfit',sans-serif;}
.rb:hover{border-color:#3b82f6;color:#3b82f6;}
.rb.del:hover{border-color:#ef4444;color:#ef4444;}
.calgrid{display:grid;grid-template-columns:repeat(12,1fr);gap:7px;}
@media(max-width:700px){.calgrid{grid-template-columns:repeat(6,1fr);}}
.cal{background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:8px 5px;cursor:pointer;text-align:center;min-height:88px;display:flex;flex-direction:column;align-items:center;gap:3px;transition:all .15s;}
.cal:hover{background:#eff6ff;border-color:#bfdbfe;}
.cala{border-color:#3b82f6;background:#eff6ff;}
.caln{border-color:#10b981;background:#f0fdf4;}
.overlay{position:fixed;inset:0;background:#00000040;backdrop-filter:blur(4px);z-index:1000;display:flex;align-items:center;justify-content:center;padding:16px;}
.mbox{background:#fff;border:1px solid #e2e8f0;border-radius:14px;width:100%;max-width:500px;padding:22px;max-height:90vh;overflow-y:auto;box-shadow:0 20px 60px #00000015;}
.mhdr{display:flex;align-items:center;justify-content:space-between;margin-bottom:16px;}
.mhdr h3{font-size:15px;font-weight:700;}
.xbtn{background:none;border:1px solid #e2e8f0;border-radius:6px;color:#94a3b8;cursor:pointer;padding:4px 10px;font-size:13px;}
.xbtn:hover{background:#f8fafc;}
.lrow{display:flex;gap:8px;margin-bottom:6px;}
.tkr{text-transform:uppercase;font-family:'DM Mono',monospace;font-weight:600;letter-spacing:.08em;}
.aibtn{flex-shrink:0;background:#f59e0b;color:#000;border:none;border-radius:8px;padding:0 14px;font-family:'Outfit',sans-serif;font-weight:700;font-size:13px;cursor:pointer;}
.aibtn:disabled{opacity:.4;cursor:not-allowed;}
.ast{font-family:'DM Mono',monospace;font-size:10px;padding:4px 9px;border-radius:6px;margin-bottom:9px;}
.ast.ok{background:#f0fdf4;color:#15803d;border:1px solid #bbf7d0;}
.ast.er{background:#fef2f2;color:#dc2626;border:1px solid #fecaca;}
.fgrid{display:grid;grid-template-columns:1fr 1fr;gap:11px;margin-bottom:12px;}
.fi{display:flex;flex-direction:column;gap:4px;}
.fi.full{grid-column:span 2;}
.fi label{font-family:'DM Mono',monospace;font-size:9px;text-transform:uppercase;letter-spacing:.1em;color:#94a3b8;}
.inp{background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;color:#1e293b;font-family:'Outfit',sans-serif;font-size:13px;padding:8px 10px;width:100%;outline:none;transition:border-color .15s;}
.inp:focus{border-color:#3b82f6;}
.prev{background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;padding:9px 12px;font-family:'DM Mono',monospace;font-size:11px;color:#64748b;margin-bottom:12px;}
.prev strong{color:#3b82f6;font-size:14px;}
.mftr{display:flex;gap:8px;justify-content:flex-end;}
.cbtn{background:none;border:1px solid #e2e8f0;border-radius:8px;color:#94a3b8;padding:8px 16px;font-family:'Outfit',sans-serif;font-size:12px;cursor:pointer;}
.sbtn{background:#3b82f6;color:#fff;border:none;border-radius:8px;padding:8px 18px;font-family:'Outfit',sans-serif;font-weight:700;font-size:13px;cursor:pointer;}
.sbtn:disabled{opacity:.4;cursor:not-allowed;}
.footer{text-align:center;font-family:'DM Mono',monospace;font-size:10px;color:#94a3b8;letter-spacing:.08em;padding-top:8px;border-top:1px solid #e2e8f0;}
`;
