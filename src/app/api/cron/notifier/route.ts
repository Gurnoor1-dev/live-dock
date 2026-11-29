import { timingSafeEqual } from "node:crypto";
import { NextRequest,NextResponse } from "next/server";
import { runNotifier,recordAutomationRun } from "@/lib/automation/worker";
export const runtime="nodejs";
function authorized(request:NextRequest){const secrets=[process.env.CRON_SECRET,process.env.NEON_CRON_SECRET].filter((value):value is string=>Boolean(value));const value=(request.headers.get("authorization")||"").replace(/^Bearer\s+/i,"");return Boolean(value&&secrets.some(secret=>secret.length===value.length&&timingSafeEqual(Buffer.from(secret),Buffer.from(value))))}
export async function GET(request:NextRequest){if(!authorized(request))return NextResponse.json({error:"Unauthorized"},{status:401});const started=Date.now();try{const result=await runNotifier();await recordAutomationRun("notifier",started,result);return NextResponse.json(result,{headers:{"Cache-Control":"no-store"}})}catch(error){await recordAutomationRun("notifier",started,undefined,error).catch(()=>undefined);return NextResponse.json({error:error instanceof Error?error.message:"Notifier failed."},{status:Number((error as {status?:number})?.status)||500,headers:{"Cache-Control":"no-store"}})}}
