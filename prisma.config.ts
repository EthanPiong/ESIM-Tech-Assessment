import 'dotenv/config';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    // Read directly, not with env(): `npm run db:generate` runs on a fresh
    // clone before .env exists, and needs no database. Migrate still stops
    // if DATABASE_URL is missing.
    url: process.env.DATABASE_URL,
  },
});
