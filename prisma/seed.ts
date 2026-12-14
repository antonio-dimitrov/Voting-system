import "dotenv/config";
import { ElectionStatus, ElectionType, PrismaClient } from "@prisma/client";
import { appendAuditLog } from "../lib/audit";
import { generateElectionKeyPair } from "../lib/crypto";
import {
  hashEgn,
  parseAndValidateEgn,
  validateEgnForElection,
} from "../lib/egn";

const prisma = new PrismaClient();

// Deterministic UUIDs so repeated `prisma db seed` runs are safely idempotent.
export const SEED_PRESIDENTIAL_ELECTION_ID =
  "11111111-1111-4111-8111-111111111111";
export const SEED_REFERENDUM_ELECTION_ID =
  "22222222-2222-4222-8222-222222222222";

type CitizenCategory = "ELIGIBLE" | "INELIGIBLE" | "UNDERAGE";

interface SeedCitizenInput {
  /** Used strictly in memory for validation and salted SHA-256 hashing; NEVER persisted or logged. */
  egn: string;
  fullName: string;
  contactEmail: string;
  category: CitizenCategory;
}

/**
 * 10 realistic test citizens:
 * - 2 underage citizens (< 18 on both election dates, exercising +40 century offset)
 * - 1 ineligible adult citizen (18+ by EGN, marked is_eligible = false in voter_eligibility)
 * - 7 eligible 18+ citizens (mix of 1900s, 2000s +40 offset, leap-day birth, and turning 18 on election day)
 */
export const SEED_CITIZENS: readonly SeedCitizenInput[] = [
  // 2 Underage citizens (< 18)
  {
    egn: "0945146258", // Born 2009-05-14
    fullName: "Maria Georgieva Nikolova",
    contactEmail: "maria.nikolova@example.bg",
    category: "UNDERAGE",
  },
  {
    egn: "1051224404", // Born 2010-11-22
    fullName: "Aleksandar Petrov Stoyanov",
    contactEmail: "aleksandar.stoyanov@example.bg",
    category: "UNDERAGE",
  },
  // 1 Ineligible 18+ citizen
  {
    egn: "8507036625", // Born 1985-07-03
    fullName: "Dimitar Ivanov Hristov",
    contactEmail: "dimitar.hristov@example.bg",
    category: "INELIGIBLE",
  },
  // 7 Eligible 18+ citizens
  {
    egn: "7803196250", // Born 1978-03-19 (checksum remainder 10 -> 0)
    fullName: "Elena Vasileva Dimitrova",
    contactEmail: "elena.dimitrova@example.bg",
    category: "ELIGIBLE",
  },
  {
    egn: "6409124420", // Born 1964-09-12 (checksum remainder 10 -> 0)
    fullName: "Georgi Todorov Petrov",
    contactEmail: "georgi.petrov@example.bg",
    category: "ELIGIBLE",
  },
  {
    egn: "9212086318", // Born 1992-12-08
    fullName: "Viktoriya Stefanova Koleva",
    contactEmail: "viktoriya.koleva@example.bg",
    category: "ELIGIBLE",
  },
  {
    egn: "8904251043", // Born 1989-04-25
    fullName: "Nikolay Krasimirov Iliev",
    contactEmail: "nikolay.iliev@example.bg",
    category: "ELIGIBLE",
  },
  {
    egn: "0148156271", // Born 2001-08-15 (+40 century offset)
    fullName: "Desislava Angelova Marinova",
    contactEmail: "desislava.marinova@example.bg",
    category: "ELIGIBLE",
  },
  {
    egn: "0442296404", // Born 2004-02-29 (leap day + +40 century offset)
    fullName: "Kaloyan Borislavov Yordanov",
    contactEmail: "kaloyan.yordanov@example.bg",
    category: "ELIGIBLE",
  },
  {
    egn: "0852146237", // Born 2008-12-14 (turns 18 on Presidential election_date 2026-12-14)
    fullName: "Teodora Plamenova Radeva",
    contactEmail: "teodora.radeva@example.bg",
    category: "ELIGIBLE",
  },
];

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

