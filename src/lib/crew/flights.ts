import "server-only";
import { and, asc, eq, gt, inArray } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { appUsers, crewFlights, crewPilots, crewPireps, crewRequests } from "@/lib/db/schema";
import { ifFetch, ORGANIZATION_ID } from "@/lib/infinite-flight/server";
import type { IFSession } from "@/lib/infinite-flight/session";
import { sendDiscordMessage, separator, textDisplay, v2Container } from "@/lib/discord/components";

type List<T> = T[] | { items?: T[] };
const list = <T,>(v: List<T>) => Array.isArray(v) ? v : v.items || [];
type Flight = { id: string; status: number; originIcao?: string; destinationIcao?: string; actualDepartureUtc?: string; actualArrivalUtc?: string; pilotFlightTimes?: Array<{ userId: string; flightTimeSeconds?: number }> };
type Row = typeof crewFlights.$inferSelect;
export const duration = (m: number) => `${Math.floor(m / 60)}h ${m % 60}m`;

export async function pilotCode(ifcUserId: string) {
  const db = getDb();
  const find = () => db.select().from(crewPilots).where(eq(crewPilots.ifcUserId, ifcUserId)).limit(1);
  let [row] = await find();
  if (!row) { await db.insert(crewPilots).values({ ifcUserId }).onConflictDoNothing(); [row] = await find(); }
  return `VB${String(row.number).padStart(3, "0")}`;
}

