import { setupFindings, type Manifest } from '@halfdesk/suite';
import type { Problem } from '../problems';
import { problem } from './problem';

/** M11's setup rules (`@halfdesk/suite`'s `setupFindings`, against the kit's bundled catalog), as findings. */
export function setupProblems(manifest: Manifest, lineOf: (path: Array<string | number>) => number | null): Problem[] {
  return setupFindings(manifest, lineOf).map((finding) => problem(finding.severity, 'setup', 'suite.yaml', finding.line, finding.message, finding.fix));
}
