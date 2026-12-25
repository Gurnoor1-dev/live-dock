import "server-only";
type MessageResponse={id:string;channel_id:string};
const API="https://discord.com/api/v10";
function token(){const value=process.env.DISCORD_BOT_TOKEN;if(!value)throw new Error("DISCORD_BOT_TOKEN is not configured.");return value;}
export async function sendDiscordMessage(channelId:string,payload:Record<string,unknown>):Promise<MessageResponse>{const response=await fetch(`${API}/channels/${channelId}/messages`,{method:"POST",headers:{Authorization:"Bot "+token(),"Content-Type":"application/json"},body:JSON.stringify(payload),cache:"no-store"});const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error("Discord message failed (HTTP "+response.status+", code "+String(data.code??"unknown")+"): "+String(data.message||"unknown error")+(data.errors?" · "+JSON.stringify(data.errors):""));return data as MessageResponse;}
export async function editDiscordMessage(channelId:string,messageId:string,payload:Record<string,unknown>){const response=await fetch(`${API}/channels/${channelId}/messages/${messageId}`,{method:"PATCH",headers:{Authorization:"Bot "+token(),"Content-Type":"application/json"},body:JSON.stringify(payload),cache:"no-store"});if(!response.ok)throw new Error("Discord message update failed.");return response.json();}
export function v2Container(children:unknown[],accentColor?:number){return{type:17,components:children,...(accentColor?{accent_color:accentColor}:{})};}
export function textDisplay(content:string){return{type:10,content};}
export function separator(){return{type:14,divider:true,spacing:1};}
export function actionButton(label:string,customId:string,style:number){return{type:2,style,label,custom_id:customId};}
const COLOR={request:0x3b82f6,auto:0x22c55e,waitlist:0xf59e0b,landed:0x14b8a6};
const row=(...buttons:unknown[])=>({type:1,components:buttons});
function card(color:number,title:string,body:string,extra:unknown[]=[]){return v2Container([textDisplay(`## ${title}`),separator(),textDisplay(body),...(extra.length?[separator(),...extra]:[]),textDisplay("-# Virtual Blue · LiveDock")],color);}
export function crewRequestMessage(data:{discordUserId:string;requestId:string;pilot:string;registration:string;role:string;origin:string;destination:string;departure:string}){
 return{flags:32768,allowed_mentions:{parse:[],users:[data.discordUserId]},components:[card(COLOR.request,`${data.origin} → ${data.destination}`,`<@${data.discordUserId}> requested a leg.\n**Pilot:** ${data.pilot}\n**Aircraft:** ${data.registration}\n**Role:** ${data.role}\n**Departure:** ${data.departure}`,[row(actionButton("Approve",`crew:approve:${data.requestId}`,3),actionButton("Reject",`crew:reject:${data.requestId}`,4))])]};
}
export function autoCrewMessage(roleId:string,alertId:string,registration:string,details:string){
 return{flags:32768,allowed_mentions:{parse:[],roles:roleId?[roleId]:[]},components:[card(COLOR.auto,`${registration} is free to fly`,`${roleId?`<@&${roleId}> · `:""}Parked for more than 12 hours.\n\n${details}`,[row(actionButton("Assign to yourself",`auto:claim:${alertId}`,3))])]};
}
export function reviserMessage(roleId:string,alertId:string,registration:string,arrival:string,details:string){
 return{flags:32768,allowed_mentions:{parse:[],roles:roleId?[roleId]:[]},components:[card(COLOR.waitlist,`${registration} needs a crew`,`${roleId?`<@&${roleId}> · `:""}Waiting at **${arrival}** for more than 12 hours. Claim a seat to finish the flight.\n\n${details}`,[row(actionButton("Claim captain seat",`reviser:captain:${alertId}`,1),actionButton("Claim first officer seat",`reviser:first_officer:${alertId}`,2))])]};
}
export function notifierMessage(previous:string,registration:string,airport:string,origin:string,destination:string,discordUserId:string){
 return{flags:32768,allowed_mentions:{parse:[],users:[discordUserId]},components:[card(COLOR.landed,`You're up next: ${origin} → ${destination}`,`<@${discordUserId}>, **${previous}** has landed **${registration}** at **${airport}**.`)]};
}
