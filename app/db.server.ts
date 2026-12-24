import { PrismaClient } from "@prisma/client";

declare global {
  // eslint-disable-next-line no-var
  var __prismaGlobal: PrismaClient | undefined;
  // eslint-disable-next-line no-var
  var __prismaShutdownRegistered: boolean | undefined;
}

const prisma =
  globalThis.__prismaGlobal ??
  new PrismaClient({
    log: process.env.NODE_ENV === "production" ? ["error"] : ["warn", "error"],
  });

globalThis.__prismaGlobal = prisma;

if (!globalThis.__prismaShutdownRegistered) {
  globalThis.__prismaShutdownRegistered = true;
  const disconnect = () => {
    void prisma.$disconnect().catch(() => {});
  };
  process.once("SIGTERM", disconnect);
  process.once("SIGINT", disconnect);
}

export default prisma;
