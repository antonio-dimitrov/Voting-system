import { PrismaClient } from "@prisma-ballot/client";

const globalForPrisma = globalThis as unknown as {
  ballotPrisma: PrismaClient | undefined;
};

export const prisma =
  globalForPrisma.ballotPrisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.ballotPrisma = prisma;
}
