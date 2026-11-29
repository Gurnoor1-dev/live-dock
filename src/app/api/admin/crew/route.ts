import { randomUUID } from "node:crypto";
import { NextRequest,NextResponse } from "next/server";
import { and,desc,eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { appUsers,auditLogs,crewRequests } from "@/lib/db/schema";
import { ifFetch,ORGANIZATION_ID,requireIFSession,requireOrganizationAdmin } from "@/lib/infinite-flight/server";
type Crew={userId:string;username?:string|null;role:number};
type Schedule={id:string;callsign:string;aircraftId:string;status:number;originIcao:string;destinationIcao:string;crew?:Crew[]};
type Member={userId:string;username:string|null;role:number;joinedAt:string;activeLifts:number};
type Aircraft={id:string;registration:string};
export const runtime="nodejs";
export const dynamic="force-dynamic";
const unwrap=<T,>(v:T[]|{items?:T[]}|null|undefined):T[]=>Array.isArray(v)?v:(v?.items||[]);
export async function GET(){
 try{
  const {session,identity}=await requireIFSession();await requireOrganizationAdmin(session);
  const [scheduleRaw,memberRaw,aircraftRaw,requests,users]=await Promise.all([
   ifFetch<Schedule[]|{items?:Schedule[]}>(`/live/organizations/${ORGANIZATION_ID}/schedules?page=1&pageSize=100`,session),
   ifFetch<Member[]|{items?:Member[]}>(`/live/organizations/${ORGANIZATION_ID}/members`,session),
   ifFetch<Aircraft[]>(`/live/organizations/${ORGANIZATION_ID}/aircraft`,session),
   getDb().select().from(crewRequests).orderBy(desc(crewRequests.createdAt)).limit(100),
   getDb().select({ifcUserId:appUsers.ifcUserId,discordUsername:appUsers.discordUsername,discordUserId:appUsers.discordUserId,onboardingCompletedAt:appUsers.onboardingCompletedAt}).from(appUsers)
  ]);
  const schedules=unwrap(scheduleRaw),members=unwrap(memberRaw),registry=new Map(users.map(u=>[u.ifcUserId,u]));
  const registrations=new Map((aircraftRaw||[]).map(a=>[a.id,a.registration]));
  return NextResponse.json({schedules:schedules.map(s=>({...s,registration:registrations.get(s.aircraftId)||"Unknown"})),members:members.map(m=>({...m,appUser:registry.get(m.userId)||null})),requests},{headers:{"Cache-Control":"private, no-store"}});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Unable to load crew management."},{status:Number((error as {status?:number})?.status)||500})}
}
export async function POST(request:NextRequest){
 try{
  const {session,identity}=await requireIFSession();await requireOrganizationAdmin(session);
  const body=await request.json().catch(()=>({})) as {action?:string;scheduleId?:string;pilotId?:string;role?:number};
  const action=String(body.action||""),scheduleId=String(body.scheduleId||""),pilotId=String(body.pilotId||"");
  if(!["assign","remove"].includes(action)||!/^[0-9a-f-]{36}$/i.test(scheduleId)||!/^[0-9a-f-]{36}$/i.test(pilotId))return NextResponse.json({error:"Choose a valid schedule, pilot and crew action."},{status:400});
  const [scheduleRaw,memberRaw]=await Promise.all([
   ifFetch<Schedule[]|{items?:Schedule[]}>(`/live/organizations/${ORGANIZATION_ID}/schedules?page=1&pageSize=100`,session),
   ifFetch<Member[]|{items?:Member[]}>(`/live/organizations/${ORGANIZATION_ID}/members`,session)
  ]);
  const schedule=unwrap(scheduleRaw).find(s=>s.id===scheduleId),member=unwrap(memberRaw).find(m=>m.userId===pilotId);
  if(!schedule||![1,2,3,4].includes(schedule.status))return NextResponse.json({error:"This schedule is no longer editable."},{status:409});
  if(!member)return NextResponse.json({error:"This pilot is not a current organisation member."},{status:404});
  if(action==="assign"){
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
