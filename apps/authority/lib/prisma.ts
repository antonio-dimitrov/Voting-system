import { PrismaClient } from "@prisma-authority/client";

const globalForPrisma = globalThis as unknown as {
  authorityPrisma: PrismaClient | undefined;
};

export const prisma =
  globalForPrisma.authorityPrisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.authorityPrisma = prisma;
}
