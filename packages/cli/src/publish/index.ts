import { readFileSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { DsuiteError, imageType, packDsuite } from '@halfdesk/importer/dsuite';
import { MARKET_CATEGORY_TITLES, MarketCategory, MarketError, MarketVersion, SUBMISSION_HTTP, SubmissionInput, SubmissionReceipt } from '@halfdesk/types';
import type { CommandInput } from '../command';
import { CLI_NAME, SERVER_URL } from '../names';
import { CliError, EXIT, type CommandResult, type ExitCode } from '../output';
import { errors, problemLine, type Problem } from '../problems';
import { findProject } from '../project';
import { slugFrom } from '../slug';
import { validateSuite } from '../validate';
import { problem } from '../validate/problem';
import { VERSION } from '../version';

/**
 * `halfdesk publish`: validates and packs the suite (no data, no context, no `rules.md` or `preferences.md`, as the
 * app's Send for review packs it), then sends it for review to `POST /v1/submissions` with the listing, the author and
 * the screenshots. Without `--yes` nothing leaves the computer. The Halfdesk team reviews every submission, from the app
 * and from here alike, on the website; the server signs what they approve.
 */

const SCREENSHOT_BYTES = 2 * 1024 * 1024;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface Answer {
  slug: string | null;
  version: string | null;
  submission: SubmissionInput | null;
  receipt: SubmissionReceipt | null;
  steps: string[];
  problems: Problem[];
}

export async function publish({ positionals, flags, cwd }: CommandInput): Promise<CommandResult> {
  const server = serverOf(flags['server']);
  const project = findProject(cwd, positionals[0]);
  const report = await validateSuite(project);
  const answer = (code: ExitCode, data: Answer, text: string): CommandResult => ({ code, data: { ...data }, text });
  const none: Answer = { slug: null, version: null, submission: null, receipt: null, steps: [], problems: report.problems };
  const suite = report.loaded;
  if (errors(report.problems).length > 0 || !suite) return answer(EXIT.problems, none, notReadyText(report.problems));

  const problems: Problem[] = [];
  const string = (name: string) => (typeof flags[name] === 'string' ? (flags[name] as string).trim() : '');
  const version = MarketVersion.safeParse(suite.version);
  if (!version.success) {
    problems.push(problem('error', 'package', 'suite.yaml', null, suite.version ? `The version ${suite.version} isn't like 1.2.0.` : 'suite.yaml has no version.', 'Set version: in suite.yaml to major.minor.patch, such as 1.0.0.'));
  }
  const tagline = string('tagline');
  if (!tagline || tagline.length > 140) {
    problems.push(problem('error', 'package', '.', null, tagline ? `The tagline is ${tagline.length} characters; a listing's is 140 at most.` : 'The listing needs a tagline.', 'Pass --tagline "<one line, 140 characters at most>".'));
  }
  const category = MarketCategory.safeParse(string('category'));
  if (!category.success) {
    const names = Object.keys(MARKET_CATEGORY_TITLES).join(', ');
    problems.push(problem('error', 'package', '.', null, string('category') ? `There's no category "${string('category')}".` : 'The listing needs a category.', `Pass --category with one of: ${names}.`));
  }
  const description = string('description') || suite.description || '';
  const changelog = string('changelog');
  if (description.length > 20_000) problems.push(problem('error', 'package', '.', null, 'The description is over 20,000 characters.', 'Shorten --description (Markdown).'));
  if (changelog.length > 5_000) problems.push(problem('error', 'package', '.', null, 'The changelog is over 5,000 characters.', 'Shorten --changelog.'));
  const source = string('source');
  if (source && !/^https:\/\/\S+$/.test(source)) problems.push(problem('error', 'package', '.', null, `--source "${source}" isn't a link that starts with https://.`, 'Pass the https:// link where the suite can be read, such as its GitHub repo.'));
  const author = (string('author') || suite.declares.author?.trim() || '').slice(0, 80);
  if (!author) problems.push(problem('error', 'package', '.', null, 'The submission needs an author name.', 'Pass --author "<your name>", or set author: in suite.yaml.'));
  const email = string('email');
  if (email && !EMAIL.test(email)) problems.push(problem('error', 'package', '.', null, `--email "${email}" isn't an email address.`, 'Pass an address like you@example.com, or leave --email out.'));

  const shotPaths = (Array.isArray(flags['screenshot']) ? (flags['screenshot'] as string[]) : []).filter(Boolean);
  if (shotPaths.length > 8) problems.push(problem('error', 'package', '.', null, `There are ${shotPaths.length} screenshots; a listing has 8 at most.`, 'Pass --screenshot up to 8 times.'));
  const screenshots = shotPaths.slice(0, 8).flatMap((path) => {
    const shot = readScreenshot(resolve(cwd, path));
    if ('error' in shot) {
      problems.push(problem('error', 'package', path, null, shot.error, 'Pass a PNG, JPEG or WebP of 2 MB at most.'));
      return [];
    }
    return [shot];
  });

  let pkg: Uint8Array | null = null;
  try {
    pkg = (await packDsuite(suite.folder, suite, { includeData: false, personal: false, appVersion: `${CLI_NAME} ${VERSION}`, exportedAt: Date.now() })).zip;
  } catch (error) {
    if (!(error instanceof DsuiteError)) throw error;
    problems.push(problem('error', 'package', '.', null, error.message, 'Fix what the message names, then run publish again.'));
  }
  const slug = slugFrom(suite.name);
  if (problems.length > 0 || !pkg || !version.success || !category.success) {
    return answer(EXIT.problems, { ...none, slug, version: version.success ? version.data : null, problems: [...report.problems, ...problems] }, notReadyText(problems));
  }

  const submission = SubmissionInput.parse({
    listing: { slug, category: category.data, tagline, description, changelog, captions: screenshots.map(() => ''), credits: null, sourceUrl: source || null },
    author: { name: author, email: email || null, url: null },
    note: string('note'),
  });
  const to = `${server}${SUBMISSION_HTTP.submit.split(' ')[1]}`;
  const sent = [
    `${suite.name} ${version.data}: ${pkg.length.toLocaleString('en-US')} bytes, without data, context, rules.md or preferences.md`,
    `the listing (${slug}, ${MARKET_CATEGORY_TITLES[category.data]}: "${tagline}")`,
    `${screenshots.length} ${screenshots.length === 1 ? 'screenshot' : 'screenshots'}`,
    `from ${author}${email ? ` <${email}>` : ''}`,
  ];
  const plan = [`Send ${sent.join('; ')} to ${to}.`, 'The Halfdesk team reviews it on the website and publishes it once approved.'];
  const data: Answer = { slug, version: version.data, submission, receipt: null, steps: plan, problems: report.problems };

  if (!flags['yes']) {
    return answer(
      EXIT.waiting,
      data,
      [
        `${suite.name} ${version.data} is ready to send for review. Nothing has left this computer.`,
        'With --yes, publish would:',
        ...plan.map((step, index) => `  ${index + 1}. ${step}`),
        `It sends on the author's behalf: the author runs "${CLI_NAME} publish --yes", never a coding agent.`,
      ].join('\n'),
    );
  }

  const form = new FormData();
  form.set('package', new Blob([new Uint8Array(pkg)], { type: 'application/octet-stream' }), `${slug}-${version.data}.dsuite`);
  form.set('submission', JSON.stringify(submission));
  for (const [index, shot] of screenshots.entries()) form.set(`screenshot${index}`, new Blob([new Uint8Array(shot.data)], { type: shot.type }), shot.name);
  const reply = await send(to, form);
  if ('refused' in reply) {
    const refused = problem('error', 'package', '.', null, `The server refused the submission: ${reply.refused}`, 'Fix what it names, then run publish --yes again.');
    return answer(EXIT.problems, { ...data, problems: [...report.problems, refused] }, notReadyText([refused]));
  }
  const receipt = reply.receipt;
  const receiptUrl = `${server}${SUBMISSION_HTTP.receipt.split(' ')[1]!.replace(':id', receipt.id)}`;
  return answer(
    EXIT.ok,
    { ...data, receipt },
    `Sent for review: ${suite.name} ${receipt.version} (${receipt.slug}). The Halfdesk team checks every suite before it's listed.\nIts status: ${receiptUrl}`,
  );
}

/** `--server`, or the official one: an http(s) URL without a trailing slash. */
function serverOf(given: unknown): string {
  const raw = typeof given === 'string' ? given.trim() : SERVER_URL;
  try {
    const url = new URL(raw);
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.href.replace(/\/+$/, '');
  } catch {
    // Refused below.
  }
  throw new CliError(EXIT.usage, `--server "${raw}" isn't an http(s) URL.`, `Leave it out for ${SERVER_URL}.`);
}

function readScreenshot(file: string): { data: Buffer; type: string; name: string } | { error: string } {
  let size: number;
  try {
    size = statSync(file).size;
  } catch {
    return { error: `There's no file at ${file}.` };
  }
  if (size > SCREENSHOT_BYTES) return { error: `${file} is over 2 MB; a screenshot can be 2 MB at most.` };
  const data = readFileSync(file);
  const type = imageType(data);
  return type ? { data, type, name: basename(file) } : { error: `${file} isn't a PNG, JPEG or WebP image.` };
}

/** The submission, sent: the receipt, the server's own refusal, or a CliError when it can't be reached. */
async function send(to: string, form: FormData): Promise<{ receipt: SubmissionReceipt } | { refused: string }> {
  let response: Response;
  try {
    response = await fetch(to, {
      method: 'POST',
      body: form,
      headers: { 'user-agent': `${CLI_NAME}/${VERSION} (${process.platform})`, accept: 'application/json' },
      signal: AbortSignal.timeout(10 * 60_000),
    });
  } catch (error) {
    throw new CliError(EXIT.environment, `Couldn't reach ${new URL(to).origin}: ${(error as Error).message}. Nothing was sent.`, 'Check the connection, or the --server URL.');
  }
  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  if (!response.ok) return { refused: MarketError.safeParse(body).data?.error ?? `HTTP ${response.status}.` };
  const receipt = SubmissionReceipt.safeParse(body);
  if (!receipt.success) throw new CliError(EXIT.environment, `${new URL(to).origin} answered with something that isn't a submission receipt.`, 'Check the --server URL.');
  return { receipt: receipt.data };
}

function notReadyText(problems: Problem[]): string {
  return [`Not ready to send for review: ${problems.filter((item) => item.severity === 'error').length} to fix. Nothing was sent.`, ...problems.map(problemLine)].join('\n');
}
