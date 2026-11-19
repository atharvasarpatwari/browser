/**
 * Yahoo froze the whole browser: a CSS-nesting rule flattened into the selector text
 * `*#nca-homepage … *.videocube.syndicateditem media min-width:640px` (a nested `@media` flattened into it) put a colon before a number, and the selector parser
 * looped forever on that colon. Such a selector is invalid: parseSelector returns null (its rule is dropped).
 */
import { describe, expect, it } from 'vitest';
import { CssParser } from '../src/browser/rendering/css5/parser';

describe('css5 selector parser: a colon it cannot read', () => {
  it.each([
    // exactly what the main parser's nesting flattener produced for `… .syndicateditem { @media (min-width:640px) { … } }`
    '*#nca-homepage *[class*="stream-"] *.videocube.syndicateditem media min-width:640px',
    '.a :640px',
    '.a:[x]',
    'div: .b',
  ])('%s → invalid (null), and returns', (text) => {
    expect(new CssParser().parseSelector(text)).toBeNull();
  });

  it('still parses ordinary pseudo-classes and pseudo-elements, and one invalid selector does not affect the next', () => {
    const p = new CssParser();
    expect(p.parseSelector('.a :640px')).toBeNull();
    expect(p.parseSelector('a:hover')).not.toBeNull();
    expect(p.parseSelector('li:nth-child(2)::before')).not.toBeNull();
    expect(p.parseSelector('p:before')).not.toBeNull();
  });
});
