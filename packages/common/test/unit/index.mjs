import { runMetadataUnitTests } from './metadata.spec.mjs';
import { runSpiUnitTests } from './spi.spec.mjs';
import { runExceptionsUnitTests } from './exceptions.spec.mjs';
import { runManifestUnitTests } from './manifest.spec.mjs';
import { runEventsUnitTests } from './events.spec.mjs';
import { runDashboardUnitTests } from './dashboard.spec.mjs';
import { runComplianceUnitTests } from './compliance.spec.mjs';
import { runSqlUnitTests } from './sql.spec.mjs';
import { runBuildUnitTests } from './build.spec.mjs';
import { runExportsUnitTests } from './exports.spec.mjs';

export async function runAllUnitTests() {
  console.log('=== Starting All M0 Unit Tests (M0-UT-001 ~ M0-UT-040) ===');
  await runMetadataUnitTests();
  await runSpiUnitTests();
  await runExceptionsUnitTests();
  await runManifestUnitTests();
  await runEventsUnitTests();
  await runDashboardUnitTests();
  await runComplianceUnitTests();
  await runSqlUnitTests();
  await runBuildUnitTests();
  await runExportsUnitTests();
  console.log('=== All M0 Unit Tests Passed Successfully! ===\n');
}

if (process.argv[1] && process.argv[1].endsWith('index.mjs')) {
  runAllUnitTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
