"use client";
/* eslint-disable react-hooks/set-state-in-effect */
/* eslint-disable react-hooks/exhaustive-deps */
import { useEffect,useState } from "react";
import { Activity,Clock3,Plane,RefreshCw,UserRound } from "lucide-react";
import { Empty } from "@/components/workspace/shared-ui";
import { useWorkspace } from "../workspace-context";
type PilotProfile={userId:string;username:string|null;role:number;joinedAt:string;activeLifts:number;discordLinked:boolean;discordUsername:string|null;onboarded:boolean};
type Assignment={id:string;callsign:string;registration:string;status:number;originIcao:string;destinationIcao:string;scheduledDepartureUtc?:string;isTimeless?:boolean;myRole:number};
type Request={id:string;seat:string;status:string;createdAt:string;failureCode?:string|null};
type Data={profile:PilotProfile;assignedSchedules:Assignment[];requests:Request[];audit:Array<{id:string;action:string;createdAt:string;metadata?:Record<string,unknown>}>};
export function PilotProfilesPage(){
 const {active,canManage,members,roleName,dateTime}=useWorkspace();
 const [pilotId,setPilotId]=useState(""),[data,setData]=useState<Data|null>(null),[loading,setLoading]=useState(false),[error,setError]=useState("");
 async function load(id=pilotId){setLoading(true);setError("");try{const r=await fetch("/api/pilots"+(id?"?pilotId="+encodeURIComponent(id):""),{cache:"no-store"});const d=await r.json();if(!r.ok)throw new Error(d.error||"Could not load pilot profile.");setData(d as Data);}catch(e){setError(e instanceof Error?e.message:"Pilot profile unavailable.");}finally{setLoading(false)}}
 useEffect(()=>{if(active==="Pilot Profiles")void load(pilotId)},[active,pilotId]);
 if(active!=="Pilot Profiles")return null;
 return <div className="management-page">
  <div className="page-intro-inline"><div><p className="eyebrow">PEOPLE · FLIGHT RECORD</p><h2>Pilot Profiles</h2><p className="muted">A consolidated view of organisation membership, assignments and crew-request activity.</p></div><button className="icon-button" onClick={()=>void load()} disabled={loading}><RefreshCw size={16}/></button></div>
  {canManage&&<section className="section-card"><div className="section-head"><div><h2>Find a pilot</h2><p>Administrators can view profiles for current organisation members.</p></div></div><select value={pilotId} onChange={e=>setPilotId(e.target.value)}><option value="">Select a pilot</option>{members.map(m=><option key={m.userId} value={m.userId}>{m.username||m.userId}</option>)}</select></section>}
  {error&&<p className="form-error" role="alert">{error}</p>}
  {data&&<><section className="section-card pilot-profile-hero"><div className="pilot-profile-avatar"><UserRound size={28}/></div><div className="pilot-profile-identity"><p className="eyebrow">INFINITE FLIGHT MEMBER</p><h2>{data.profile.username||data.profile.userId}</h2><p>{roleName(data.profile.role)} · Member since {dateTime(data.profile.joinedAt)}</p><small>{data.profile.discordLinked?"Discord linked"+(data.profile.discordUsername?" · "+data.profile.discordUsername:""):"Discord not linked"} · {data.profile.onboarded?"Live Dock verified":"Live Dock onboarding incomplete"}</small></div></section>
   <div className="stat-grid unified-stats"><div className="stat-card"><span>Active lifts</span><b>{data.profile.activeLifts}</b><small>Infinite Flight member statistic</small></div><div className="stat-card"><span>Assigned schedules</span><b>{data.assignedSchedules.length}</b><small>Current roster assignments</small></div><div className="stat-card"><span>Crew requests</span><b>{data.requests.length}</b><small>Recorded request history</small></div></div>
   <section className="section-card"><div className="section-head"><div><h2><Plane size={16}/> Flight assignments</h2><p>Schedules where this pilot appears in the live crew roster.</p></div></div>{data.assignedSchedules.length?<div className="management-list">{data.assignedSchedules.map(s=><div className="management-row" key={s.id}><span className="management-avatar"><Plane size={15}/></span><span><b>{s.callsign} · {s.registration}</b><small>{s.originIcao} → {s.destinationIcao} · {s.status===6?"In flight":s.status===1?"Scheduled":"Operational"} · {s.myRole===0?"Captain":s.myRole===1?"First Officer":"Observer"}</small></span><time>{s.isTimeless?"Anytime":dateTime(s.scheduledDepartureUtc)}</time></div>)}</div>:<Empty title="No current assignments" body="This pilot is not listed in any returned schedule crew roster."/ >}</section>
   <section className="section-card"><div className="section-head"><div><h2><Clock3 size={16}/> Crew request history</h2><p>Lifecycle state from the crew booking system.</p></div></div>{data.requests.length?<div className="table-wrap"><table><thead><tr><th>Seat</th><th>Status</th><th>Submitted</th><th>Failure detail</th></tr></thead><tbody>{data.requests.map(r=><tr key={r.id}><td>{r.seat==="captain"?"Captain":"First Officer"}</td><td><span className={"status-pill "+r.status}>{r.status}</span></td><td>{dateTime(r.createdAt)}</td><td>{r.failureCode||"—"}</td></tr>)}</tbody></table></div>:<Empty title="No requests yet" body="Crew requests made by this pilot will appear here."/ >}</section>
   <section className="section-card"><div className="section-head"><div><h2><Activity size={16}/> Administrative activity</h2><p>Recorded actions associated with this pilot.</p></div></div>{data.audit.length?<div className="management-list">{data.audit.map(a=><div className="management-row" key={a.id}><span className="management-avatar"><Activity size={14}/></span><span><b>{a.action.replaceAll("_"," ")}</b><small>{dateTime(a.createdAt)}</small></span></div>)}</div>:<Empty title="No profile-specific activity" body="No administrative activity is currently associated with this pilot."/ >}</section>
  </>}
  {!data&&!loading&&!error&&<section className="section-card"><Empty title="Loading pilot profile" body="Fetching the current organisation membership record."/></section>}
 </div>;
}
