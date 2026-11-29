import { randomUUID } from "node:crypto";
import { NextRequest,NextResponse } from "next/server";
import { and,eq,inArray } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { appSettings,appUsers,crewRequests,discordIntegrations } from "@/lib/db/schema";
import { crewRequestMessage,sendDiscordMessage } from "@/lib/discord/components";
import { runCrewReconciliation } from "@/lib/automation/worker";
import { ifFetch,ORGANIZATION_ID,requireIFSession } from "@/lib/infinite-flight/server";
type Crew={userId:string;role:number};
type Schedule={id:string;callsign:string;aircraftId:string;originIcao:string;destinationIcao:string;status:number;isTimeless:boolean;scheduledDepartureUtc?:string;crew?:Crew[]};
type Aircraft={id:string;aircraftId:string;registration:string;status:number;visibility:number;isFleetActiveSlot:boolean};
const ACTIVE_REQUESTS=["pending","processing","approved"];
export const runtime="nodejs";
export async function GET(){
 try{
  await requireIFSession();
  const rows=await getDb().select({scheduleId:crewRequests.scheduleId,seat:crewRequests.seat,status:crewRequests.status}).from(crewRequests).where(inArray(crewRequests.status,ACTIVE_REQUESTS));
  return NextResponse.json({requests:rows},{headers:{"Cache-Control":"no-store"}});
 }catch(error){
  return NextResponse.json({error:error instanceof Error?error.message:"Unable to load seat requests."},{status:Number((error as {status?:number})?.status)||500});
 }
}
export async function POST(request:NextRequest){
 try{
  const {session,identity}=await requireIFSession();
  const body=await request.json().catch(()=>({})) as {scheduleId?:string};
  const scheduleId=String(body.scheduleId||"");
  if(!/^[0-9a-f-]{36}$/i.test(scheduleId))return NextResponse.json({error:"Choose a valid schedule."},{status:400});
  const db=getDb();
  const [pilot]=await db.select().from(appUsers).where(eq(appUsers.ifcUserId,identity.id)).limit(1);
  if(!pilot?.onboardingCompletedAt||!pilot.discordUserId)return NextResponse.json({error:"Complete your first-login verification before requesting a flight."},{status:403});
  const [integration]=await db.select().from(discordIntegrations).where(eq(discordIntegrations.id,"virtual-blue")).limit(1);
  if(!integration?.crewRequestsChannelId)return NextResponse.json({error:"Crew Requests Discord channel is not configured."},{status:503});
  const [raw,aircraftRaw]=await Promise.all([
   ifFetch<Schedule[]|{items?:Schedule[]}>(`/live/organizations/${ORGANIZATION_ID}/schedules?page=1&pageSize=100`,session),
   ifFetch<Aircraft[]>(`/live/organizations/${ORGANIZATION_ID}/aircraft`,session)
  ]);
  const schedules=Array.isArray(raw)?raw:raw.items||[];
  const schedule=schedules.find(s=>s.id===scheduleId);
  if(!schedule||![1,2,3,4].includes(schedule.status))return NextResponse.json({error:"This schedule is no longer available."},{status:409});
  const [fleetSetting]=await db.select({value:appSettings.value}).from(appSettings).where(eq(appSettings.key,"fleet_management:"+schedule.aircraftId)).limit(1);
  const fleetAvailability=String((fleetSetting?.value as {availability?:string}|undefined)?.availability||"operational");
  if(fleetAvailability!=="operational")return NextResponse.json({error:"This aircraft is marked "+fleetAvailability+" in Fleet Management and is not accepting new crew requests."},{status:409});
  await runCrewReconciliation(session,schedules);
  const crew=schedule.crew||[];
  const captainAssigned=crew.some(c=>c.role===0);
  const firstOfficerAssigned=crew.some(c=>c.role===1);
  // Crew booking is sequential: Captain is always requested first; FO opens only after IF confirms a Captain.
  const seat: "captain"|"first_officer" = captainAssigned ? "first_officer" : "captain";
  if(seat==="first_officer"&&!captainAssigned)return NextResponse.json({error:"A Captain must be assigned before a First Officer request can be made."},{status:409});
  if((seat==="captain"&&captainAssigned)||(seat==="first_officer"&&firstOfficerAssigned))return NextResponse.json({error:"That seat is already assigned in Infinite Flight."},{status:409});
  const [existing]=await db.select({id:crewRequests.id,pilotIfcUserId:crewRequests.pilotIfcUserId}).from(crewRequests).where(and(eq(crewRequests.scheduleId,scheduleId),eq(crewRequests.seat,seat),inArray(crewRequests.status,ACTIVE_REQUESTS))).limit(1);
  if(existing)return NextResponse.json({error:seat==="captain"?"A Captain request is already awaiting a decision or has been approved.":"A First Officer request is already awaiting a decision or has been approved."},{status:409});
  const selectedAircraft=(aircraftRaw||[]).find(a=>a.id===schedule.aircraftId);
  if(!selectedAircraft)return NextResponse.json({error:"The aircraft for this schedule is no longer listed in the organisation fleet."},{status:409});
  const id=randomUUID();
  try{await db.insert(crewRequests).values({id,scheduleId,aircraftId:schedule.aircraftId,pilotIfcUserId:identity.id,seat,status:"pending"});}
  catch{return NextResponse.json({error:"A request for this crew position already exists."},{status:409});}
  const departure=schedule.isTimeless?"**Anytime**":schedule.scheduledDepartureUtc?`<t:${Math.floor(new Date(schedule.scheduledDepartureUtc).getTime()/1000)}:F>`:"**Anytime**";
  try{
   const sent=await sendDiscordMessage(integration.crewRequestsChannelId,crewRequestMessage({
    discordUserId:pilot.discordUserId,requestId:id,pilot:pilot.ifcUsername||identity.username||"Infinite Flight pilot",
    registration:selectedAircraft.registration||"Aircraft",role:seat==="captain"?"Captain":"First Officer",
    origin:schedule.originIcao,destination:schedule.destinationIcao,departure
   }));
   await db.update(crewRequests).set({discordMessageId:sent.id}).where(eq(crewRequests.id,id));
   return NextResponse.json({success:true,requestId:id,seat},{status:201});
  }catch(error){
   await db.update(crewRequests).set({status:"failed",failureCode:"discord_delivery_failed"}).where(eq(crewRequests.id,id));
   throw error;
  }
 }catch(error){
  return NextResponse.json({error:error instanceof Error?error.message:"Could not submit crew request."},{status:Number((error as {status?:number})?.status)||500});
 }
}
