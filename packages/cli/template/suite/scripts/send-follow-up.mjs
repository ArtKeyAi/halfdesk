// Sends a follow-up to a lead: `node scripts/send-follow-up.mjs <company>`, the gated action send-follow-up. The app
// runs it only after a person approves the gate. This starter never contacts anyone: it writes the message to
// outbox/<company>.md and marks the lead contacted through HALFDESK_RECORDS_OUT. To send for real, use the Resend
// connection below (`resend.keys.RESEND_API_KEY`); a key is never written in a file.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { connect } from './lib/services.mjs';

function fail(message) {
  console.error(message);
  process.exit(1);
}

const company = process.argv[2]?.trim();
const input = process.env.HALFDESK_RECORDS_IN;
const out = process.env.HALFDESK_RECORDS_OUT;
if (!company) fail('Give the lead: node scripts/send-follow-up.mjs <company>');
if (!input || !out) fail("HALFDESK_RECORDS_IN or HALFDESK_RECORDS_OUT isn't set: run this from the app, which names the records files.");

const lead = (JSON.parse(readFileSync(input, 'utf8')).leads ?? []).find((row) => row.id === company || row.company === company);
if (!lead) fail(`There's no lead "${company}". Nothing was sent.`);

const name = company.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'lead';
const file = `outbox/${name}.md`;
const greeting = lead.contact ? `Hi ${lead.contact.split(' ')[0]},` : 'Hello,';
mkdirSync('outbox', { recursive: true });
writeFileSync(file, `# Follow-up to ${company}\n\n${greeting}\n\nThanks for your time last week. Shall we pick a date to go through the proposal?\n`);

// Without waiting: when Resend isn't connected, the follow-up stays in outbox/ (with `wait: true`, the app would ask
// the person to connect Resend first, and carry on once they have).
const resend = await connect('resend', { wait: false });
appendFileSync(out, `${JSON.stringify({ collection: 'leads', op: 'upsert', id: lead.id, fields: { stage: 'contacted' } })}\n`);
console.log(`RESULT: Wrote the follow-up to ${company} in ${file} (${resend ? 'Resend is connected, but this starter still doesn\'t send it' : "this starter doesn't send it"}).`);
