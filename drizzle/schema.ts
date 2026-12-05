import {
  bigint,
  boolean,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";

/**
 * Postgres schema (Neon). The app previously ran on MySQL; the enum types
 * below preserve the same value sets as the former mysqlEnum columns.
 */
export const userRoleEnum = pgEnum("user_role", ["user", "admin"]);

export const mediaCategoryEnum = pgEnum("media_category", [
  "brand",
  "service",
  "clinician",
  "facility",
  "document",
]);

export const appointmentStatusEnum = pgEnum("appointment_status", [
  "new",
  "contacted",
  "closed",
]);

export const followUpMessageStatusEnum = pgEnum("follow_up_message_status", [
  "draft_copied",
  "whatsapp_opened",
]);

export const queueStatusEnum = pgEnum("queue_status", [
  "waiting",
  "serving",
  "done",
  "skipped",
]);

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  // Local credentials (optional): OAuth users have neither; users created in
  // the admin panel authenticate with username + scrypt passwordHash.
  username: varchar("username", { length: 64 }).unique(),
  passwordHash: varchar("passwordHash", { length: 255 }),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  loginMethod: varchar("loginMethod", { length: 64 }),
  role: userRoleEnum("role").default("user").notNull(),
  createdAt: timestamp("createdAt", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updatedAt", { withTimezone: true })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
  lastSignedIn: timestamp("lastSignedIn", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const clinicProfiles = pgTable("clinic_profiles", {
  id: serial("id").primaryKey(),
  name: varchar("name", { length: 160 }).notNull(),
  tagline: varchar("tagline", { length: 255 }).notNull(),
  address: text("address").notNull(),
  whatsappUrl: varchar("whatsappUrl", { length: 500 }).notNull(),
  instagramUrl: varchar("instagramUrl", { length: 500 }),
  captchaEnabled: boolean("captchaEnabled").default(true).notNull(),
  updatedAt: timestamp("updatedAt", { withTimezone: true })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

export const services = pgTable("services", {
  id: serial("id").primaryKey(),
  name: varchar("name", { length: 160 }).notNull(),
  summary: text("summary").notNull(),
  imageUrl: text("imageUrl").notNull(),
  sortOrder: integer("sortOrder").default(0).notNull(),
  isPublished: boolean("isPublished").default(true).notNull(),
  createdAt: timestamp("createdAt", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updatedAt", { withTimezone: true })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

/** @deprecated Unused — retained for migration compatibility. Will be removed in a future cleanup. */
export const clinicians = pgTable("clinicians", {
  id: serial("id").primaryKey(),
  name: varchar("name", { length: 160 }).notNull(),
  credentials: varchar("credentials", { length: 160 }),
  specialty: varchar("specialty", { length: 160 }),
  bio: text("bio"),
  photoUrl: text("photoUrl"),
  isPublished: boolean("isPublished").default(false).notNull(),
  createdAt: timestamp("createdAt", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updatedAt", { withTimezone: true })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

/** @deprecated Unused — retained for migration compatibility. Will be removed in a future cleanup. */
export const openingSchedules = pgTable("opening_schedules", {
  id: serial("id").primaryKey(),
  clinicianId: integer("clinicianId").references(() => clinicians.id, {
    onDelete: "set null",
  }),
  serviceId: integer("serviceId").references(() => services.id, {
    onDelete: "set null",
  }),
  dayLabel: varchar("dayLabel", { length: 120 }).notNull(),
  startTime: varchar("startTime", { length: 16 }),
  endTime: varchar("endTime", { length: 16 }),
  notes: text("notes"),
  isPublished: boolean("isPublished").default(false).notNull(),
  updatedAt: timestamp("updatedAt", { withTimezone: true })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

export const mediaAssets = pgTable("media_assets", {
  id: serial("id").primaryKey(),
  storageKey: varchar("storageKey", { length: 500 }).notNull().unique(),
  publicUrl: text("publicUrl").notNull(),
  fileName: varchar("fileName", { length: 255 }).notNull(),
  altText: varchar("altText", { length: 255 }).notNull(),
  mimeType: varchar("mimeType", { length: 120 }).notNull(),
  category: mediaCategoryEnum("category").default("service").notNull(),
  uploadedBy: integer("uploadedBy")
    .notNull()
    .references(() => users.id, { onDelete: "restrict" }),
  uploadedAt: timestamp("uploadedAt", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const appointmentRequests = pgTable(
  "appointment_requests",
  {
    id: serial("id").primaryKey(),
    // ── Column widths for AES-256-GCM envelopes (server/encryption.ts) ──
    // Encrypted fields store "v1:<iv>:<ct+tag>" base64 envelopes whose length is
    // 20 + 4*ceil((n+16)/3) for an n-character plaintext. Widths below hold the
    // largest plaintext accepted by the Zod input schemas. The contract test in
    // server/encryption.test.ts keeps these in sync.
    fullName: varchar("fullName", { length: 400 }).notNull(),
    contactNumber: varchar("contactNumber", { length: 128 }).notNull(),
    service: varchar("service", { length: 160 }).notNull(),
    preferredDate: varchar("preferredDate", { length: 10 }).notNull(),
    preferredTime: varchar("preferredTime", { length: 8 }),
    note: varchar("note", { length: 1024 }),
    consentedAt: timestamp("consentedAt", { withTimezone: true })
      .defaultNow()
      .notNull(),
    status: appointmentStatusEnum("status").default("new").notNull(),
    createdAt: timestamp("createdAt", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updatedAt", { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
    // Data tambahan pasien (diisi oleh staf setelah kontak) — encrypted at rest
    nik: varchar("nik", { length: 128 }),
    tempatLahir: varchar("tempatLahir", { length: 192 }),
    tanggalLahir: varchar("tanggalLahir", { length: 64 }),
    alamatLengkap: varchar("alamatLengkap", { length: 768 }),
    agama: varchar("agama", { length: 50 }),
    email: varchar("email", { length: 400 }),
    instagramUrl: varchar("instagramUrl", { length: 255 }),
    // Retry token from the browser. Unique when present, so a submission that
    // timed out and was retried — including on the backup deployment — lands
    // once. Nullable because admin-created and scripted rows have no token,
    // and Postgres allows any number of NULLs in a unique index.
    idempotencyKey: varchar("idempotencyKey", { length: 64 }),
  },
  table => [
    index("appointment_requests_status_created_idx").on(
      table.status,
      table.createdAt
    ),
    uniqueIndex("appointment_requests_idempotency_key_idx").on(
      table.idempotencyKey
    ),
  ]
);

/**
 * Shared counters for the serverless rate limiter (see
 * server/postgresRateLimiter.ts). One row per namespace + key + fixed window;
 * pruned opportunistically by the limiter itself, so no cron job is needed.
 */
export const rateLimitHits = pgTable(
  "rate_limit_hits",
  {
    namespace: varchar("namespace", { length: 64 }).notNull(),
    bucketKey: varchar("bucketKey", { length: 200 }).notNull(),
    windowStart: bigint("windowStart", { mode: "number" }).notNull(),
    count: integer("count").default(0).notNull(),
  },
  table => [
    primaryKey({
      columns: [table.namespace, table.bucketKey, table.windowStart],
    }),
  ]
);

export const whatsappFollowUpActivities = pgTable(
  "whatsapp_follow_up_activities",
  {
    id: serial("id").primaryKey(),
    appointmentRequestId: integer("appointmentRequestId")
      .notNull()
      .references(() => appointmentRequests.id, { onDelete: "cascade" }),
    messageStatus: followUpMessageStatusEnum("messageStatus").notNull(),
    finalDraftLength: integer("finalDraftLength").notNull(),
    recordedBy: integer("recordedBy")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    createdAt: timestamp("createdAt", { withTimezone: true })
      .defaultNow()
      .notNull(),
  }
);

export const whatsappSignatureTemplates = pgTable(
  "whatsapp_signature_templates",
  {
    id: serial("id").primaryKey(),
    content: varchar("content", { length: 1000 }).notNull(),
    updatedBy: integer("updatedBy")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    updatedAt: timestamp("updatedAt", { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  }
);

export const queueEntries = pgTable(
  "queue_entries",
  {
    id: serial("id").primaryKey(),
    queueNumber: integer("queueNumber").notNull(),
    // Width accommodates the AES-256-GCM envelope (see encryption.ts header note).
    patientName: varchar("patientName", { length: 400 }).notNull(),
    poli: varchar("poli", { length: 160 }).notNull(),
    doctorName: varchar("doctorName", { length: 160 }).notNull(),
    appointmentRequestId: integer("appointmentRequestId")
      .unique()
      .references(() => appointmentRequests.id, { onDelete: "set null" }),
    status: queueStatusEnum("status").default("waiting").notNull(),
    queueDate: varchar("queueDate", { length: 10 }).notNull(),
    createdAt: timestamp("createdAt", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updatedAt", { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  table => [
    index("queue_entries_date_num_idx").on(table.queueDate, table.queueNumber),
  ]
);

export const osdSettings = pgTable("osd_settings", {
  id: serial("id").primaryKey(),
  runningText: varchar("runningText", { length: 1000 })
    .default(
      "Selamat datang di Klinik Berkat Insani. Mohon menunggu hingga nomor antrean Anda dipanggil."
    )
    .notNull(),
  youtubeUrl: varchar("youtubeUrl", { length: 500 }).default("").notNull(),
  updatedAt: timestamp("updatedAt", { withTimezone: true })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: serial("id").primaryKey(),
    actorId: integer("actorId").references(() => users.id, {
      onDelete: "set null",
    }),
    action: varchar("action", { length: 100 }).notNull(),
    entityType: varchar("entityType", { length: 50 }).notNull(),
    entityId: varchar("entityId", { length: 50 }),
    detail: text("detail"),
    ipAddress: varchar("ipAddress", { length: 45 }),
    createdAt: timestamp("createdAt", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  table => [
    index("audit_logs_action_idx").on(table.action),
    index("audit_logs_entity_idx").on(table.entityType, table.entityId),
    index("audit_logs_created_idx").on(table.createdAt),
  ]
);

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;
export type ClinicProfile = typeof clinicProfiles.$inferSelect;
export type Service = typeof services.$inferSelect;
export type MediaAsset = typeof mediaAssets.$inferSelect;
export type AppointmentRequest = typeof appointmentRequests.$inferSelect;
export type WhatsAppFollowUpActivity =
  typeof whatsappFollowUpActivities.$inferSelect;
export type WhatsAppSignatureTemplate =
  typeof whatsappSignatureTemplates.$inferSelect;
export type QueueEntry = typeof queueEntries.$inferSelect;
export type OsdSetting = typeof osdSettings.$inferSelect;
export type AuditLog = typeof auditLogs.$inferSelect;
export type InsertAuditLog = typeof auditLogs.$inferInsert;
