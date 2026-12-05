import { DsuiteError, packDsuite } from '@halfdesk/importer/dsuite';
import { MARKET_CATEGORY_TITLES, MarketCategory, MarketVersion } from '@halfdesk/types';
import type { CommandInput } from '../command';
import { CLI_NAME, SUBMISSIONS_REPO } from '../names';
import { CliError, EXIT, type CommandResult, type ExitCode } from '../output';
import { errors, problemLine, type Problem } from '../problems';
import { findProject } from '../project';
import { slugFrom } from '../slug';
import { validateSuite } from '../validate';
import { problem } from '../validate/problem';
import { VERSION } from '../version';
import { repoFacts } from './git';
import type { Runner } from './runner';
import { Submission, submissionYaml } from './submission';

/**
 * `halfdesk publish`: validates and packs the suite (in memory, to check it), checks the repo and tag, and prepares
 * `suites/<slug>.yaml` for the submissions repo. Without `--yes` nothing changes. With `--yes` and the GitHub CLI
 * signed in, it forks the submissions repo, adds the file on a branch through the GitHub API and opens the pull request
 * on the author's account; without gh, it prints the file and the link to add it by hand.
 */

const REPO_NAME = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;

export async function publish({ positionals, flags, cwd }: CommandInput, run: Runner): Promise<CommandResult> {
  const target = typeof flags['repo'] === 'string' ? flags['repo'] : SUBMISSIONS_REPO;
  if (!REPO_NAME.test(target)) throw new CliError(EXIT.usage, `"${target}" isn't a GitHub repo name.`, `Give it as owner/name, such as ${SUBMISSIONS_REPO}.`);
  const project = findProject(cwd, positionals[0]);
  const report = await validateSuite(project);
  const answer = (code: ExitCode, data: { submission: string | null; slug: string | null; pullRequest: string | null; steps: string[]; problems: Problem[] }, text: string): CommandResult => ({ code, data, text });
  const suite = report.loaded;
  if (errors(report.problems).length > 0 || !suite) {
    return answer(EXIT.problems, { submission: null, slug: null, pullRequest: null, steps: [], problems: report.problems }, notReadyText(report.problems));
  }

  const problems: Problem[] = [];
  const string = (name: string) => (typeof flags[name] === 'string' ? (flags[name] as string).trim() : '');
  const version = MarketVersion.safeParse(suite.version);
  if (!version.success) {
    problems.push(problem('error', 'package', 'suite.yaml', null, suite.version ? `The version ${suite.version} isn't like 1.2.0.` : 'suite.yaml has no version.', 'Set version: in suite.yaml to major.minor.patch, such as 1.0.0, and tag that version.'));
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
  if (description.length > 20_000) problems.push(problem('error', 'package', '.', null, "The description is over 20,000 characters.", 'Shorten --description (Markdown).'));
  if (changelog.length > 5_000) problems.push(problem('error', 'package', '.', null, "The changelog is over 5,000 characters.", 'Shorten --changelog.'));

  const screenshots = (Array.isArray(flags['screenshot']) ? (flags['screenshot'] as string[]) : []).filter(Boolean);
  const repo = version.success ? await repoFacts(run, { suite: suite.folder, version: version.data, screenshots, cwd }) : null;
  if (repo) problems.push(...repo.problems);
  try {
    await packDsuite(suite.folder, suite, { includeData: false, personal: false, appVersion: `${CLI_NAME} ${VERSION}`, exportedAt: Date.now() });
  } catch (error) {
    if (!(error instanceof DsuiteError)) throw error;
    problems.push(problem('error', 'package', '.', null, error.message, 'Fix what the message names, then run publish again.'));
  }
  const slug = slugFrom(suite.name);
  if (problems.length > 0 || !repo?.facts || !version.success || !category.success) {
    return answer(EXIT.problems, { submission: null, slug, pullRequest: null, steps: [], problems: [...report.problems, ...problems] }, notReadyText(problems));
  }

  const facts = repo.facts;
  const submission = Submission.parse({
    slug,
    name: suite.name,
    version: version.data,
    repo: `https://github.com/${facts.owner}/${facts.name}`,
    path: facts.path,
    tag: facts.tag,
    commit: facts.commit,
    listing: { tagline, category: category.data, description, changelog, screenshots: repo.screenshots },
    author: { name: suite.declares.author?.trim().slice(0, 100) || facts.owner, url: `https://github.com/${facts.owner}` },
  });
  const file = `suites/${slug}.yaml`;
  const text = submissionYaml(submission);
  const branch = `suite/${slug}-v${version.data}`;
  const title = `Add ${suite.name} ${version.data}`;
  const byHand = `https://github.com/${target}/new/main?filename=${encodeURIComponent(file)}&value=${encodeURIComponent(text)}`;
  const plan = [
    `Fork ${target} to your GitHub account (or, if you can push to it, branch there directly).`,
    `Create the branch ${branch} in the fork, from ${target}'s default branch.`,
    `Add ${file} on it: the submission below.`,
    `Open a pull request to ${target}: "${title}".`,
  ];
  const data = { submission: text, slug, pullRequest: null as string | null, steps: plan, problems: report.problems };
  const manual = (why: string) =>
    answer(
      EXIT.waiting,
      { ...data, steps: [`Open ${byHand} and propose the file: GitHub forks the repo and opens the pull request for you.`] },
      [why, `Add ${file} to ${target} by hand: open this link, then "Propose changes" and "Create pull request":`, byHand, '', text].join('\n'),
    );

  if (!flags['yes']) {
    return answer(
      EXIT.waiting,
      { ...data, steps: [...plan, `Or by hand: ${byHand}`] },
      [
        `${suite.name} ${version.data} is ready to submit to ${target}. Nothing has changed yet.`,
        'With --yes, publish would:',
        ...plan.map((step, index) => `  ${index + 1}. ${step}`),
        `It acts on the author's GitHub account: the author runs "${CLI_NAME} publish --yes", never a coding agent.`,
        `Or add it by hand: ${byHand}`,
        '',
        `${file}:`,
        text,
      ].join('\n'),
    );
  }

  const auth = await run('gh', ['auth', 'status'], { cwd });
  if (auth.missing) return manual("The GitHub CLI (gh) isn't installed, so nothing was sent.");
  if (auth.code !== 0) return manual("The GitHub CLI isn't signed in (gh auth login), so nothing was sent.");
  const opened = await openPullRequest(run, cwd, { target, file, text, branch, title, body: prBody(submission) });
  if ('error' in opened) return manual(`The pull request couldn't be opened: ${opened.error}`);
  return answer(
    EXIT.ok,
    { ...data, pullRequest: opened.url, steps: plan },
    `Opened ${opened.url}: ${title}. A maintainer reviews it, imports the suite at ${facts.tag} and publishes it.`,
  );
}

function notReadyText(problems: Problem[]): string {
  return [`Not ready to publish: ${problems.filter((item) => item.severity === 'error').length} to fix. Nothing has changed.`, ...problems.map(problemLine)].join('\n');
}

function prBody(submission: Submission): string {
  return [
    `Submits **${submission.name}** ${submission.version} from ${submission.repo} at \`${submission.tag}\` (\`${submission.commit.slice(0, 12)}\`).`,
    '',
    `> ${submission.listing.tagline}`,
    '',
    `Prepared with \`${CLI_NAME} publish\`: validated and packed before sending.`,
  ].join('\n');
}

/**
 * The pull request, through the GitHub CLI: a branch (in the submissions repo itself when the author can push to it,
 * such as a maintainer; else in their fork), the file, the pull request. Every call goes through `run`.
 */
async function openPullRequest(
  run: Runner,
  cwd: string,
  { target, file, text, branch, title, body }: { target: string; file: string; text: string; branch: string; title: string; body: string },
): Promise<{ url: string } | { error: string }> {
  const gh = async (args: string[]) => {
    const ran = await run('gh', args, { cwd });
    return { ok: ran.code === 0, out: ran.stdout.trim(), err: ran.stderr.trim() };
  };
  const fail = (what: string, err: string) => ({ error: `${what}: ${err.split(/\r?\n/)[0] || 'gh failed'}` });

  const login = await gh(['api', 'user', '--jq', '.login']);
  if (!login.ok || !login.out) return fail("couldn't read your GitHub login", login.err);
  const upstream = await gh(['api', `repos/${target}`, '--jq', '.default_branch']);
  if (!upstream.ok || !upstream.out) return fail(`couldn't read ${target}`, upstream.err);
  const push = await gh(['api', `repos/${target}`, '--jq', '.permissions.push']);
  const direct = push.ok && push.out === 'true';
  const base = await gh(['api', `repos/${target}/git/ref/heads/${upstream.out}`, '--jq', '.object.sha']);
  if (!base.ok || !base.out) return fail(`couldn't read ${target}'s ${upstream.out} branch`, base.err);
  const fork = direct ? { ok: true, out: target, err: '' } : await gh(['api', '-X', 'POST', `repos/${target}/forks`, '--jq', '.full_name']);
  if (!fork.ok || !fork.out) return fail(`couldn't fork ${target}`, fork.err);

  // A new fork takes a few seconds to exist: the branch is retried until it does.
  let ref = await gh(['api', '-X', 'POST', `repos/${fork.out}/git/refs`, '-f', `ref=refs/heads/${branch}`, '-f', `sha=${base.out}`]);
  for (let attempt = 0; !ref.ok && !/already exists/i.test(ref.err) && attempt < 5; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    ref = await gh(['api', '-X', 'POST', `repos/${fork.out}/git/refs`, '-f', `ref=refs/heads/${branch}`, '-f', `sha=${base.out}`]);
  }
  if (!ref.ok && !/already exists/i.test(ref.err)) return fail(`couldn't create the branch ${branch} in ${fork.out}`, ref.err);

  const existing = await gh(['api', `repos/${fork.out}/contents/${file}?ref=${encodeURIComponent(branch)}`, '--jq', '.sha']);
  const put = await gh([
    'api',
    '-X',
    'PUT',
    `repos/${fork.out}/contents/${file}`,
    '-f',
    `message=${title}`,
    '-f',
    `content=${Buffer.from(text, 'utf8').toString('base64')}`,
    '-f',
    `branch=${branch}`,
    ...(existing.ok && existing.out ? ['-f', `sha=${existing.out}`] : []),
  ]);
  if (!put.ok) return fail(`couldn't add ${file} in ${fork.out}`, put.err);

  const pr = await gh(['pr', 'create', '--repo', target, '--base', upstream.out, '--head', direct ? branch : `${login.out}:${branch}`, '--title', title, '--body', body]);
  const url = /https:\/\/github\.com\/\S+\/pull\/\d+/.exec(`${pr.out}\n${pr.err}`)?.[0];
  if (url && (pr.ok || /already exists/i.test(pr.err))) return { url };
  return fail("couldn't open the pull request", pr.err);
}
