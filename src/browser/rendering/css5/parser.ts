/**
 * @file css5/parser.ts
 * CSS Parser — converts token stream into stylesheet AST.
 *
 * Supports:
 *   - Qualified rules (selectors + declarations)
 *   - At-rules (@media, @import, @font-face, @keyframes, etc.)
 *   - Complex selectors (descendant, child, sibling, general sibling)
 *   - Compound selectors (tag, #id, .class, [attr], :pseudo)
 *   - Nested selector lists (not(), :is(), :has())
 *   - !important declarations
 *   - Comment stripping
 *   - Error recovery (skip bad blocks)
 */

import { CssTokenType, type CssToken } from './types';
import type {
  CssStylesheet,
  CssRule,
  CssStyleRule,
  CssMediaRule,
  CssImportRule,
  CssFontFaceRule,
  CssKeyframesRule,
  CssKeyframe,
  CssDeclaration,
  CssSelector,
  CssCompoundSelector,
  CssComplexSelector,
  CssCombinator,
  CssAttributeSelector,
  CssPseudoClassSelector,
  CssMediaQuery,
  CssMediaFeature,
  CssSpecificity,
  CssCharsetRule,
  CssNamespaceRule,
  CssSupportsRule,
  CssContainerRule,
} from './types';

// ─────────────────────────────────────────────────────────────────────────────
// PARSER
// ─────────────────────────────────────────────────────────────────────────────

/** Pseudo-elements CSS 2 wrote with one colon. */
const LEGACY_PSEUDO_ELEMENTS = new Set(['before', 'after', 'first-line', 'first-letter']);

export class CssParser {
  private tokens: CssToken[];
  private source = '';
  private pos: number;
  private sourceOrder: number;
  private sourceUrl: string | null;

  /** Set when parseSelector met something it cannot read (the selector is then dropped). */
  private invalidSelector = false;

  constructor() {
    this.tokens = [];
    this.pos = 0;
    this.sourceOrder = 0;
    this.sourceUrl = null;
  }

  /** Parse a full CSS stylesheet string into a CssStylesheet. */
  parseStylesheet(css: string, url?: string): CssStylesheet {
    this.sourceUrl = url ?? null;
    this.sourceOrder = 0;
    const tokens = this.cleanTokens(css);
    this.tokens = tokens;
    this.source = css;
    this.pos = 0;

    const rules = this.consumeRuleList();

    return { rules, url: this.sourceUrl };
  }

  /** Parse a selector string into a CssSelector. */
  parseSelector(selectorStr: string): CssSelector | null {
    // Use raw tokens (with whitespace) for selector parsing
    // so descendant combinators are preserved
    const tokens = tokenizeCss(selectorStr).filter((t: CssToken) =>
      t.type !== CssTokenType.Comment &&
      t.type !== CssTokenType.BadComment &&
      t.type !== CssTokenType.EOF
    );
    if (tokens.length === 0) return null;

    this.tokens = tokens;
    this.pos = 0;
    this.invalidSelector = false;

    const selector = this.consumeSelector();
    // A selector the parser cannot read invalidates its rule (CSS spec): dropped, never half-matched.
    return this.invalidSelector ? null : selector;
  }

  /** Parse inline style attribute value into declarations. */
  parseInlineStyle(styleAttr: string): Map<string, string> {
    const declarations = this.consumeDeclarationList(styleAttr);
    const result = new Map<string, string>();
    for (const decl of declarations) {
      result.set(decl.property, decl.value);
    }
    return result;
  }

  /** Parse raw declarations block into a declaration map (legacy compat). */
  parseDeclarations(raw: string): Map<string, string> {
    return this.parseInlineStyle(raw);
  }

  // ───────────────────────────────────────────────────────────────────────────
  // RULE LIST CONSUMPTION
  // ───────────────────────────────────────────────────────────────────────────

