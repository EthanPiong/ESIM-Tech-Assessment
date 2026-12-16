FROM node:26-slim
# Prisma's migrate engine needs OpenSSL
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# After the full copy: Prisma picks the import extension from tsconfig.json
RUN npm run db:generate && npm run build
EXPOSE 3000
# Seed is safe to repeat: products, listings and the rate keep their ids
CMD ["sh", "-c", "npx prisma migrate deploy && node dist/cli/seed.js && node dist/main"]
