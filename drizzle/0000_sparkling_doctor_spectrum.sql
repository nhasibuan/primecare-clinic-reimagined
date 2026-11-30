CREATE TYPE "public"."appointment_status" AS ENUM('new', 'contacted', 'closed');--> statement-breakpoint
CREATE TYPE "public"."follow_up_message_status" AS ENUM('draft_copied', 'whatsapp_opened');--> statement-breakpoint
CREATE TYPE "public"."media_category" AS ENUM('brand', 'service', 'clinician', 'facility', 'document');--> statement-breakpoint
CREATE TYPE "public"."queue_status" AS ENUM('waiting', 'serving', 'done', 'skipped');--> statement-breakpoint
CREATE TYPE "public"."user_role" AS ENUM('user', 'admin');--> statement-breakpoint
CREATE TABLE "appointment_requests" (
	"id" serial PRIMARY KEY NOT NULL,
	"fullName" varchar(400) NOT NULL,
	"contactNumber" varchar(128) NOT NULL,
	"service" varchar(160) NOT NULL,
	"preferredDate" varchar(10) NOT NULL,
	"preferredTime" varchar(8),
	"note" varchar(1024),
	"consentedAt" timestamp with time zone DEFAULT now() NOT NULL,
	"status" "appointment_status" DEFAULT 'new' NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
	"nik" varchar(128),
	"tempatLahir" varchar(192),
	"tanggalLahir" varchar(64),
	"alamatLengkap" varchar(768),
	"agama" varchar(50),
	"email" varchar(400),
	"instagramUrl" varchar(255)
);
--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" serial PRIMARY KEY NOT NULL,
	"actorId" integer,
	"action" varchar(100) NOT NULL,
	"entityType" varchar(50) NOT NULL,
	"entityId" varchar(50),
	"detail" text,
	"ipAddress" varchar(45),
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "clinic_profiles" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(160) NOT NULL,
	"tagline" varchar(255) NOT NULL,
	"address" text NOT NULL,
	"whatsappUrl" varchar(500) NOT NULL,
	"instagramUrl" varchar(500),
	"captchaEnabled" boolean DEFAULT true NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "clinicians" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(160) NOT NULL,
	"credentials" varchar(160),
	"specialty" varchar(160),
	"bio" text,
	"photoUrl" text,
	"isPublished" boolean DEFAULT false NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "media_assets" (
	"id" serial PRIMARY KEY NOT NULL,
	"storageKey" varchar(500) NOT NULL,
	"publicUrl" text NOT NULL,
	"fileName" varchar(255) NOT NULL,
	"altText" varchar(255) NOT NULL,
	"mimeType" varchar(120) NOT NULL,
	"category" "media_category" DEFAULT 'service' NOT NULL,
	"uploadedBy" integer NOT NULL,
	"uploadedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "media_assets_storageKey_unique" UNIQUE("storageKey")
);
--> statement-breakpoint
CREATE TABLE "opening_schedules" (
	"id" serial PRIMARY KEY NOT NULL,
	"clinicianId" integer,
	"serviceId" integer,
	"dayLabel" varchar(120) NOT NULL,
	"startTime" varchar(16),
	"endTime" varchar(16),
	"notes" text,
	"isPublished" boolean DEFAULT false NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "osd_settings" (
	"id" serial PRIMARY KEY NOT NULL,
	"runningText" varchar(1000) DEFAULT 'Selamat datang di Klinik Berkat Insani. Mohon menunggu hingga nomor antrean Anda dipanggil.' NOT NULL,
	"youtubeUrl" varchar(500) DEFAULT '' NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "queue_entries" (
	"id" serial PRIMARY KEY NOT NULL,
	"queueNumber" integer NOT NULL,
	"patientName" varchar(400) NOT NULL,
	"poli" varchar(160) NOT NULL,
	"doctorName" varchar(160) NOT NULL,
	"appointmentRequestId" integer,
	"status" "queue_status" DEFAULT 'waiting' NOT NULL,
	"queueDate" varchar(10) NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "queue_entries_appointmentRequestId_unique" UNIQUE("appointmentRequestId")
);
--> statement-breakpoint
CREATE TABLE "services" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(160) NOT NULL,
	"summary" text NOT NULL,
	"imageUrl" text NOT NULL,
	"sortOrder" integer DEFAULT 0 NOT NULL,
	"isPublished" boolean DEFAULT true NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" serial PRIMARY KEY NOT NULL,
	"openId" varchar(64) NOT NULL,
	"name" text,
	"email" varchar(320),
	"loginMethod" varchar(64),
	"role" "user_role" DEFAULT 'user' NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
	"lastSignedIn" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_openId_unique" UNIQUE("openId")
);
--> statement-breakpoint
CREATE TABLE "whatsapp_follow_up_activities" (
	"id" serial PRIMARY KEY NOT NULL,
	"appointmentRequestId" integer NOT NULL,
	"messageStatus" "follow_up_message_status" NOT NULL,
	"finalDraftLength" integer NOT NULL,
	"recordedBy" integer NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "whatsapp_signature_templates" (
	"id" serial PRIMARY KEY NOT NULL,
	"content" varchar(1000) NOT NULL,
	"updatedBy" integer NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actorId_users_id_fk" FOREIGN KEY ("actorId") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_uploadedBy_users_id_fk" FOREIGN KEY ("uploadedBy") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opening_schedules" ADD CONSTRAINT "opening_schedules_clinicianId_clinicians_id_fk" FOREIGN KEY ("clinicianId") REFERENCES "public"."clinicians"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opening_schedules" ADD CONSTRAINT "opening_schedules_serviceId_services_id_fk" FOREIGN KEY ("serviceId") REFERENCES "public"."services"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "queue_entries" ADD CONSTRAINT "queue_entries_appointmentRequestId_appointment_requests_id_fk" FOREIGN KEY ("appointmentRequestId") REFERENCES "public"."appointment_requests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_follow_up_activities" ADD CONSTRAINT "whatsapp_follow_up_activities_appointmentRequestId_appointment_requests_id_fk" FOREIGN KEY ("appointmentRequestId") REFERENCES "public"."appointment_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_follow_up_activities" ADD CONSTRAINT "whatsapp_follow_up_activities_recordedBy_users_id_fk" FOREIGN KEY ("recordedBy") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_signature_templates" ADD CONSTRAINT "whatsapp_signature_templates_updatedBy_users_id_fk" FOREIGN KEY ("updatedBy") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "appointment_requests_status_created_idx" ON "appointment_requests" USING btree ("status","createdAt");--> statement-breakpoint
CREATE INDEX "audit_logs_action_idx" ON "audit_logs" USING btree ("action");--> statement-breakpoint
CREATE INDEX "audit_logs_entity_idx" ON "audit_logs" USING btree ("entityType","entityId");--> statement-breakpoint
CREATE INDEX "audit_logs_created_idx" ON "audit_logs" USING btree ("createdAt");--> statement-breakpoint
CREATE INDEX "queue_entries_date_num_idx" ON "queue_entries" USING btree ("queueDate","queueNumber");