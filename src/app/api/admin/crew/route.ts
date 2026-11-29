import { randomUUID } from "node:crypto";
import { NextRequest,NextResponse } from "next/server";
import { and,desc,eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { activeCrewAssignments,appSettings,appUsers,auditLogs,crewRequests,discordIntegrations } from "@/lib/db/schema";
import { ifFetch,ORGANIZATION_ID,requireIFSession,requireOrganizationAdmin } from "@/lib/infinite-flight/server";
type Crew={userId:string;username?:string|null;role:number};
type Schedule={id:string;callsign:string;aircraftId:string;status:number;originIcao:string;destinationIcao:string;crew?:Crew[]};
type Member={userId:string;username:string|null;role:number;joinedAt:string;activeLifts:number};
type Aircraft={id:string;registration:string};
export const runtime="nodejs";
export const dynamic="force-dynamic";
const unwrap=<T,>(v:T[]|{items?:T[]}|null|undefined):T[]=>Array.isArray(v)?v:(v?.items||[]);
async function disableDiscordRequest(messageId:string|null,channelId:string|null,decision:"approved"|"rejected"){
 const token=process.env.DISCORD_BOT_TOKEN;
 if(!token||!messageId||!channelId)return;
 try{await fetch(`https://discord.com/api/v10/channels/${channelId}/messages/${messageId}`,{method:"PATCH",headers:{Authorization:"Bot "+token,"Content-Type":"application/json"},body:JSON.stringify({content:"Crew request "+decision+" in Live Dock.",components:[],allowed_mentions:{parse:[]}}),cache:"no-store"});}catch{}
}

export async function GET(){
 try{
  const {session,identity}=await requireIFSession();await requireOrganizationAdmin(session);
  const db=getDb();
  const [stored,requests,users]=await Promise.all([
   db.select({value:appSettings.value}).from(appSettings).where(eq(appSettings.key,"workspace_snapshot:"+identity.id)).limit(1),
   db.select().from(crewRequests).orderBy(desc(crewRequests.createdAt)).limit(100),
   db.select({ifcUserId:appUsers.ifcUserId,discordUsername:appUsers.discordUsername,discordUserId:appUsers.discordUserId,onboardingCompletedAt:appUsers.onboardingCompletedAt}).from(appUsers)
  ]);
  const saved=stored[0]?.value as {expiresAt?:number;snapshot?:{schedules?:Schedule[];members?:Member[];aircraft?:Aircraft[]}}|undefined;
  const snapshot=saved?.snapshot&&Number(saved.expiresAt)>Date.now()?saved.snapshot:null;
  const [scheduleRaw,memberRaw,aircraftRaw]=snapshot?[snapshot.schedules||[],snapshot.members||[],snapshot.aircraft||[]]:await Promise.all([
   ifFetch<Schedule[]|{items?:Schedule[]}>(`/live/organizations/${ORGANIZATION_ID}/schedules?page=1&pageSize=100`,session),
   ifFetch<Member[]|{items?:Member[]}>(`/live/organizations/${ORGANIZATION_ID}/members`,session),
   ifFetch<Aircraft[]>(`/live/organizations/${ORGANIZATION_ID}/aircraft`,session)
  ]);
  const schedules=unwrap(scheduleRaw),members=unwrap(memberRaw),registry=new Map(users.map(u=>[u.ifcUserId,u]));
  const registrations=new Map((aircraftRaw||[]).map(a=>[a.id,a.registration]));
  return NextResponse.json({schedules:schedules.map(s=>({...s,registration:registrations.get(s.aircraftId)||"Unknown"})),members:members.map(m=>({...m,appUser:registry.get(m.userId)||null})),requests},{headers:{"Cache-Control":"private, no-store"}});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Unable to load crew management."},{status:Number((error as {status?:number})?.status)||500})}
}
export async function POST(request:NextRequest){
 try{
  const {session,identity}=await requireIFSession();await requireOrganizationAdmin(session);
  const body=await request.json().catch(()=>({})) as {action?:string;scheduleId?:string;pilotId?:string;role?:number;requestId?:string};
  const action=String(body.action||""),scheduleId=String(body.scheduleId||""),pilotId=String(body.pilotId||"");
  if(action==="approve"||action==="reject"){
   const requestId=String(body.requestId||"");if(!/^[0-9a-f-]{36}$/i.test(requestId))return NextResponse.json({error:"Choose a valid crew request."},{status:400});
   const db=getDb(),[crewRequest]=await db.select().from(crewRequests).where(eq(crewRequests.id,requestId)).limit(1);
   if(!crewRequest||crewRequest.status!=="pending")return NextResponse.json({error:"This request is no longer awaiting a decision."},{status:409});
   const lock=await db.update(crewRequests).set({status:"processing",decidedByIfcUserId:identity.id}).where(and(eq(crewRequests.id,requestId),eq(crewRequests.status,"pending"))).returning({id:crewRequests.id});
   if(!lock.length)return NextResponse.json({error:"Another administrator has already processed this request."},{status:409});
   if(action==="reject"){
    await db.update(crewRequests).set({status:"rejected",decidedAt:new Date()}).where(eq(crewRequests.id,requestId));
    const [cfg]=await db.select({crewRequestsChannelId:discordIntegrations.crewRequestsChannelId}).from(discordIntegrations).where(eq(discordIntegrations.id,"virtual-blue")).limit(1);
    await disableDiscordRequest(crewRequest.discordMessageId,cfg?.crewRequestsChannelId||null,"rejected");
    await db.insert(auditLogs).values([
     {id:randomUUID(),actorIfcUserId:identity.id,action:"crew_request_rejected",targetType:"crew_request",targetId:requestId,metadata:{seat:crewRequest.seat,pilotIfcUserId:crewRequest.pilotIfcUserId,source:"crew_management"}},
     {id:randomUUID(),actorIfcUserId:identity.id,action:"crew_request_rejected",targetType:"pilot",targetId:crewRequest.pilotIfcUserId,metadata:{scheduleId:crewRequest.scheduleId,seat:crewRequest.seat}}
    ]);
    return NextResponse.json({success:true});
   }
   try{
    const raw=await ifFetch<Schedule[]|{items?:Schedule[]}>(`/live/organizations/${ORGANIZATION_ID}/schedules?page=1&pageSize=100`,session);
    const schedule=unwrap(raw).find(s=>s.id===crewRequest.scheduleId);
    if(!schedule||![1,2,3,4].includes(schedule.status))throw new Error("Schedule is no longer available for crew assignment.");
    const [fleetSetting]=await db.select({value:appSettings.value}).from(appSettings).where(eq(appSettings.key,"fleet_management:"+schedule.aircraftId)).limit(1);
    const availability=String((fleetSetting?.value as {availability?:string}|undefined)?.availability||"operational");
    if(availability!=="operational")throw new Error("Aircraft is marked "+availability+" in Fleet Management and cannot receive crew assignments.");
    const role=crewRequest.seat==="captain"?0:1;
    if(role===1&&!(schedule.crew||[]).some(c=>c.role===0))throw new Error("A Captain must be assigned in Infinite Flight before a First Officer request can be approved.");
    const occupant=(schedule.crew||[]).find(c=>c.role===role);
    if(occupant&&occupant.userId!==crewRequest.pilotIfcUserId)throw new Error("That seat has since been assigned to another pilot.");
    if(!occupant)await ifFetch(`/live/schedules/${schedule.id}/crew/${crewRequest.pilotIfcUserId}`,session,{method:"PUT",body:JSON.stringify({role})});
    await db.update(crewRequests).set({status:"approved",decidedAt:new Date(),failureCode:null}).where(eq(crewRequests.id,requestId));
    await db.update(activeCrewAssignments).set({status:"released"}).where(and(eq(activeCrewAssignments.scheduleId,schedule.id),eq(activeCrewAssignments.seat,crewRequest.seat),eq(activeCrewAssignments.status,"assigned")));
    await db.insert(activeCrewAssignments).values({id:randomUUID(),scheduleId:schedule.id,aircraftId:crewRequest.aircraftId,pilotIfcUserId:crewRequest.pilotIfcUserId,seat:crewRequest.seat,requestId,status:"assigned"});
    await db.insert(auditLogs).values([
     {id:randomUUID(),actorIfcUserId:identity.id,action:"crew_request_approved",targetType:"crew_request",targetId:requestId,metadata:{seat:crewRequest.seat,pilotIfcUserId:crewRequest.pilotIfcUserId,source:"crew_management"}},
     {id:randomUUID(),actorIfcUserId:identity.id,action:"crew_request_approved",targetType:"pilot",targetId:crewRequest.pilotIfcUserId,metadata:{scheduleId:schedule.id,callsign:schedule.callsign,seat:crewRequest.seat}}
    ]);
    const [cfg]=await db.select({crewRequestsChannelId:discordIntegrations.crewRequestsChannelId}).from(discordIntegrations).where(eq(discordIntegrations.id,"virtual-blue")).limit(1);
    await disableDiscordRequest(crewRequest.discordMessageId,cfg?.crewRequestsChannelId||null,"approved");
    return NextResponse.json({success:true});
   }catch(error){
    await db.update(crewRequests).set({status:"failed",failureCode:error instanceof Error?error.message.slice(0,180):"assignment_failed"}).where(eq(crewRequests.id,requestId)).catch(()=>undefined);
    throw error;
   }
  }
  if(!["assign","remove"].includes(action)||!/^[0-9a-f-]{36}$/i.test(scheduleId)||!/^[0-9a-f-]{36}$/i.test(pilotId))return NextResponse.json({error:"Choose a valid schedule, pilot and crew action."},{status:400});
  const [scheduleRaw,memberRaw]=await Promise.all([
   ifFetch<Schedule[]|{items?:Schedule[]}>(`/live/organizations/${ORGANIZATION_ID}/schedules?page=1&pageSize=100`,session),
   ifFetch<Member[]|{items?:Member[]}>(`/live/organizations/${ORGANIZATION_ID}/members`,session)
  ]);
  const schedule=unwrap(scheduleRaw).find(s=>s.id===scheduleId),member=unwrap(memberRaw).find(m=>m.userId===pilotId);
  if(!schedule||![1,2,3,4].includes(schedule.status))return NextResponse.json({error:"This schedule is no longer editable."},{status:409});
  if(action==="assign"&&!member)return NextResponse.json({error:"This pilot is not a current organisation member."},{status:404});
  if(action==="assign"){
   const [fleetSetting]=await getDb().select({value:appSettings.value}).from(appSettings).where(eq(appSettings.key,"fleet_management:"+schedule.aircraftId)).limit(1);
   const availability=String((fleetSetting?.value as {availability?:string}|undefined)?.availability||"operational");
   if(availability!=="operational")return NextResponse.json({error:"Aircraft is marked "+availability+" in Fleet Management and cannot receive new crew assignments."},{status:409});
   const role=Number(body.role);if(![0,1,2].includes(role))return NextResponse.json({error:"Choose a supported Infinite Flight crew role."},{status:400});
   await ifFetch(`/live/schedules/${scheduleId}/crew/${pilotId}`,session,{method:"PUT",body:JSON.stringify({role})});
  }else{
   if(!(schedule.crew||[]).some(c=>c.userId===pilotId))return NextResponse.json({error:"This pilot is not assigned to the selected schedule."},{status:409});
   await ifFetch(`/live/schedules/${scheduleId}/crew/${pilotId}`,session,{method:"DELETE"});
  }
  const actionName=action==="assign"?"crew_member_assigned":"crew_member_removed";
  await getDb().insert(auditLogs).values([
   {id:randomUUID(),actorIfcUserId:identity.id,action:actionName,targetType:"schedule",targetId:scheduleId,metadata:{pilotId,role:body.role??null,callsign:schedule.callsign}},
   {id:randomUUID(),actorIfcUserId:identity.id,action:actionName,targetType:"pilot",targetId:pilotId,metadata:{scheduleId,callsign:schedule.callsign,role:body.role??null}}
  ]);
  return NextResponse.json({success:true});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Could not update crew assignment."},{status:Number((error as {status?:number})?.status)||500})}
}
