import { NextResponse } from "next/server";
import { ifFetch, requireIFSession, requireOrganizationAdmin } from "@/lib/infinite-flight/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Airport = {
  icao?: string;
  icaoCode?: string;
  code?: string;
  name?: string;
  latitude?: number;
  longitude?: number;
  location?: { latitude?: number; longitude?: number };
};
type ModelSuggestion = {
  callsign?: unknown;
  flightType?: unknown;
  originIcao?: unknown;
  destinationIcao?: unknown;
};
type GroqResponse = { choices?: Array<{ message?: { content?: string | null }; finish_reason?: string }>; error?: { message?: string; type?: string; code?: string } };

function airportsFrom(value: unknown): Airport[] {
  if (Array.isArray(value)) return value as Airport[];
  if (value && typeof value === "object") {
    const result = value as { items?: unknown[]; airports?: unknown[] };
    if (Array.isArray(result.items)) return result.items as Airport[];
    if (Array.isArray(result.airports)) return result.airports as Airport[];
  }
  return [];
}

function jsonError(message: string, status = 502) {
  return NextResponse.json({ error: message }, {
    status,
    headers: { "Cache-Control": "no-store" }
  });
}

function parseSuggestions(raw: string): ModelSuggestion[] | null {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1)) as { suggestions?: ModelSuggestion[] };
    return Array.isArray(parsed.suggestions) ? parsed.suggestions : null;
  } catch {
    return null;
  }
}

// GPT-OSS 120B supports strict JSON-schema structured outputs on Groq.
const model = "openai/gpt-oss-120b";