  private consumeRuleList(): CssRule[] {
    const rules: CssRule[] = [];

    while (this.pos < this.tokens.length) {
      const tok = this.current();
      if (!tok || tok.type === CssTokenType.EOF) break;

      if (tok.type === CssTokenType.Whitespace || tok.type === CssTokenType.Comment) {
        this.pos++;
        continue;
      }

      // At-rule
      if (tok.type === CssTokenType.AtKeyword) {
        this.pos++;
        const rule = this.consumeAtRule(tok.value.toLowerCase());
        if (rule) rules.push(rule);
        continue;
      }

      // Qualified rule (selector { declarations })
      if (tok.type === CssTokenType.CurlyBracketOpen) {
        // Empty block — skip
        this.pos++;
        this.skipToClosingBrace(1);
        continue;
      }

      const rule = this.consumeQualifiedRuleFromTokens();
      if (rule) rules.push(rule);
    }

    return rules;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // APPROACH 2: Simpler rule-by-rule parsing
  // ───────────────────────────────────────────────────────────────────────────

  /**
   * Parse stylesheet by consuming text between top-level { } blocks.
   * More robust than token-level parsing for handling nested blocks.
   */
  parseStylesheetRobust(css: string, url?: string): CssStylesheet {
    this.sourceUrl = url ?? null;
    this.sourceOrder = 0;

    // Strip comments first
    const cleaned = hexEscapeDelimiters(stripComments(css));

    // Pre-process CSS nesting (flatten nested rules)
    const flattened = flattenCSSNesting(cleaned);

    const rules: CssRule[] = [];
    let i = 0;

    while (i < flattened.length) {
      // Skip whitespace
      while (i < flattened.length && isWhitespace(flattened[i]!)) i++;
      if (i >= flattened.length) break;

      // At-rule
      if (flattened[i] === '@') {
        const { rule, end } = consumeAtRuleFromText(flattened, i, this.sourceOrder);
        i = end;
        if (rule) {
          this.sourceOrder++;
          rules.push(rule);
        }
        continue;
      }

      // Qualified rule
      const { rule, end } = consumeQualifiedRuleFromText(flattened, i, this.sourceUrl, this.sourceOrder);
      i = end;
      if (rule) {
        this.sourceOrder++;
        rules.push(rule);
      }
    }

    return { rules, url: this.sourceUrl };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // SELECTOR PARSING (from tokens)
  // ───────────────────────────────────────────────────────────────────────────

  private consumeSelector(): CssSelector | null {
    let left: CssSelector | null = this.consumeCompoundSelector();
    if (!left) return null;

    // One combinator + compound per step, left-associative (`a b c` is ((a b) c)). This read a
    // single step and stopped, so `.a .b .c` parsed as `.a .b` and matched far too much
    // (Wikipedia's `.client-nojs .mw-footer .indicator {display:none}` hid the whole footer).
    for (;;) {
      const tok = this.current();
      if (!tok) return left;

      let combinator: CssCombinator | null = null;
      if (tok.type === CssTokenType.Whitespace) {
        // Skip whitespace, then check what follows
        this.skipWs();
        const next = this.current();
        if (!next || next.type === CssTokenType.EOF || next.type === CssTokenType.Semicolon) {
          // Trailing whitespace — no combinator
        } else if (next.type === CssTokenType.GreaterThan) {
          combinator = '>';
          this.pos++;
        } else if (next.type === CssTokenType.Plus) {
          combinator = '+';
          this.pos++;
        } else if (next.type === CssTokenType.Tilde) {
          combinator = '~';
          this.pos++;
        } else if (next.type === CssTokenType.Comma) {
          // End of this selector in a list
        } else {
          // Another selector follows — descendant combinator
          combinator = ' ';
        }
      } else if (tok.type === CssTokenType.GreaterThan) {
        combinator = '>';
        this.pos++;
      } else if (tok.type === CssTokenType.Plus) {
        combinator = '+';
        this.pos++;
      } else if (tok.type === CssTokenType.Tilde) {
        combinator = '~';
        this.pos++;
      }

      if (!combinator) return left;
      this.skipWs();
      const right = this.consumeCompoundSelector();
      if (!right) return left;
      left = { type: 'complex', left, combinator, right };
    }
  }

  /** Parse a comma-separated selector list. */
  private consumeSelectorList(): CssSelector[] {
    const selectors: CssSelector[] = [];
    const selector = this.consumeSelector();
    if (selector) selectors.push(selector);

    while (this.current()?.type === CssTokenType.Comma) {
      this.pos++; // skip comma
      this.skipWs();
      const next = this.consumeSelector();
      if (next) selectors.push(next);
    }

    return selectors;
  }

  private consumeCompoundSelector(): CssCompoundSelector | null {
    let tagName: string | null = null;
    let id: string | null = null;
    const classes: string[] = [];
    const attributes: CssAttributeSelector[] = [];
    const pseudoClasses: CssPseudoClassSelector[] = [];
    let pseudoElement: string | null = null;

    this.skipWs();

    const start = this.pos;

    while (this.pos < this.tokens.length) {
      const tok = this.current()!;
      if (!tok) break;

      // Tag name or universal
      if (tok.type === CssTokenType.Ident || tok.type === CssTokenType.Asterisk) {
        if (tok.type === CssTokenType.Asterisk || tok.value === '*') {
          tagName = '*';
          this.pos++;
        } else if (!tagName && id === null && classes.length === 0 && attributes.length === 0 && pseudoClasses.length === 0) {
          tagName = tok.value.toLowerCase();
          this.pos++;
        } else {
          break;
        }
        continue;
      }

      // Hash (id selector)
      if (tok.type === CssTokenType.Hash) {
        id = tok.value;
        this.pos++;
        continue;
      }

      // Class selector
      if (tok.type === CssTokenType.Period) {
        this.pos++;
        const nameTok = this.current();
        if (nameTok?.type === CssTokenType.Ident) {
          classes.push(nameTok.value.toLowerCase());
          this.pos++;
        }
        continue;
      }

      // Attribute selector
      if (tok.type === CssTokenType.SquareBracketOpen) {
        const attr = this.consumeAttributeSelector();
        if (attr) attributes.push(attr);
        continue;
      }

      // Pseudo-class or pseudo-element
      if (tok.type === CssTokenType.Colon) {
        const next = this.peekNext();
        if (next?.type === CssTokenType.Colon) {
          // Pseudo-element
          this.pos += 2;
          const nameTok = this.current();
          if (nameTok?.type === CssTokenType.Ident) {
            pseudoElement = nameTok.value.toLowerCase();
            this.pos++;
          }
        } else if (next?.type === CssTokenType.Ident && LEGACY_PSEUDO_ELEMENTS.has(next.value.toLowerCase())) {
          // `:before` / `:after` (CSS 2 single colon) are pseudo-elements too
          this.pos += 2;
          pseudoElement = next.value.toLowerCase();
        } else if (next?.type === CssTokenType.Ident) {
          // Pseudo-class
          this.pos += 2;
          const pc = this.consumePseudoClass(next.value.toLowerCase());
          if (pc) pseudoClasses.push(pc);
        } else if (next?.type === CssTokenType.Function) {
          this.pos += 2;
          const pc = this.consumePseudoClassFunction(next.value.toLowerCase());
          if (pc) pseudoClasses.push(pc);
        } else {
          // A colon followed by anything else: nothing above advanced, so this looped forever on the same token
          // (a selector in Yahoo's 573 KB stylesheet froze the whole browser). Invalid: stop here.
          this.invalidSelector = true;
          this.pos = this.tokens.length;
          break;
        }
        continue;
      }

      break;
    }

    if (start === this.pos && !tagName) return null;

    return { type: 'compound', tagName, id, classes, attributes, pseudoClasses, pseudoElement };
  }

  private consumeAttributeSelector(): CssAttributeSelector | null {
    this.pos++; // [

    const nameTok = this.current();
    if (!nameTok || nameTok.type !== CssTokenType.Ident) {
      this.skipToClosingBracket();
      return null;
    }
    const name = nameTok.value.toLowerCase();
    this.pos++;

    this.skipWs();

    const tok = this.current();
    if (!tok || tok.type === CssTokenType.SquareBracketClose) {
      this.pos++;
      return { name, operator: null, value: null, caseInsensitive: false };
    }

    let operator: CssAttributeSelector['operator'] = null;
    if (tok.type === CssTokenType.Equals) { operator = '='; this.pos++; }
    else if (tok.type === CssTokenType.Tilde && this.peekNext()?.type === CssTokenType.Equals) { operator = '~='; this.pos += 2; }
    else if (tok.type === CssTokenType.Ident && tok.value === '|' && this.peekNext()?.type === CssTokenType.Equals) { operator = '|='; this.pos += 2; }
    else if (tok.type === CssTokenType.Ident && tok.value === '^' && this.peekNext()?.type === CssTokenType.Equals) { operator = '^='; this.pos += 2; }
    else if (tok.type === CssTokenType.Ident && tok.value === '$' && this.peekNext()?.type === CssTokenType.Equals) { operator = '$='; this.pos += 2; }
    else if (tok.type === CssTokenType.Asterisk && this.peekNext()?.type === CssTokenType.Equals) { operator = '*='; this.pos += 2; }

    this.skipWs();

    let value: string | null = null;
    const valTok = this.current();
    if (valTok) {
      if (valTok.type === CssTokenType.String) {
        value = valTok.value;
        this.pos++;
      } else if (valTok.type === CssTokenType.Ident) {
        value = valTok.value;
        this.pos++;
      }
    }

    this.skipWs();

    let caseInsensitive = false;
    const flagTok = this.current();
    if (flagTok?.type === CssTokenType.Ident && flagTok.value.toLowerCase() === 'i') {
      caseInsensitive = true;
      this.pos++;
    }

    // Consume ]
    if (this.current()?.type === CssTokenType.SquareBracketClose) {
      this.pos++;
    }

    return { name, operator, value, caseInsensitive };
  }

  private consumePseudoClass(name: string): CssPseudoClassSelector | null {
    const dynamic = ['hover', 'focus', 'active', 'visited', 'link',
      'focus-within', 'focus-visible', 'enabled', 'disabled', 'checked', 'indeterminate',
      'required', 'optional', 'read-only', 'read-write', 'placeholder-shown', 'default',
      'valid', 'invalid', 'in-range', 'out-of-range', 'root', 'scope',
      'blank', 'any-link', 'local-link', 'target', 'target-within', 'current', 'past', 'future'];

    if (dynamic.includes(name)) {
      return { type: 'dynamic', name };
    }

    // Structural pseudo-classes with arguments
    const structural = ['nth-child', 'nth-last-child', 'nth-of-type', 'nth-last-of-type',
      'first-child', 'last-child', 'first-of-type', 'last-of-type', 'empty',
      'not', 'is', 'any', 'has', 'where', 'matches'];
    if (structural.includes(name)) {
      if (this.current()?.type === CssTokenType.ParenthesisOpen) {
        this.pos++; // (
        const arg = this.consumeUntilClosingParen();
        if (name === 'not' || name === 'is' || name === 'any' || name === 'where' || name === 'matches' || name === 'has') {
          // Parse argument as selector list — use raw tokens to preserve whitespace for combinators
          const savedTokens = this.tokens;
          const savedPos = this.pos;
          this.tokens = tokenizeCss(arg).filter((t: CssToken) =>
            t.type !== CssTokenType.Comment &&
            t.type !== CssTokenType.BadComment &&
            t.type !== CssTokenType.EOF
          );
          this.pos = 0;
          const selectors: CssSelector[] = [];
          while (this.pos < this.tokens.length) {
            const sel = this.consumeSelector();
            if (sel) selectors.push(sel);
            if (this.current()?.type === CssTokenType.Comma) {
              this.pos++;
            } else {
              break;
            }
          }
          this.tokens = savedTokens;
          this.pos = savedPos;

          if (name === 'not') return { type: 'negation', selectors };
          if (name === 'is' || name === 'any' || name === 'matches') return { type: 'is', selectors };
          if (name === 'where') return { type: 'where', selectors };
          if (name === 'has') return parseRelativeSelectorList(arg);
        }
        return { type: 'structural', name, value: arg };
      }
      return { type: 'structural', name, value: null };
    }

    return { type: 'dynamic', name };
  }

  private consumePseudoClassFunction(name: string): CssPseudoClassSelector | null {
    // The '(' was already consumed as part of the Function token by the tokenizer.
    // Directly consume the content until the matching ')'.
    const arg = this.consumeUntilClosingParen();

    if (name === 'not' || name === 'is' || name === 'any' || name === 'where' || name === 'matches' || name === 'has') {
      // Use raw tokens to preserve whitespace for combinators
      const savedTokens = this.tokens;
      const savedPos = this.pos;
      this.tokens = tokenizeCss(arg).filter((t: CssToken) =>
        t.type !== CssTokenType.Comment &&
        t.type !== CssTokenType.BadComment &&
        t.type !== CssTokenType.EOF
      );
      this.pos = 0;
      const selectors: CssSelector[] = [];
      while (this.pos < this.tokens.length) {
        const sel = this.consumeSelector();
        if (sel) selectors.push(sel);
        if (this.current()?.type === CssTokenType.Comma) {
          this.pos++;
        } else {
          break;
        }
      }
      this.tokens = savedTokens;
      this.pos = savedPos;

      if (name === 'not') return { type: 'negation', selectors };
      if (name === 'is' || name === 'any' || name === 'matches') return { type: 'is', selectors };
      if (name === 'where') return { type: 'where', selectors };
      if (name === 'has') return parseRelativeSelectorList(arg);
    }

    return { type: 'structural', name, value: arg };
  }

  private consumeDeclarationList(raw: string): CssDeclaration[] {
    const declarations: CssDeclaration[] = [];
    const parts = splitOnSemicolon(raw);

    for (const part of parts) {
      const colon = part.indexOf(':');
      if (colon === -1) continue;
      const prop = cssPropName(part.slice(0, colon).trim());
      let value = part.slice(colon + 1).trim();

      if (!prop || !value) continue;

      let important = false;
      if (value.endsWith('!important') || value.endsWith('! important')) {
        important = true;
        value = value.replace(/!\s*important\s*$/, '').trim();
      }

      declarations.push({ property: prop, value, important });
    }

    return declarations;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // AT-RULE CONSUMPTION (token level)
  // ───────────────────────────────────────────────────────────────────────────

  private consumeAtRule(keyword: string): CssRule | null {
    // CSS Syntax §5.4.2: an at-rule's prelude ends at '{' *or* ';'. Stopping only at '{' made a
    // statement rule (@import/@charset/@namespace/@layer a, b;) swallow the following at-rules
    // and the next style rule's selector: a sheet starting with @import lost its first rule.
    const prelude: CssToken[] = [];
    while (this.pos < this.tokens.length) {
      const tok = this.current()!;
      if (tok.type === CssTokenType.CurlyBracketOpen || tok.type === CssTokenType.Semicolon) break;
      prelude.push(tok);
      this.pos++;
    }

    switch (keyword) {
      case 'media':
        return this.consumeMediaRule(prelude);
      case 'import':
        return this.consumeImportRule(prelude);
      case 'font-face':
        return this.consumeFontFaceRule();
      case 'keyframes':
        return this.consumeKeyframesRule(prelude);
      case 'charset':
        return this.consumeCharsetRule(prelude);
      case 'namespace':
        return this.consumeNamespaceRule(prelude);
      case 'supports':
        return this.consumeSupportsRule();
      case 'container':
        return this.consumeContainerRule(prelude);
      default:
        if (this.current()?.type === CssTokenType.Semicolon) this.pos++; // statement at-rule: no block
        else this.skipAtRuleBody();
        return { type: 'unknown', atKeyword: keyword, prelude: tokensToText(prelude), body: '' };
    }
  }

  private consumeMediaRule(preludeTokens: CssToken[]): CssMediaRule {
    const mediaQueries = parseMediaQueries(this.sourceOf(preludeTokens));

    // Consume block
    if (this.current()?.type === CssTokenType.CurlyBracketOpen) {
      this.pos++;
      const rules = this.consumeRuleListUntilCloseBrace();
      return { type: 'media', mediaQueries, rules };
    }

    return { type: 'media', mediaQueries, rules: [] };
  }

  private consumeImportRule(preludeTokens: CssToken[]): CssImportRule | null {
    // Read the URL from the tokens themselves: url(...) and "..." arrive as Url/String tokens whose
    // values have no wrapper or quotes, so the old regex over tokensToText() never matched and
    // every @import was dropped. The media list is parsed from tokens, like @media's.
    const [first, second] = preludeTokens;
    let url = '';
    let rest = preludeTokens.slice(1);
    if (first && (first.type === CssTokenType.Url || first.type === CssTokenType.String)) {
      url = first.value;
    } else if (first?.type === CssTokenType.Function && first.value.replace(/\($/, '').toLowerCase() === 'url'
      && second?.type === CssTokenType.String) {
      url = second.value;
      rest = preludeTokens.slice(2).filter((t, k) => !(k === 0 && t.type === CssTokenType.ParenthesisClose));
    }
    if (!url) return null;

    const mediaQueries = rest.length > 0 ? parseMediaQueries(this.sourceOf(rest)) : [];

    // Consume ;
    if (this.current()?.type === CssTokenType.Semicolon) this.pos++;

    return { type: 'import', url, mediaQueries };
  }

  private consumeFontFaceRule(): CssFontFaceRule {
    if (this.current()?.type === CssTokenType.CurlyBracketOpen) {
      this.pos++;
      const decls = this.consumeDeclarationBlock();
      return { type: 'font-face', declarations: decls };
    }
    return { type: 'font-face', declarations: [] };
  }

  private consumeKeyframesRule(preludeTokens: CssToken[]): CssKeyframesRule {
    const name = tokensToText(preludeTokens).trim();
    const keyframes: CssKeyframe[] = [];

    if (this.current()?.type === CssTokenType.CurlyBracketOpen) {
      this.pos++;
      while (this.pos < this.tokens.length) {
        const tok = this.current();
        if (!tok || tok.type === CssTokenType.CurlyBracketClose) {
          if (tok?.type === CssTokenType.CurlyBracketClose) this.pos++;
          break;
        }
        if (tok.type === CssTokenType.Whitespace || tok.type === CssTokenType.Comment) {
          this.pos++;
          continue;
        }

        // Keyframe selectors
        const selectors: string[] = [];
        while (this.pos < this.tokens.length) {
          const s = this.current();
          if (!s || s.type === CssTokenType.CurlyBracketOpen) break;
          if (s.type === CssTokenType.Comma) { this.pos++; continue; }
          selectors.push(tokensToText([s]));
          this.pos++;
        }

        if (this.current()?.type === CssTokenType.CurlyBracketOpen) {
          this.pos++;
          const decls = this.consumeDeclarationBlock();
          keyframes.push({ selectors, declarations: decls });
        }
      }
    }

    return { type: 'keyframes', name, keyframes };
  }

  private consumeCharsetRule(preludeTokens: CssToken[]): CssCharsetRule {
    const encoding = tokensToText(preludeTokens).trim().replace(/^(['"])(.+?)\1$/, '$2');
    if (this.current()?.type === CssTokenType.Semicolon) this.pos++;
    return { type: 'charset', encoding };
  }

  private consumeNamespaceRule(preludeTokens: CssToken[]): CssNamespaceRule {
    const text = tokensToText(preludeTokens).trim();
    const parts = text.split(/\s+/);
    let prefix: string | null = null;
    let url = '';

    if (parts.length === 1) {
      url = parts[0]!.replace(/^url\((['"]?)(.+?)\1\)/, '$2').replace(/^(['"])(.+?)\1/, '$2');
    } else if (parts.length >= 2) {
      prefix = parts[0];
      url = parts.slice(1).join(' ').replace(/^url\((['"]?)(.+?)\1\)/, '$2').replace(/^(['"])(.+?)\1/, '$2');
    }

    if (this.current()?.type === CssTokenType.Semicolon) this.pos++;
    return { type: 'namespace', prefix, url };
  }

  private consumeSupportsRule(): CssSupportsRule {
    const prelude = this.collectTokensUntil(CssTokenType.CurlyBracketOpen);
    const condition = tokensToText(prelude).trim();

    if (this.current()?.type === CssTokenType.CurlyBracketOpen) {
      this.pos++;
      const rules = this.consumeRuleListUntilCloseBrace();
      return { type: 'supports', condition, rules };
    }

    return { type: 'supports', condition, rules: [] };
  }

  private consumeContainerRule(preludeTokens: CssToken[]): CssContainerRule {
    const prelude = tokensToText(preludeTokens).trim();
    // @container [<name>] <query>
    let name = '';
    let query = prelude;
    // If the prelude starts with an ident that isn't a query keyword, treat it as a container name
    const firstWord = prelude.split(/\s+/)[0] ?? '';
    if (firstWord && !/^(\(|not|\d|and|or|width|height|min-|max-|inline-size|block-size|aspect-ratio|orientation)/i.test(firstWord)) {
      name = firstWord;
      query = prelude.slice(name.length).trim();
    }

    if (this.current()?.type === CssTokenType.CurlyBracketOpen) {
      this.pos++;
      const rules = this.consumeRuleListUntilCloseBrace();
      return { type: 'container', name, query, rules };
    }

    return { type: 'container', name, query, rules: [] };
  }

  private skipAtRuleBody(): void {
    // Find and skip to matching }
    let depth = 0;
    while (this.pos < this.tokens.length) {
      const tok = this.current()!;
      if (tok.type === CssTokenType.CurlyBracketOpen) depth++;
      else if (tok.type === CssTokenType.CurlyBracketClose) {
        depth--;
        if (depth <= 0) { this.pos++; return; }
      }
      this.pos++;
    }
  }

  // ───────────────────────────────────────────────────────────────────────────
  // BLOCK CONSUMPTION
  // ───────────────────────────────────────────────────────────────────────────

  private consumeDeclarationBlock(): CssDeclaration[] {
    const declarations: CssDeclaration[] = [];

    while (this.pos < this.tokens.length) {
      const tok = this.current()!;
      if (tok.type === CssTokenType.CurlyBracketClose) {
        this.pos++;
        break;
      }
      if (tok.type === CssTokenType.Whitespace || tok.type === CssTokenType.Comment) {
        this.pos++;
        continue;
      }

      // Collect tokens until ; or }
      const propTokens: CssToken[] = [];
      while (this.pos < this.tokens.length) {
        const t = this.current()!;
        if (t.type === CssTokenType.Semicolon || t.type === CssTokenType.CurlyBracketClose) break;
        propTokens.push(t);
        this.pos++;
      }

      // Consume ;
      if (this.current()?.type === CssTokenType.Semicolon) this.pos++;

      // Parse declaration from collected tokens
      const declText = tokensToText(propTokens);
      const colon = declText.indexOf(':');
      if (colon === -1) continue;

      const prop = cssPropName(declText.slice(0, colon).trim());
      let value = declText.slice(colon + 1).trim();

      if (!prop || !value) continue;

      let important = false;
      if (value.endsWith('!important') || value.endsWith('! important')) {
        important = true;
        value = value.replace(/!\s*important\s*$/, '').trim();
      }

      declarations.push({ property: prop, value, important });
    }

    return declarations;
  }

  private consumeRuleListUntilCloseBrace(): CssRule[] {
    const rules: CssRule[] = [];

    while (this.pos < this.tokens.length) {
      const tok = this.current();
      if (!tok || tok.type === CssTokenType.CurlyBracketClose) {
        if (tok?.type === CssTokenType.CurlyBracketClose) this.pos++;
        break;
      }

      if (tok.type === CssTokenType.Whitespace || tok.type === CssTokenType.Comment) {
        this.pos++;
        continue;
      }

      if (tok.type === CssTokenType.AtKeyword) {
        this.pos++;
        const rule = this.consumeAtRule(tok.value.toLowerCase());
        if (rule) rules.push(rule);
        continue;
      }

      const rule = this.consumeQualifiedRuleFromTokens();
      if (rule) rules.push(rule);
    }

    return rules;
  }

  private consumeQualifiedRuleFromTokens(): CssStyleRule | null {
    // Collect selector tokens
    const selectorTokens: CssToken[] = [];
    while (this.pos < this.tokens.length) {
      const tok = this.current()!;
      if (tok.type === CssTokenType.CurlyBracketOpen) break;
      selectorTokens.push(tok);
      this.pos++;
    }

    if (selectorTokens.length === 0) {
      if (this.current()?.type === CssTokenType.CurlyBracketOpen) {
        this.pos++;
        this.skipToClosingBrace(1);
      }
      return null;
    }

    // Parse selector from collected tokens
    const savedTokens = this.tokens;
    const savedPos = this.pos;
    this.tokens = selectorTokens;
    this.pos = 0;

    const selectors = this.consumeSelectorList();

    this.tokens = savedTokens;
    this.pos = savedPos;

    // Consume declaration block
    if (this.current()?.type !== CssTokenType.CurlyBracketOpen) {
      return null;
    }
    this.pos++;
    const declarations = this.consumeDeclarationBlock();

    if (selectors.length === 0) return null;

    const order = this.sourceOrder++;
    // For specificity, use the most specific selector in the list
    let specificity = computeSelectorSpecificity(selectors[0]!);
    for (let i = 1; i < selectors.length; i++) {
      const spec = computeSelectorSpecificity(selectors[i]!);
      if (spec.id > specificity.id || (spec.id === specificity.id && spec.a > specificity.a) ||
          (spec.id === specificity.id && spec.a === specificity.a && spec.b > specificity.b)) {
        specificity = spec;
      }
    }

    return {
      type: 'style',
      selectors,
      declarations,
      specificity,
      sourceOrder: order,
      sourceUrl: this.sourceUrl,
    };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // TOKEN HELPERS
  // ───────────────────────────────────────────────────────────────────────────

  private current(): CssToken | undefined {
    return this.tokens[this.pos];
  }

  private peekNext(): CssToken | undefined {
    return this.tokens[this.pos + 1];
  }

  private skipWs(): void {
    while (this.pos < this.tokens.length) {
      const tok = this.current()!;
      if (tok.type === CssTokenType.Whitespace || tok.type === CssTokenType.Comment) {
        this.pos++;
      } else {
        break;
      }
    }
  }

  private collectTokensUntil(type: CssTokenType): CssToken[] {
    const result: CssToken[] = [];
    while (this.pos < this.tokens.length) {
      const tok = this.current()!;
      if (tok.type === type) break;
      result.push(tok);
      this.pos++;
    }
    return result;
  }

  private skipToClosingBrace(depth: number): void {
    while (this.pos < this.tokens.length && depth > 0) {
      const tok = this.current()!;
      if (tok.type === CssTokenType.CurlyBracketOpen) depth++;
      else if (tok.type === CssTokenType.CurlyBracketClose) depth--;
      this.pos++;
    }
  }

  private skipToClosingBracket(): void {
    let depth = 1;
    while (this.pos < this.tokens.length && depth > 0) {
      const tok = this.current()!;
      if (tok.type === CssTokenType.SquareBracketOpen) depth++;
      else if (tok.type === CssTokenType.SquareBracketClose) depth--;
      this.pos++;
    }
  }

  private consumeUntilClosingParen(): string {
    let depth = 1;
    const parts: string[] = [];
    while (this.pos < this.tokens.length && depth > 0) {
      const tok = this.current()!;
      if (tok.type === CssTokenType.ParenthesisOpen) { depth++; parts.push('('); }
      else if (tok.type === CssTokenType.Function) {
        // `not(` opens a parenthesis too. Not counting it ended `:where(:not(.q))` at the inner
        // ')', so the argument was `:not(.q` and the outer ')' leaked into the rest of the
        // selector: Wikipedia's `a:where(:not([role='button'])):focus-visible` matched every
        // role=button link, and drew a 2px blue focus ring around its icon buttons.
        depth++;
        parts.push(tokenSource(tok));
      } else if (tok.type === CssTokenType.ParenthesisClose) {
        depth--;
        if (depth > 0) parts.push(')');
      } else {
        parts.push(tokenSource(tok));
      }
      this.pos++;
    }
    return parts.join('');
  }

  private cleanTokens(css: string): CssToken[] {
    return tokenizeClean(css);
  }

  /** The original text a token run came from. Whitespace tokens are dropped, so joining token
   * values turned "screen and (max-width: 600px)" into "screenand(max-width:600px)". */
  private sourceOf(tokens: readonly CssToken[]): string {
    if (tokens.length === 0) return '';
    return this.source.slice(tokens[0]!.start, tokens[tokens.length - 1]!.end);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// TEXT-LEVEL CSS PARSING (more robust than token-level)
// ─────────────────────────────────────────────────────────────────────────────

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, (match) => {
    // Replace with same number of newlines to preserve line numbers
    return match.replace(/[^\n]/g, ' ');
  });
}

/**
 * `\'`, `\"`, `\{`, `\}` and `\;` outside a string are escaped characters of a name (CSS Syntax §4.3.7), but
 * the text scanners below took them for a string start or a block edge: Tailwind's
 * `.bg-\[url\(\'https…\'\)\]` opened a "string" that swallowed the rest of Yahoo's 573 KB stylesheet (2,269
 * of 4,745 rules, `md:hidden` among them). As hex escapes (`\27 `) they mean the same and scan safely.
 */
function hexEscapeDelimiters(css: string): string {
  if (!/\\['"{};]/.test(css)) return css;
  let out = '';
  let quote = '';
  for (let i = 0; i < css.length; i++) {
    const ch = css[i]!;
    if (ch === '\\' && i + 1 < css.length) {
      const next = css[i + 1]!;
      out += !quote && `'"{};`.includes(next) ? `\\${next.charCodeAt(0).toString(16)} ` : ch + next;
      i++;
      continue;
    }
    if (quote) { if (ch === quote || ch === '\n') quote = ''; } // an unescaped newline ends a (bad) string
    else if (ch === '"' || ch === "'") quote = ch;
    out += ch;
  }
  return out;
}

function isWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

function isIdentChar(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9')
    || ch === '_' || ch === '-' || ch > '\u0080';
}

/** Split on semicolons while respecting string boundaries. */
export function splitOnSemicolon(raw: string): string[] {
  const parts: string[] = [];
  let current = '';
  let inString: string | null = null;
  let depth = 0;
  let i = 0;

  while (i < raw.length) {
    const ch = raw[i]!;

    if (inString) {
      if (ch === '\\') {
        current += ch;
        i++;
        if (i < raw.length) {
          current += raw[i]!;
          i++;
        }
        continue;
      }
      if (ch === inString) {
        inString = null;
      }
      current += ch;
      i++;
      continue;
    }

    if (ch === '"' || ch === "'") {
      inString = ch;
      current += ch;
      i++;
      continue;
    }

    // A ';' inside parentheses belongs to the value: `url(data:image/png;base64,…)` was cut at
    // the ';', so every unquoted data: URL image was lost.
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ';' && depth === 0) {
      parts.push(current);
      current = '';
      i++;
      continue;
    }

    current += ch;
    i++;
  }

  if (current) parts.push(current);
  return parts;
}

function splitSelectorList(str: string): string[] {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  let inString: string | null = null;
  let i = 0;

  while (i < str.length) {
    const ch = str[i]!;

    if (inString) {
      if (ch === '\\') {
        current += ch;
        i++;
        if (i < str.length) { current += str[i]!; i++; }
        continue;
      }
      if (ch === inString) inString = null;
      current += ch;
      i++;
      continue;
    }

    if (ch === '"' || ch === "'") { inString = ch; current += ch; i++; continue; }
    if (ch === '(') { depth++; current += ch; i++; continue; }
    if (ch === ')') { depth = Math.max(0, depth - 1); current += ch; i++; continue; }

    if (ch === ',' && depth === 0) {
      if (current.trim()) parts.push(current.trim());
      current = '';
      i++;
      continue;
    }

    current += ch;
    i++;
  }

  if (current.trim()) parts.push(current.trim());
  return parts;
}
function findMatchingBrace(css: string, start: number): number {
  let depth = 0;
  let inString: string | null = null;
  let i = start;

  while (i < css.length) {
    const ch = css[i]!;

    if (inString) {
      if (ch === '\\') { i += 2; continue; }
      if (ch === inString) inString = null;
      i++;
      continue;
    }

    if (ch === '"' || ch === "'") { inString = ch; i++; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth <= 0) return i + 1;
    }
    i++;
  }

  return css.length;
}

/** Find the matching ) for an opening ( starting at `start`. Returns index AFTER closing ). */
function findMatchingParen(css: string, start: number): number {
  let depth = 0;
  let inString: string | null = null;
  let i = start;

  while (i < css.length) {
    const ch = css[i]!;
    if (inString) {
      if (ch === '\\') { i += 2; continue; }
      if (ch === inString) inString = null;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") { inString = ch; i++; continue; }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth <= 0) return i + 1;
    }
    i++;
  }
  return css.length;
}

function consumeStringFromText(css: string, start: number): { value: string; end: number } {
  const quote = css[start]!;
  let i = start + 1;
  let value = '';
  while (i < css.length) {
    const ch = css[i]!;
    if (ch === '\\') { i++; if (i < css.length) { value += css[i]!; i++; } continue; }
    if (ch === quote) return { value, end: i + 1 };
    if (ch === '\n') return { value, end: i }; // bad string
    value += ch;
    i++;
  }
  return { value, end: css.length };
}

function consumeIdentFromText(css: string, start: number): { value: string; end: number } {
  let i = start;
  if (i < css.length && css[i] === '-' && i + 1 < css.length && (isIdentChar(css[i + 1]!) || css[i + 1] === '-')) i++;
  while (i < css.length && isIdentChar(css[i]!)) i++;
  return { value: css.slice(start, i), end: i };
}

function consumeStringLiteral(css: string, start: number): { value: string; end: number } {
  if (css[start] === '"' || css[start] === "'") {
    return consumeStringFromText(css, start);
  }
  return { value: '', end: start };
}

// ─────────────────────────────────────────────────────────────────────────────
// CSS NESTING — flatten nested rules by prepending parent selectors
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Replace the & nesting selector with the parent selector string.
 * If no & is present, prepend the parent selector with a descendant combinator.
 */
function resolveNestingSelector(nestedSelector: string, parentSelector: string): string {
  // Lists on either side multiply out: `.a, .b { .c, &:hover {} }` → `.a .c, .b .c, .a:hover, .b:hover`.
  // Joined as text, `.a, .b { .c {} }` became `.a, .b .c` and styled every `.a` itself.
  const parents = splitTopLevelCommas(parentSelector).map((p) => p.trim());
  const out: string[] = [];
  for (const part of splitTopLevelCommas(nestedSelector)) {
    const nested = part.trim();
    // `&.foo` → parent.foo, `& > .foo` → parent > .foo; without `&`, a descendant (or `> .foo` → parent > .foo).
    for (const p of parents) out.push(nested.includes('&') ? nested.replace(/&/g, p) : `${p} ${nested}`);
  }
  return out.join(', ');
}

/**
 * Split a CSS block body into declarations and nested rule blocks.
 * Returns declarations text and an array of { selector, body } for nested rules.
 */
function splitNestedBlock(body: string): { declarations: string; nestedRules: { selector: string; body: string }[] } {
  const declarations: string[] = [];
  const nestedRules: { selector: string; body: string }[] = [];
  let i = 0;
  let currentDecl = '';
  let inString: string | null = null;
  let depth = 0;

  while (i < body.length) {
    const ch = body[i]!;

    // Handle string boundaries
    if (inString) {
      if (ch === '\\') { currentDecl += ch; i++; if (i < body.length) { currentDecl += body[i]!; i++; } continue; }
      if (ch === inString) inString = null;
      currentDecl += ch;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") { inString = ch; currentDecl += ch; i++; continue; }

    // Track paren depth (for functions like calc(), url(), etc.)
    // We only care about brace depth for nesting detection
    if (ch === '(') { depth++; currentDecl += ch; i++; continue; }
    if (ch === ')') { depth--; currentDecl += ch; i++; continue; }

    // Inside parens, treat everything as part of the current declaration
    if (depth > 0) { currentDecl += ch; i++; continue; }

    // At top level (depth === 0):
    if (ch === '{') {
      // Start of a nested rule
      const nestedSelector = currentDecl.trim();
      currentDecl = '';
      // Find matching closing brace
      let braceDepth = 1;
      let j = i + 1;
      let nestedBody = '';
      let nestedInString: string | null = null;
      while (j < body.length && braceDepth > 0) {
        const nc = body[j]!;
        if (nestedInString) {
          if (nc === '\\') { nestedBody += nc; j++; if (j < body.length) { nestedBody += body[j]!; j++; } continue; }
          if (nc === nestedInString) nestedInString = null;
          nestedBody += nc;
          j++;
          continue;
        }
        if (nc === '"' || nc === "'") { nestedInString = nc; nestedBody += nc; j++; continue; }
        if (nc === '{') { braceDepth++; nestedBody += nc; j++; continue; }
        if (nc === '}') {
          braceDepth--;
          if (braceDepth === 0) break;
          nestedBody += nc;
          j++;
          continue;
        }
        nestedBody += nc;
        j++;
      }
      if (nestedSelector.trim()) {
        nestedRules.push({ selector: nestedSelector.trim(), body: nestedBody });
      }
      i = j + 1;
      continue;
    }

    if (ch === ';') {
      if (currentDecl.trim()) declarations.push(currentDecl.trim());
      currentDecl = '';
      i++;
      continue;
    }

    currentDecl += ch;
    i++;
  }

  if (currentDecl.trim()) declarations.push(currentDecl.trim());

  return { declarations: declarations.join(';'), nestedRules };
}

/**
 * Flatten CSS nesting in a stylesheet text.
 * Converts nested rules into flat rules by prepending parent selectors.
 */
function flattenCSSNesting(css: string): string {
  const result: string[] = [];
  let i = 0;
  let inString: string | null = null;

  while (i < css.length) {
    const ch = css[i]!;

    // Handle string boundaries at top level
    if (inString) {
      if (ch === '\\') { result.push(ch); i++; if (i < css.length) { result.push(css[i]!); i++; } continue; }
      if (ch === inString) inString = null;
      result.push(ch);
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") { inString = ch; result.push(ch); i++; continue; }

    // At-rule — pass through as-is (nesting inside at-rules is handled recursively by the parser)
    if (ch === '@') {
      // Copy until the matching { or ;
      let atRule = '';
      let braceDepth = 0;
      let atInString: string | null = null;
      while (i < css.length) {
        const ac = css[i]!;
        if (atInString) {
          if (ac === '\\') { atRule += ac; i++; if (i < css.length) { atRule += css[i]!; i++; } continue; }
          if (ac === atInString) atInString = null;
          atRule += ac;
          i++;
          continue;
        }
        if (ac === '"' || ac === "'") { atInString = ac; atRule += ac; i++; continue; }
        if (ac === '{') {
          braceDepth++;
          atRule += ac;
          i++;
          // Find matching }
          let innerStr: string | null = null;
          while (i < css.length && braceDepth > 0) {
            const ic = css[i]!;
            if (innerStr) {
              if (ic === '\\') { atRule += ic; i++; if (i < css.length) { atRule += css[i]!; i++; } continue; }
              if (ic === innerStr) innerStr = null;
              atRule += ic;
              i++;
              continue;
            }
            if (ic === '"' || ic === "'") { innerStr = ic; atRule += ic; i++; continue; }
            if (ic === '{') { braceDepth++; atRule += ic; i++; continue; }
            if (ic === '}') {
              braceDepth--;
              if (braceDepth === 0) { atRule += ic; i++; break; }
              atRule += ic;
              i++;
              continue;
            }
            atRule += ic;
            i++;
          }
          continue;
        }
        if (ac === ';') {
          atRule += ac;
          i++;
          break;
        }
        atRule += ac;
        i++;
      }
      result.push(atRule);
      continue;
    }

    // Qualified rule: selector { ... }
    // Skip whitespace and check if the next non-whitespace char is '@' — 
    // if so, this is actually an @-rule, not a qualified rule.
    let skipIdx = i;
    while (skipIdx < css.length && isWhitespace(css[skipIdx]!)) skipIdx++;
    if (skipIdx < css.length && css[skipIdx] === '@') {
      i = skipIdx;
      continue;
    }
    // Find the opening brace
    let selectorText = '';
    let braceStart = -1;
    let selInString: string | null = null;
    let startPos = i;
    while (i < css.length) {
      const sc = css[i]!;
      if (selInString) {
        if (sc === '\\') { selectorText += sc; i++; if (i < css.length) { selectorText += css[i]!; i++; } continue; }
        if (sc === selInString) selInString = null;
        selectorText += sc;
        i++;
        continue;
      }
      if (sc === '"' || sc === "'") { selInString = sc; selectorText += sc; i++; continue; }
      if (sc === '{') { braceStart = i; break; }
      if (sc === ';') {
        // Unexpected semicolon — just output and continue
        result.push(selectorText + ';');
        i++;
        selectorText = '';
        startPos = i;
        break;
      }
      selectorText += sc;
      i++;
    }

    if (braceStart === -1) {
      if (selectorText) result.push(selectorText);
      break;
    }

    // Find matching }
    let braceDepth = 1;
    let j = braceStart + 1;
    let blockBody = '';
    let blockInString: string | null = null;
    while (j < css.length && braceDepth > 0) {
      const bc = css[j]!;
      if (blockInString) {
        if (bc === '\\') { blockBody += bc; j++; if (j < css.length) { blockBody += css[j]!; j++; } continue; }
        if (bc === blockInString) blockInString = null;
        blockBody += bc;
        j++;
        continue;
      }
      if (bc === '"' || bc === "'") { blockInString = bc; blockBody += bc; j++; continue; }
      if (bc === '{') { braceDepth++; blockBody += bc; j++; continue; }
      if (bc === '}') {
        braceDepth--;
        if (braceDepth === 0) break;
        blockBody += bc;
        j++;
        continue;
      }
      blockBody += bc;
      j++;
    }

    // Check for nested rules
    const { declarations, nestedRules } = splitNestedBlock(blockBody);

    if (nestedRules.length === 0) {
      // No nesting — output as-is
      result.push(selectorText);
      result.push('{');
      result.push(blockBody);
      result.push('}');
    } else {
      // Output the parent rule with only its declarations
      if (declarations) {
        result.push(selectorText);
        result.push('{');
        result.push(declarations);
        result.push('}');
      }

      // Output desugared nested rules (recursively flattened)
      for (const nr of nestedRules) {
        if (nr.selector.startsWith('@')) {
          // A nested at-rule wraps its parent (CSS Nesting §3.2): `.p { @media (q) { color: red } }` is
          // `@media (q) { .p { color: red } }`; the at-rule's own parse flattens what is inside. Joined as
          // a selector it read `.p @media (q)`, was dropped, and before that looped forever (Yahoo).
          result.push(`${nr.selector} { ${selectorText.trim()} { ${nr.body} } }`);
          continue;
        }
        const resolvedSelector = resolveNestingSelector(nr.selector, selectorText.trim());
        const nestedCss = `${resolvedSelector} { ${nr.body} }`;
        const recursivelyFlattened = flattenCSSNesting(nestedCss);
        result.push(recursivelyFlattened);
      }
    }

    i = j + 1;
  }

  return result.join('');
}

// ─────────────────────────────────────────────────────────────────────────────
// AT-RULE TEXT PARSING
// ─────────────────────────────────────────────────────────────────────────────

function consumeAtRuleFromText(
  css: string, start: number, order: number,
): { rule: CssRule | null; end: number } {
  // Extract at-keyword
  let i = start + 1; // skip @
  const { value: keyword, end: kwEnd } = consumeIdentFromText(css, i);
  i = kwEnd;

  // Skip whitespace after keyword
  while (i < css.length && isWhitespace(css[i]!)) i++;

  // Collect prelude until { or ;
  const preludeStart = i;
  let prelude = '';
  while (i < css.length) {
    const ch = css[i]!;
    if (ch === '{' || ch === ';') break;
    if (ch === '"') {
      const s = consumeStringFromText(css, i);
      prelude += '"' + s.value + '"';
      i = s.end;
    } else if (ch === "'") {
      const s = consumeStringFromText(css, i);
      prelude += "'" + s.value + "'";
      i = s.end;
    } else {
      prelude += ch;
      i++;
    }
  }
  prelude = prelude.trim();

  const kw = keyword.toLowerCase();

  // ;
  if (css[i] === ';') {
    i++;
    if (kw === 'charset') {
      const encoding = prelude.replace(/^(['"])(.+?)\1/, '$2');
      return { rule: { type: 'charset', encoding }, end: i };
    }
    if (kw === 'import') {
      const urlMatch = prelude.match(/url\((['"]?)(.+?)\1\)\s*(.*)/) ?? prelude.match(/^(['"])(.+?)\1\s*(.*)/);
      if (!urlMatch) return { rule: null, end: i };
      const url = urlMatch[2] ?? '';
      const afterUrl = urlMatch[3] ?? '';
      if (!url) return { rule: null, end: i };
      const mediaQueries = afterUrl.trim()
        ? parseMediaQueries(afterUrl.trim())
        : [];
      return { rule: { type: 'import', url, mediaQueries }, end: i };
    }
    if (kw === 'namespace') {
      const parts = prelude.split(/\s+/);
      const prefix = parts.length > 1 ? parts[0] : null;
      const url = (parts.length > 1 ? parts.slice(1).join(' ') : parts[0] ?? '')
        .replace(/^url\((['"]?)(.+?)\1\)/, '$2').replace(/^(['"])(.+?)\1/, '$2');
      return { rule: { type: 'namespace', prefix, url }, end: i };
    }
    if (kw === 'layer') {
      // @layer a, b, c; — layer order declaration
      const names = prelude.split(/,\s*/).map(s => s.trim()).filter(Boolean);
      if (names.length > 0) {
        return { rule: { type: 'layer-order', names }, end: i };
      }
      return { rule: null, end: i };
    }
    return { rule: null, end: i };
  }

  // { ... }
  if (css[i] === '{') {
    const blockEnd = findMatchingBrace(css, i);
    const blockBody = css.slice(i + 1, blockEnd - 1);

    switch (kw) {
      case 'media': {
        const mediaQueries = parseMediaQueries(prelude);
        // Parse nested rules
        const subCss = stripComments(blockBody);
        const subParser = new CssParser();
        const { rules } = subParser.parseStylesheetRobust(subCss);
        return { rule: { type: 'media', mediaQueries, rules }, end: blockEnd };
      }
      case 'font-face': {
        const subParser = new CssParser();
        const declarations = consumeDeclarationsFromText(blockBody);
        return { rule: { type: 'font-face', declarations }, end: blockEnd };
      }
      case 'keyframes': {
        const name = prelude;
        const keyframes = consumeKeyframesBlock(blockBody);
        return { rule: { type: 'keyframes', name, keyframes }, end: blockEnd };
      }
      case 'supports': {
        const subParser = new CssParser();
        const { rules } = subParser.parseStylesheetRobust(blockBody);
        return { rule: { type: 'supports', condition: prelude, rules }, end: blockEnd };
      }
      case 'layer': {
        // @layer name { ... } or anonymous @layer { ... }
        const names = prelude ? prelude.split(/,\s*/).map(s => s.trim()).filter(Boolean) : [];
        const subCss = stripComments(blockBody);
        const subParser = new CssParser();
        const { rules } = subParser.parseStylesheetRobust(subCss);
        return { rule: { type: 'layer', names, rules }, end: blockEnd };
      }
      case 'container': {
        // @container [name] (query) { ... }
        let name = '';
        let query = prelude;
        const firstWord = prelude.split(/\s+/)[0] ?? '';
        if (firstWord && !/^(\(|not|\d|and|or|width|height|min-|max-|inline-size|block-size|aspect-ratio|orientation)/i.test(firstWord)) {
          name = firstWord;
          query = prelude.slice(name.length).trim();
        }
        const subCss = stripComments(blockBody);
        const subParser = new CssParser();
        const { rules } = subParser.parseStylesheetRobust(subCss);
        return { rule: { type: 'container', name, query, rules }, end: blockEnd };
      }
      default:
        return { rule: { type: 'unknown', atKeyword: kw, prelude, body: blockBody }, end: blockEnd };
    }
  }

  return { rule: null, end: i };
}

// ─────────────────────────────────────────────────────────────────────────────
// QUALIFIED RULE TEXT PARSING
// ─────────────────────────────────────────────────────────────────────────────

function consumeQualifiedRuleFromText(
  css: string, start: number, sourceUrl: string | null, order: number,
): { rule: CssStyleRule | null; end: number } {
  // Find the {
  let braceStart = start;
  let inString: string | null = null;
  while (braceStart < css.length) {
    const ch = css[braceStart]!;
    if (inString) {
      if (ch === '\\') { braceStart += 2; continue; }
      if (ch === inString) inString = null;
      braceStart++;
      continue;
    }
    if (ch === '"' || ch === "'") { inString = ch; braceStart++; continue; }
    if (ch === '{') break;
    braceStart++;
  }

  if (braceStart >= css.length) return { rule: null, end: css.length };

  const selectorStr = css.slice(start, braceStart).trim();
  const blockEnd = findMatchingBrace(css, braceStart);
  const declText = css.slice(braceStart + 1, blockEnd - 1);

  if (!selectorStr) return { rule: null, end: blockEnd };

  // Split on commas (respecting parentheses for pseudo-class functions like :not(a, b))
  const selectorStrings = splitSelectorList(selectorStr);
  const selectors: CssSelector[] = [];
  for (const s of selectorStrings) {
    const parsed = parseSelectorFromString(s);
    if (parsed) selectors.push(parsed);
  }
  if (selectors.length === 0) return { rule: null, end: blockEnd };

  // Parse declarations
  const declarations = consumeDeclarationsFromText(declText);

  // Specificity: use the most specific selector in the list (CSS spec)
  let maxSpecificity = computeSelectorSpecificity(selectors[0]!);
  for (let i = 1; i < selectors.length; i++) {
    const spec = computeSelectorSpecificity(selectors[i]!);
    if (spec.id > maxSpecificity.id || (spec.id === maxSpecificity.id && spec.a > maxSpecificity.a) || (spec.id === maxSpecificity.id && spec.a === maxSpecificity.a && spec.b > maxSpecificity.b)) {
      maxSpecificity = spec;
    }
  }

  return {
    rule: {
      type: 'style',
      selectors,
      declarations,
      specificity: maxSpecificity,
      sourceOrder: order,
      sourceUrl,
    },
    end: blockEnd,
  };
}

function consumeDeclarationsFromText(raw: string): CssDeclaration[] {
  const declarations: CssDeclaration[] = [];
  const cleaned = stripComments(raw);
  const parts = splitOnSemicolon(cleaned);

  for (const part of parts) {
    const colon = part.indexOf(':');
    if (colon === -1) continue;
    const prop = cssPropName(part.slice(0, colon).trim());
    let value = part.slice(colon + 1).trim();

    if (!prop || !value) continue;

    let important = false;
    if (value.endsWith('!important') || value.endsWith('! important')) {
      important = true;
      value = value.replace(/!\s*important\s*$/, '').trim();
    }

    declarations.push({ property: prop, value, important });
  }

  return declarations;
}

function consumeKeyframesBlock(body: string): CssKeyframe[] {
  const keyframes: CssKeyframe[] = [];
  let i = 0;
  const cleaned = stripComments(body);

  while (i < cleaned.length) {
    while (i < cleaned.length && isWhitespace(cleaned[i]!)) i++;
    if (i >= cleaned.length) break;

    // Collect keyframe selectors until {
    const selectors: string[] = [];
    while (i < cleaned.length && cleaned[i] !== '{') {
      while (i < cleaned.length && isWhitespace(cleaned[i]!)) i++;
      if (cleaned[i] === '{') break;

      // Read identifier (like "from", "to", "0%", "50%")
      let ident = '';
      while (i < cleaned.length && cleaned[i] !== ',' && cleaned[i] !== '{' && !isWhitespace(cleaned[i]!)) {
        ident += cleaned[i]!;
        i++;
      }
      if (ident) selectors.push(ident.trim());

      while (i < cleaned.length && isWhitespace(cleaned[i]!)) i++;
      if (cleaned[i] === ',') { i++; continue; }
    }

    // Consume block
    if (cleaned[i] === '{') {
      const blockEnd = findMatchingBrace(cleaned, i);
      const declText = cleaned.slice(i + 1, blockEnd - 1);
      i = blockEnd;

      const declarations = consumeDeclarationsFromText(declText);
      keyframes.push({ selectors, declarations });
    }
  }

  return keyframes;
}

// ─────────────────────────────────────────────────────────────────────────────
// SELECTOR TEXT PARSING
// ─────────────────────────────────────────────────────────────────────────────

function parseSelectorFromString(str: string): CssSelector | null {
  // Split on combinators: whitespace, >, +, ~
  // This is simplified — proper parsing would handle all edge cases
  const tokens = tokenizeSelector(str);
  if (tokens.length === 0) return null;
  return buildSelectorFromTokens(tokens, 0, tokens.length);
}

interface SelectorToken {
  type: 'ident' | 'hash' | 'class' | 'attr-open' | 'attr-name' | 'attr-op' | 'attr-value' | 'attr-close' | 'colon' | 'pseudo-name' | 'paren-open' | 'paren-close' | 'comma' | 'combinator' | 'star' | 'string';
  value: string;
}

/**
 * `:has()`'s argument: relative selectors, each led by an optional `>`, `+` or `~` (Selectors 4
 * §4.5). The leading combinator was dropped, so `:has(+ p)` and `:has(~ .x)` looked for
 * descendants instead of siblings.
 */
function parseRelativeSelectorList(arg: string): CssPseudoClassSelector {
  const selectors: CssSelector[] = [];
  const relative: CssCombinator[] = [];
  for (const part of splitTopLevelCommas(arg)) {
    let text = part.trim();
    let combinator: CssCombinator = ' ';
    if (/^[>+~]/.test(text)) { combinator = text[0] as CssCombinator; text = text.slice(1).trim(); }
    const sel = new CssParser().parseSelector(text);
    if (sel) { selectors.push(sel); relative.push(combinator); }
  }
  return { type: 'has', selectors, relative };
}

/** An identifier at `i` in selector text, with CSS escapes decoded (`md\:flex` → `md:flex`). */
function readSelectorIdent(str: string, i: number): { name: string; end: number } {
  let name = '';
  while (i < str.length) {
    const ch = str[i]!;
    if (ch === '\\' && i + 1 < str.length && str[i + 1] !== '\n') {
      const hex = /^[0-9a-fA-F]{1,6}/.exec(str.slice(i + 1))?.[0];
      if (hex) {
        const cp = parseInt(hex, 16);
        name += cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) ? '\ufffd' : String.fromCodePoint(cp);
        i += 1 + hex.length;
        if (i < str.length && /[ \t\n]/.test(str[i]!)) i++; // one whitespace ends a hex escape
      } else {
        name += str[i + 1]!;
        i += 2;
      }
    } else if (isIdentChar(ch)) {
      name += ch;
      i++;
    } else {
      break;
    }
  }
  return { name, end: i };
}

/** Splits a selector-list argument at commas outside (), [] and strings. */
function splitTopLevelCommas(str: string): string[] {
  const parts: string[] = [];
  let depth = 0, quote = '', start = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str[i]!;
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) { parts.push(str.slice(start, i)); start = i + 1; }
  }
  parts.push(str.slice(start));
  return parts.filter((x) => x.trim());
}

function tokenizeSelector(str: string): SelectorToken[] {
  const tokens: SelectorToken[] = [];
  let i = 0;

  while (i < str.length) {
    const ch = str[i]!;

    if (isWhitespace(ch)) {
      // Collapse whitespace and treat as descendant combinator
      while (i < str.length && isWhitespace(str[i]!)) i++;
      // Only add combinator if next token is not a combinator, nor the previous one: the space in
      // `a + b` after the `+` became a descendant combinator that replaced it, so every `>`, `+`
      // and `~` with spaces around it matched as a descendant (`ul > li` styled every nested li).
      const prev = tokens[tokens.length - 1];
      if (i < str.length && str[i] !== '>' && str[i] !== '+' && str[i] !== '~' && prev && prev.type !== 'combinator') {
        tokens.push({ type: 'combinator', value: ' ' });
      }
      continue;
    }

    if (ch === '*') { tokens.push({ type: 'star', value: '*' }); i++; continue; }
    if (ch === '#') {
      const id = readSelectorIdent(str, i + 1);
      tokens.push({ type: 'hash', value: id.name });
      i = id.end;
      continue;
    }
    if (ch === '.') {
      const cls = readSelectorIdent(str, i + 1);
      tokens.push({ type: 'class', value: cls.name });
      i = cls.end;
      continue;
    }
    if (ch === '[') {
      tokens.push({ type: 'attr-open', value: '[' }); i++;
      while (i < str.length && isWhitespace(str[i]!)) i++;
      let name = '';
      while (i < str.length && str[i] !== ']' && str[i] !== '=' && !isWhitespace(str[i]!) &&
             !(i + 1 < str.length && str[i + 1] === '=' && (str[i] === '~' || str[i] === '|' || str[i] === '^' || str[i] === '$' || str[i] === '*'))) {
        name += str[i]!; i++;
      }
      tokens.push({ type: 'attr-name', value: name });
      while (i < str.length && isWhitespace(str[i]!)) i++;
      if (str[i] === '=' || (str[i + 1] === '=' && (str[i] === '~' || str[i] === '|' || str[i] === '^' || str[i] === '$' || str[i] === '*'))) {
        let op = '';
        if (str[i + 1] === '=') { op = str[i] + '='; i += 2; }
        else { op = '='; i++; }
        tokens.push({ type: 'attr-op', value: op });
        while (i < str.length && isWhitespace(str[i]!)) i++;
        if (str[i] === '"' || str[i] === "'") {
          const s = consumeStringFromText(str, i);
          tokens.push({ type: 'attr-value', value: s.value });
          i = s.end;
        } else {
          let val = '';
          while (i < str.length && str[i] !== ']' && !isWhitespace(str[i]!)) { val += str[i]!; i++; }
          tokens.push({ type: 'attr-value', value: val });
        }
        while (i < str.length && isWhitespace(str[i]!)) i++;
        if (str[i] === 'i' || str[i] === 'I') {
          tokens.push({ type: 'attr-value', value: str[i]! }); i++;
          while (i < str.length && isWhitespace(str[i]!)) i++;
        }
      }
      if (str[i] === ']') { tokens.push({ type: 'attr-close', value: ']' }); i++; }
      continue;
    }
    if (ch === ':') {
      i++;
      if (str[i] === ':') {
        i++;
        let name = '';
        while (i < str.length && isIdentChar(str[i]!)) { name += str[i]!; i++; }
        tokens.push({ type: 'colon', value: '::' });
        tokens.push({ type: 'pseudo-name', value: name });
      } else {
        let name = '';
        while (i < str.length && isIdentChar(str[i]!)) { name += str[i]!; i++; }
        tokens.push({ type: 'colon', value: ':' });
        // Check for function
        while (i < str.length && isWhitespace(str[i]!)) i++;
        if (str[i] === '(') {
          tokens.push({ type: 'pseudo-name', value: name });
          tokens.push({ type: 'paren-open', value: '(' });
          i++;
          // Collect until matching )
          let depth = 1;
          let arg = '';
          while (i < str.length && depth > 0) {
            if (str[i] === '(') depth++;
            else if (str[i] === ')') { depth--; if (depth === 0) break; }
            arg += str[i]!;
            i++;
          }
          if (str[i] === ')') i++;
          tokens.push({ type: 'ident', value: arg });
          tokens.push({ type: 'paren-close', value: ')' });
        } else {
          tokens.push({ type: 'pseudo-name', value: name });
        }
      }
      continue;
    }
    if (ch === '>') { tokens.push({ type: 'combinator', value: '>' }); i++; continue; }
    if (ch === '+') { tokens.push({ type: 'combinator', value: '+' }); i++; continue; }
    if (ch === '~') { tokens.push({ type: 'combinator', value: '~' }); i++; continue; }
    if (ch === ',') { tokens.push({ type: 'comma', value: ',' }); i++; continue; }
    if (ch === '"' || ch === "'") {
      const s = consumeStringFromText(str, i);
      tokens.push({ type: 'string', value: s.value });
      i = s.end;
      continue;
    }

    // Ident (tag name)
    if (isIdentChar(ch) || ch === '\\' || (ch === '-' && i + 1 < str.length && isIdentChar(str[i + 1]!))) {
      const ident = readSelectorIdent(str, i);
      if (ident.end === i) { i++; continue; }
      tokens.push({ type: 'ident', value: ident.name });
      i = ident.end;
      continue;
    }

    i++; // skip unknown
  }

  return tokens;
}

function buildSelectorFromTokens(tokens: SelectorToken[], start: number, end: number): CssSelector | null {
  // Find the first combinator to split left/right
  let splitIdx = -1;
  let combinator: CssCombinator = ' ';

  // Scan from end for last combinator (right-associative)
  for (let i = end - 1; i >= start; i--) {
    if (tokens[i]!.type === 'combinator') {
      splitIdx = i;
      combinator = tokens[i]!.value as CssCombinator;
      break;
    }
  }

  if (splitIdx > start) {
    const left = buildSelectorFromTokens(tokens, start, splitIdx);
    const right = buildCompoundFromTokens(tokens, splitIdx + 1, end);
    if (left && right) {
      return { type: 'complex', left, combinator, right };
    }
    return left ?? right ?? null;
  }

  return buildCompoundFromTokens(tokens, start, end);
}

function buildCompoundFromTokens(tokens: SelectorToken[], start: number, end: number): CssCompoundSelector | null {
  let tagName: string | null = null;
  let id: string | null = null;
  const classes: string[] = [];
  const attributes: CssAttributeSelector[] = [];
  const pseudoClasses: CssPseudoClassSelector[] = [];
  let pseudoElement: string | null = null;

  let i = start;
  while (i < end) {
    const tok = tokens[i]!;

    if (tok.type === 'star') {
      tagName = '*';
      i++;
    } else if (tok.type === 'ident') {
      if (tagName === null && id === null && classes.length === 0 && attributes.length === 0 && pseudoClasses.length === 0) {
        tagName = tok.value.toLowerCase();
      }
      i++;
    } else if (tok.type === 'hash') {
      id = tok.value;
      i++;
    } else if (tok.type === 'class') {
      classes.push(tok.value.toLowerCase());
      i++;
    } else if (tok.type === 'attr-open') {
      // Collect attribute selector
      let name = '';
      let op: CssAttributeSelector['operator'] = null;
      let value: string | null = null;
      let ci = false;

      i++; // skip [
      if (i < end && tokens[i]!.type === 'attr-name') { name = tokens[i]!.value.toLowerCase(); i++; }
      if (i < end && tokens[i]!.type === 'attr-op') { op = tokens[i]!.value as CssAttributeSelector['operator']; i++; }
      if (i < end && tokens[i]!.type === 'attr-value') { value = tokens[i]!.value; i++; }
      // Check for case-insensitive flag
      if (i < end && tokens[i]!.type === 'attr-value' && (tokens[i]!.value === 'i' || tokens[i]!.value === 'I')) {
        ci = true;
        i++;
      }
      if (i < end && tokens[i]!.type === 'attr-close') i++;

      attributes.push({ name, operator: op, value, caseInsensitive: ci });
    } else if (tok.type === 'colon') {
      i++;
      if (i < end && tok.value === '::' && tokens[i]!.type === 'pseudo-name') {
        pseudoElement = tokens[i]!.value.toLowerCase();
        i++;
      } else if (i < end && tokens[i]!.type === 'pseudo-name' && LEGACY_PSEUDO_ELEMENTS.has(tokens[i]!.value.toLowerCase())) {
        pseudoElement = tokens[i]!.value.toLowerCase();
        i++;
      } else if (i < end && tokens[i]!.type === 'pseudo-name') {
        const pseudoName = tokens[i]!.value.toLowerCase();
        i++;

        // Check for function form
        if (i < end && tokens[i]!.type === 'paren-open') {
          i++; // (
          // Get argument
          let arg = '';
          if (i < end && tokens[i]!.type === 'ident') { arg = tokens[i]!.value; i++; }
          if (i < end && tokens[i]!.type === 'paren-close') i++; // )

          if (pseudoName === 'not' || pseudoName === 'is' || pseudoName === 'any' || pseudoName === 'matches' || pseudoName === 'where' || pseudoName === 'has') {
            // A selector list: `:is(.a, .b)` was read as one selector with the comma dropped,
            // i.e. `.a .b` (a descendant selector), so it matched almost nothing.
            const innerSelectors: CssSelector[] = [];
            for (const part of splitTopLevelCommas(arg)) {
              const innerTokens = tokenizeSelector(part.trim());
              const innerSelector = buildSelectorFromTokens(innerTokens, 0, innerTokens.length);
              if (innerSelector) innerSelectors.push(innerSelector);
            }
            if (pseudoName === 'has') {
              const has = parseRelativeSelectorList(arg);
              if (has.type === 'has' && has.selectors.length > 0) pseudoClasses.push(has);
            } else if (innerSelectors.length > 0) {
              if (pseudoName === 'not') pseudoClasses.push({ type: 'negation', selectors: innerSelectors });
              else if (pseudoName === 'where') pseudoClasses.push({ type: 'where', selectors: innerSelectors });
              else pseudoClasses.push({ type: 'is', selectors: innerSelectors });
            }
          } else {
            pseudoClasses.push({ type: 'structural', name: pseudoName, value: arg });
          }
        } else {
          // Dynamic pseudo-class
          pseudoClasses.push({ type: 'dynamic', name: pseudoName });
        }
      }
    } else {
      i++;
    }
  }

  // A lone pseudo-element (`::after`, `.a :before`) is a compound too, with an implied `*`. It returned null, so
  // `.inv ::after {content:…}` lost its right side and styled `.inv` itself, and a top-level `:before {…}` was dropped.
  if (tagName === null && id === null && classes.length === 0 && attributes.length === 0 && pseudoClasses.length === 0 && pseudoElement === null) return null;

  return { type: 'compound', tagName, id, classes, attributes, pseudoClasses, pseudoElement };
}

// ─────────────────────────────────────────────────────────────────────────────
// MEDIA QUERY PARSING
// ─────────────────────────────────────────────────────────────────────────────

function parseMediaQueries(prelude: string): CssMediaQuery[] {
  const queries: CssMediaQuery[] = [];
  const parts = prelude.split(/,\s*/);

  for (const part of parts) {
    const q = parseSingleMediaQuery(part.trim());
    if (q) queries.push(q);
  }

  return queries.length > 0 ? queries : [{ modifier: null, mediaType: 'all', features: [], conjunction: null }];
}

function parseSingleMediaQuery(query: string): CssMediaQuery | null {
  if (!query) return null;

  let modifier: 'not' | 'only' | null = null;
  let mediaType = 'all';
  const features: CssMediaFeature[] = [];

  const parts = query.split(/\s+/);
  let i = 0;

  if (parts[i] === 'not' || parts[i] === 'only') {
    modifier = parts[i] as 'not' | 'only';
    i++;
  }

  if (i < parts.length && parts[i] !== 'and' && parts[i] !== 'or' && !parts[i]!.startsWith('(')) {
    mediaType = parts[i]!;
    i++;
  }

  // Collect features
  while (i < parts.length) {
    const p = parts[i]!;
    if (p === 'and' || p === 'or') { i++; continue; }

    if (p.startsWith('(')) {
      // Reconstruct full feature string by joining parts until we find the closing )
      let featureStr = p;
      if (!featureStr.includes(')')) {
        i++;
        while (i < parts.length && !parts[i]!.includes(')')) {
          featureStr += ' ' + parts[i]!;
          i++;
        }
        if (i < parts.length) {
          featureStr += ' ' + parts[i]!;
          i++;
        }
      } else {
        i++;
      }

      const feature = parseMediaFeature(featureStr);
      if (feature) features.push(feature);
    } else {
      i++;
    }
  }

  return { modifier, mediaType, features, conjunction: null };
}

function parseMediaFeature(str: string): CssMediaFeature | null {
  const inner = str.replace(/^\(/, '').replace(/\)$/, '').trim();
  if (!inner) return null;

  // Check for range syntax operators: >=, <=, >, <
  const rangeOpMatch = inner.match(/^(.+?)\s*(>=|<=|>|<)\s*(.+)$/);
  if (rangeOpMatch) {
    const left = rangeOpMatch[1]!.trim();
    const op = rangeOpMatch[2] as '>=' | '<=' | '>' | '<';
    const right = rangeOpMatch[3]!.trim();

    // Determine if it's: (feature op value) or (value op feature op value)
    // Double range: contains a second operator
    const doubleRangeMatch = inner.match(/^(.+?)\s*(>=|<=|>|<)\s*(\S+)\s*(>=|<=|>|<)\s*(.+)$/);
    if (doubleRangeMatch) {
      // Double range: (lowerValue lowerOp feature upperOp upperValue)
      const lowerValue = doubleRangeMatch[1]!.trim();
      const lowerOp = doubleRangeMatch[2] as '>=' | '<=' | '>' | '<';
      const featureName = doubleRangeMatch[3]!.trim();
      const upperOp = doubleRangeMatch[4] as '>=' | '<=' | '>' | '<';
      const upperValue = doubleRangeMatch[5]!.trim();
      return {
        name: featureName,
        value: upperValue,
        range: null,
        operator: upperOp,
        lowerValue,
        lowerOperator: lowerOp,
      };
    }

    // Single range: (feature op value) or (value op feature)
    const leftIsValue = /^\d/.test(left);
    if (leftIsValue) {
      // (value op feature) — e.g., (800px < width)
      return {
        name: right,
        value: left,
        range: null,
        operator: op === '>' ? '<' : op === '<' ? '>' : op === '>=' ? '<=' : '>=',
      };
    }
    // (feature op value) — e.g., (width >= 800px)
    return {
      name: left,
      value: right,
      range: null,
      operator: op,
    };
  }

  // Legacy syntax: (name: value)
  const colonIdx = inner.indexOf(':');
  if (colonIdx === -1) {
    // Boolean feature like (color), (hover) — no value
    return { name: inner.trim(), value: '', range: null };
  }

  const name = inner.slice(0, colonIdx).trim();
  const value = inner.slice(colonIdx + 1).trim();

  let range: 'min' | 'max' | null = null;
  if (name.startsWith('min-')) range = 'min';
  else if (name.startsWith('max-')) range = 'max';

  return { name, value, range };
}

// ─────────────────────────────────────────────────────────────────────────────
// SPECIFICITY CALCULATION
// ─────────────────────────────────────────────────────────────────────────────

export function computeSelectorSpecificity(selector: CssSelector): CssSpecificity {
  if (selector.type === 'compound') {
    return computeCompoundSpecificity(selector);
  }

  // Complex: combine left and right specificities
  const left = computeSelectorSpecificity(selector.left);
  const right = computeCompoundSpecificity(selector.right);

  return {
    id: left.id + right.id,
    a: left.a + right.a,
    b: left.b + right.b,
  };
}

function computeCompoundSpecificity(sel: CssCompoundSelector): CssSpecificity {
  let id = 0;
  let a = 0;  // class + attribute + pseudo-class
  let b = 0;  // type + pseudo-element

  if (sel.id) id++;
  a += sel.classes.length;
  a += sel.attributes.length;

  for (const pc of sel.pseudoClasses) {
    if (pc.type === 'where') {
      // :where() has zero specificity per spec — skip entirely
      continue;
    }
    if (pc.type === 'negation' || pc.type === 'is' || pc.type === 'any' || pc.type === 'has') {
      // :not() / :is() / :any() specificity = most specific selector in the list
      for (const inner of pc.selectors) {
        const innerSpec = computeSelectorSpecificity(inner);
        if (innerSpec.id > id) id = innerSpec.id;
        if (innerSpec.a > a) a = innerSpec.a;
        if (innerSpec.b > b) b = innerSpec.b;
      }
    } else {
      a++;
    }
  }

  if (sel.tagName && sel.tagName !== '*') b++;
  if (sel.pseudoElement) b++;

  return { id, a, b };
}

export function compareSpecificity(a: CssSpecificity, b: CssSpecificity): number {
  if (a.id !== b.id) return b.id - a.id;
  if (a.a !== b.a) return b.a - a.a;
  return b.b - a.b; // source order breaks ties
}

// ─────────────────────────────────────────────────────────────────────────────
// UTILITY
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A token written back as CSS. Token values drop their punctuation (`not(` is "not", `#id` is
 * "id", a string loses its quotes), so a pseudo-class argument rebuilt from raw values and parsed
 * again lost its nested functions, ids and quoted values.
 */
function tokenSource(t: CssToken): string {
  switch (t.type) {
    case CssTokenType.Function: return t.value + '(';
    case CssTokenType.Hash: return '#' + t.value;
    case CssTokenType.AtKeyword: return '@' + t.value;
    case CssTokenType.String: return JSON.stringify(t.value);
    case CssTokenType.Url: return `url(${JSON.stringify(t.value)})`;
    default: return t.value;
  }
}

function tokensToText(tokens: CssToken[]): string {
  return tokens.map(t => t.value).join('');
}

import { tokenizeCss } from './tokenizer';

/**
 * A declaration's property name as the cascade keys it. Property names are ASCII
 * case-insensitive, but custom properties (`--name`) are case-sensitive (CSS Variables §2):
 * Google's `--bbQxAb` was stored as `--bbqxab`, so `var(--bbQxAb)` found nothing.
 */
export const cssPropName = (p: string): string => (p.startsWith('--') ? p : p.toLowerCase());

function tokenizeClean(css: string): CssToken[] {
  return tokenizeCss(css).filter((t: CssToken) =>
    t.type !== CssTokenType.Whitespace &&
    t.type !== CssTokenType.Comment &&
    t.type !== CssTokenType.BadComment &&
    t.type !== CssTokenType.EOF
  );
}

export { stripComments, parseMediaQueries };
