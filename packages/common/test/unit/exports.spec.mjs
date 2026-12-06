import assert from 'node:assert/strict';

export async function runExportsUnitTests() {
  console.log('[M0-UT] Running Barrel Exports Unit Tests (ESM & CJS)...');

  // 1. Root index (ESM & CJS)
  const rootIndex = await import('../../dist/index.js');
  const rootCjs = await import('../../dist/index.cjs');
  assert.ok(rootIndex.BusinessException);
  assert.ok(rootCjs.BusinessException);

  // 2. Compliance index (ESM & CJS)
  const complianceIndex = await import('../../dist/compliance/index.js');
  const complianceCjs = await import('../../dist/compliance/index.cjs');
  assert.ok(complianceIndex.ComplianceTier);
  assert.ok(complianceCjs.ComplianceTier);

  // 3. Custom-fields index (ESM & CJS)
  const customFieldsIndex = await import('../../dist/custom-fields/index.js');
  const customFieldsCjs = await import('../../dist/custom-fields/index.cjs');
  assert.ok(customFieldsIndex);
  assert.ok(customFieldsCjs);

  // 4. Dashboard index (ESM & CJS)
  const dashboardIndex = await import('../../dist/dashboard/index.js');
  const dashboardCjs = await import('../../dist/dashboard/index.cjs');
  assert.ok(dashboardIndex.defineAdminExtension);
  assert.ok(dashboardCjs.defineAdminExtension);

  // 5. Events index (ESM & CJS)
  const eventsIndex = await import('../../dist/events/index.js');
  const eventsCjs = await import('../../dist/events/index.cjs');
  assert.ok(eventsIndex.handleOutboxDeliveryResult);
  assert.ok(eventsCjs.handleOutboxDeliveryResult);

  // 6. Exceptions index (ESM & CJS)
  const exceptionsIndex = await import('../../dist/exceptions/index.js');
  const exceptionsCjs = await import('../../dist/exceptions/index.cjs');
  assert.ok(exceptionsIndex.BusinessException);
  assert.ok(exceptionsCjs.BusinessException);

  // 7. Http index (ESM & CJS)
  const httpIndex = await import('../../dist/http/index.js');
  const httpCjs = await import('../../dist/http/index.cjs');
  assert.ok(httpIndex);
  assert.ok(httpCjs);

  // 8. Manifest index (ESM & CJS)
  const manifestIndex = await import('../../dist/manifest/index.js');
  const manifestCjs = await import('../../dist/manifest/index.cjs');
  assert.ok(manifestIndex.validateManifestConflicts);
  assert.ok(manifestCjs.validateManifestConflicts);

  // 9. Plugin index (ESM & CJS)
  const pluginIndex = await import('../../dist/plugin/index.js');
  const pluginCjs = await import('../../dist/plugin/index.cjs');
  assert.ok(pluginIndex.defineAdminPlugin);
  assert.ok(pluginCjs.defineAdminPlugin);

  // 10. SPI index (ESM & CJS)
  const spiIndex = await import('../../dist/spi/index.js');
  const spiCjs = await import('../../dist/spi/index.cjs');
  assert.ok(spiIndex.AUDIT_SINK_SPI);
  assert.ok(spiCjs.AUDIT_SINK_SPI);

  // 11. SQL util index (ESM & CJS)
  const sqlIndex = await import('../../dist/utils/sql.js');
  const sqlCjs = await import('../../dist/utils/sql.cjs');
  assert.ok(sqlIndex.quoteIdent);
  assert.ok(sqlCjs.quoteIdent);

  // 12. Also import individual CJS submodules to exercise CJS artifacts
  await import('../../dist/compliance/compliance-presets.cjs');
  await import('../../dist/compliance/compliance-settings.cjs');
  await import('../../dist/compliance/compliance.config.cjs');
  await import('../../dist/dashboard/slots.cjs');
  await import('../../dist/events/idempotency.cjs');
  await import('../../dist/exceptions/business.exception.cjs');
  await import('../../dist/manifest/namespace.cjs');
  await import('../../dist/plugin/config.cjs');
  await import('../../dist/plugin/define-plugin.cjs');
  await import('../../dist/plugin/metadata.cjs');
  await import('../../dist/spi/audit-sink.spi.cjs');
  await import('../../dist/spi/message-channel.spi.cjs');
  await import('../../dist/spi/org-context.spi.cjs');
  await import('../../dist/spi/storage-provider.spi.cjs');
  await import('../../dist/spi/sudo-approval.spi.cjs');

  console.log('    ✓ Barrel exports unit tests passed');
}
