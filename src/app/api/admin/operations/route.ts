import { NextResponse } from "next/server";
import { desc,inArray } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { auditLogs,automationAlerts,crewRequests,notificationOutbox } from "@/lib/db/schema";
import { getAutomationHealth,runCrewReconciliation } from "@/lib/automation/worker";
import { ifFetch,ORGANIZATION_ID,requireIFSession,requireOrganizationAdmin } from "@/lib/infinite-flight/server";

export const runtime="nodejs";
export const dynamic="force-dynamic";

type Aircraft={id:string;registration:string;status:number;visibility:number;isFleetActiveSlot:boolean};
type Crew={userId:string;username?:string|null;role:number};
type Schedule={id:string;aircraftId:string;callsign:string;status:number;originIcao:string;destinationIcao:string;scheduledDepartureUtc?:string;isTimeless?:boolean;sequence:number;crew?:Crew[]};
const unwrap=<T,>(value:T[]|{items?:T[]}|null|undefined):T[]=>Array.isArray(value)?value:(value?.items||[]);

export async function GET(){
 try{
  const {session}=await requireIFSession();
  await requireOrganizationAdmin(session);
  const [aircraftRaw,scheduleRaw]=await Promise.all([
   ifFetch<Aircraft[]>(`/live/organizations/${ORGANIZATION_ID}/aircraft`,session),
   ifFetch<Schedule[]|{items?:Schedule[]}>(`/live/organizations/${ORGANIZATION_ID}/schedules?page=1&pageSize=100`,session)
  ]);
  const aircraft=aircraftRaw||[];
  const schedules=unwrap(scheduleRaw);
  const reconciliation=await runCrewReconciliation(session,schedules);
  const db=getDb();
  const [requests,alerts,outbox,audit,automation]=await Promise.all([
   db.select().from(crewRequests).orderBy(desc(crewRequests.createdAt)).limit(30),
   db.select().from(automationAlerts).orderBy(desc(automationAlerts.createdAt)).limit(20),
   db.select().from(notificationOutbox).orderBy(desc(notificationOutbox.createdAt)).limit(20),
   db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(15),
   getAutomationHealth()
  ]);
  const registrations=new Map(aircraft.map(item=>[item.id,item.registration]));
  const activeFlights=schedules.filter(item=>item.status===6).map(item=>({...item,registration:registrations.get(item.aircraftId)||"Unknown aircraft"}));
  const upcomingLegs=schedules.filter(item=>[1,2,3,4].includes(item.status)).sort((a,b)=>{
   if(a.isTimeless&&!b.isTimeless)return 1;
   if(!a.isTimeless&&b.isTimeless)return -1;
   return new Date(a.scheduledDepartureUtc||0).getTime()-new Date(b.scheduledDepartureUtc||0).getTime()||a.sequence-b.sequence;
  }).slice(0,20).map(item=>({...item,registration:registrations.get(item.aircraftId)||"Unknown aircraft"}));
  const flyable=aircraft.filter(item=>item.status===0&&item.visibility!==2&&item.isFleetActiveSlot);
  return NextResponse.json({
   refreshedAt:new Date().toISOString(),
   fleet:{total:aircraft.length,flyable:flyable.length,activeFlights:activeFlights.length,scheduledLegs:upcomingLegs.length},
   activeFlights,upcomingLegs,
   crewRequests:requests,
   automationAlerts:alerts,
   notificationOutbox:outbox,
   automation,
   reconciliation,
   audit
  },{headers:{"Cache-Control":"private, no-store"}});
 }catch(error){
  return NextResponse.json({error:error instanceof Error?error.message:"Unable to load Operations Control Center."},{status:Number((error as {status?:number})?.status)||500,headers:{"Cache-Control":"no-store"}});
 }
}
