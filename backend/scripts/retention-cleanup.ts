import '../src/lib/env';
import { prisma } from '../src/lib/prisma';
import { runRetentionCleanup } from '../src/lib/retention';

async function main() {
  const report = await runRetentionCleanup();
  console.log('Retention cleanup report:', JSON.stringify(report));
}

main()
  .catch(err => {
    console.error('Retention cleanup failed:', err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
