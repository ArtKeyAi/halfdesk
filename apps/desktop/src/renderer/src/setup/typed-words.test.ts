import { describe, expect, it } from 'vitest';
import { wordsAround } from './typed-words';

describe('the words typed around an address', () => {
  it('keeps what was said about the business, without the address or the words that led in to it', () => {
    const typed = 'We are Northwind Supplies, a family-run shop for office paper and ink. Find us at www.northwind-supplies.invalid';
    expect(wordsAround(typed, 'www.northwind-supplies.invalid')).toBe('We are Northwind Supplies, a family-run shop for office paper and ink');
    expect(wordsAround('We are Northwind Supplies, find us at northwind.example', 'northwind.example')).toBe('We are Northwind Supplies');
    expect(wordsAround('We sell loose-leaf tea at teashop.example, mostly online', 'teashop.example')).toBe('We sell loose-leaf tea, mostly online');
    expect(wordsAround('Our website is acme.example and we make chairs', 'acme.example')).toBe('we make chairs');
    expect(wordsAround('acme.example', 'acme.example')).toBe('');
  });
});
