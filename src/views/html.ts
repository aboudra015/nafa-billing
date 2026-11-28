/** Mini moteur de gabarits : échappement systématique des valeurs interpolées. */
export class Safe {
  constructor(public value: string) {}
  toString() {
    return this.value;
  }
}

export function esc(v: unknown): string {
  if (v instanceof Safe) return v.value;
  if (v === null || v === undefined || v === false) return '';
  if (Array.isArray(v)) return v.map(esc).join('');
  return String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function html(strings: TemplateStringsArray, ...values: unknown[]): Safe {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += esc(values[i]) + strings[i + 1];
  return new Safe(out);
}

export const raw = (s: string) => new Safe(s);

export const CSS = raw(`
:root{--g:#0b5d4b;--g2:#0e7a62;--gold:#e8a317;--ink:#1d2b27;--mut:#5f6f6a;--bg:#f5f7f4;--card:#fff;--line:#e3e8e4;--red:#b42318;--ok:#027a48}
*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:var(--ink);background:var(--bg)}
a{color:var(--g2)}h1{font-size:22px;margin:0 0 16px}h2{font-size:17px;margin:24px 0 10px}
.top{background:var(--g);color:#fff;display:flex;align-items:center;gap:24px;padding:0 24px;height:56px}
.brand{font-weight:700;font-size:18px;color:#fff;text-decoration:none;letter-spacing:.2px}.brand b{color:var(--gold)}
.top nav{display:flex;gap:4px;flex-wrap:wrap}.top nav a{color:#d7ebe4;text-decoration:none;padding:6px 10px;border-radius:6px}
.top nav a.on,.top nav a:hover{background:rgba(255,255,255,.12);color:#fff}.top .sp{flex:1}
main{max-width:1100px;margin:0 auto;padding:24px}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:18px;margin-bottom:16px}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin-bottom:16px}
.kpi{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px}.kpi .l{color:var(--mut);font-size:13px}.kpi .v{font-size:24px;font-weight:700;margin-top:4px}
table{width:100%;border-collapse:collapse;background:var(--card)}th,td{text-align:left;padding:9px 10px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-size:12px;text-transform:uppercase;letter-spacing:.4px;color:var(--mut);font-weight:600}td.n,th.n{text-align:right;white-space:nowrap}
.tag{display:inline-block;padding:2px 8px;border-radius:99px;font-size:12px;font-weight:600;background:#eef2ef;color:var(--mut)}
.tag.paid,.tag.active,.tag.succeeded,.tag.delivered{background:#e6f4ec;color:var(--ok)}.tag.finalized,.tag.pending{background:#fff4dc;color:#93590b}
.tag.late,.tag.past_due,.tag.failed{background:#fde8e6;color:var(--red)}.tag.voided,.tag.canceled{background:#eef0f2;color:#667085}
form.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;align-items:end}
label{display:block;font-size:13px;color:var(--mut);margin-bottom:4px}
input,select,textarea{width:100%;padding:9px 10px;border:1px solid #cdd6d1;border-radius:8px;font:inherit;background:#fff}
button,.btn{display:inline-block;background:var(--g);color:#fff;border:0;border-radius:8px;padding:10px 14px;font:inherit;font-weight:600;cursor:pointer;text-decoration:none}
button.sec,.btn.sec{background:#fff;color:var(--g);border:1px solid var(--g)}button.small{padding:5px 10px;font-size:13px}
.flash{padding:10px 14px;border-radius:8px;margin-bottom:16px;background:#e6f4ec;color:var(--ok)}.flash.err{background:#fde8e6;color:var(--red)}
code,.mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;background:#f0f3f1;padding:2px 6px;border-radius:5px;word-break:break-all}
.mut{color:var(--mut)}.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.right{text-align:right}
.auth{max-width:400px;margin:60px auto}.auth .brand{color:var(--g);display:block;text-align:center;font-size:26px;margin-bottom:6px}
.pay{max-width:460px;margin:32px auto;padding:0 16px}.pay .amount{font-size:34px;font-weight:800;margin:6px 0}
.paybtn{display:block;width:100%;padding:14px;border-radius:10px;font-size:16px;margin-top:10px;border:0;color:#fff;font-weight:700;cursor:pointer}
.paybtn.wave{background:#1aa5e6}.paybtn.om{background:#ff7900}
@media(max-width:700px){.top{height:auto;padding:10px 16px;flex-wrap:wrap;gap:8px}main{padding:16px}table{font-size:14px}}
`);

export function page(title: string, body: Safe, extraHead: Safe = raw('')): string {
  return html`<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · Nafa Billing</title><style>${CSS}</style>${extraHead}</head><body>${body}</body></html>`.value;
}
