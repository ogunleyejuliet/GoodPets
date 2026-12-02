
const fs = require("fs");
const crypto = require("crypto");
const { PrismaClient } = require("@prisma/client");

for (const file of [".env", ".env.local"]) {
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const index = trimmed.indexOf("=");
      if (index > 0) {
        process.env[trimmed.slice(0, index).trim()] =
          trimmed.slice(index + 1).trim().replace(/^["']|["']$/g, "");
      }
    }
  }
}

const prisma = new PrismaClient();

async function main() {
  const id = "cmx65wn5m0000tpase75063ji";
  const email = "cookie.test.660e8fae@example.com";

  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("AUTH_SECRET is missing.");

  const hashedKey = crypto
    .createHmac("sha256", secret)
    .update(`signin:email:${email}`)
    .digest("hex");

  const user = await prisma.user.findUnique({ where: { id } });

  if (!user || user.email !== email) {
    throw new Error("Temporary account identity check failed. Nothing deleted.");
  }

  const sessions = await prisma.session.count({ where: { userId: id } });

  if (sessions !== 0) {
    throw new Error(`There are ${sessions} sessions. Stop and investigate before deleting.`);
  }

  await prisma.$executeRaw`
    DELETE FROM "RateLimit"
    WHERE key = ${`signin:email:${hashedKey}`}
  `;

  await prisma.user.delete({ where: { id } });

  console.log("Temporary Evidence 02 account cleaned up.");
}

main()
  .catch(error => {
    console.error("Cleanup failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
