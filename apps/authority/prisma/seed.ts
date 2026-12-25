import "dotenv/config";
import {
  BLIND_RSA_SUITE_NAME,
  generateBlindRsaKeyPairPem,
} from "@evoting/shared-crypto/blind-rsa";
import {
  hashEgn,
  parseAndValidateEgn,
  validateEgnForElection,
} from "@evoting/shared-crypto/egn";
import { PrismaClient } from "@prisma-authority/client";

const prisma = new PrismaClient();

// Deterministic UUIDs matching ballot-box seed so logical election_id links cleanly
// across completely isolated databases (zero cross-DB foreign keys).
export const SEED_PRESIDENTIAL_ELECTION_ID =
  "11111111-1111-4111-8111-111111111111";
export const SEED_REFERENDUM_ELECTION_ID =
  "22222222-2222-4222-8222-222222222222";
export const SEED_AUTHORITY_KEY_ID = "AUTH-BLIND-RSA-2026-V1";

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

async function main() {
  console.log("Seeding Authority Database (authority_db)...");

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

  // 2. Populate per-election voter_eligibility records (logical election_id only)
  const electionIds = [
    SEED_PRESIDENTIAL_ELECTION_ID,
    SEED_REFERENDUM_ELECTION_ID,
  ];
  for (const electionId of electionIds) {
    for (const citizen of seededCitizens) {
      const isEligible = citizen.category === "ELIGIBLE";

      await prisma.voterEligibility.upsert({
        where: {
          citizen_id_election_id: {
            citizen_id: citizen.id,
            election_id: electionId,
          },
        },
        update: {
          is_eligible: isEligible,
        },
        create: {
          citizen_id: citizen.id,
          election_id: electionId,
          is_eligible: isEligible,
          has_voted: false,
          voted_at: null,
        },
      });
    }
  }

  console.log(
    `Upserted ${seededCitizens.length * electionIds.length} voter_eligibility records across ${electionIds.length} elections.`
  );

  // 3. Ensure active 2048-bit RFC 9474 Blind RSA signing keypair exists in authority_keys
  const existingKey = await prisma.authorityKey.findUnique({
    where: { key_id: SEED_AUTHORITY_KEY_ID },
    select: { id: true, key_id: true },
  });

  if (!existingKey) {
    const keyPair = await generateBlindRsaKeyPairPem();
    await prisma.authorityKey.create({
      data: {
        key_id: SEED_AUTHORITY_KEY_ID,
        suite: BLIND_RSA_SUITE_NAME,
        public_key_pem: keyPair.publicKeyPem,
        private_key_pem: keyPair.privateKeyPem,
        is_active: true,
      },
    });
    console.log(
      `Generated and stored active 2048-bit Blind RSA keypair (${SEED_AUTHORITY_KEY_ID}).`
    );
  } else {
    console.log(
      `Active Blind RSA keypair (${SEED_AUTHORITY_KEY_ID}) already present.`
    );
  }

  console.log("Authority database seed completed successfully.");
}

if (!process.env.VITEST) {
  main()
    .catch((error) => {
      console.error("Authority database seed failed:", error);
      process.exitCode = 1;
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
