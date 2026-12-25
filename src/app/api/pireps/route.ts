import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { and, desc, eq, ne, sql } from "drizzle-orm";
import { pilotCode } from "@/lib/crew/flights";
import { getDb } from "@/lib/db";
import { appUsers, crewPireps } from "@/lib/db/schema";
import { requireIFSession, requireOrganizationAdmin } from "@/lib/infinite-flight/server";

export const runtime = "nodejs";
const fail = (error: string, status: number) => NextResponse.json({ error }, { status });
const caught = (e: unknown) => {
  const status = (e as { status?: number })?.status;
  if (status) return fail((e as Error).message, status);
  console.error("pireps", e);
  return fail("The logbook is unavailable. Try again shortly.", 500);
};

async function pilot() {
  const { session, identity } = await requireIFSession();
  const [user] = await getDb().select().from(appUsers).where(eq(appUsers.ifcUserId, identity.id)).limit(1);
  if (!user?.onboardingCompletedAt) throw Object.assign(new Error("Complete your pilot profile first."), { status: 403 });
  return { session, identity, admin: () => requireOrganizationAdmin(session).then(() => true, () => false) };
}

export async function GET() {
  try {
    const { identity, admin } = await pilot();
    const db = getDb();
    const mine = await db.select().from(crewPireps).where(eq(crewPireps.pilotIfcUserId, identity.id)).orderBy(desc(crewPireps.createdAt)).limit(50);
    const [total] = await db.select({ minutes: sql<number>`coalesce(sum(${crewPireps.minutes}),0)::int` }).from(crewPireps)
      .where(and(eq(crewPireps.pilotIfcUserId, identity.id), eq(crewPireps.status, "approved")));
    const queue = (await admin())
      ? await db.select().from(crewPireps).where(and(eq(crewPireps.status, "pending"), ne(crewPireps.pilotIfcUserId, identity.id))).orderBy(crewPireps.createdAt).limit(50)
      : null;
    return NextResponse.json({ mine, queue, minutes: total.minutes, pilotId: await pilotCode(identity.id) }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) { return caught(e); }
}

export async function POST(request: Request) {
  try {
    const { identity } = await pilot();
    const body = await request.json().catch(() => null) as Record<string, unknown> | null;
    const read = (key: string) => String(body?.[key] ?? "").trim();
    const callsign = read("callsign").toUpperCase(), originIcao = read("originIcao").toUpperCase(), destinationIcao = read("destinationIcao").toUpperCase(), aircraft = read("aircraft");
    const minutes = Number(body?.minutes);
    if (!callsign || callsign.length > 20 || !aircraft || aircraft.length > 40 || !/^[A-Z0-9]{4}$/.test(originIcao) || !/^[A-Z0-9]{4}$/.test(destinationIcao) || !Number.isInteger(minutes) || minutes < 1 || minutes > 1200)
      return fail("Check the callsign, airport codes, aircraft and flight time (1 to 1200 minutes).", 400);
    await getDb().insert(crewPireps).values({ id: randomUUID(), pilotIfcUserId: identity.id, pilotName: identity.username, callsign, originIcao, destinationIcao, aircraft, minutes, remarks: read("remarks").slice(0, 500) || null });
    return NextResponse.json({ ok: true }, { status: 201 });
  } catch (e) { return caught(e); }
}

export async function PATCH(request: Request) {
  try {
    const { identity, admin } = await pilot();
    if (!(await admin())) return fail("Only organisation admins can review flight reports.", 403);
    const body = await request.json().catch(() => null) as { id?: string; status?: string } | null;
    if (!body?.id || (body.status !== "approved" && body.status !== "rejected")) return fail("Invalid review.", 400);
    const done = await getDb().update(crewPireps).set({ status: body.status, reviewerIfcUserId: identity.id, reviewedAt: new Date() })
      .where(and(eq(crewPireps.id, body.id), eq(crewPireps.status, "pending"), ne(crewPireps.pilotIfcUserId, identity.id))).returning({ id: crewPireps.id });
    return done.length ? NextResponse.json({ ok: true }) : fail("That report was already reviewed, or it is your own.", 409);
  } catch (e) { return caught(e); }
}
