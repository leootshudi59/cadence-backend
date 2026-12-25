-- AlterTable
ALTER TABLE "profiles" ADD COLUMN     "handle" TEXT;

-- A handle is stored lowercase, 3-20 characters of a-z, 0-9 and underscore.
-- The CHECK forbids upper case, so the plain unique index below is already
-- case-insensitive: "Leo" and "leo" cannot both exist.
ALTER TABLE "profiles"
  ADD CONSTRAINT "profiles_handle_format_check"
  CHECK ("handle" IS NULL OR "handle" ~ '^[a-z0-9_]{3,20}$');

-- CreateIndex
CREATE UNIQUE INDEX "profiles_handle_key" ON "profiles"("handle");
