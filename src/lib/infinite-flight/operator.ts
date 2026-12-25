import "server-only";
import { desc } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { adminOperatorCredentials } from "@/lib/db/schema";
import { ifFetch,ORGANIZATION_ID } from "@/lib/infinite-flight/server";
import type { IFSession } from "@/lib/infinite-flight/session";
import { loadOperatorSession } from "@/lib/infinite-flight/operator-session";
export async function getScheduleWriterSession(pilotSession:IFSession):Promise<IFSession|null>{
 try{
  const org=await ifFetch<{role:number}>("/live/organizations/"+ORGANIZATION_ID,pilotSession);
  if(org.role===1||org.role===2)return pilotSession;
 }catch{}
 const [row]=await getDb().select().from(adminOperatorCredentials).orderBy(desc(adminOperatorCredentials.updatedAt)).limit(1);
 if(!row)return null;
 try{
  const session=await loadOperatorSession(row.ifcUserId);if(!session)return null;
  const org=await ifFetch<{role:number}>("/live/organizations/"+ORGANIZATION_ID,session);
  return org.role===1||org.role===2?session:null;
 }catch{return null;}
}