export async function POST(request: Request) {
  try {
    const { session } = await requireIFSession();
    await requireOrganizationAdmin(session);

    const apiKey = process.env.GROQ_API_KEY;
    if (!apiKey) {
      return jsonError("Groq is not configured. Add GROQ_API_KEY to the server environment and redeploy.", 503);
    }

    const body = await request.json().catch(() => ({})) as { airline?: unknown };
    const airline = typeof body.airline === "string" ? body.airline.trim().slice(0, 48) : "";
    if (!/^[A-Za-z0-9 .&'-]{2,48}$/.test(airline)) {
      return jsonError("Enter a valid airline name.", 400);
    }

    // Infinite Flight remains the authoritative airport allow-list and source of
    // coordinates. The compact ICAO-only list keeps each model request inexpensive.
    const rawAirports = airportsFrom(await ifFetch<unknown>("/airports", session));
    const airportMap = new Map<string, Airport>();
    for (const airport of rawAirports) {
      const code = String(airport.icao || airport.icaoCode || airport.code || "").trim().toUpperCase();
      const latitude = Number(airport.latitude ?? airport.location?.latitude);
      const longitude = Number(airport.longitude ?? airport.location?.longitude);
      if (
        /^[A-Z]{4}$/.test(code) &&
        Number.isFinite(latitude) && Math.abs(latitude) <= 90 &&
        Number.isFinite(longitude) && Math.abs(longitude) <= 180
      ) {
        airportMap.set(code, { ...airport, latitude, longitude });
      }
    }

    if (!airportMap.size) {
      return jsonError("Infinite Flight airport reference data is unavailable. Refresh the workspace and retry.", 503);
    }

    const airportDirectory = [...airportMap.keys()].sort().join(",");
    const prompt = [
      "Find 3 distinct currently scheduled passenger routes operated by " + airline + ".",
      "Use your best available knowledge of current airline schedules. Prefer routes known to be actively served; exclude announced-only, historical, charter, and clearly discontinued routes. Do not claim live verification or invent certainty.",
      "Return a published flight number for each route where possible. callsign is the airline flight number. For JetBlue use B6 followed by the published digits.",
      "Every originIcao and destinationIcao MUST be copied exactly from this allowed Infinite Flight ICAO list. Never invent or convert codes. If a real route cannot be represented by two listed airports, choose a different route.",
      "flightType must be 1. Return exactly 3 unique routes as JSON with a top-level suggestions array.", \"flightType\": 1, \"originIcao\": \"XXXX\", \"destinationIcao\": \"YYYY\" }] }.",
      "Allowed ICAO codes: " + airportDirectory
    ].join("\n");

    // One Groq request per generation, using GPT-OSS 120B strict structured output.
    const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + apiKey },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: "You research airline routes and return only accurate structured data. Do not invent flight numbers or airport codes. Return JSON only." },
          { role: "user", content: prompt }
        ],
        reasoning_effort: "medium",
        max_completion_tokens: 900,
        response_format: {
          type: "json_schema",
          json_schema: {
            name: "airline_route_suggestions",
            strict: true,
            schema: {
              type: "object",
              properties: {
                suggestions: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      callsign: { type: "string" },
                      flightType: { type: "integer", enum: [1] },
                      originIcao: { type: "string" },
                      destinationIcao: { type: "string" }
                    },
                    required: ["callsign", "flightType", "originIcao", "destinationIcao"],
                    additionalProperties: false
                  }
                }
              },
              required: ["suggestions"],
              additionalProperties: false
            }
          }
        }
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(45000)
    });

    const result = await response.json().catch(() => ({})) as GroqResponse;

    if (!response.ok) {
      const message = result.error?.message || "Groq returned HTTP " + response.status + ".";
      if (response.status === 429) {
        return NextResponse.json({
          error: "Groq rate limit or quota reached for " + model + ". Please wait and retry, or check the Groq Console limits for this model.",
          groq: { model, status: response.status, type: result.error?.type, code: result.error?.code, message }
        }, { status: 429, headers: { "Cache-Control": "no-store" } });
      }
      if (response.status === 401 || response.status === 403) {
        return jsonError("Groq rejected the API key or access to this model. Check GROQ_API_KEY and your Groq project. " + message, 503);
      }
      return jsonError(message, 502);
    }

    const candidate = result.choices?.[0];
    const responseText = candidate?.message?.content?.trim();

    if (!responseText) {
      return jsonError(
        candidate?.finish_reason
          ? "Groq could not complete route research (" + candidate.finish_reason + "). Please try again."
          : "Groq returned an empty response. Please try again."
      );
    }

    const modelSuggestions = parseSuggestions(responseText);
    if (!modelSuggestions || modelSuggestions.length !== 3) {
      return jsonError("Groq did not return exactly three valid route suggestions. Please regenerate.");
    }

    const seenCallsigns = new Set<string>();
    const seenRoutes = new Set<string>();
    const suggestions = modelSuggestions.map(item => {
      const callsign = typeof item.callsign === "string"
        ? item.callsign.trim().toUpperCase().replace(/\s+/g, "")
        : "";
      const origin = typeof item.originIcao === "string" ? item.originIcao.trim().toUpperCase() : "";
      const destination = typeof item.destinationIcao === "string" ? item.destinationIcao.trim().toUpperCase() : "";

      if (!/^[A-Z0-9]{2,10}$/.test(callsign) || seenCallsigns.has(callsign)) {
        throw Object.assign(new Error("Groq returned a missing or duplicate flight number. Please regenerate."), { status: 502 });
      }
      if (airline.toLowerCase() === "jetblue" && !/^B6\d{1,4}$/.test(callsign)) {
        throw Object.assign(new Error("JetBlue flight numbers must use the B6 airline designator followed by digits. Please regenerate."), { status: 502 });
      }
      if (!/^[A-Z]{4}$/.test(origin) || !/^[A-Z]{4}$/.test(destination) || origin === destination) {
        throw Object.assign(new Error("Groq returned an invalid airport pair. Please regenerate."), { status: 502 });
      }

      const route = origin + "-" + destination;
      if (seenRoutes.has(route)) {
        throw Object.assign(new Error("Groq returned a duplicate route. Please regenerate."), { status: 502 });
      }

      const from = airportMap.get(origin);
      const to = airportMap.get(destination);
      if (!from || !to) {
        const invalid = [!from ? origin : "", !to ? destination : ""].filter(Boolean).join(", ");
        throw Object.assign(
          new Error("Groq selected airport code(s) not supported by Infinite Flight: " + invalid + ". Please regenerate; only airports in the supplied Infinite Flight directory can be used."),
          { status: 502 }
        );
      }

      seenCallsigns.add(callsign);
      seenRoutes.add(route);
      const point = (code: string, airport: Airport) => ({
        name: code,
        identifier: code,
        location: {
          latitude: Number(airport.latitude),
          longitude: Number(airport.longitude)
        }
      });

      return {
        callsign,
        flightType: 1,
        originIcao: origin,
        destinationIcao: destination,
        flightPlan: { flightPlanItems: [point(origin, from), point(destination, to)] }
      };
    });

    return NextResponse.json({ suggestions }, {
      headers: { "Cache-Control": "no-store" }
    });
  } catch (error) {
    const status = Number((error as { status?: number })?.status) || 500;
    return NextResponse.json({
      error: error instanceof Error ? error.message : "Unable to generate AI route suggestions."
    }, {
      status,
      headers: { "Cache-Control": "no-store" }
    });
  }
}