async function main() {
  console.log("Seeding Bulgarian Multi-Election E-Voting database...");

  // 1. Validate all test EGNs in memory and upsert citizens using ONLY salted SHA-256 egn_hash
  const seededCitizens: Array<{
    id: string;
    fullName: string;
    category: CitizenCategory;
  }> = [];

  for (const citizen of SEED_CITIZENS) {
    const parsed = parseAndValidateEgn(citizen.egn);
    if (!parsed.valid) {
      throw new Error(
        `Seed fixture error for ${citizen.fullName}: ${parsed.error}`
      );
    }

    const presidentialAgeCheck = validateEgnForElection(
      citizen.egn,
      PRESIDENTIAL_ELECTION_DATE
    );
    const referendumAgeCheck = validateEgnForElection(
      citizen.egn,
      REFERENDUM_ELECTION_DATE
    );

    if (citizen.category === "UNDERAGE") {
      if (presidentialAgeCheck.valid || referendumAgeCheck.valid) {
        throw new Error(
          `Seed fixture error: ${citizen.fullName} was expected to be underage on both election dates.`
        );
      }
    } else if (!presidentialAgeCheck.valid || !referendumAgeCheck.valid) {
      throw new Error(
        `Seed fixture error: ${citizen.fullName} was expected to be 18+ on both election dates.`
      );
    }

    // Security Invariant #2: Hash in memory, never store or log raw EGN
    const egnHash = hashEgn(citizen.egn);

    const record = await prisma.citizenRegistry.upsert({
      where: { egn_hash: egnHash },
      update: {
        full_name: citizen.fullName,
        contact_email: citizen.contactEmail,
      },
      create: {
        egn_hash: egnHash,
        full_name: citizen.fullName,
        contact_email: citizen.contactEmail,
      },
      select: { id: true, full_name: true },
    });

    seededCitizens.push({
      id: record.id,
      fullName: record.full_name,
      category: citizen.category,
    });
  }

  console.log(
    `Upserted ${seededCitizens.length} citizens (7 eligible 18+, 1 ineligible 18+, 2 underage).`
  );

  // 2. Upsert Election A: ACTIVE Presidential Election
  const existingPresidential = await prisma.election.findUnique({
    where: { id: SEED_PRESIDENTIAL_ELECTION_ID },
    select: { id: true },
  });
  const presidentialKeys = existingPresidential
    ? null
    : generateElectionKeyPair();

  const presidentialElection = await prisma.election.upsert({
    where: { id: SEED_PRESIDENTIAL_ELECTION_ID },
    update: {
      title: "2026 Presidential Election of the Republic of Bulgaria",
      election_type: ElectionType.PRESIDENTIAL,
      max_selections: 1,
      election_date: PRESIDENTIAL_ELECTION_DATE,
      start_time: new Date("2026-12-14T05:00:00.000Z"),
      end_time: new Date("2026-12-15T18:00:00.000Z"),
      status: ElectionStatus.ACTIVE,
    },
    create: {
      id: SEED_PRESIDENTIAL_ELECTION_ID,
      title: "2026 Presidential Election of the Republic of Bulgaria",
      election_type: ElectionType.PRESIDENTIAL,
      max_selections: 1,
      election_date: PRESIDENTIAL_ELECTION_DATE,
      start_time: new Date("2026-12-14T05:00:00.000Z"),
      end_time: new Date("2026-12-15T18:00:00.000Z"),
      status: ElectionStatus.ACTIVE,
      public_key_pem: presidentialKeys!.publicKeyPem,
      private_key_encrypted: presidentialKeys!.privateKeyEncrypted,
    },
  });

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

  // 3. Upsert Election B: SETUP National Referendum
  const existingReferendum = await prisma.election.findUnique({
    where: { id: SEED_REFERENDUM_ELECTION_ID },
    select: { id: true },
  });
  const referendumKeys = existingReferendum ? null : generateElectionKeyPair();

  const referendumElection = await prisma.election.upsert({
    where: { id: SEED_REFERENDUM_ELECTION_ID },
    update: {
      title: "2027 National Referendum on Electronic Voting Adoption",
      election_type: ElectionType.REFERENDUM,
      max_selections: 1,
      election_date: REFERENDUM_ELECTION_DATE,
      start_time: new Date("2027-01-17T05:00:00.000Z"),
      end_time: new Date("2027-01-17T18:00:00.000Z"),
      status: ElectionStatus.SETUP,
    },
    create: {
      id: SEED_REFERENDUM_ELECTION_ID,
      title: "2027 National Referendum on Electronic Voting Adoption",
      election_type: ElectionType.REFERENDUM,
      max_selections: 1,
      election_date: REFERENDUM_ELECTION_DATE,
      start_time: new Date("2027-01-17T05:00:00.000Z"),
      end_time: new Date("2027-01-17T18:00:00.000Z"),
      status: ElectionStatus.SETUP,
      public_key_pem: referendumKeys!.publicKeyPem,
      private_key_encrypted: referendumKeys!.privateKeyEncrypted,
    },
  });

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

  // 4. Populate per-election voter_eligibility records (unique composite on citizen_id + election_id)
  const elections = [presidentialElection, referendumElection];
  for (const election of elections) {
    for (const citizen of seededCitizens) {
      const isEligible = citizen.category === "ELIGIBLE";

      await prisma.voterEligibility.upsert({
        where: {
          citizen_id_election_id: {
            citizen_id: citizen.id,
            election_id: election.id,
          },
        },
        update: {
          is_eligible: isEligible,
        },
        create: {
          citizen_id: citizen.id,
          election_id: election.id,
          is_eligible: isEligible,
          has_voted: false,
          voted_at: null,
        },
      });
    }
  }

  console.log(
    `Upserted ${seededCitizens.length * elections.length} voter_eligibility records across 2 elections.`
  );

  // 5. Append initial hash-chained audit logs (append-only; never update/delete)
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

  console.log("Seed completed successfully with hash-chained audit logs.");
}

if (!process.env.VITEST) {
  main()
    .catch((error) => {
      console.error("Database seed failed:", error);
      process.exitCode = 1;
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
