import { sql } from "drizzle-orm";
import { boolean,index,integer,jsonb,pgTable,text,timestamp,uniqueIndex } from "drizzle-orm/pg-core";
export const appSettings=pgTable("app_settings",{key:text("key").primaryKey(),value:jsonb("value").$type<Record<string,unknown>>().notNull().default({}),updatedAt:timestamp("updated_at",{withTimezone:true}).notNull().defaultNow()});
export const appUsers=pgTable("app_users",{ifcUserId:text("ifc_user_id").primaryKey(),ifcUsername:text("ifc_username"),discordUserId:text("discord_user_id"),discordUsername:text("discord_username"),onboardingCompletedAt:timestamp("onboarding_completed_at",{withTimezone:true}),createdAt:timestamp("created_at",{withTimezone:true}).notNull().defaultNow(),updatedAt:timestamp("updated_at",{withTimezone:true}).notNull().defaultNow()},t=>[uniqueIndex("app_users_discord_user_id_uq").on(t.discordUserId)]);
export const applicationCodes=pgTable("application_codes",{id:text("id").primaryKey(),codeHash:text("code_hash").notNull().unique(),issuedToIfcUserId:text("issued_to_ifc_user_id"),createdByIfcUserId:text("created_by_ifc_user_id").notNull(),expiresAt:timestamp("expires_at",{withTimezone:true}),usedAt:timestamp("used_at",{withTimezone:true}),usedByIfcUserId:text("used_by_ifc_user_id"),revokedAt:timestamp("revoked_at",{withTimezone:true}),createdAt:timestamp("created_at",{withTimezone:true}).notNull().defaultNow()},t=>[index("application_codes_status_idx").on(t.usedAt,t.expiresAt)]);
export const crewRequests=pgTable("crew_requests",{id:text("id").primaryKey(),scheduleId:text("schedule_id").notNull(),aircraftId:text("aircraft_id").notNull(),pilotIfcUserId:text("pilot_ifc_user_id").notNull(),seat:text("seat").notNull(),status:text("status").notNull().default("pending"),discordMessageId:text("discord_message_id"),decidedByIfcUserId:text("decided_by_ifc_user_id"),decidedAt:timestamp("decided_at",{withTimezone:true}),failureCode:text("failure_code"),createdAt:timestamp("created_at",{withTimezone:true}).notNull().defaultNow()},t=>[index("crew_requests_schedule_idx").on(t.scheduleId,t.status),index("crew_requests_pilot_idx").on(t.pilotIfcUserId,t.status),uniqueIndex("crew_requests_active_seat_uq").on(t.scheduleId,t.seat).where(sql.raw("status IN ('pending', 'processing', 'approved')"))]);
export const activeCrewAssignments=pgTable("active_crew_assignments",{id:text("id").primaryKey(),scheduleId:text("schedule_id").notNull(),aircraftId:text("aircraft_id").notNull(),pilotIfcUserId:text("pilot_ifc_user_id").notNull(),seat:text("seat").notNull(),requestId:text("request_id"),status:text("status").notNull().default("assigned"),createdAt:timestamp("created_at",{withTimezone:true}).notNull().defaultNow()},t=>[index("active_crew_schedule_idx").on(t.scheduleId,t.status),index("active_crew_pilot_idx").on(t.pilotIfcUserId,t.status)]);
export const discordIntegrations=pgTable("discord_integrations",{id:text("id").primaryKey(),guildId:text("guild_id"),crewRequestsChannelId:text("crew_requests_channel_id"),notifierChannelId:text("notifier_channel_id"),autoCrewChannelId:text("auto_crew_channel_id"),scheduleReviserChannelId:text("schedule_reviser_channel_id"),autoCrewRoleId:text("auto_crew_role_id"),waitlistRoleId:text("waitlist_role_id"),updatedByIfcUserId:text("updated_by_ifc_user_id"),updatedAt:timestamp("updated_at",{withTimezone:true}).notNull().defaultNow()});
export const featureSettings=pgTable("feature_settings",{featureKey:text("feature_key").primaryKey(),enabled:boolean("enabled").notNull().default(false),updatedByIfcUserId:text("updated_by_ifc_user_id"),updatedAt:timestamp("updated_at",{withTimezone:true}).notNull().defaultNow()});
export const adminOperatorCredentials=pgTable("admin_operator_credentials",{ifcUserId:text("ifc_user_id").primaryKey(),encryptedSession:text("encrypted_session").notNull(),connectedAt:timestamp("connected_at",{withTimezone:true}).notNull().defaultNow(),updatedAt:timestamp("updated_at",{withTimezone:true}).notNull().defaultNow()});
export const automationAlerts=pgTable("automation_alerts",{id:text("id").primaryKey(),alertKey:text("alert_key").notNull().unique(),alertType:text("alert_type").notNull(),aircraftId:text("aircraft_id").notNull(),scheduleId:text("schedule_id").notNull(),status:text("status").notNull().default("open"),discordMessageId:text("discord_message_id"),claimedByIfcUserId:text("claimed_by_ifc_user_id"),createdAt:timestamp("created_at",{withTimezone:true}).notNull().defaultNow()});
export const auditLogs=pgTable("audit_logs",{id:text("id").primaryKey(),actorIfcUserId:text("actor_ifc_user_id").notNull(),action:text("action").notNull(),targetType:text("target_type").notNull(),targetId:text("target_id").notNull(),metadata:jsonb("metadata").$type<Record<string,unknown>>().notNull().default({}),createdAt:timestamp("created_at",{withTimezone:true}).notNull().defaultNow()},t=>[index("audit_logs_created_idx").on(t.createdAt)]);
export const dispatchBriefings=pgTable("dispatch_briefings",{scheduleId:text("schedule_id").primaryKey(),pilotIfcUserId:text("pilot_ifc_user_id").notNull(),ofpId:text("ofp_id").notNull().unique(),rawXml:text("raw_xml").notNull(),data:jsonb("data").$type<Record<string,unknown>>().notNull(),syncStatus:text("sync_status").notNull().default("pending"),syncError:text("sync_error"),createdAt:timestamp("created_at",{withTimezone:true}).notNull().defaultNow(),updatedAt:timestamp("updated_at",{withTimezone:true}).notNull().defaultNow()},t=>[index("dispatch_briefings_pilot_idx").on(t.pilotIfcUserId)]);
export const notificationOutbox=pgTable("notification_outbox",{id:text("id").primaryKey(),eventType:text("event_type").notNull(),entityId:text("entity_id").notNull().unique(),status:text("status").notNull().default("pending"),attempts:integer("attempts").notNull().default(0),nextAttemptAt:timestamp("next_attempt_at",{withTimezone:true}),createdAt:timestamp("created_at",{withTimezone:true}).notNull().defaultNow()});
export const schema={appSettings,appUsers,applicationCodes,crewRequests,activeCrewAssignments,discordIntegrations,featureSettings,adminOperatorCredentials,automationAlerts,auditLogs,notificationOutbox,dispatchBriefings};

