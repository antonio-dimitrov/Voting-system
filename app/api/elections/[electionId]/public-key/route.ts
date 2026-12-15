import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { isValidUuid } from "@/lib/voting";

export async function GET(
  _request: Request,
  context: { params: Promise<{ electionId: string }> }
) {
  const { electionId } = await context.params;
  if (!isValidUuid(electionId)) {
    return NextResponse.json(
      { error: "Invalid election identifier." },
      { status: 400 }
    );
  }

  // Security Invariant #5: Select ONLY public metadata and SPKI public_key_pem.
  // NEVER expose private_key_encrypted or any ballot counts/tallies.
  const election = await prisma.election.findUnique({
    where: { id: electionId },
    select: {
      id: true,
      status: true,
      public_key_pem: true,
    },
  });

  if (!election) {
    return NextResponse.json(
      { error: "Election not found." },
      { status: 404 }
    );
  }

  return NextResponse.json(
    {
      electionId: election.id,
      status: election.status,
      publicKeyPem: election.public_key_pem,
    },
    {
      headers: {
        "Cache-Control": "no-store",
      },
    }
  );
}
