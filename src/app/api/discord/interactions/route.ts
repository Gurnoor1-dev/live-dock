import { createPublicKey,randomUUID,verify } from "node:crypto";
import { after,NextRequest,NextResponse } from "next/server";
import { and,eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { activeCrewAssignments,adminOperatorCredentials,appSettings,appUsers,auditLogs,automationAlerts,crewRequests,discordIntegrations } from "@/lib/db/schema";
import { ifFetch,ORGANIZATION_ID,requireOrganizationAdmin } from "@/lib/infinite-flight/server";
import type { IFSession } from "@/lib/infinite-flight/session";
import { openSecret,sealSecret } from "@/lib/security/secret-box";
import { editDiscordMessage } from "@/lib/discord/components";
import { stickyCrewAircraftSelection,stickyCrewScheduleSelection,stickyCrewSeatSelection,submitStickyCrewRequests } from "@/lib/automation/sticky-crew";
export const runtime="nodejs";
type Crew={userId:string;username?:string|null;role:number};
type Schedule={id:string;status:number;crew?:Crew[]};
type PilotTime={userId:string;username?:string;startSeconds:number};
type Flight={pilotFlightTimes?:PilotTime[]};
function verifiedTakeoffPilot(flight:Flight|undefined,crew:Crew[]){const first=[...(flight?.pilotFlightTimes||[])].filter(p=>p.userId&&Number.isFinite(p.startSeconds)).sort((a,b)=>a.startSeconds-b.startSeconds)[0];if(!first)return null;const member=crew.find(c=>c.userId===first.userId);return member?{userId:first.userId,username:first.username||member.username||null,startSeconds:first.startSeconds}:null;}
type Interaction={type:number;application_id?:string;token?:string;data?:{custom_id?:string;values?:string[]};member?:{user?:{id?:string}};user?:{id?:string};message?:{id?:string;channel_id?:string;components?:Array<Record<string,unknown>>}};
function validSignature(raw:string,timestamp:string,signature:string){const key=process.env.DISCORD_PUBLIC_KEY||"";if(!/^[a-f0-9]{64}$/i.test(key)||!/^[0-9]+$/.test(timestamp)||!/^[a-f0-9]{128}$/i.test(signature)||Math.abs(Date.now()-Number(timestamp)*1000)>300000)return false;const der=Buffer.concat([Buffer.from("302a300506032b6570032100","hex"),Buffer.from(key,"hex")]);return verify(null,Buffer.from(timestamp+raw),createPublicKey({key:der,format:"der",type:"spki"}),Buffer.from(signature,"hex"))}
async function refreshStored(session:IFSession){if(session.expiresAt>Date.now()+60000)return session;if(!session.refreshToken)throw new Error("Administrator session expired. Reconnect in User Management.");const form=new URLSearchParams({grant_type:"refresh_token",client_id:process.env.IF_OAUTH_CLIENT_ID||"",client_secret:process.env.IF_OAUTH_CLIENT_SECRET||"",refresh_token:session.refreshToken});const r=await fetch("https://api.infiniteflight.com/auth/v2/connect/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:form,cache:"no-store"});const d=await r.json();if(!r.ok||!d.access_token)throw new Error("Could not refresh the administrator session.");return{accessToken:d.access_token,refreshToken:d.refresh_token||session.refreshToken,expiresAt:Date.now()+Number(d.expires_in||1800)*1000}}
async function adminForDiscord(discordId:string){const db=getDb();const [user]=await db.select().from(appUsers).where(eq(appUsers.discordUserId,discordId)).limit(1);if(!user?.onboardingCompletedAt)throw new Error("This Discord account is not linked to a verified Live Dock administrator.");const [row]=await db.select().from(adminOperatorCredentials).where(eq(adminOperatorCredentials.ifcUserId,user.ifcUserId)).limit(1);if(!row)throw new Error("This administrator has not connected an operator account.");const session=await refreshStored(JSON.parse(openSecret(row.encryptedSession)) as IFSession);await db.update(adminOperatorCredentials).set({encryptedSession:sealSecret(JSON.stringify(session)),updatedAt:new Date()}).where(eq(adminOperatorCredentials.ifcUserId,user.ifcUserId));await requireOrganizationAdmin(session);return{session,actor:user.ifcUserId}}
async function anyAdmin(){const db=getDb();const rows=await db.select().from(adminOperatorCredentials);for(const row of rows){try{const session=await refreshStored(JSON.parse(openSecret(row.encryptedSession)) as IFSession);await requireOrganizationAdmin(session);await db.update(adminOperatorCredentials).set({encryptedSession:sealSecret(JSON.stringify(session)),updatedAt:new Date()}).where(eq(adminOperatorCredentials.ifcUserId,row.ifcUserId));return{session,actor:row.ifcUserId}}catch{}}throw new Error("No connected organisation administrator is available to assign crew.")}
function disable(components:Array<Record<string,unknown>>):Array<Record<string,unknown>>{return components.map(component=>{const copy={...component};if(Array.isArray(copy.components))copy.components=disable(copy.components as Array<Record<string,unknown>>);if(copy.type===2)copy.disabled=true;return copy})}
async function followup(appId:string,token:string,content:string){await fetch(`https://discord.com/api/v10/webhooks/${appId}/${token}`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({content,flags:64}),cache:"no-store"})}
async function disableOriginal(message:Interaction["message"]){if(message?.id&&message.channel_id&&message.components)await editDiscordMessage(message.channel_id,message.id,{components:disable(message.components)}).catch(()=>undefined)}
async function crewDecision(action:"approve"|"reject",id:string,discordId:string,message:Interaction["message"]){const db=getDb();const [request]=await db.select().from(crewRequests).where(eq(crewRequests.id,id)).limit(1);if(!request||request.status!=="pending")throw new Error("This crew request is no longer pending.");const [cfg]=await db.select().from(discordIntegrations).where(eq(discordIntegrations.id,"virtual-blue")).limit(1);if(!message?.id||message.id!==request.discordMessageId||message.channel_id!==cfg?.crewRequestsChannelId)throw new Error("This button does not belong to the active crew request message.");const {session,actor}=await adminForDiscord(discordId);const locked=await db.update(crewRequests).set({status:"processing",decidedByIfcUserId:actor}).where(and(eq(crewRequests.id,id),eq(crewRequests.status,"pending"))).returning({id:crewRequests.id});if(!locked.length)throw new Error("Another administrator has already processed this request.");if(action==="reject"){
  await db.update(crewRequests).set({status:"rejected",decidedAt:new Date()}).where(eq(crewRequests.id,id));
  await db.insert(auditLogs).values({id:randomUUID(),actorIfcUserId:actor,action:"crew_request_rejected",targetType:"crew_request",targetId:id,metadata:{seat:request.seat}});
  await disableOriginal(message);
  if(request.seat==="captain"){
   const [waitingFo]=await db.select().from(crewRequests).where(and(eq(crewRequests.scheduleId,request.scheduleId),eq(crewRequests.seat,"first_officer"),eq(crewRequests.status,"pending"))).limit(1);
   if(waitingFo){
    const promoted=await db.update(crewRequests).set({seat:"captain",failureCode:null}).where(and(eq(crewRequests.id,waitingFo.id),eq(crewRequests.status,"pending"))).returning({id:crewRequests.id,pilotIfcUserId:crewRequests.pilotIfcUserId,discordMessageId:crewRequests.discordMessageId});
    const item=promoted[0];
    if(item){
     if(item.discordMessageId&&cfg?.crewRequestsChannelId){
      try{
       const response=await fetch("https://discord.com/api/v10/channels/"+cfg.crewRequestsChannelId+"/messages/"+item.discordMessageId,{headers:{Authorization:"Bot "+(process.env.DISCORD_BOT_TOKEN||"")},cache:"no-store"});
       if(response.ok){
        const data=await response.json() as {components?:Array<Record<string,unknown>>};
        const updateText=(nodes:Array<Record<string,unknown>>):Array<Record<string,unknown>>=>nodes.map(node=>{
         const copy={...node};
         if(typeof copy.content==="string")copy.content=(copy.content as string).replace("**Role:** First Officer","**Role:** Captain");
         if(Array.isArray(copy.components))copy.components=updateText(copy.components as Array<Record<string,unknown>>);
         return copy;
        });
        await editDiscordMessage(cfg.crewRequestsChannelId,item.discordMessageId,{components:updateText(data.components||[])});
       }
      }catch{}
     }
     const [promotedPilot]=await db.select().from(appUsers).where(eq(appUsers.ifcUserId,item.pilotIfcUserId)).limit(1);
     if(promotedPilot?.discordUserId){
      try{
       const dm=await fetch("https://discord.com/api/v10/users/@me/channels",{method:"POST",headers:{Authorization:"Bot "+(process.env.DISCORD_BOT_TOKEN||""),"Content-Type":"application/json"},body:JSON.stringify({recipient_id:promotedPilot.discordUserId}),cache:"no-store"});
       if(dm.ok){const channel=await dm.json() as {id:string};await fetch("https://discord.com/api/v10/channels/"+channel.id+"/messages",{method:"POST",headers:{Authorization:"Bot "+(process.env.DISCORD_BOT_TOKEN||""),"Content-Type":"application/json"},body:JSON.stringify({content:"✈️ Your First Officer request has been promoted to **Captain** because the Captain request was rejected. Your existing request remains in the Crew Requests channel for administrator review.",allowed_mentions:{parse:[]}}),cache:"no-store"});}
      }catch{}
     }
    }
   }
  }
  return
}
 let assigned=false;try{const raw=await ifFetch<Schedule[]|{items?:Schedule[]}>(`/live/organizations/${ORGANIZATION_ID}/schedules?page=1&pageSize=100`,session);const schedules=Array.isArray(raw)?raw:raw.items||[];const schedule=schedules.find(s=>s.id===request.scheduleId);if(!schedule||![1,2,3,4].includes(schedule.status))throw new Error("Schedule is no longer available for requests.");const role=request.seat==="captain"?0:1;if(request.seat==="first_officer"&&!(schedule.crew||[]).some(c=>c.role===0))throw new Error("A Captain must be assigned in Infinite Flight before a First Officer request can be approved.");const occupant=(schedule.crew||[]).find(c=>c.role===role);if(occupant&&occupant.userId!==request.pilotIfcUserId)throw new Error("That seat has since been assigned.");if(!occupant){await ifFetch(`/live/schedules/${request.scheduleId}/crew/${request.pilotIfcUserId}`,session,{method:"PUT",body:JSON.stringify({role})});assigned=true}else assigned=true;await db.update(crewRequests).set({status:"approved",decidedAt:new Date(),failureCode:null}).where(eq(crewRequests.id,id));await db.update(activeCrewAssignments).set({status:"released"}).where(and(eq(activeCrewAssignments.scheduleId,request.scheduleId),eq(activeCrewAssignments.seat,request.seat),eq(activeCrewAssignments.status,"assigned")));await db.insert(activeCrewAssignments).values({id:randomUUID(),scheduleId:request.scheduleId,aircraftId:request.aircraftId,pilotIfcUserId:request.pilotIfcUserId,seat:request.seat,requestId:id,status:"assigned"});await db.insert(auditLogs).values({id:randomUUID(),actorIfcUserId:actor,action:"crew_request_approved",targetType:"crew_request",targetId:id,metadata:{seat:request.seat,pilotIfcUserId:request.pilotIfcUserId}});await disableOriginal(message)}catch(error){if(assigned){await db.update(crewRequests).set({status:"approved",failureCode:"database_sync_warning"}).where(eq(crewRequests.id,id)).catch(()=>undefined);await disableOriginal(message)}else{await db.update(crewRequests).set({status:"failed",failureCode:error instanceof Error?error.message.slice(0,180):"assignment_failed"}).where(eq(crewRequests.id,id)).catch(()=>undefined);await disableOriginal(message)}throw error}}
async function claim(alertId:string,discordId:string,requested:"auto"|"captain"|"first_officer",message:Interaction["message"]){const db=getDb();const [pilot]=await db.select().from(appUsers).where(eq(appUsers.discordUserId,discordId)).limit(1);if(!pilot?.onboardingCompletedAt)throw new Error("Link your Infinite Flight and Discord accounts in Live Dock before claiming a flight.");const [alert]=await db.select().from(automationAlerts).where(eq(automationAlerts.id,alertId)).limit(1);if(!alert||alert.status!=="open")throw new Error("This claim is no longer available.");const [cfg]=await db.select().from(discordIntegrations).where(eq(discordIntegrations.id,"virtual-blue")).limit(1);const expectedChannel=alert.alertType==="auto_crew"?cfg?.autoCrewChannelId:cfg?.scheduleReviserChannelId;if(!message?.id||message.id!==alert.discordMessageId||message.channel_id!==expectedChannel)throw new Error("This button does not belong to the active automation message.");const lock=await db.update(automationAlerts).set({status:"processing"}).where(and(eq(automationAlerts.id,alertId),eq(automationAlerts.status,"open"))).returning({id:automationAlerts.id});if(!lock.length)throw new Error("Another pilot has already claimed this flight.");let assigned=false;let removed:Crew|undefined;try{const {session,actor}=await anyAdmin();const raw=await ifFetch<Schedule[]|{items?:Schedule[]}>(`/live/organizations/${ORGANIZATION_ID}/schedules?page=1&pageSize=100`,session);const schedules=Array.isArray(raw)?raw:raw.items||[];const schedule=schedules.find(s=>s.id===alert.scheduleId);if(!schedule)throw new Error("Schedule is no longer available.");if(alert.alertType==="auto_crew"&&schedule.status!==1)throw new Error("This schedule is no longer available for Auto-Crew.");if(alert.alertType==="schedule_reviser"&&![2,3,4,6].includes(schedule.status))throw new Error("This flight is no longer eligible for Schedule Reviser.");if((alert.alertType==="auto_crew")!==(requested==="auto"))throw new Error("This claim button does not match the alert type.");const crew=schedule.crew||[];let seat:"captain"|"first_officer"=requested==="auto"?"captain":requested;let role=seat==="captain"?0:1;
 if(alert.alertType==="auto_crew"){if(crew.some(c=>c.role===0)&&crew.some(c=>c.role===1))throw new Error("Both crew seats have already been filled.");if(crew.some(c=>c.role===0))seat="first_officer";else seat="captain";role=seat==="captain"?0:1;if(requested!=="auto")throw new Error("Auto-Crew claims use the single Assign to Yourself button.");}
 else{const selected=crew.find(c=>c.role===role);if(selected){if(!crew.some(c=>c.role===0)||!crew.some(c=>c.role===1))throw new Error("Choose the open seat; an occupied seat cannot be replaced unless both seats are filled.");const log=await ifFetch<Flight[]|{items?:Flight[]}>(`/live/aircraft/${alert.aircraftId}/flights?page=1&pageSize=1`,session);const latest=Array.isArray(log)?log[0]:(log.items||[])[0];const takeoffPilot=verifiedTakeoffPilot(latest,crew);if(!takeoffPilot)throw new Error("Takeoff pilot could not be verified against the current crew. No existing crew was removed.");const takeoffId=takeoffPilot.userId;removed=crew.find(c=>c.userId!==takeoffPilot.userId&&(c.role===0||c.role===1));if(!removed)throw new Error("Unable to identify the inactive crew member.");const freedRole=removed.role;seat=freedRole===0?"captain":"first_officer";role=freedRole;if(requested!==seat)throw new Error("Only the "+(seat==="captain"?"Captain":"First Officer")+" seat is available; the other seat belongs to the takeoff pilot.");await ifFetch(`/live/schedules/${alert.scheduleId}/crew/${removed.userId}`,session,{method:"DELETE"});}}
 try{await ifFetch(`/live/schedules/${alert.scheduleId}/crew/${pilot.ifcUserId}`,session,{method:"PUT",body:JSON.stringify({role})});assigned=true}catch(error){if(removed){try{await ifFetch(`/live/schedules/${alert.scheduleId}/crew/${removed.userId}`,session,{method:"PUT",body:JSON.stringify({role:removed.role})})}catch(restoreError){await db.update(automationAlerts).set({status:"failed"}).where(eq(automationAlerts.id,alertId)).catch(()=>undefined);throw new Error("The new assignment failed and the previous crew member could not be restored. Admin intervention is required. "+(restoreError instanceof Error?restoreError.message:"Restore failed."))}}throw error}
 await db.update(automationAlerts).set({status:"claimed",claimedByIfcUserId:pilot.ifcUserId}).where(eq(automationAlerts.id,alertId));await db.update(activeCrewAssignments).set({status:"released"}).where(and(eq(activeCrewAssignments.scheduleId,alert.scheduleId),eq(activeCrewAssignments.seat,seat),eq(activeCrewAssignments.status,"assigned")));if(removed)await db.update(activeCrewAssignments).set({status:"released"}).where(and(eq(activeCrewAssignments.scheduleId,alert.scheduleId),eq(activeCrewAssignments.pilotIfcUserId,removed.userId),eq(activeCrewAssignments.status,"assigned")));await db.insert(activeCrewAssignments).values({id:randomUUID(),scheduleId:alert.scheduleId,aircraftId:alert.aircraftId,pilotIfcUserId:pilot.ifcUserId,seat,status:"assigned"});await db.insert(auditLogs).values({id:randomUUID(),actorIfcUserId:actor,action:"automation_claim",targetType:alert.alertType,targetId:alertId,metadata:{pilotIfcUserId:pilot.ifcUserId,seat,removedIfcUserId:removed?.userId||null}});await disableOriginal(message)
 }catch(error){if(!assigned)await db.update(automationAlerts).set({status:"open"}).where(and(eq(automationAlerts.id,alertId),eq(automationAlerts.status,"processing"))).catch(()=>undefined);else{await db.update(automationAlerts).set({status:"claimed",claimedByIfcUserId:pilot.ifcUserId}).where(eq(automationAlerts.id,alertId)).catch(()=>undefined);await disableOriginal(message)}throw error}}
async function editOriginal(appId:string,token:string,payload:Record<string,unknown>){
 const response=await fetch(`https://discord.com/api/v10/webhooks/${appId}/${token}/messages/@original`,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload),cache:"no-store"});
 if(!response.ok)throw new Error("Could not update the Sticky Crew selection message.");
}
async function stickyPanelIsCurrent(message:Interaction["message"]){
 if(!message?.id||!message.channel_id)return false;
 const [panel]=await getDb().select().from(appSettings).where(eq(appSettings.key,"sticky_crew_panel")).limit(1);
 const [config]=await getDb().select().from(appSettings).where(eq(appSettings.key,"sticky_crew_config")).limit(1);
 const panelState=panel?.value as {messageId?:string;channelId?:string}|undefined;
 const channelId=String((config?.value as {channelId?:string}|undefined)?.channelId||"");
 return Boolean(panelState?.messageId===message.id&&panelState.channelId===message.channel_id&&channelId===message.channel_id);
}
export async function POST(request:NextRequest){
 const raw=await request.text();const timestamp=request.headers.get("x-signature-timestamp")||"",signature=request.headers.get("x-signature-ed25519")||"";
 if(!validSignature(raw,timestamp,signature))return NextResponse.json({error:"Invalid Discord request signature."},{status:401});
 const interaction=JSON.parse(raw) as Interaction;
 if(interaction.type===1)return NextResponse.json({type:1});
 if(interaction.type!==3)return NextResponse.json({type:4,data:{content:"Unsupported interaction.",flags:64}});
 const discordId=interaction.member?.user?.id||interaction.user?.id||"",customId=interaction.data?.custom_id||"";
 if(!discordId||!customId)return NextResponse.json({type:4,data:{content:"Invalid interaction.",flags:64}});
 const [kind,action,id]=customId.split(":");
 if(kind==="sticky"){
  const isInitial=action==="aircraft";
  if(isInitial&&!await stickyPanelIsCurrent(interaction.message))return NextResponse.json({type:4,data:{content:"This Sticky Crew panel is no longer active. Ask an administrator to restore it.",flags:64}});
  const deferType=isInitial?5:6;
  after(async()=>{
   if(!interaction.application_id||!interaction.token)return;
   try{
    let payload:Record<string,unknown>;
    if(action==="aircraft"){
     const {session}=await anyAdmin();
     payload=await stickyCrewAircraftSelection(discordId,interaction.data?.values||[],session);
    }else if(action==="schedules"){
     payload=await stickyCrewScheduleSelection(discordId,interaction.data?.values||[]);
    }else if(action==="seat"){
     payload=await stickyCrewSeatSelection(discordId,(interaction.data?.values||[])[0]||"");
    }else if(action==="confirm"){
     const {session}=await anyAdmin();
     const result=await submitStickyCrewRequests(discordId,session);
     const done=result.created.length;
     const errors=result.errors.length?(" Not submitted: "+result.errors.join("; ")):"";
     payload={flags:32768|64,components:[{type:10,content:`${done} crew request${done===1?"":"s"} sent to the Crew Requests channel.${errors}`}]};
    }else throw new Error("Unknown Sticky Crew action.");
    await editOriginal(interaction.application_id,interaction.token,payload);
   }catch(error){
    await editOriginal(interaction.application_id,interaction.token,{flags:32768|64,components:[{type:10,content:"**Sticky Crew could not complete that action.**\\n"+(error instanceof Error?error.message:"Please try again.")}] }).catch(()=>followup(interaction.application_id!,interaction.token!,error instanceof Error?error.message:"Sticky Crew action failed.").catch(()=>undefined));
   }
  });
  return NextResponse.json({type:deferType,...(isInitial?{data:{flags:64}}:{})},{headers:{"Cache-Control":"no-store"}});
 }
 if(!id)return NextResponse.json({type:4,data:{content:"Invalid interaction.",flags:64}});
 after(async()=>{
  try{
   if(kind==="crew"&&(action==="approve"||action==="reject"))await crewDecision(action,id,discordId,interaction.message);
   else if(kind==="auto"&&action==="claim")await claim(id,discordId,"auto",interaction.message);
   else if(kind==="reviser"&&(action==="captain"||action==="first_officer"))await claim(id,discordId,action,interaction.message);
   else throw new Error("Unknown action.");
   if(interaction.application_id&&interaction.token)await followup(interaction.application_id,interaction.token,"Action completed successfully.");
  }catch(error){if(interaction.application_id&&interaction.token)await followup(interaction.application_id,interaction.token,error instanceof Error?error.message:"Action failed.").catch(()=>undefined)}
 });
 return NextResponse.json({type:6});
}
