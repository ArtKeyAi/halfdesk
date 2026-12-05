/**
 * M8: the light entry the marketplace server imports (`@halfdesk/importer/dsuite`): reading and checking a `.dsuite`,
 * the package signatures and a package's listing facts, without the import agent's dependencies. M8b: the CLI imports
 * only this entry too (detection, the safe copy's filters, the package limits), which keeps rulesync out of its bundle.
 */
export { DSUITE_FORMAT, DSUITE_MANIFEST, DsuiteError, dsuiteCandidates, dsuiteFiles, packDsuite, readDsuite } from './dsuite';
export { scrubSecrets, type SecretHit } from './secrets';
export { packageFacts, PackageFactsError, type PackageFacts } from './market-facts';
export { COPY_LIMITS, safeBytes, skipReason } from './copy';
export { detectSource, type Detection, type DetectResult } from './detect';
export * from './sign';
export { imageType } from './image';
