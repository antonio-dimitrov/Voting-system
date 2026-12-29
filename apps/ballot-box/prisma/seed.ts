import "dotenv/config";
import {
  DEFAULT_THRESHOLD_K,
  DEFAULT_TOTAL_SHARES_N,
  encryptAndSplitElectionPrivateKey,
  generateElectionKeyPair,
} from "@evoting/shared-crypto/election-keys";
import { ElectionStatus, ElectionType, PrismaClient } from "@prisma-ballot/client";
import { appendAuditLog } from "../lib/audit";

const prisma = new PrismaClient();

// Deterministic UUIDs matching authority seed so logical election_id links cleanly
// across completely isolated databases (zero cross-DB foreign keys).
export const SEED_PRESIDENTIAL_ELECTION_ID =
  "11111111-1111-4111-8111-111111111111";
export const SEED_REFERENDUM_ELECTION_ID =
  "22222222-2222-4222-8222-222222222222";

const PRESIDENTIAL_ELECTION_DATE = new Date("2026-12-14T00:00:00.000Z");
const REFERENDUM_ELECTION_DATE = new Date("2027-01-17T00:00:00.000Z");

const PRESIDENTIAL_OPTIONS = [
  {
    option_number: 1,
    title: "Rumen Kirov & Nadezhda Velikova",
    subtitle_or_party: "Coalition for Civic Modernization",
    is_none_of_above: false,
  },
  {
    option_number: 2,
    title: "Svetlana Pencheva & Hristo Bozhilov",
    subtitle_or_party: "Democratic Alliance of Bulgaria",
    is_none_of_above: false,
  },
  {
    option_number: 3,
    title: "Atanas Georgiev & Milena Todorova",
    subtitle_or_party: "National Prosperity Union",
    is_none_of_above: false,
  },
  {
    option_number: 4,
    title: "Boyan Markov & Ralitsa Stoeva",
    subtitle_or_party: "Independent Initiative Committee",
    is_none_of_above: false,
  },
  {
    option_number: 5,
    title: "None of the Above",
    subtitle_or_party: "Не подкрепям никого",
    is_none_of_above: true,
  },
] as const;

const REFERENDUM_OPTIONS = [
  {
    option_number: 1,
    title: "Yes",
    subtitle_or_party: "Да — Подкрепям предложението",
    is_none_of_above: false,
  },
  {
    option_number: 2,
    title: "No",
    subtitle_or_party: "Не — Не подкрепям предложението",
    is_none_of_above: false,
  },
  {
    option_number: 3,
    title: "None of the Above",
    subtitle_or_party: "Не подкрепям никого",
    is_none_of_above: true,
  },
] as const;

async function ensureElectionAuditEvent(
  electionId: string,
  eventType: string,
  metadataJson: { electionTitle: string; electionType: string; status: string }
) {
  const existing = await prisma.auditLog.findFirst({
    where: {
      election_id: electionId,
      event_type: eventType,
    },
    select: { id: true },
  });

  if (!existing) {
    await appendAuditLog(prisma, {
      electionId,
      eventType,
      metadataJson,
    });
  }
}

interface SeedElectionMetadata {
  title: string;
  election_type: ElectionType;
  max_selections: number;
  election_date: Date;
  start_time: Date;
  end_time: Date;
  status: ElectionStatus;
}

async function upsertSeedElection(id: string, metadata: SeedElectionMetadata) {
  const existing = await prisma.election.findUnique({
    where: { id },
    select: { id: true },
  });

  if (existing) {
    return prisma.election.update({
      where: { id },
      data: metadata,
    });
  }

  const keys = generateElectionKeyPair();
  const encrypted = await encryptAndSplitElectionPrivateKey(
    keys.privateKeyPem,
    DEFAULT_TOTAL_SHARES_N,
    DEFAULT_THRESHOLD_K
  );

  return prisma.election.upsert({
    where: { id },
    update: metadata,
    create: {
      id,
      ...metadata,
      public_key_pem: keys.publicKeyPem,
      encrypted_private_key: encrypted.encryptedPrivateKey,
      key_iv: encrypted.keyIv,
      key_auth_tag: encrypted.keyAuthTag,
      threshold_k: encrypted.thresholdK,
      total_shares_n: encrypted.totalSharesN,
    },
  });
}

