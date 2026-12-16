// Tests always use the separate test database (docker-compose creates it)
export const TEST_DATABASE_URL =
  process.env.DATABASE_URL_TEST ??
  'postgresql://esim:esim@localhost:5433/esim_test';
