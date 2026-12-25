import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { databaseUrl } from './databaseUrl';

// Prisma 7 : PrismaClient exige desormais un driver adapter explicite,
// il ne lit plus l'URL directement depuis schema.prisma.
const adapter = new PrismaPg({ connectionString: databaseUrl() });

// Evite de recreer une connexion Prisma a chaque hot-reload en dev.
const globalForPrisma = globalThis as unknown as { prisma: PrismaClient };

export const prisma = globalForPrisma.prisma ?? new PrismaClient({ adapter });

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}
