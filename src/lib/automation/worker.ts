import "server-only";
import { randomUUID } from "node:crypto";
import { and,asc,eq,inArray,like } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { activeCrewAssignments,adminOperatorCredentials,appSettings,appUsers,auditLogs,automationAlerts,crewRequests,discordIntegrations,featureSettings,notificationOutbox } from "@/lib/db/schema";
import { getIFRateLimit,ifFetch,ORGANIZATION_ID,requireOrganizationAdmin } from "@/lib/infinite-flight/server";
import type { IFSession } from "@/lib/infinite-flight/session";
import { openSecret,sealSecret } from "@/lib/security/secret-box";
import { autoCrewMessage,notifierMessage,reviserMessage,sendDiscordMessage } from "@/lib/discord/components";
import { publishStickyCrewPanel,stickyCrewStatus } from "@/lib/automation/sticky-crew";
type Aircraft={id:string;aircraftId:string;registration:string;status:number;visibility:number;isFleetActiveSlot:boolean};
type Position={state:number;isOnGround:boolean;latitude:number;longitude:number;altitude:number;lastPilotId?:string;lastPilotUsername?:string;updatedAt:string};
type Crew={userId:string;username?:string|null;role:number};
type Schedule={id:string;aircraftId:string;callsign:string;flightType:number;originIcao:string;destinationIcao:string;isTimeless:boolean;scheduledDepartureUtc:string;status:number;sequence:number;crew:Crew[]};
type Flight={id:string;status:number;originIcao?:string;destinationIcao?:string;actualDepartureUtc?:string;actualArrivalUtc?:string;crew?:Crew[];pilotFlightTimes?:Array<{userId:string;username?:string;startSeconds:number;flightTimeSeconds?:number}>};
function takeoffPilot(flight:Flight|undefined,crew:Crew[]){const first=[...(flight?.pilotFlightTimes||[])].filter(p=>p.userId&&Number.isFinite(p.startSeconds)).sort((a,b)=>a.startSeconds-b.startSeconds)[0];if(!first)return null;const member=crew.find(c=>c.userId===first.userId);return member?{userId:first.userId,username:first.username||member.username||first.userId}:null;}
async function refreshStored(session:IFSession){if(session.expiresAt>Date.now()+60000)return session;if(!session.refreshToken)throw new Error("Connected admin session expired.");const form=new URLSearchParams({grant_type:"refresh_token",client_id:process.env.IF_OAUTH_CLIENT_ID||"",client_secret:process.env.IF_OAUTH_CLIENT_SECRET||"",refresh_token:session.refreshToken});const r=await fetch("https://api.infiniteflight.com/auth/v2/connect/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:form,cache:"no-store"});const d=await r.json();if(!r.ok||!d.access_token)throw new Error("Unable to refresh connected admin session.");return{accessToken:d.access_token,refreshToken:d.refresh_token||session.refreshToken,expiresAt:Date.now()+Number(d.expires_in||1800)*1000}}
async function admin(){const rows=await getDb().select().from(adminOperatorCredentials);let lastError:unknown;for(const row of rows){try{const session=await refreshStored(JSON.parse(openSecret(row.encryptedSession)) as IFSession);await requireOrganizationAdmin(session);const quota=getIFRateLimit(session);await getDb().update(adminOperatorCredentials).set({encryptedSession:sealSecret(JSON.stringify(session)),updatedAt:new Date()}).where(eq(adminOperatorCredentials.ifcUserId,row.ifcUserId));return{session,ifcUserId:row.ifcUserId,quota}}catch(error){lastError=error}}throw new Error("No connected organisation administrator is available for automation."+(lastError instanceof Error?" "+lastError.message:""))}
async function feature(key:string){const [row]=await getDb().select().from(featureSettings).where(eq(featureSettings.featureKey,key)).limit(1);return Boolean(row?.enabled)}
async function integration(){const [row]=await getDb().select().from(discordIntegrations).limit(1);if(!row)throw new Error("Discord integrations are not configured.");return row}
async function fleetData(session:IFSession){const [a,s]=await Promise.all([ifFetch<Aircraft[]>(`/live/organizations/${ORGANIZATION_ID}/aircraft`,session),ifFetch<Schedule[]|{items?:Schedule[]}>(`/live/organizations/${ORGANIZATION_ID}/schedules?page=1&pageSize=100`,session)]);return{aircraft:(a||[]).filter(x=>x.status===0&&x.visibility!==2&&x.isFleetActiveSlot),schedules:Array.isArray(s)?s:s.items||[]}}
function safeBatchSize(remaining:number,perAircraftCalls:number){return Math.min(5,Math.floor(Math.max(0,remaining-2)/perAircraftCalls));}
async function nextAircraftBatch(worker:string,aircraft:Aircraft[],count:number){if(!aircraft.length)return[];const key="automation_cursor_"+worker;const [saved]=await getDb().select({value:appSettings.value}).from(appSettings).where(eq(appSettings.key,key)).limit(1);const last=String((saved?.value as {lastId?:string}|undefined)?.lastId||"");const index=aircraft.findIndex(item=>item.id===last);const start=(index+1)%aircraft.length;const selected=Array.from({length:Math.min(count,aircraft.length)},(_,offset)=>aircraft[(start+offset)%aircraft.length]);const lastItem=selected[selected.length-1];await getDb().insert(appSettings).values({key,value:{lastId:lastItem.id},updatedAt:new Date()}).onConflictDoUpdate({target:appSettings.key,set:{value:{lastId:lastItem.id},updatedAt:new Date()}});return selected}
function scheduleInfo(s:Schedule,registration:string){const type=({1:"Passenger flight",2:"Charter flight",3:"Cargo flight",4:"Training flight"} as Record<number,string>)[s.flightType]||"Scheduled flight";const departure=s.isTimeless?"Anytime":s.scheduledDepartureUtc&&!s.scheduledDepartureUtc.startsWith("0001-")?`<t:${Math.floor(new Date(s.scheduledDepartureUtc).getTime()/1000)}:F>`:"Anytime";return `**Flight Number:** ${s.callsign}\n**Flight Type:** ${type}\n**Aircraft:** ${registration}\n**Route:** ${s.originIcao} → ${s.destinationIcao}\n**Departure:** ${departure}\n**Captain:** ${s.crew?.find(c=>c.role===0)?.username||"Open"}\n**First Officer:** ${s.crew?.find(c=>c.role===1)?.username||"Open"}`}
async function openAlert(alertKey:string,alertType:"auto_crew"|"schedule_reviser",aircraftId:string,scheduleId:string){const db=getDb();const [old]=await db.select().from(automationAlerts).where(eq(automationAlerts.alertKey,alertKey)).limit(1);if(old){if(["open","processing","claimed"].includes(old.status))return null;await db.update(automationAlerts).set({status:"open",discordMessageId:null,claimedByIfcUserId:null,createdAt:new Date()}).where(eq(automationAlerts.id,old.id));return old.id}const id=randomUUID();const result=await db.insert(automationAlerts).values({id,alertKey,alertType,aircraftId,scheduleId,status:"open"}).onConflictDoNothing().returning({id:automationAlerts.id});return result[0]?.id||null}

type ReconcileSchedule={id:string;status:number;crew?:Crew[]};
export async function runCrewReconciliation(session?:IFSession,scheduleRows?:ReconcileSchedule[]){
 const db=getDb();
 const operator=session?{session}:await admin();
 const schedules=scheduleRows||(await fleetData(operator.session)).schedules;
 const byId=new Map(schedules.map(item=>[item.id,item]));
 const rows=await db.select().from(crewRequests);
 const now=Date.now();
 const counts={completed:0,expired:0,failed:0,unchanged:0};
 for(const request of rows){
  if(!["pending","processing","approved","failed"].includes(request.status))continue;
  const schedule=byId.get(request.scheduleId);
  const role=request.seat==="captain"?0:1;
  const occupant=schedule?.crew?.find(member=>member.role===role);
  if(occupant?.userId===request.pilotIfcUserId&&["pending","processing","approved","failed"].includes(request.status)){
   if(request.status!=="completed"){
    const changed=await db.update(crewRequests).set({status:"completed",failureCode:null,decidedAt:request.decidedAt||new Date()}).where(and(eq(crewRequests.id,request.id),eq(crewRequests.status,request.status))).returning({id:crewRequests.id});
    if(changed.length){
     const [active]=await db.select({id:activeCrewAssignments.id}).from(activeCrewAssignments).where(and(eq(activeCrewAssignments.scheduleId,request.scheduleId),eq(activeCrewAssignments.pilotIfcUserId,request.pilotIfcUserId),eq(activeCrewAssignments.seat,request.seat),eq(activeCrewAssignments.status,"assigned"))).limit(1);
     if(!active){
      await db.update(activeCrewAssignments).set({status:"released"}).where(and(eq(activeCrewAssignments.scheduleId,request.scheduleId),eq(activeCrewAssignments.seat,request.seat),eq(activeCrewAssignments.status,"assigned")));
      await db.insert(activeCrewAssignments).values({id:randomUUID(),scheduleId:request.scheduleId,aircraftId:request.aircraftId,pilotIfcUserId:request.pilotIfcUserId,seat:request.seat,requestId:request.id,status:"assigned"});
     }
     await db.insert(auditLogs).values({id:randomUUID(),actorIfcUserId:"system:crew-reconciliation",action:"crew_request_reconciled",targetType:"crew_request",targetId:request.id,metadata:{status:"completed",seat:request.seat}});
     counts.completed++;
    }
   }
   continue;
  }
  if(!["pending","processing","approved"].includes(request.status)){counts.unchanged++;continue;}
  const age=now-new Date(request.createdAt).getTime();
  let nextStatus:string|undefined;
  let reason:string|undefined;
  if(!schedule){nextStatus="expired";reason="schedule_removed";}
  else if(occupant&&occupant.userId!==request.pilotIfcUserId){nextStatus="expired";reason="seat_taken_in_infinite_flight";}
  else if(["pending","processing"].includes(request.status)&&![1,2,3,4].includes(schedule.status)){nextStatus="expired";reason="schedule_closed";}
  else if(["pending","processing"].includes(request.status)&&age>24*60*60*1000){nextStatus="expired";reason="request_expired";}
  else if(request.status==="approved"&&age>15*60*1000){nextStatus="failed";reason="assignment_not_confirmed";}
  if(!nextStatus){counts.unchanged++;continue;}
  const changed=await db.update(crewRequests).set({status:nextStatus,failureCode:reason,decidedAt:request.decidedAt||new Date()}).where(and(eq(crewRequests.id,request.id),eq(crewRequests.status,request.status))).returning({id:crewRequests.id});
  if(changed.length){
   await db.insert(auditLogs).values({id:randomUUID(),actorIfcUserId:"system:crew-reconciliation",action:"crew_request_reconciled",targetType:"crew_request",targetId:request.id,metadata:{status:nextStatus,reason,seat:request.seat}});
   counts[nextStatus==="expired"?"expired":"failed"]++;
  }
 }
 return{scanned:rows.length,...counts};
}
export async function recordAutomationRun(name:string,startedAt:number,result?:unknown,error?:unknown){
 const db=getDb();
 const value={lastRunAt:new Date().toISOString(),durationMs:Math.max(0,Date.now()-startedAt),status:error?"error":"ok",result:error?undefined:result,error:error instanceof Error?error.message.slice(0,500):String(error||"").slice(0,500)};
 const key="automation_health:"+name;
 await db.insert(appSettings).values({key,value,updatedAt:new Date()}).onConflictDoUpdate({target:appSettings.key,set:{value,updatedAt:new Date()}});
 return value;
}
export async function getAutomationHealth(){
 const rows=await getDb().select({key:appSettings.key,value:appSettings.value}).from(appSettings).where(like(appSettings.key,"automation_health:%"));
 return Object.fromEntries(rows.map(row=>[row.key.slice("automation_health:".length),row.value]));
}

export async function runAutoCrew(){
 if(!await feature("auto_crew"))return{skipped:true,reason:"disabled"};
 const cfg=await integration();if(!cfg.autoCrewChannelId)return{skipped:true,reason:"channel_missing"};
 const operator=await admin();const {aircraft,schedules}=await fleetData(operator.session);const batchSize=safeBatchSize(operator.quota.remaining,1);if(batchSize<1)return{skipped:true,reason:"rate_limit_budget"};const batch=await nextAircraftBatch("auto_crew",aircraft,batchSize);const results:Array<Record<string,unknown>>=[];
 for(const item of batch){let alertId:string|undefined;try{
  const position=await ifFetch<Position>(`/live/aircraft/${item.id}/position`,operator.session);const parkedAt=Date.parse(position.updatedAt);
  const supportedGroundState=position.state===1||position.state===4;
  if(!position.isOnGround||!supportedGroundState||!Number.isFinite(parkedAt)||Date.now()-parkedAt<12*3600000){const reason=!position.isOnGround?"not_on_ground":!supportedGroundState?"unsupported_aircraft_state":!Number.isFinite(parkedAt)?"position_timestamp_missing":"parked_less_than_12h";results.push({registration:item.registration,eligible:false,reason,positionState:position.state,isOnGround:position.isOnGround,updatedAt:position.updatedAt});continue}
  const candidates=schedules.filter(s=>s.aircraftId===item.id&&s.status===1).sort((a,b)=>a.sequence-b.sequence);const next=candidates.find(s=>{const crew=s.crew||[];return !(crew.some(c=>c.role===0)&&crew.some(c=>c.role===1))});if(!next){results.push({registration:item.registration,eligible:false,reason:"no_open_schedule"});continue}
  const [locked]=await getDb().select({id:crewRequests.id}).from(crewRequests).where(and(eq(crewRequests.scheduleId,next.id),inArray(crewRequests.status,["pending","processing","approved"]))).limit(1);if(locked){results.push({registration:item.registration,eligible:false,reason:"crew_request_exists"});continue}
  const opened=await openAlert(`auto:${item.id}:${next.id}`,"auto_crew",item.id,next.id);if(!opened){results.push({registration:item.registration,duplicate:true});continue}alertId=opened
  const sent=await sendDiscordMessage(cfg.autoCrewChannelId,autoCrewMessage(cfg.autoCrewRoleId||"",alertId,item.registration,scheduleInfo(next,item.registration)));await getDb().update(automationAlerts).set({discordMessageId:sent.id}).where(eq(automationAlerts.id,alertId));results.push({registration:item.registration,alertId});
 }catch(error){if(alertId)await getDb().update(automationAlerts).set({status:"failed"}).where(eq(automationAlerts.id,alertId));results.push({registration:item.registration,error:error instanceof Error?error.message:"scan_failed"});if((error as {status?:number})?.status===429)break}}
 return{scanned:batch.length,results};
}
export async function runScheduleReviser(){
 if(!await feature("schedule_reviser"))return{skipped:true,reason:"disabled"};
 const cfg=await integration();if(!cfg.scheduleReviserChannelId)return{skipped:true,reason:"channel_missing"};
 const operator=await admin();const {aircraft,schedules}=await fleetData(operator.session);const batchSize=safeBatchSize(operator.quota.remaining,2);if(batchSize<1)return{skipped:true,reason:"rate_limit_budget"};const batch=await nextAircraftBatch("schedule_reviser",aircraft,batchSize);const results:Array<Record<string,unknown>>=[];
 for(const item of batch){let alertId:string|undefined;try{
  const position=await ifFetch<Position>(`/live/aircraft/${item.id}/position`,operator.session);const stoppedAt=Date.parse(position.updatedAt);
  if(position.state!==4||!Number.isFinite(stoppedAt)||Date.now()-stoppedAt<12*3600000){results.push({registration:item.registration,eligible:false,reason:position.state!==4?"not_stopped":!Number.isFinite(stoppedAt)?"position_timestamp_missing":"stopped_less_than_12h",positionState:position.state,updatedAt:position.updatedAt});continue}
  const current=schedules.filter(s=>s.aircraftId===item.id&&[2,3,4,6].includes(s.status)).sort((a,b)=>b.sequence-a.sequence)[0];if(!current){results.push({registration:item.registration,eligible:false,reason:"no_active_leg"});continue}
  const [pending]=await getDb().select({id:crewRequests.id}).from(crewRequests).where(and(eq(crewRequests.scheduleId,current.id),inArray(crewRequests.status,["pending","processing"]))).limit(1);if(pending){results.push({registration:item.registration,eligible:false,reason:"crew_request_pending"});continue}
  const currentCrew=current.crew||[];const bothSeatsFilled=currentCrew.some(c=>c.role===0)&&currentCrew.some(c=>c.role===1);let latest:Flight|undefined;if(bothSeatsFilled){try{const history=await ifFetch<Flight[]|{items?:Flight[]}>(`/live/aircraft/${item.id}/flights?page=1&pageSize=1`,operator.session);latest=Array.isArray(history)?history[0]:(history.items||[])[0]}catch(error){if((error as {errorCode?:number})?.errorCode!==6)throw error}}const verified=bothSeatsFilled?takeoffPilot(latest,currentCrew):null;if(bothSeatsFilled&&!verified){results.push({registration:item.registration,eligible:false,reason:"takeoff_pilot_unverified"});continue}const takeoff=verified?.username||"Not required — an open seat is available";
  const opened=await openAlert(`reviser:${item.id}:${current.id}`,"schedule_reviser",item.id,current.id);if(!opened){results.push({registration:item.registration,duplicate:true});continue}alertId=opened
  const sent=await sendDiscordMessage(cfg.scheduleReviserChannelId,reviserMessage(cfg.waitlistRoleId||"",alertId,item.registration,current.destinationIcao,scheduleInfo(current,item.registration)+`\n**Takeoff Pilot:** ${takeoff}`));await getDb().update(automationAlerts).set({discordMessageId:sent.id}).where(eq(automationAlerts.id,alertId));results.push({registration:item.registration,alertId});
 }catch(error){if(alertId)await getDb().update(automationAlerts).set({status:"failed"}).where(eq(automationAlerts.id,alertId));results.push({registration:item.registration,error:error instanceof Error?error.message:"reviser_failed"});if((error as {status?:number})?.status===429)break}}
 return{scanned:batch.length,results};
}

async function retryNotificationOutbox(){
 const db=getDb();
 const rows=await db.select().from(notificationOutbox).where(inArray(notificationOutbox.status,["pending","failed","processing","retrying"])).orderBy(asc(notificationOutbox.createdAt)).limit(20);
 const results:Array<Record<string,unknown>>=[];
 for(const row of rows){
  const now=Date.now();
  const next=row.nextAttemptAt?new Date(row.nextAttemptAt).getTime():0;
  if(next>now)continue;
  if(row.status==="processing"&&(!row.nextAttemptAt&&now-new Date(row.createdAt).getTime()<5*60*1000))continue;
  const [stored]=await db.select({value:appSettings.value}).from(appSettings).where(eq(appSettings.key,"notifier_delivery:"+row.entityId)).limit(1);
  const delivery=stored?.value as {channelId?:string;payload?:Record<string,unknown>;aircraftId?:string}|undefined;
  if(!delivery?.channelId||!delivery.payload)continue;
  let claimFrom=row.status;
  if(row.status==="processing"){
   const reclaimed=await db.update(notificationOutbox).set({status:"retrying"}).where(and(eq(notificationOutbox.id,row.id),eq(notificationOutbox.status,"processing"))).returning({id:notificationOutbox.id});
   if(!reclaimed.length)continue;
   claimFrom="retrying";
  }
  const claimed=await db.update(notificationOutbox).set({status:"processing",attempts:row.attempts+1,nextAttemptAt:new Date(now+2*60*1000)}).where(and(eq(notificationOutbox.id,row.id),eq(notificationOutbox.status,claimFrom))).returning({id:notificationOutbox.id});
  if(!claimed.length)continue;
  try{
   await sendDiscordMessage(delivery.channelId,delivery.payload);
   await db.update(notificationOutbox).set({status:"sent",nextAttemptAt:null}).where(eq(notificationOutbox.id,row.id));
   if(delivery.aircraftId)await db.insert(appSettings).values({key:"notifier_cursor_"+delivery.aircraftId,value:{flightId:row.entityId},updatedAt:new Date()}).onConflictDoUpdate({target:appSettings.key,set:{value:{flightId:row.entityId},updatedAt:new Date()}});
   results.push({entityId:row.entityId,status:"sent",attempt:row.attempts+1});
  }catch(error){
   const attempts=row.attempts+1;
   const delay=Math.min(60*60*1000,30*1000*Math.pow(2,Math.min(attempts-1,7)));
   await db.update(notificationOutbox).set({status:"failed",nextAttemptAt:new Date(Date.now()+delay)}).where(eq(notificationOutbox.id,row.id));
   results.push({entityId:row.entityId,status:"failed",attempt:attempts,error:error instanceof Error?error.message:"delivery_failed"});
  }
 }
 return results;
}

export async function runNotifier(){
 const operator=await admin();const {aircraft,schedules}=await fleetData(operator.session);const reconciliation=await runCrewReconciliation(operator.session,schedules);
 const cfg=await integration();const retries=await retryNotificationOutbox();if(!cfg.notifierChannelId)return{skipped:true,reason:"channel_missing",reconciliation,retries};const batchSize=safeBatchSize(operator.quota.remaining,1);if(batchSize<1)return{skipped:true,reason:"rate_limit_budget",reconciliation,retries};const batch=await nextAircraftBatch("notifier",aircraft,batchSize);const results:Array<Record<string,unknown>>=[];
 for(const item of batch){let outboxId:string|undefined;let attemptNumber=1;try{
  const history=await ifFetch<Flight[]|{items?:Flight[]}>(`/live/aircraft/${item.id}/flights?page=1&pageSize=1`,operator.session);const latest=Array.isArray(history)?history[0]:(history.items||[])[0];if(!latest?.id||latest.status!==1||!latest.actualArrivalUtc){results.push({registration:item.registration,eligible:false});continue}
  const key="notifier_cursor_"+item.id;const [cursor]=await getDb().select({value:appSettings.value}).from(appSettings).where(eq(appSettings.key,key)).limit(1);const previous=String((cursor?.value as {flightId?:string}|undefined)?.flightId||"");if(!previous){await getDb().insert(appSettings).values({key,value:{flightId:latest.id},updatedAt:new Date()}).onConflictDoUpdate({target:appSettings.key,set:{value:{flightId:latest.id},updatedAt:new Date()}});results.push({registration:item.registration,initialized:true});continue}if(previous===latest.id){results.push({registration:item.registration,notified:false});continue}
  const next=schedules.filter(s=>s.aircraftId===item.id&&s.status===1&&s.originIcao===latest.destinationIcao).sort((a,b)=>a.sequence-b.sequence)[0];const pilot=next?.crew?.find(c=>c.role===0)||next?.crew?.find(c=>c.role===1);if(!next||!pilot){results.push({registration:item.registration,notified:false,reason:"no_next_leg"});continue}
  const [appUser]=await getDb().select().from(appUsers).where(eq(appUsers.ifcUserId,pilot.userId)).limit(1);if(!appUser?.discordUserId){results.push({registration:item.registration,notified:false,reason:"discord_not_linked"});continue}
  const previousPilot=latest.pilotFlightTimes?.at(-1)?.username||latest.crew?.at(-1)?.username||"Virtual Blue pilot";const payload={...notifierMessage(previousPilot,item.registration,latest.destinationIcao||"Unknown",next.originIcao,next.destinationIcao,appUser.discordUserId),nonce:latest.id.replace(/-/g,"").slice(0,25),enforce_nonce:true};const deliveryKey="notifier_delivery:"+latest.id;const [existing]=await getDb().select().from(notificationOutbox).where(eq(notificationOutbox.entityId,latest.id)).limit(1);if(existing?.status==="sent"){await getDb().insert(appSettings).values({key,value:{flightId:latest.id},updatedAt:new Date()}).onConflictDoUpdate({target:appSettings.key,set:{value:{flightId:latest.id},updatedAt:new Date()}});results.push({registration:item.registration,duplicate:true});continue}if(existing?.status==="retrying"){results.push({registration:item.registration,skipped:true,reason:"delivery_in_progress"});continue}if(existing?.status==="processing"&&existing.nextAttemptAt&&new Date(existing.nextAttemptAt).getTime()>Date.now()){results.push({registration:item.registration,skipped:true,reason:"delivery_in_progress",leaseUntil:existing.nextAttemptAt});continue}if(existing?.status==="processing"&&!existing.nextAttemptAt&&Date.now()-new Date(existing.createdAt).getTime()<5*60*1000){results.push({registration:item.registration,skipped:true,reason:"delivery_in_progress"});continue}if(existing?.nextAttemptAt&&new Date(existing.nextAttemptAt).getTime()>Date.now()){results.push({registration:item.registration,skipped:true,reason:"retry_backoff",nextAttemptAt:existing.nextAttemptAt});continue}await getDb().insert(appSettings).values({key:deliveryKey,value:{channelId:cfg.notifierChannelId,payload,aircraftId:item.id},updatedAt:new Date()}).onConflictDoUpdate({target:appSettings.key,set:{value:{channelId:cfg.notifierChannelId,payload,aircraftId:item.id},updatedAt:new Date()}});outboxId=existing?.id||randomUUID();attemptNumber=(existing?.attempts||0)+1;if(existing)await getDb().update(notificationOutbox).set({status:"processing",attempts:attemptNumber,nextAttemptAt:new Date(Date.now()+2*60*1000)}).where(eq(notificationOutbox.id,outboxId));else await getDb().insert(notificationOutbox).values({id:outboxId,eventType:"notifier",entityId:latest.id,status:"processing",attempts:attemptNumber,nextAttemptAt:new Date(Date.now()+2*60*1000)});
  await sendDiscordMessage(cfg.notifierChannelId,payload);await getDb().update(notificationOutbox).set({status:"sent",nextAttemptAt:null}).where(eq(notificationOutbox.id,outboxId));await getDb().insert(appSettings).values({key,value:{flightId:latest.id},updatedAt:new Date()}).onConflictDoUpdate({target:appSettings.key,set:{value:{flightId:latest.id},updatedAt:new Date()}});results.push({registration:item.registration,notified:true});
 }catch(error){if(outboxId){const delay=Math.min(60*60*1000,30*1000*Math.pow(2,Math.min(attemptNumber-1,7)));await getDb().update(notificationOutbox).set({status:"failed",nextAttemptAt:new Date(Date.now()+delay)}).where(eq(notificationOutbox.id,outboxId));}results.push({registration:item.registration,error:error instanceof Error?error.message:"notifier_failed"})}}
 return{scanned:batch.length,results,reconciliation,retries};
}

export async function getStickyCrewPanelStatus(){
 if(!await feature("sticky_crew"))return{exists:false,reason:"disabled"};
 return stickyCrewStatus();
}
export async function runStickyCrew(){
 if(!await feature("sticky_crew"))return{skipped:true,reason:"disabled"};
 const operator=await admin();
 return publishStickyCrewPanel(operator.session);
}

export async function refreshStickyCrewPanel(){
 if(!await feature("sticky_crew"))return{skipped:true,reason:"disabled"};
 const operator=await admin();
 const result=await publishStickyCrewPanel(operator.session);
 return{...result,refreshedAt:new Date().toISOString(),adminIfcUserId:operator.ifcUserId};
}
