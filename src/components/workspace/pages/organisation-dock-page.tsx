"use client";
/* eslint-disable react-hooks/set-state-in-effect */
import { useEffect,useMemo,useState } from "react";
import { Building2,Plane,ArrowDownToLine,ArrowUpFromLine,Users,Activity,RefreshCw,Clock3,AlertTriangle,CheckCircle2,ClipboardList } from "lucide-react";
import { Stat,Empty } from "@/components/workspace/shared-ui";
import { useWorkspace } from "../workspace-context";
type ActivityFlight={id:string;originIcao?:string;destinationIcao?:string;actualDepartureUtc?:string;crew?:Array<{username?:string|null}>;pilotFlightTimes?:Array<{username?:string|null}>;aircraftRegistration?:string};
type Point={latitude:number;longitude:number};
type CrewMember={userId:string;username?:string|null;role:number};
type OperationalSchedule={id:string;callsign:string;registration:string;status:number;originIcao:string;destinationIcao:string;scheduledDepartureUtc?:string;isTimeless?:boolean;crew?:CrewMember[]};
type OperationsData={
 refreshedAt:string;
 fleet:{total:number;flyable:number;activeFlights:number;scheduledLegs:number};
 activeFlights:OperationalSchedule[];
 upcomingLegs:OperationalSchedule[];
 crewRequests:Array<{id:string;pilotIfcUserId:string;seat:string;status:string;failureCode?:string|null;createdAt:string;decidedAt?:string|null;scheduleId:string}>;
 automationAlerts:Array<{id:string;alertType:string;status:string;createdAt:string;claimedByIfcUserId?:string|null}>;
 automation:Record<string,{lastRunAt?:string;status?:string;durationMs?:number;error?:string;result?:{scanned?:number;results?:Array<{error?:string}>;retries?:Array<{error?:string}>;skipped?:boolean;reason?:string}}>;
 reconciliation:{scanned:number;completed:number;expired:number;failed:number;unchanged:number};
 notificationOutbox:Array<{id:string;eventType:string;entityId:string;status:string;attempts:number;nextAttemptAt?:string|null;createdAt:string}>;
 audit:Array<{id:string;action:string;targetType:string;targetId:string;createdAt:string;actorIfcUserId:string}>;
};
const workerNames:Record<string,string>={auto_crew:"Auto-Crew",schedule_reviser:"Schedule Reviser",notifier:"Landing Notifier",sticky_crew:"Sticky Crew"};
const seatName=(seat:string)=>seat==="captain"?"Captain":seat==="first_officer"?"First Officer":seat;
const requestStatusName=(status:string)=>({pending:"Awaiting admin",processing:"Being processed",approved:"Approved · roster sync",completed:"Assigned",rejected:"Rejected",failed:"Failed",expired:"Expired"} as Record<string,string>)[status]||status;
const crewNames=(crew: CrewMember[]|undefined)=>crew?.map(member=>member.username||member.userId).join(", ")||"Crew not assigned";
export function OrganisationDockPage(){
 const {active,organization,aircraft,members,schedules,positions,roleName,dateTime,snapshotData,canManage}=useWorkspace();
 const activity:ActivityFlight[]=snapshotData.activity||[];
 const airportPoints:Record<string,Point>=useMemo(()=>snapshotData.airportPoints||{},[snapshotData.airportPoints]);
 const [operations,setOperations]=useState<OperationsData|null>(null);
 const [operationsLoading,setOperationsLoading]=useState(false);
 const [operationsError,setOperationsError]=useState("");
 const [refreshKey,setRefreshKey]=useState(0);
 useEffect(()=>{
  if(active!=="Organisation Dock"||!canManage)return;
  const controller=new AbortController();
  setOperationsLoading(true);setOperationsError("");
  fetch("/api/admin/operations",{cache:"no-store",signal:controller.signal}).then(async response=>{
   const data=await response.json();
   if(!response.ok)throw new Error(data.error||"Could not load operations.");
   setOperations(data as OperationsData);
  }).catch(error=>{if(!controller.signal.aborted)setOperationsError(error instanceof Error?error.message:"Operations data unavailable.");})
   .finally(()=>{if(!controller.signal.aborted)setOperationsLoading(false)});
  return()=>controller.abort();
 },[active,canManage,refreshKey]);
 useEffect(()=>{
  if(active!=="Organisation Dock"||!canManage)return;
  const interval=window.setInterval(()=>setRefreshKey(value=>value+1),60_000);
  return()=>window.clearInterval(interval);
 },[active,canManage]);
 const hubCodes=useMemo(()=>{const counts=new Map<string,number>();for(const s of schedules){for(const code of [s.originIcao,s.destinationIcao])if(code)counts.set(code,(counts.get(code)||0)+1)}return [...counts.entries()].sort((x,y)=>y[1]-x[1]).slice(0,3).map(([code])=>code)},[schedules]);
 const hubs=useMemo(()=>{const map=new Map<string,{departures:number;inbounds:number;parked:number}>();for(const icao of hubCodes)map.set(icao,{departures:0,inbounds:0,parked:0});for(const s of schedules.filter(s=>[1,2,3,4].includes(s.status))){for(const [icao,key] of [[s.originIcao,"departures"],[s.destinationIcao,"inbounds"]] as const){const row=map.get(icao);if(row){row[key]++;map.set(icao,row)}}}for(const a of aircraft.filter(item=>item.status===0&&item.visibility!==2&&item.isFleetActiveSlot)){const p=positions[a.id];if(!p?.isOnGround)continue;for(const [icao,point] of Object.entries(airportPoints)){const lat=(p.latitude-point.latitude)*Math.PI/180,lon=(p.longitude-point.longitude)*Math.PI/180;const h=Math.sin(lat/2)**2+Math.cos(point.latitude*Math.PI/180)*Math.cos(p.latitude*Math.PI/180)*Math.sin(lon/2)**2;const km=6371*2*Math.atan2(Math.sqrt(h),Math.sqrt(1-h));if(km<=15){const row=map.get(icao)||{departures:0,inbounds:0,parked:0};row.parked++;map.set(icao,row);break}}}return [...map.entries()].sort((a,b)=>(b[1].parked+b[1].departures+b[1].inbounds)-(a[1].parked+a[1].departures+a[1].inbounds))},[schedules,aircraft,positions,airportPoints,hubCodes]);
 if(active!=="Organisation Dock"||!organization)return null;
 const flyable=aircraft.filter(a=>a.status===0&&a.visibility!==2&&a.isFleetActiveSlot);
 const pendingRequests=operations?.crewRequests.filter(item=>["pending","processing","approved"].includes(item.status))||[];
 const automationEntries=Object.entries(operations?.automation||{});
 return <div className="org-dock-page">
  <div className="page-intro-inline"><div><p className="eyebrow">VIRTUAL BLUE · OPERATIONS</p><h2>Operations Control Center</h2><p className="muted">A live operational picture of your fleet, crew pipeline and automation systems.</p></div><span className="count-pill">{roleName(organization.role)}</span></div>
  {canManage&&<section className="section-card operations-control-card">
   <div className="section-head"><div><p className="eyebrow">LIVE OPERATIONS</p><h2>Control room</h2><p>Fleet activity and system health from Infinite Flight and Live Dock</p></div><button className="outline-button" onClick={()=>setRefreshKey(value=>value+1)} disabled={operationsLoading}><RefreshCw size={15} className={operationsLoading?"spin":""}/> {operationsLoading?"Refreshing":"Refresh data"}</button></div>
   {operationsError&&<div className="empty-state"><AlertTriangle size={18}/><b>Operations data unavailable</b><p>{operationsError}</p></div>}
   {operations&&<><div className="stat-grid unified-stats"><Stat label="Active flights" value={operations.fleet.activeFlights} note="Currently in progress" icon={<Plane size={17}/>}/><Stat label="Upcoming legs" value={operations.fleet.scheduledLegs} note="Published and requestable" icon={<Clock3 size={17}/>}/><Stat label="Crew requests" value={pendingRequests.length} note="Awaiting or being processed" icon={<Users size={17}/>}/><Stat label="Open alerts" value={operations.automationAlerts.filter(item=>["open","processing"].includes(item.status)).length} note="Automation claims" icon={<AlertTriangle size={17}/>}/></div>
   <div className="operations-two-column">
    <div className="operations-panel"><div className="section-head"><div><h3>Active flights</h3><p>Live schedules currently in progress</p></div><span className="count-pill">{operations.activeFlights.length}</span></div>{operations.activeFlights.length?<div className="activity-list">{operations.activeFlights.map(item=><div className="activity-row" key={item.id}><span className="activity-mark"><Plane size={14}/></span><span><b>{item.callsign} · {item.registration}</b><small>{item.originIcao} → {item.destinationIcao} · {crewNames(item.crew)}</small></span><span className="status-pill live">Live</span></div>)}</div>:<Empty title="No active flights" body="Active flight legs will appear here as soon as they begin."/>}</div>
    <div className="operations-panel"><div className="section-head"><div><h3>Next departures</h3><p>Upcoming published flight legs</p></div><span className="count-pill">{operations.upcomingLegs.length}</span></div>{operations.upcomingLegs.length?<div className="activity-list">{operations.upcomingLegs.slice(0,8).map(item=><div className="activity-row" key={item.id}><span className="activity-mark"><Clock3 size={14}/></span><span><b>{item.callsign} · {item.registration}</b><small>{item.originIcao} → {item.destinationIcao} · {crewNames(item.crew)}</small></span><time>{item.isTimeless?"Anytime":dateTime(item.scheduledDepartureUtc)}</time></div>)}</div>:<Empty title="No upcoming legs" body="Published schedules will appear here."/>}</div>
   </div>
   <div className="operations-two-column">
    <div className="operations-panel"><div className="section-head"><div><h3>Crew request queue</h3><p>Latest requests and reconciliation state</p></div><span className="count-pill">{pendingRequests.length} active</span></div>{operations.crewRequests.length?<div className="table-wrap"><table><thead><tr><th>Seat</th><th>Pilot ID</th><th>Status</th><th>Submitted</th></tr></thead><tbody>{operations.crewRequests.slice(0,12).map(item=><tr key={item.id}><td>{seatName(item.seat)}</td><td>{item.pilotIfcUserId}</td><td><span className={"status-pill "+item.status}>{requestStatusName(item.status)}</span>{item.failureCode&&<small className="muted">{item.failureCode}</small>}</td><td>{dateTime(item.createdAt)}</td></tr>)}</tbody></table></div>:<Empty title="No crew requests" body="Pilot requests will appear here."/>}</div>
    <div className="operations-panel"><div className="section-head"><div><h3>Automation health</h3><p>Last scheduled or manual execution</p></div><Activity size={17}/></div>{automationEntries.length?<div className="automation-health-list">{automationEntries.map(([key,value])=><div className="automation-health-row" key={key}><span className="automation-health-icon">{value.status==="error"?<AlertTriangle size={15}/>:<CheckCircle2 size={15}/>}</span><span><b>{workerNames[key]||key}</b><small>{value.lastRunAt?dateTime(value.lastRunAt):"No run recorded"} · {typeof value.durationMs==="number"?value.durationMs+" ms":"Duration unavailable"}</small><small>{typeof value.result?.scanned==="number"?value.result.scanned+" aircraft scanned":value.result?.skipped?"Skipped: "+(value.result.reason||"not run"):"Execution summary unavailable"} · {([...((value.result?.results)||[]),...((value.result?.retries)||[])]).filter(item=>Boolean(item.error)).length} errors</small>{value.error&&<small className="automation-error">{value.error}</small>}</span><span className={"status-pill "+(value.status==="error"?"failed":"completed")}>{value.status||"unknown"}</span></div>)}</div>:<Empty title="No automation runs recorded" body="Health information will appear after the next scheduled execution."/>}</div>
   </div>
   <div className="operations-two-column">
    <div className="operations-panel"><div className="section-head"><div><h3>Automation alerts</h3><p>Claimable and recently processed alerts</p></div><span className="count-pill">{operations.automationAlerts.length}</span></div>{operations.automationAlerts.length?<div className="automation-health-list">{operations.automationAlerts.slice(0,10).map(item=><div className="automation-health-row" key={item.id}><span className="automation-health-icon"><AlertTriangle size={14}/></span><span><b>{workerNames[item.alertType]||item.alertType}</b><small>{dateTime(item.createdAt)} · {item.claimedByIfcUserId?"Claimed by "+item.claimedByIfcUserId:"Awaiting claim"}</small></span><span className={"status-pill "+item.status}>{item.status}</span></div>)}</div>:<Empty title="No automation alerts" body="New Auto-Crew and Schedule Reviser alerts will appear here."/>}</div>
    <div className="operations-panel"><div className="section-head"><div><h3>Discord delivery outbox</h3><p>Notification delivery and retry state</p></div><span className="count-pill">{operations.notificationOutbox.filter(item=>item.status!=="sent").length} pending</span></div>{operations.notificationOutbox.length?<div className="automation-health-list">{operations.notificationOutbox.slice(0,10).map(item=><div className="automation-health-row" key={item.id}><span className="automation-health-icon"><Activity size={14}/></span><span><b>{item.eventType}</b><small>{item.attempts} attempt(s) · {item.nextAttemptAt?(item.status==="processing"?"Lease until ":"Retry after ")+dateTime(item.nextAttemptAt):"Created "+dateTime(item.createdAt)}</small></span><span className={"status-pill "+item.status}>{item.status}</span></div>)}</div>:<Empty title="Delivery queue is empty" body="Pending Discord notifications will be tracked here."/>}</div>
   </div>
   <div className="operations-panel operations-audit-panel"><div className="section-head"><div><h3>Recent administrative activity</h3><p>Auditable changes across crew and automation workflows</p></div><ClipboardList size={17}/></div>{operations.audit.length?<div className="activity-list">{operations.audit.slice(0,8).map(item=><div className="activity-row" key={item.id}><span className="activity-mark"><ClipboardList size={14}/></span><span><b>{item.action.replaceAll("_"," ")}</b><small>{item.targetType} · {item.targetId} · {item.actorIfcUserId}</small></span><time>{dateTime(item.createdAt)}</time></div>)}</div>:<Empty title="No recent activity" body="Administrative changes will appear here once recorded."/>}</div>
   <div className="operations-reconciliation"><ClipboardList size={17}/><span><b>Crew reconciliation</b><small>Last refresh scanned {operations.reconciliation.scanned} requests · {operations.reconciliation.completed} completed · {operations.reconciliation.expired} expired · {operations.reconciliation.failed} failed</small></span><span className="status-pill completed">Checked</span></div>
   <div className="operations-footnote">Last refreshed {dateTime(operations.refreshedAt)}. Data is read from the current Infinite Flight organisation schedule and Live Dock records.</div>
   </>}
   {!operations&&!operationsLoading&&!operationsError&&<Empty title="Preparing operations data" body="Refresh to load the latest fleet, crew and automation status."/>}
  </section>}
  <section className="section-card"><div className="section-head"><div><h2>Organisation overview</h2><p>One connected operational picture</p></div><Building2 size={18}/></div><div className="stat-grid unified-stats"><Stat label="Fleet aircraft" value={aircraft.length} note="Organisation fleet" icon={<Plane size={17}/>}/><Stat label="Flyable" value={flyable.length} note="Active fleet slots" icon={<Activity size={17}/>}/><Stat label="Members" value={members.length} note="Infinite Flight members" icon={<Users size={17}/>}/><Stat label="Published legs" value={schedules.length} note="Current schedules" icon={<ArrowUpFromLine size={17}/>}/></div></section>
  <section className="section-card"><div className="section-head"><div><h2>Hub operations</h2><p>Top scheduled airports and aircraft parked within 15 km of each sampled hub</p></div><span className="count-pill">{hubs.length} hubs</span></div>{hubs.length?<div className="hub-list">{hubs.map(([icao,data])=><div className="hub-row" key={icao}><div className="hub-icao">{icao}</div><div className="hub-metric"><Plane size={14}/><b>{data.parked}</b><small>Parked</small></div><div className="hub-metric"><ArrowUpFromLine size={14}/><b>{data.departures}</b><small>Departures</small></div><div className="hub-metric"><ArrowDownToLine size={14}/><b>{data.inbounds}</b><small>Inbounds</small></div></div>)}</div>:<Empty title="No hub activity yet" body="Hub activity appears when schedules are available."/ >}</section>
  <section className="section-card"><div className="section-head"><div><h2>Recent fleet activity</h2><p>Latest flight records from three active fleet aircraft</p></div><Activity size={18}/></div>{activity.length?<div className="activity-list">{activity.map((f,i)=><div className="activity-row" key={f.id||i}><span className="activity-mark"><Plane size={14}/></span><span><b>{f.crew?.map(c=>c.username).filter(Boolean).join(", ")||f.pilotFlightTimes?.at(-1)?.username||"Crew not reported"}</b><small>{f.originIcao||"—"} → {f.destinationIcao||"—"} · {f.aircraftRegistration||"Fleet aircraft"}</small></span><time>{dateTime(f.actualDepartureUtc)}</time></div>)}</div>:<Empty title="No recent activity available" body="Recent flight records will appear here when returned by Infinite Flight."/ >}</section>
 </div>;
}
