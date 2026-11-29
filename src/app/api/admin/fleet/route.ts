import { randomUUID } from "node:crypto";
import { NextRequest,NextResponse } from "next/server";
import { desc,eq,like } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { appSettings,auditLogs } from "@/lib/db/schema";
import { ifFetch,ORGANIZATION_ID,requireIFSession,requireOrganizationAdmin } from "@/lib/infinite-flight/server";
type Aircraft={id:string;aircraftId:string;registration:string;status:number;visibility:number;isFleetActiveSlot:boolean;fleetRank:number};
type RecordData={availability:"operational"|"maintenance"|"unavailable";notes:string;maintenance:Array<{id:string;date:string;type:string;details:string;createdBy:string;createdAt:string}>;updatedAt?:string};
export const runtime="nodejs";
export const dynamic="force-dynamic";
const key=(id:string)=>"fleet_management:"+id;
export async function GET(){
 try{
  const {session}=await requireIFSession();await requireOrganizationAdmin(session);
  const [aircraftRaw,rows]=await Promise.all([
   ifFetch<Aircraft[]>(`/live/organizations/${ORGANIZATION_ID}/aircraft`,session),
   getDb().select({key:appSettings.key,value:appSettings.value}).from(appSettings).where(like(appSettings.key,"fleet_management:%"))
  ]);
  const settings=new Map(rows.map(row=>[row.key.slice("fleet_management:".length),row.value]));
  return NextResponse.json({aircraft:(aircraftRaw||[]).map(a=>({ ...a,management:(settings.get(a.id)||{availability:"operational",notes:"",maintenance:[]}) as RecordData}))},{headers:{"Cache-Control":"private, no-store"}});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Unable to load fleet management."},{status:Number((error as {status?:number})?.status)||500})}
}
export async function PATCH(request:NextRequest){
 try{
  const {session,identity}=await requireIFSession();await requireOrganizationAdmin(session);
  const body=await request.json().catch(()=>({})) as {aircraftId?:string;availability?:string;notes?:string;maintenance?:{type?:string;details?:string;date?:string}};
  const aircraftId=String(body.aircraftId||"");if(!/^[0-9a-f-]{36}$/i.test(aircraftId))return NextResponse.json({error:"Choose a valid aircraft."},{status:400});
  const fleet=await ifFetch<Aircraft[]>(`/live/organizations/${ORGANIZATION_ID}/aircraft`,session);const aircraft=(fleet||[]).find(a=>a.id===aircraftId);
  if(!aircraft)return NextResponse.json({error:"Aircraft is no longer in the organisation fleet."},{status:404});
  if(body.availability!==undefined&&!["operational","maintenance","unavailable"].includes(String(body.availability)))return NextResponse.json({error:"Choose a valid availability state."},{status:400});
  if(body.notes!==undefined&&String(body.notes).length>2000)return NextResponse.json({error:"Aircraft notes must be 2,000 characters or fewer."},{status:400});
  const db=getDb(),[stored]=await db.select({value:appSettings.value}).from(appSettings).where(eq(appSettings.key,key(aircraftId))).limit(1);
  const current=(stored?.value||{availability:"operational",notes:"",maintenance:[]}) as RecordData;
  const next:RecordData={availability:(body.availability||current.availability) as RecordData["availability"],notes:body.notes===undefined?current.notes:String(body.notes).trim(),maintenance:[...(current.maintenance||[])],updatedAt:new Date().toISOString()};
  if(body.maintenance){
   const type=String(body.maintenance.type||"").trim().slice(0,80),details=String(body.maintenance.details||"").trim().slice(0,1000),date=String(body.maintenance.date||new Date().toISOString().slice(0,10));
   if(!type||!details)return NextResponse.json({error:"Enter a maintenance type and details."},{status:400});
   if(!/^\d{4}-\d{2}-\d{2}$/.test(date))return NextResponse.json({error:"Enter a valid maintenance date."},{status:400});
   next.maintenance=[{id:randomUUID(),type,details,date,createdBy:identity.id,createdAt:new Date().toISOString()},...next.maintenance].slice(0,50);
  }
  await db.insert(appSettings).values({key:key(aircraftId),value:next as unknown as Record<string,unknown>,updatedAt:new Date()}).onConflictDoUpdate({target:appSettings.key,set:{value:next as unknown as Record<string,unknown>,updatedAt:new Date()}});
  await db.insert(auditLogs).values({id:randomUUID(),actorIfcUserId:identity.id,action:body.maintenance?"fleet_maintenance_added":"fleet_management_updated",targetType:"aircraft",targetId:aircraftId,metadata:{registration:aircraft.registration,availability:next.availability}});
  return NextResponse.json({success:true,management:next});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Could not update fleet management."},{status:Number((error as {status?:number})?.status)||500})}
}
