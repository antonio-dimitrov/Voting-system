-- CreateEnum
CREATE TYPE "ElectionType" AS ENUM ('PRESIDENTIAL', 'PARLIAMENTARY', 'REFERENDUM', 'LOCAL');

-- CreateEnum
CREATE TYPE "ElectionStatus" AS ENUM ('SETUP', 'ACTIVE', 'CLOSED', 'PUBLISHED');

-- CreateTable
CREATE TABLE "citizens_registry" (
    "id" UUID NOT NULL,
    "egn_hash" TEXT NOT NULL,
    "full_name" TEXT NOT NULL,
    "contact_email" TEXT NOT NULL,

    CONSTRAINT "citizens_registry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webauthn_credentials" (
    "id" UUID NOT NULL,
    "citizen_id" UUID NOT NULL,
    "credential_id" TEXT NOT NULL,
    "public_key" BYTEA NOT NULL,
    "counter" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "webauthn_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "elections" (
    "id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "election_type" "ElectionType" NOT NULL,
    "max_selections" INTEGER NOT NULL DEFAULT 1,
    "election_date" DATE NOT NULL,
    "start_time" TIMESTAMP(3) NOT NULL,
    "end_time" TIMESTAMP(3) NOT NULL,
    "status" "ElectionStatus" NOT NULL DEFAULT 'SETUP',
    "public_key_pem" TEXT NOT NULL,
    "private_key_encrypted" TEXT NOT NULL,

    CONSTRAINT "elections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "voter_eligibility" (
    "id" UUID NOT NULL,
    "citizen_id" UUID NOT NULL,
    "election_id" UUID NOT NULL,
    "is_eligible" BOOLEAN NOT NULL,
    "has_voted" BOOLEAN NOT NULL DEFAULT false,
    "voted_at" TIMESTAMP(3),

    CONSTRAINT "voter_eligibility_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ballot_options" (
    "id" UUID NOT NULL,
    "election_id" UUID NOT NULL,
    "option_number" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "subtitle_or_party" TEXT,
    "is_none_of_above" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "ballot_options_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ballot_box" (
    "id" UUID NOT NULL,
    "election_id" UUID NOT NULL,
    "encrypted_vote" TEXT NOT NULL,
    "receipt_hash" TEXT NOT NULL,
    "cast_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ballot_box_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" BIGSERIAL NOT NULL,
    "election_id" UUID,
    "event_type" TEXT NOT NULL,
    "metadata_json" JSONB NOT NULL,
    "prev_row_hash" TEXT NOT NULL,
    "row_hash" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "citizens_registry_egn_hash_key" ON "citizens_registry"("egn_hash");

-- CreateIndex
CREATE UNIQUE INDEX "webauthn_credentials_credential_id_key" ON "webauthn_credentials"("credential_id");

-- CreateIndex
CREATE INDEX "webauthn_credentials_citizen_id_idx" ON "webauthn_credentials"("citizen_id");

-- CreateIndex
CREATE INDEX "voter_eligibility_election_id_idx" ON "voter_eligibility"("election_id");

-- CreateIndex
CREATE UNIQUE INDEX "voter_eligibility_citizen_id_election_id_key" ON "voter_eligibility"("citizen_id", "election_id");

-- CreateIndex
CREATE INDEX "ballot_options_election_id_idx" ON "ballot_options"("election_id");

-- CreateIndex
CREATE UNIQUE INDEX "ballot_options_election_id_option_number_key" ON "ballot_options"("election_id", "option_number");

-- CreateIndex
CREATE UNIQUE INDEX "ballot_box_receipt_hash_key" ON "ballot_box"("receipt_hash");

-- CreateIndex
CREATE INDEX "ballot_box_election_id_idx" ON "ballot_box"("election_id");

-- CreateIndex
CREATE UNIQUE INDEX "audit_logs_row_hash_key" ON "audit_logs"("row_hash");

-- CreateIndex
CREATE INDEX "audit_logs_election_id_idx" ON "audit_logs"("election_id");

-- CreateIndex
CREATE INDEX "audit_logs_created_at_idx" ON "audit_logs"("created_at");

-- AddForeignKey
ALTER TABLE "webauthn_credentials" ADD CONSTRAINT "webauthn_credentials_citizen_id_fkey" FOREIGN KEY ("citizen_id") REFERENCES "citizens_registry"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voter_eligibility" ADD CONSTRAINT "voter_eligibility_citizen_id_fkey" FOREIGN KEY ("citizen_id") REFERENCES "citizens_registry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voter_eligibility" ADD CONSTRAINT "voter_eligibility_election_id_fkey" FOREIGN KEY ("election_id") REFERENCES "elections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ballot_options" ADD CONSTRAINT "ballot_options_election_id_fkey" FOREIGN KEY ("election_id") REFERENCES "elections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ballot_box" ADD CONSTRAINT "ballot_box_election_id_fkey" FOREIGN KEY ("election_id") REFERENCES "elections"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_election_id_fkey" FOREIGN KEY ("election_id") REFERENCES "elections"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
