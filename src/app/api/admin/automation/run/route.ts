import { NextRequest,NextResponse } from "next/server";
import { requireIFSession,requireOrganizationAdmin } from "@/lib/infinite-flight/server";
import { getStickyCrewPanelStatus,recordAutomationRun,runAutoCrew,runScheduleReviser,runStickyCrew } from "@/lib/automation/worker";

export const runtime="nodejs";
export const maxDuration=60;

export async function GET(){try{const {session}=await requireIFSession();await requireOrganizationAdmin(session);const result=await getStickyCrewPanelStatus();return NextResponse.json(result,{headers:{"Cache-Control":"no-store"}})}catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Unable to verify Sticky Crew panel."},{status:Number((error as {status?:number})?.status)||500,headers:{"Cache-Control":"no-store"}})}}

export async function POST(request:NextRequest){
 try{
  const {session}=await requireIFSession();
  await requireOrganizationAdmin(session);
  const body=await request.json().catch(()=>({})) as {automation?:string};
  if(body.automation!=="auto-crew"&&body.automation!=="schedule-reviser"&&body.automation!=="sticky-crew"){
   return NextResponse.json({error:"Choose Auto Crew, Schedule Reviser or Sticky Crew."},{status:400});
  }
  const started=Date.now();
  const name=body.automation==="auto-crew"?"auto_crew":body.automation==="schedule-reviser"?"schedule_reviser":"sticky_crew";
  try{const result=body.automation==="auto-crew"?await runAutoCrew():body.automation==="schedule-reviser"?await runScheduleReviser():await runStickyCrew();await recordAutomationRun(name,started,result);return NextResponse.json(result,{headers:{"Cache-Control":"no-store"}})}catch(error){await recordAutomationRun(name,started,undefined,error).catch(()=>undefined);throw error}
 }catch(error){
  const status=Number((error as {status?:number})?.status)||500;
  return NextResponse.json({error:error instanceof Error?error.message:"Unable to run automation."},{status,headers:{"Cache-Control":"no-store"}});
 }
}
