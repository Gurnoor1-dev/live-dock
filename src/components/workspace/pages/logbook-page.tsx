"use client";
import { useCallback, useEffect, useState, type FormEvent } from "react";

type Pirep = { id: string; pilotName: string | null; callsign: string; originIcao: string; destinationIcao: string; aircraft: string; minutes: number; remarks: string | null; status: string };
type Data = { mine: Pirep[]; queue: Pirep[] | null; minutes: number; pilotId: string };
// Edit these to match your airline's ranks (hours of approved flying).
const RANKS: Array<[string, number]> = [["Cadet", 0], ["First Officer", 25], ["Senior First Officer", 75], ["Captain", 150], ["Senior Captain", 350]];
const hours = (m: number) => `${Math.floor(m / 60)}h ${m % 60}m`;

export function LogbookPage() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const r = await fetch("/api/pireps", { cache: "no-store" });
    const d = await r.json().catch(() => ({}));
    if (r.ok) setData(d); else setError(d.error || "Could not load your logbook.");
  }, []);
  useEffect(() => { void Promise.resolve().then(load); }, [load]);

  async function send(method: "POST" | "PATCH", body: unknown) {
    setBusy(true); setError("");
    try {
      const r = await fetch("/api/pireps", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setError(d.error || "That did not save."); return false; }
      await load(); return true;
    } finally { setBusy(false); }
  }
  async function file(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget, values = Object.fromEntries(new FormData(form));
    if (await send("POST", { ...values, minutes: Number(values.minutes) })) form.reset();
  }

  const total = (data?.minutes ?? 0) / 60;
  const rank = [...RANKS].reverse().find(([, h]) => total >= h)!;
  const next = RANKS.find(([, h]) => h > total);
  const list = (rows: Pirep[], review: boolean) => rows.map(p => <div className="leg-row" key={p.id}>
    <span className="leg-route"><b>{p.callsign} · {p.originIcao} → {p.destinationIcao}</b><small>{review ? `${p.pilotName || "Pilot"} · ` : ""}{p.aircraft} · {hours(p.minutes)}{p.remarks ? ` · ${p.remarks}` : ""}</small></span>
    {review ? <><button className="primary-button" disabled={busy} onClick={() => void send("PATCH", { id: p.id, status: "approved" })}>Approve</button><button className="outline-button" disabled={busy} onClick={() => void send("PATCH", { id: p.id, status: "rejected" })}>Reject</button></> : <span className="status">{p.status}</span>}
  </div>);

  return <>
    {error && <p className="form-error" role="alert">{error}</p>}
    {data && <section className="section-card"><div className="section-head"><div><h2>{rank[0]}</h2><p>Pilot ID {data.pilotId} · {hours(data.minutes)} approved{next ? ` · ${(next[1] - total).toFixed(1)} h to ${next[0]}` : ""}</p></div></div>
      {next && <progress value={total - rank[1]} max={next[1] - rank[1]} style={{ width: "100%" }} aria-label={`Progress to ${next[0]}`} />}</section>}
    <section className="section-card"><div className="section-head"><h2>File a flight report</h2></div>
      <form className="admin-form" onSubmit={file}>
        <div className="form-two"><label>Callsign<input name="callsign" required maxLength={20} /></label><label>Aircraft<input name="aircraft" required maxLength={40} /></label></div>
        <div className="form-two"><label>From (ICAO)<input name="originIcao" required minLength={4} maxLength={4} /></label><label>To (ICAO)<input name="destinationIcao" required minLength={4} maxLength={4} /></label></div>
        <div className="form-two"><label>Flight time (minutes)<input name="minutes" type="number" required min={1} max={1200} /></label><label>Remarks<input name="remarks" maxLength={500} /></label></div>
        <button className="primary-button" disabled={busy}>Submit report</button>
      </form></section>
    {data?.queue && <section className="section-card"><div className="section-head"><h2>Waiting for your review</h2></div>{data.queue.length ? list(data.queue, true) : <p className="muted">No reports to review.</p>}</section>}
    {data && <section className="section-card"><div className="section-head"><h2>Your reports</h2></div>{data.mine.length ? list(data.mine, false) : <p className="muted">File your first report above.</p>}</section>}
  </>;
}