async function dm(discordId: string, color: number, title: string, body: string, buttons: unknown[]) {
  const response = await fetch("https://discord.com/api/v10/users/@me/channels", {
    method: "POST",
    headers: { Authorization: `Bot ${process.env.DISCORD_BOT_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ recipient_id: discordId })
  });
  if (!response.ok) throw new Error(`Could not open a DM (${response.status}).`);
  const channel = await response.json() as { id: string };
  await sendDiscordMessage(channel.id, { flags: 32768, allowed_mentions: { parse: [] }, components: [v2Container([textDisplay(`## ${title}`), separator(), textDisplay(body), ...(buttons.length ? [separator(), { type: 1, components: buttons }] : [])], color)] });
}
const discordOf = async (ifcUserId: string) => (await getDb().select().from(appUsers).where(eq(appUsers.ifcUserId, ifcUserId)).limit(1))[0]?.discordUserId;
const summary = async (f: Row) => `**Pilot ID:** ${await pilotCode(f.ifcUserId)}\n**Flight:** ${f.callsign}\n**Route:** ${f.origin} → ${f.destination}\n**Aircraft:** ${f.aircraft}`;

/** DM newly approved legs, then look for landings. Safe to run repeatedly. */
export async function syncCrewFlights(session: IFSession, { checkLandings = true } = {}) {
  const db = getDb();
  const since = new Date(Date.now() - 72 * 3600_000);
  const approved = await db.select().from(crewRequests).where(and(inArray(crewRequests.status, ["approved", "completed"]), gt(crewRequests.decidedAt, since)));
  const known = new Set((await db.select({ id: crewFlights.requestId }).from(crewFlights)).map(r => r.id));
  const fresh = approved.filter(r => !known.has(r.id));
  if (fresh.length) {
    const base = `/live/organizations/${ORGANIZATION_ID}`;
    const schedules = list(await ifFetch<List<{ id: string; callsign: string; originIcao: string; destinationIcao: string }>>(`${base}/schedules?page=1&pageSize=100`, session));
    const fleet = await ifFetch<Array<{ id: string; aircraftId: string; registration: string }>>(`${base}/aircraft`, session);
    const types = await ifFetch<Array<{ id: string; name: string }>>("/aircraft", session).catch(() => []);
    for (const r of fresh) {
      const s = schedules.find(x => x.id === r.scheduleId), a = fleet.find(x => x.id === r.aircraftId);
      if (!s || !a) continue;
      const type = types.find(t => t.id === a.aircraftId)?.name;
      await db.insert(crewFlights).values({ requestId: r.id, ifcUserId: r.pilotIfcUserId, aircraftId: r.aircraftId, callsign: s.callsign, aircraft: type ? `${type} · ${a.registration}` : a.registration, origin: s.originIcao, destination: s.destinationIcao, approvedAt: r.decidedAt! }).onConflictDoNothing();
    }
  }
  const errors: string[] = [];
  const site = new URL(process.env.IF_OAUTH_REDIRECT_URI!).origin;
  for (const f of await db.select().from(crewFlights).where(and(eq(crewFlights.state, "approved"), eq(crewFlights.dmSent, false)))) {
    try {
      const discordId = await discordOf(f.ifcUserId);
      if (!discordId) continue;
      await dm(discordId, 0x22c55e, "Request accepted. You can fly it", await summary(f), [{ type: 2, style: 5, label: "Dispatch", url: `${site}/my-flights` }]);
      await db.update(crewFlights).set({ dmSent: true }).where(eq(crewFlights.requestId, f.requestId));
    } catch (error) { errors.push((error as Error).message); }
  }
  if (!checkLandings) return { added: fresh.length, errors };

  // Two aircraft per run, least recently checked first, to respect the IF rate limit.
  const waiting = await db.select().from(crewFlights).where(and(eq(crewFlights.state, "approved"), gt(crewFlights.approvedAt, since))).orderBy(asc(crewFlights.checkedAt));
  let offered = 0;
  for (const aircraftId of [...new Set(waiting.map(f => f.aircraftId))].slice(0, 2)) {
    try {
      await db.update(crewFlights).set({ checkedAt: new Date() }).where(eq(crewFlights.aircraftId, aircraftId));
      const history = list(await ifFetch<List<Flight>>(`/live/aircraft/${aircraftId}/flights?page=1&pageSize=5`, session));
      for (const f of waiting.filter(x => x.aircraftId === aircraftId)) {
        const flight = history.find(h => h.status === 1 && h.originIcao === f.origin && h.actualArrivalUtc && Date.parse(h.actualArrivalUtc) > f.approvedAt.getTime() && h.pilotFlightTimes?.some(p => p.userId === f.ifcUserId));
        const discordId = flight && await discordOf(f.ifcUserId);
        if (!flight || !discordId) continue;
        const seconds = flight.pilotFlightTimes!.filter(p => p.userId === f.ifcUserId).reduce((n, p) => n + (p.flightTimeSeconds || 0), 0);
        const block = flight.actualDepartureUtc ? (Date.parse(flight.actualArrivalUtc!) - Date.parse(flight.actualDepartureUtc)) / 1000 : 0;
        const minutes = Math.min(1200, Math.round((seconds || block) / 60));
        if (minutes < 1) continue;
        const landed = { ...f, destination: flight.destinationIcao || f.destination };
        await dm(discordId, 0x14b8a6, "Flight landed", `${await summary(landed)}\n**Flight time:** ${duration(minutes)}`, [
          { type: 2, style: 3, label: "Log it", custom_id: `flight:log:${f.requestId}` },
          { type: 2, style: 2, label: "Don't log it", custom_id: `flight:skip:${f.requestId}` }
        ]);
        await db.update(crewFlights).set({ state: "offered", flightId: flight.id, minutes, destination: landed.destination }).where(eq(crewFlights.requestId, f.requestId));
        offered++;
      }
    } catch (error) { errors.push((error as Error).message); }
  }
  return { added: fresh.length, offered, errors };
}

/** Handles the Log it / Don't log it buttons and returns the replacement message. */
export async function decideFlight(log: boolean, requestId: string, discordId: string) {
  const db = getDb();
  const [user] = await db.select().from(appUsers).where(eq(appUsers.discordUserId, discordId)).limit(1);
  if (!user) throw new Error("This Discord account is not linked to a pilot.");
  const [f] = await db.update(crewFlights).set({ state: log ? "logged" : "skipped" })
    .where(and(eq(crewFlights.requestId, requestId), eq(crewFlights.ifcUserId, user.ifcUserId), eq(crewFlights.state, "offered"))).returning();
  if (!f) throw new Error("This flight has already been answered.");
  if (log) {
    try {
      await db.insert(crewPireps).values({ id: `auto:${f.flightId}:${f.ifcUserId}`, pilotIfcUserId: f.ifcUserId, pilotName: user.ifcUsername, callsign: f.callsign, originIcao: f.origin, destinationIcao: f.destination, aircraft: f.aircraft, minutes: f.minutes!, remarks: "Verified by Infinite Flight", status: "approved", reviewedAt: new Date() }).onConflictDoNothing();
    } catch (error) {
      await db.update(crewFlights).set({ state: "offered" }).where(eq(crewFlights.requestId, requestId));
      throw error;
    }
  }
  return { flags: 32768, components: [v2Container([textDisplay(`## ${log ? "Flight logged" : "Not logged"}`), separator(), textDisplay(`${await summary(f)}\n**Flight time:** ${duration(f.minutes!)}`)], log ? 0x22c55e : 0x64748b)] };
}
