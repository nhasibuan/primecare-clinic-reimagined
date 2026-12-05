CREATE TABLE "rate_limit_hits" (
	"namespace" varchar(64) NOT NULL,
	"bucketKey" varchar(200) NOT NULL,
	"windowStart" bigint NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "rate_limit_hits_namespace_bucketKey_windowStart_pk" PRIMARY KEY("namespace","bucketKey","windowStart")
);
