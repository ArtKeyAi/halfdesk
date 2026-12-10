import { describe, expect, it } from 'vitest';
import { answerResponse, controlSuccess, userMessage, type PendingRequest } from './protocol';
import { readFixture } from './test-fixtures';
import { createTranslator } from './translate';

/** The pending request and the reply the CLI accepted in a recorded run. */
function recorded(name: string) {
  const translator = createTranslator();
  const lines = readFixture(name);
  for (const line of lines) if (line.dir === 'out') translator.push(JSON.stringify(line.msg), 0);
  const reply = lines.find(
    (line) => line.dir === 'in' && line.msg['type'] === 'control_response',
  )?.msg as ReturnType<typeof controlSuccess>;
  const requestId = reply.response.request_id;
  return { requestId, reply, pending: translator.pending(requestId) as PendingRequest };
}

describe('answers to can_use_tool', () => {
  it('builds the allow, deny and question replies the CLI accepted', () => {
    const allow = recorded('allow');
    expect(controlSuccess(allow.requestId, answerResponse(allow.pending, { type: 'permission', decision: 'allow' }))).toEqual(allow.reply);

    const deny = recorded('deny');
    const message = 'The user denied this write. Reason code: BLUE-HERON-42';
    expect(controlSuccess(deny.requestId, answerResponse(deny.pending, { type: 'permission', decision: 'deny', message }))).toEqual(deny.reply);

    const ask = recorded('ask');
    const answers = { 'Which colour do you prefer?': 'Blue' };
    expect(controlSuccess(ask.requestId, answerResponse(ask.pending, { type: 'question', answers }))).toEqual(ask.reply);

    expect(() => answerResponse(ask.pending, { type: 'permission', decision: 'allow' })).toThrow('question');
  });
});

describe('user messages', () => {
  it('sends the text, then each image as a base64 block', () => {
    const image = { path: 'C:\\shots\\a.png', mime: 'image/png', data: 'iVBORw0KGgo=' };
    expect(userMessage('What is this?', [image]).message.content).toEqual([
      { type: 'text', text: 'What is this?' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } },
    ]);
  });
});
