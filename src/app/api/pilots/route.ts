import { NextRequest,NextResponse } from "next/server";
import { and,desc,eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { appSettings,appUsers,auditLogs,crewRequests } from "@/lib/db/schema";
import { ifFetch,ORGANIZATION_ID,requireIFSession,requireOrganizationAdmin } from "@/lib/infinite-flight/server";
type Member={userId:string;username:string|null;role:number;joinedAt:string;activeLifts:number};
type Schedule={id:string;callsign:string;aircraftId:string;status:number;originIcao:string;destinationIcao:string;scheduledDepartureUtc?:string;isTimeless?:boolean;crew?:Array<{userId:string;username?:string|null;role:number}>};
type Aircraft={id:string;registration:string};
const unwrap=<T,>(v:T[]|{items?:T[]}|null|undefined):T[]=>Array.isArray(v)?v:(v?.items||[]);
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function GET(request:NextRequest){
 try{
  const {session,identity}=await requireIFSession();const requested=request.nextUrl.searchParams.get("pilotId")||identity.id;
  if(requested!==identity.id)await requireOrganizationAdmin(session);
  const db=getDb();
  const [stored,users,requests,audit]=await Promise.all([
   db.select({value:appSettings.value}).from(appSettings).where(eq(appSettings.key,"workspace_snapshot:"+identity.id)).limit(1),
   db.select().from(appUsers).where(eq(appUsers.ifcUserId,requested)).limit(1),
   db.select().from(crewRequests).where(eq(crewRequests.pilotIfcUserId,requested)).orderBy(desc(crewRequests.createdAt)).limit(50),
   db.select().from(auditLogs).where(and(eq(auditLogs.targetType,"pilot"),eq(auditLogs.targetId,requested))).orderBy(desc(auditLogs.createdAt)).limit(30)
  ]);
  const saved=stored[0]?.value as {expiresAt?:number;snapshot?:{members?:Member[];schedules?:Schedule[];aircraft?:Aircraft[]}}|undefined;
  const snapshot=saved?.snapshot&&Number(saved.expiresAt)>Date.now()?saved.snapshot:null;
  const [memberRaw,scheduleRaw,aircraftRaw]=snapshot?[snapshot.members||[],snapshot.schedules||[],snapshot.aircraft||[]]:await Promise.all([
   ifFetch<Member[]|{items?:Member[]}>(`/live/organizations/${ORGANIZATION_ID}/members`,session),
   ifFetch<Schedule[]|{items?:Schedule[]}>(`/live/organizations/${ORGANIZATION_ID}/schedules?page=1&pageSize=100`,session),
   ifFetch<Aircraft[]>(`/live/organizations/${ORGANIZATION_ID}/aircraft`,session)
  ]);
  const member=unwrap(memberRaw).find(m=>m.userId===requested);if(!member)return NextResponse.json({error:"This pilot is not a current organisation member."},{status:404});
  const schedules=unwrap(scheduleRaw),registrations=new Map((aircraftRaw||[]).map(a=>[a.id,a.registration]));
  const assigned=schedules.filter(s=>(s.crew||[]).some(c=>c.userId===requested)).map(s=>({...s,registration:registrations.get(s.aircraftId)||"Unknown aircraft",myRole:(s.crew||[]).find(c=>c.userId===requested)?.role}));
  const user=users[0];
  return NextResponse.json({profile:{userId:member.userId,username:member.username,role:member.role,joinedAt:member.joinedAt,activeLifts:member.activeLifts,discordLinked:Boolean(user?.discordUserId),discordUsername:user?.discordUsername||null,onboarded:Boolean(user?.onboardingCompletedAt)},assignedSchedules:assigned,requests,audit},{headers:{"Cache-Control":"private, no-store"}});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Unable to load pilot profile."},{status:Number((error as {status?:number})?.status)||500})}
}
