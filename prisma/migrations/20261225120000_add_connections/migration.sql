-- Cadencer connections: a link between two ACCOUNTS (profiles), asked by one
-- of them and accepted by the other.
--
-- Rules the database keeps itself, whatever the API does:
--   * no self-connection (CHECK);
--   * at most ONE row per unordered pair, whoever asked: a unique index on the
--     smaller and the larger of the two ids (schema.prisma cannot express it);
--   * a PENDING row has no response time and an ACCEPTED row always has one.
--
-- Row Level Security is enabled and FORCED in this same script, so the table
-- never exists without it. The policies, the grants and the two narrow
-- functions follow in supabase/migrations/20261225130000_connections_rls_and_functions.sql;
-- until they are applied, the table answers nobody.

-- CreateEnum
CREATE TYPE "ConnectionStatus" AS ENUM ('PENDING', 'ACCEPTED');

-- CreateTable
CREATE TABLE "connections" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "requester_id" UUID NOT NULL,
    "addressee_id" UUID NOT NULL,
    "status" "ConnectionStatus" NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "responded_at" TIMESTAMPTZ(6),

    CONSTRAINT "connections_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "connections_requester_id_idx" ON "connections"("requester_id");

-- CreateIndex
CREATE INDEX "connections_addressee_id_idx" ON "connections"("addressee_id");

-- AddForeignKey
ALTER TABLE "connections" ADD CONSTRAINT "connections_requester_id_fkey" FOREIGN KEY ("requester_id") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "connections" ADD CONSTRAINT "connections_addressee_id_fkey" FOREIGN KEY ("addressee_id") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Rules Prisma cannot express.
ALTER TABLE "connections" ADD CONSTRAINT "connections_not_self_check"
  CHECK ("requester_id" <> "addressee_id");

ALTER TABLE "connections" ADD CONSTRAINT "connections_response_time_check"
  CHECK (
    ("status" = 'PENDING' AND "responded_at" IS NULL)
    OR ("status" = 'ACCEPTED' AND "responded_at" IS NOT NULL)
  );

-- One row per unordered pair: A->B and B->A are the same pair.
CREATE UNIQUE INDEX "connections_pair_key"
  ON "connections" (LEAST("requester_id", "addressee_id"), GREATEST("requester_id", "addressee_id"));

-- Row Level Security, as on every table of this project.
ALTER TABLE "connections" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "connections" FORCE ROW LEVEL SECURITY;