export const crewPireps = pgTable("crew_pireps", {
  id: text("id").primaryKey(),
  pilotIfcUserId: text("pilot_ifc_user_id").notNull(),
  pilotName: text("pilot_name"),
  callsign: text("callsign").notNull(),
  originIcao: text("origin_icao").notNull(),
  destinationIcao: text("destination_icao").notNull(),
  aircraft: text("aircraft").notNull(),
  minutes: integer("minutes").notNull(),
  remarks: text("remarks"),
  status: text("status").notNull().default("pending"),
  reviewerIfcUserId: text("reviewer_ifc_user_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true })
});

export const crewPilots = pgTable("crew_pilots", {
  number: integer("number").primaryKey().generatedAlwaysAsIdentity(),
  ifcUserId: text("ifc_user_id").notNull().unique()
});
export const crewFlights = pgTable("crew_flights", {
  requestId: text("request_id").primaryKey(),
  ifcUserId: text("ifc_user_id").notNull(),
  aircraftId: text("aircraft_id").notNull(),
  callsign: text("callsign").notNull(),
  aircraft: text("aircraft").notNull(),
  origin: text("origin").notNull(),
  destination: text("destination").notNull(),
  state: text("state").notNull().default("approved"),
  dmSent: boolean("dm_sent").notNull().default(false),
  flightId: text("flight_id"),
  minutes: integer("minutes"),
  approvedAt: timestamp("approved_at", { withTimezone: true }).notNull(),
  checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow()
});