async function main() {
  console.log("Seeding Ballot Box Database (ballot_db)...");

  // Keep end_time 30 days in the future so the seeded Presidential Election is ACTIVE today
  const activeEndTime = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

  // 1. Upsert Election A: ACTIVE Presidential Election
  const presidentialElection = await upsertSeedElection(
    SEED_PRESIDENTIAL_ELECTION_ID,
    {
      title: "2026 Presidential Election of the Republic of Bulgaria",
      election_type: ElectionType.PRESIDENTIAL,
      max_selections: 1,
      election_date: PRESIDENTIAL_ELECTION_DATE,
      start_time: new Date("2026-12-14T05:00:00.000Z"),
      end_time: activeEndTime,
      status: ElectionStatus.ACTIVE,
    }
  );

  for (const option of PRESIDENTIAL_OPTIONS) {
    await prisma.ballotOption.upsert({
      where: {
        election_id_option_number: {
          election_id: presidentialElection.id,
          option_number: option.option_number,
        },
      },
      update: {
        title: option.title,
        subtitle_or_party: option.subtitle_or_party,
        is_none_of_above: option.is_none_of_above,
      },
      create: {
        election_id: presidentialElection.id,
        option_number: option.option_number,
        title: option.title,
        subtitle_or_party: option.subtitle_or_party,
        is_none_of_above: option.is_none_of_above,
      },
    });
  }

  // 2. Upsert Election B: SETUP National Referendum
  const referendumElection = await upsertSeedElection(
    SEED_REFERENDUM_ELECTION_ID,
    {
      title: "2027 National Referendum on Electronic Voting Adoption",
      election_type: ElectionType.REFERENDUM,
      max_selections: 1,
      election_date: REFERENDUM_ELECTION_DATE,
      start_time: new Date("2027-01-17T05:00:00.000Z"),
      end_time: new Date("2027-01-17T18:00:00.000Z"),
      status: ElectionStatus.SETUP,
    }
  );

  for (const option of REFERENDUM_OPTIONS) {
    await prisma.ballotOption.upsert({
      where: {
        election_id_option_number: {
          election_id: referendumElection.id,
          option_number: option.option_number,
        },
      },
      update: {
        title: option.title,
        subtitle_or_party: option.subtitle_or_party,
        is_none_of_above: option.is_none_of_above,
      },
      create: {
        election_id: referendumElection.id,
        option_number: option.option_number,
        title: option.title,
        subtitle_or_party: option.subtitle_or_party,
        is_none_of_above: option.is_none_of_above,
      },
    });
  }

  // 3. Append initial hash-chained audit logs (append-only; never update/delete)
  await ensureElectionAuditEvent(presidentialElection.id, "ELECTION_CREATED", {
    electionTitle: presidentialElection.title,
    electionType: presidentialElection.election_type,
    status: ElectionStatus.SETUP,
  });
  await ensureElectionAuditEvent(presidentialElection.id, "ELECTION_OPENED", {
    electionTitle: presidentialElection.title,
    electionType: presidentialElection.election_type,
    status: ElectionStatus.ACTIVE,
  });
  await ensureElectionAuditEvent(referendumElection.id, "ELECTION_CREATED", {
    electionTitle: referendumElection.title,
    electionType: referendumElection.election_type,
    status: ElectionStatus.SETUP,
  });

  console.log(
    "Ballot Box seed completed (2 elections, 8 ballot options, hash-chained audit logs)."
  );
}

if (!process.env.VITEST) {
  main()
    .catch((error) => {
      console.error("Ballot Box database seed failed:", error);
      process.exitCode = 1;
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
