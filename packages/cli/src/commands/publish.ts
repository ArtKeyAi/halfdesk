import type { Command } from '../command';
import { SERVER_URL } from '../names';
import { EXIT } from '../output';
import { publish } from '../publish';

export const publishCommand: Command = {
  name: 'publish',
  summary: 'Send the suite for review: the same submission the app sends, to the Halfdesk team.',
  usage:
    'halfdesk publish [folder] --tagline <text> --category <name> [--author <name>] [--email <address>] [--description <text>] [--changelog <text>] [--screenshot <path>]... [--source <url>] [--note <text>] [--server <url>] [--yes]',
  details:
    "Validates and packs the suite the way the app's Send for review does (no data, no .halfdesk/context, no rules.md or preferences.md; a literal secret stops it), then sends the package, the listing, the author and the screenshots to POST /v1/submissions. Without --yes nothing leaves the computer: it prints what it would send. The Halfdesk team reviews every suite on the website and publishes it once approved; the server signs it. Coding agents: never pass --yes; the author does.",
  flags: {
    tagline: { type: 'string', value: '<text>', description: 'One line for the listing, 140 characters at most.' },
    category: { type: 'string', value: '<name>', description: 'The marketplace category, such as marketing or sales.' },
    author: { type: 'string', value: '<name>', description: "Who it's from, 80 characters at most. Default: suite.yaml's author." },
    email: { type: 'string', value: '<address>', description: 'Optional. Only the Halfdesk team sees it, to reply about the suite.' },
    description: { type: 'string', value: '<text>', description: "The listing's longer text (Markdown). Default: suite.yaml's description." },
    changelog: { type: 'string', value: '<text>', description: "What's new in this version." },
    screenshot: { type: 'string', multiple: true, value: '<path>', description: 'A PNG, JPEG or WebP, 2 MB at most; repeat for up to 8.' },
    source: { type: 'string', value: '<url>', description: 'Where its files can be read, such as its GitHub repo (https://).' },
    note: { type: 'string', value: '<text>', description: 'A note to the reviewer.' },
    server: { type: 'string', value: '<url>', description: `Where to send it. Default: ${SERVER_URL}.` },
    yes: { type: 'boolean', description: 'Send it. Without it nothing leaves the computer.' },
  },
  output: {
    slug: "The suite's marketplace slug.",
    version: "suite.yaml's version.",
    submission: 'The submission JSON it sends (listing, author, note).',
    receipt: 'Once sent: the submission id and its status (pending until the Halfdesk team decides); else null.',
    steps: 'What it did, or would do.',
    problems: "What isn't ready, as in validate (the listing included).",
  },
  exits: {
    [EXIT.ok]: 'Sent for review.',
    [EXIT.problems]: "Validate found errors, the listing isn't ready, or the server refused it.",
    [EXIT.environment]: "The server couldn't be reached.",
    [EXIT.waiting]: 'Prepared only: the author runs it again with --yes.',
  },
  run: (input) => publish(input),
};
