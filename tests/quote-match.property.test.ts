import { array, assert as fcAssert, property, string, stringMatching } from 'fast-check';
import { describe, expect, it } from 'vitest';
import { normalizeWhitespace, quotePresent } from '../src/agents/quote-match';

const word = stringMatching(/^[a-zA-Z0-9]+$/);

describe('quote-match properties', () => {
	it('normalizeWhitespace is idempotent, trimmed, and free of repeated spaces', () => {
		fcAssert(
			property(string(), (value) => {
				const normalized = normalizeWhitespace(value);
				expect(normalizeWhitespace(normalized)).toBe(normalized);
				expect(normalized).toBe(normalized.trim());
				expect(normalized.includes('  ')).toBe(false);
			}),
		);
	});

	it('quotePresent finds a word sequence taken from the note', () => {
		fcAssert(
			property(
				array(word, { minLength: 1, maxLength: 6 }),
				array(word, { minLength: 1, maxLength: 6 }),
				array(word, { minLength: 1, maxLength: 6 }),
				(before, quoteWords, after) => {
					const note = [...before, ...quoteWords, ...after].join(' ');
					const quote = quoteWords.join(' ');
					expect(quotePresent(note, quote)).toBe(true);
				},
			),
		);
	});
});
