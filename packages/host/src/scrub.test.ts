import { expect, it } from 'vitest';
import { scrub, scrubStream } from './scrub';

it('scrubs every string in a value, longest secret first, and leaves values alone without secrets', () => {
  const secrets = [
    { value: 'abcdefgh-long-value', label: '[LONG]' },
    { value: 'abcdefgh', label: '[SHORT]' },
  ];
  expect(scrub({ a: ['x abcdefgh-long-value y', 3], 'abcdefgh': { b: 'abcdefgh!' }, c: null }, secrets)).toEqual({
    a: ['x [LONG] y', 3],
    '[SHORT]': { b: '[SHORT]!' },
    c: null,
  });
  const value = { a: 'abcdefgh' };
  expect(scrub(value, [])).toBe(value);
});

it('hides a value wherever pieces of text split it, and holds back only what may be the start of one', () => {
  const secrets = [
    { value: 'abcdefgh-long-value', label: '[LONG]' },
    { value: 'abcdefgh', label: '[SHORT]' },
  ];
  const text = 'x abcdefgh-long-value y abcdefgh-lon abcdefgh';
  for (let size = 1; size <= text.length; size++) {
    const stream = scrubStream(() => secrets);
    const pieces = text.match(new RegExp(`.{1,${size}}`, 'g'))!.map((piece) => stream.push(piece));
    expect([...pieces, stream.rest()].join('')).toBe('x [LONG] y [SHORT]-lon [SHORT]');
  }
  const stream = scrubStream(() => secrets);
  expect(stream.push('a long line, 10% done')).toBe('a long line, 10% done');
  expect(stream.push(', 20% abc')).toBe(', 20% ');
  expect(stream.push('.')).toBe('abc.');
});
