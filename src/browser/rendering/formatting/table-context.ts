import type { DomElement, DomNode, LayoutBox } from '../dom-tree';

export interface TableCell {
  element: DomElement;
  row: number;
  col: number;
  rowspan: number;
  colspan: number;
  box: LayoutBox;
  contentWidth: number;
  contentHeight: number;
  /** Measured min-content / max-content border-box widths (auto layout, CSS 2.2 §17.5.2.2). */
  minContent?: number;
  maxContent?: number;
  /** Its padding and borders, across and down: a content-box `width` or `height` leaves them out. */
  frameX?: number;
  frameY?: number;
}

export interface TableRow {
  cells: TableCell[];
  /** Its top, once layoutCells() has run. */
  y: number;
  height: number;
  element?: DomElement;
  group?: DomElement;
  /** It or a cell of it has a height in px: other rows grow first. */
  fixed?: boolean;
  /** The share of the table's height that it or a cell of it asks for. */
  percent?: number;
}

export interface ResolvedColumn {
  minWidth: number;
  maxWidth: number;
  finalWidth: number;
  /** Has a specified width (a cell's or a <col>'s): spare width goes to the others first. */
  fixed?: boolean;
  /** The share of the table's width that a cell or a <col> asks for. */
  percent?: number;
  /** In a fixed layout: the padding and borders on top of `percent`. */
  frame?: number;
  /** Only cells over several columns cross it (`colspan="100"`): it has no width and no spacing. */
  merged?: boolean;
}

export type TableLayoutType = 'auto' | 'fixed';

export interface TableFormattingContextOptions {
  tableLayout: TableLayoutType;
  borderCollapse: 'separate' | 'collapse';
  borderSpacing: number;
  availableWidth: number;
  fontSize: number;
  /** `width: auto`: the table shrinks to its columns' max-content when that fits. */
  autoWidth?: boolean;
  /** The table is never narrower: its `min-width`, or the widest word of a caption. */
  minWidth?: number;
  /** Its rows grow to this height: the table's `height`. */
  minHeight?: number;
  /** Whether a `width: 10%` cell makes an auto-width table ten times as wide as itself. Not where a cell or flex item is measured. */
  scalePercents?: boolean;
}

export function classifyTableChild(display: string): 'caption' | 'col-group' | 'col' | 'row-group' | 'row' | 'cell' | null {
  switch (display) {
    case 'table-caption': return 'caption';
    case 'table-column-group': return 'col-group';
    case 'table-column': return 'col';
    case 'table-row-group':
    case 'table-header-group':
    case 'table-footer-group': return 'row-group';
    case 'table-row': return 'row';
    case 'table-cell': return 'cell';
    default: return null;
  }
}

const roleOf = (node: DomNode) => (node.nodeType === 'element' ? classifyTableChild((node as DomElement).computedStyle?.get('display') ?? 'inline') : null);

/** The rows among `children`, and an anonymous one around each run of cells that has none (CSS 2.2 §17.2.1). */
export function tableRows(children: readonly DomNode[]): DomElement[] {
  const rows: DomElement[] = [];
  let bare: DomElement | null = null;
  for (const node of children) {
    const role = roleOf(node);
    if (role === 'row') { rows.push(node as DomElement); bare = null; }
    else if (role === 'cell') {
      if (!bare) rows.push(bare = createAnonymousElement('table-row', `anon-row-${rows.length}`));
      bare.children.push(node);
    }
  }
  return rows;
}

/**
 * A table's captions, columns and row groups, with a group around each run of rows and cells that has none.
 * `boxChildren` has put everything else into anonymous cells.
 */
export function generateAnonymousTableBoxes(children: readonly DomNode[]): DomNode[] {
  const result: DomNode[] = [];
  let loose: DomNode[] = [];
  const flush = (): void => {
    if (loose.length === 0) return;
    const group = createAnonymousElement('table-row-group', `anon-group-${result.length}`);
    group.children.push(...tableRows(loose));
    result.push(group);
    loose = [];
  };
  for (const node of children) {
    const role = roleOf(node);
    if (role === 'row' || role === 'cell') loose.push(node);
    else if (role !== null) { flush(); result.push(node); }
  }
  flush();
  return result;
}

function createAnonymousElement(tagName: string, domId: string): DomElement {
  const style = new Map<string, string>();
  style.set('display', tagName === 'table-row-group' ? 'table-row-group'
    : tagName === 'table-row' ? 'table-row'
    : tagName === 'table-cell' ? 'table-cell'
    : 'inline');
  return {
    domId,
    nodeType: 'element',
    tagName,
    attributes: new Map(),
    computedStyle: style,
    usedStyle: null,
    layoutBox: null,
    imageData: null,
    naturalWidth: 0,
    naturalHeight: 0,
    loadingState: 'none',
    parent: null,
    children: [],
    _dirtyStyle: true,
    _dirtyLayout: true,
    _dirtyPaint: true,
    willChange: null,
  };
}

const sum = (values: readonly number[]): number => values.reduce((s, v) => s + v, 0);

/**
 * `target` shared out over columns, as Chrome does it (CSS Tables 3 §4.4): each gets its least width, then its percentage,
 * then its specified width, then the width of its longest line, and the step that goes past `target` is taken in part.
 * What is left after them goes to the auto columns, else to the specified ones (`growFixed`), else to the percentages.
 */
function shareWidth(columns: readonly ResolvedColumn[], target: number, growFixed: boolean): number[] {
  const step = (width: (c: ResolvedColumn) => number, percents = true): number[] =>
    columns.map((c) => (percents && c.percent !== undefined ? Math.max(c.minWidth, c.percent / 100 * target) : width(c)));
  const least = (c: ResolvedColumn): number => c.minWidth;
  const steps = [step(least, false), step(least), step((c) => (c.fixed ? c.maxWidth : c.minWidth)), step((c) => c.maxWidth)];
  for (const [i, widths] of steps.entries()) {
    if (sum(widths) < target) continue;
    const before = steps[i - 1];
    if (!before) return widths;
    const part = (target - sum(before)) / (sum(widths) - sum(before));
    return widths.map((w, k) => before[k]! + (w - before[k]!) * part);
  }
  const auto = columns.filter((c) => c.percent === undefined && !c.fixed);
  const fixed = growFixed ? columns.filter((c) => c.percent === undefined && c.fixed) : [];
  const takers = auto.length > 0 ? auto : fixed.length > 0 ? fixed : columns.filter((c) => c.percent !== undefined);
  const weight = (c: ResolvedColumn): number => c.percent ?? c.maxWidth;
  const free = target - sum(steps[3]!), total = sum(takers.map(weight));
  return steps[3]!.map((w, k) => w + (takers.includes(columns[k]!) ? free * (total > 0 ? weight(columns[k]!) / total : 1 / takers.length) : 0));
}

export class TableFormattingContext {
  private options: TableFormattingContextOptions;
  private rows: TableRow[] = [];
  private columns: ResolvedColumn[] = [];
  private totalWidth = 0;
  private totalHeight = 0;
  /** The room between its cells, and around them: none without columns. */
  spacing = 0;
  private resolveLength: (value: string, fontSize: string) => number = () => 0;

  constructor(options: TableFormattingContextOptions) {
    this.options = options;
  }

  /** Widths from <col>/<colgroup> elements, by column index. */
  private specifiedColumnWidths = new Map<number, string>();

  setColumnWidth(index: number, width: string): void {
    this.makeColumns(index + 1); // it is a column even if no cell is in it
    this.specifiedColumnWidths.set(index, width);
  }

  private makeColumns(count: number): void {
    while (this.columns.length < count) this.columns.push({ minWidth: 0, maxWidth: 0, finalWidth: 0, merged: true });
  }

  addRow(cells: TableCell[], element?: DomElement, group?: DomElement): void {
    for (const cell of cells) cell.row = this.rows.length;
    this.rows.push({ cells, y: 0, height: 0, element, group });
    for (const cell of cells) this.makeColumns(cell.col + cell.colspan);
  }

  getRows(): readonly TableRow[] {
    return this.rows;
  }

  getColumns(): readonly ResolvedColumn[] {
    return this.columns;
  }

  /** A size in a style: px with the `frame` of a content box, or a percentage. Neither for `auto` and what counts as it. */
  private size(style: ReadonlyMap<string, string> | null | undefined, prop: string, frame: number): { px?: number; percent?: number } {
    const v = style?.get(prop)?.trim();
    if (!v || v === 'auto' || v === 'none') return {};
    const percent = /^([\d.]+)%$/.exec(v);
    if (percent) return Number(percent[1]) > 0 ? { percent: Number(percent[1]) } : {};
    if (/%|content/.test(v)) return {};
    return { px: this.resolveLength(v, style?.get('font-size') ?? '') + (style?.get('box-sizing') === 'border-box' ? 0 : frame) };
  }

  /**
   * What a cell asks of its columns (CSS Tables 3 §4.1). Its width was a must, and it was taken as the border box: beside
   * Chrome every `td { width: 100px; padding: 10px }` was 20px too narrow, and two wide ones ran off the page.
   */
  private asks(cell: TableCell): { min: number; max: number; percent?: number; fixed: boolean; frame: number } {
    const style = cell.element.computedStyle, frame = cell.frameX ?? 0;
    const { px, percent } = this.size(style, 'width', frame);
    const most = this.size(style, 'max-width', frame).px ?? Infinity;
    const min = Math.min(most, Math.max(cell.minContent ?? 0, this.size(style, 'min-width', frame).px ?? 0));
    return { min, max: Math.max(min, Math.min(most, px ?? cell.maxContent ?? 0)), percent, fixed: px !== undefined, frame: style?.get('box-sizing') === 'border-box' ? 0 : frame };
  }

  /** The widths of the columns and the table. `resolveLength` gets a length and the font size that its `em` stands for. */
  resolve(resolveLength: (value: string, fontSize: string) => number): void {
    this.resolveLength = resolveLength;
    const { autoWidth, availableWidth, borderCollapse, borderSpacing, minWidth = 0 } = this.options;
    const fixedLayout = this.options.tableLayout === 'fixed' && !autoWidth;
    for (const [i, width] of this.specifiedColumnWidths) {
      const { px, percent } = this.size(new Map([['width', width]]), 'width', 0);
      if (px === undefined && percent === undefined) continue;
      Object.assign(this.columns[i]!, { maxWidth: px ?? 0, fixed: px !== undefined, percent, merged: false });
    }
    const gap = borderCollapse === 'separate' ? borderSpacing : 0;
    if (fixedLayout) this.askFixed(gap); else this.askAuto(gap);

    const live = this.columns.filter((c) => !c.merged);
    this.spacing = live.length > 0 ? gap : 0;
    const gaps = live.length > 0 ? gap * (live.length + 1) : 0;
    const room = availableWidth - gaps;
    const percents = sum(live.map((c) => c.percent ?? 0));
    let most = sum(live.map((c) => c.maxWidth));
    if (percents > 0 && this.options.scalePercents !== false) {
      // Wide enough for each percentage to hold its column, and for the rest to hold the others.
      const others = sum(live.map((c) => (c.percent === undefined ? c.maxWidth : 0)));
      if (others > 0) most = Math.max(most, percents < 100 ? others * 100 / (100 - percents) : Infinity);
      for (const c of live) if (c.percent) most = Math.max(most, c.maxWidth * 100 / c.percent);
    }
    const target = Math.max(sum(live.map((c) => c.minWidth)), minWidth - gaps, autoWidth ? Math.min(room, most) : room, 0);
    const widths = fixedLayout ? this.shareFixed(live, target) : shareWidth(live, target, true);
    live.forEach((c, i) => { c.finalWidth = widths[i]!; });
    this.totalWidth = live.length > 0 ? sum(widths) + gaps : target;
  }

  private askAuto(gap: number): void {
    const cols = this.columns, cells = this.rows.flatMap((row) => row.cells);
    const under = (cell: TableCell): ResolvedColumn[] => cols.slice(cell.col, cell.col + cell.colspan);
    const over = cells.filter((cell) => cell.colspan > 1);
    for (const cell of over) if (under(cell).every((c) => c.merged)) cols[cell.col]!.merged = false;
    over.sort((a, b) => a.colspan - b.colspan || a.col - b.col);
    for (const cell of cells) {
      if (cell.colspan > 1) continue;
      const col = cols[cell.col]!, ask = this.asks(cell);
      if (ask.fixed && !col.fixed) col.maxWidth = 0; // a specified width beats what the other cells of the column hold
      if (ask.fixed || !col.fixed) col.maxWidth = Math.max(col.maxWidth, ask.max);
      col.fixed = col.fixed || ask.fixed;
      col.minWidth = Math.max(col.minWidth, ask.min);
      col.maxWidth = Math.max(col.maxWidth, col.minWidth);
      if (ask.percent !== undefined) col.percent = Math.max(col.percent ?? 0, ask.percent);
      col.merged = false;
    }
    for (const cell of over) {
      const own = under(cell).filter((c) => !c.merged), ask = this.asks(cell), gaps = gap * (own.length - 1);
      const open = own.filter((c) => c.percent === undefined);
      const percent = (ask.percent ?? 0) - sum(own.map((c) => c.percent ?? 0));
      if (percent > 0) {
        const total = sum(open.map((c) => c.maxWidth));
        for (const c of open) c.percent = percent * (total > 0 ? c.maxWidth / total : 1 / open.length);
      }
      shareWidth(own, ask.min - gaps, true).forEach((w, i) => { own[i]!.minWidth = Math.max(own[i]!.minWidth, w); });
      shareWidth(own, ask.max - gaps, ask.fixed).forEach((w, i) => { own[i]!.maxWidth = Math.max(own[i]!.minWidth, own[i]!.maxWidth, w); });
    }
    let left = 100;
    for (const c of cols) if (c.percent !== undefined) left -= c.percent = Math.min(c.percent, left);
  }

  /** Fixed layout (CSS 2.2 §17.5.2.1): <col>s and the cells of the first row say how wide, never what is in them. */
  private askFixed(gap: number): void {
    for (const c of this.columns) c.merged = false;
    for (const cell of this.rows[0]?.cells ?? []) {
      const ask = this.asks(cell);
      for (const col of this.columns.slice(cell.col, cell.col + cell.colspan)) {
        if (col.fixed || col.percent !== undefined) continue;
        if (ask.percent !== undefined) Object.assign(col, { percent: ask.percent / cell.colspan, frame: ask.frame / cell.colspan });
        else if (ask.fixed) Object.assign(col, { fixed: true, maxWidth: Math.max(0, ask.max - gap * (cell.colspan - 1)) / cell.colspan });
      }
    }
    for (const c of this.columns) if (c.fixed) c.minWidth = c.maxWidth;
    const percents = sum(this.columns.map((c) => c.percent ?? 0));
    if (percents > 100) for (const c of this.columns) if (c.percent !== undefined) c.percent *= 100 / percents;
  }

  /** The columns without a width share the rest equally; without any, the others grow in proportion. */
  private shareFixed(columns: readonly ResolvedColumn[], target: number): number[] {
    const sized = (c: ResolvedColumn): boolean => c.percent === undefined && !!c.fixed && c.maxWidth > 0;
    const fixed = sum(columns.map((c) => (sized(c) ? c.maxWidth : 0)));
    const percent = (c: ResolvedColumn): number => (c.percent === undefined ? 0 : c.percent / 100 * target + (c.frame ?? 0));
    const percents = sum(columns.map(percent));
    const open = columns.filter((c) => c.percent === undefined && !sized(c)).length;
    const shrink = percents > target - fixed || (open === 0 && fixed === 0) ? (target - fixed) / (percents || 1) : 1;
    const rest = target - percents * shrink;
    return columns.map((c) => (c.percent !== undefined ? percent(c) * shrink
      : sized(c) ? c.maxWidth * (open === 0 ? rest / fixed : 1) : (rest - fixed) / open));
  }

  /**
   * Lays out the cells, each once; then rows get their heights (CSS 2.2 §17.5.3), and the cells stretch over them and move
   * where the rows above have grown. `layoutCell` returns the height that the cell's content took.
   */
  layoutCells(
    contentX: number,
    contentY: number,
    layoutCell: (cell: DomElement, x: number, y: number, w: number) => number | void,
    stretchCell?: (cell: DomElement, h: number) => void,
    moveCell?: (cell: DomElement, dy: number) => void,
  ): void {
    const { spacing, rows } = this;
    const top = contentY + spacing;
    const xs = [contentX + spacing];
    for (const c of this.columns) xs.push(xs[xs.length - 1]! + (c.merged ? 0 : c.finalWidth + spacing));
    // A box's own height counts for its rows, like its content.
    const ask = (row: TableRow, style: ReadonlyMap<string, string> | null | undefined, frame: number): number => {
      const { px, percent } = this.size(style, 'height', frame);
      if (px !== undefined) row.fixed = true;
      if (percent !== undefined) row.percent = Math.max(row.percent ?? 0, percent);
      return px ?? 0;
    };
    const over: { cell: TableCell; height: number }[] = [];
    let y = top;
    for (const row of rows) {
      row.y = y;
      row.height = ask(row, row.element?.computedStyle, 0);
      for (const cell of row.cells) {
        const laid = layoutCell(cell.element, xs[cell.col]!, y, Math.max(0, xs[cell.col + cell.colspan]! - spacing - xs[cell.col]!));
        const spans = cell.rowspan > 1;
        const height = Math.max(laid || 0, ask(spans ? { ...row } : row, cell.element.computedStyle, cell.frameY ?? 0));
        if (spans) over.push({ cell, height }); else row.height = Math.max(row.height, height);
      }
      y += row.height + spacing;
    }
    // `extra` px more over some rows, as Chrome shares it: those that ask for no height, by the height they have.
    const grow = (some: readonly TableRow[], extra: number): void => {
      if (!(extra > 0) || some.length === 0) return;
      const filled = some.filter((r) => r.height > 0), open = filled.filter((r) => !r.fixed && r.percent === undefined);
      const takers = open.length > 0 ? open : filled.length > 0 ? filled : some;
      const total = sum(takers.map((r) => r.height));
      for (const r of takers) r.height += extra * (total > 0 ? r.height / total : 1 / takers.length);
    };
    const height = (some: readonly TableRow[]): number => sum(some.map((r) => r.height)) + spacing * (some.length - 1);
    over.sort((a, b) => a.cell.rowspan - b.cell.rowspan);
    for (const { cell, height: h } of over) {
      const own = rows.slice(cell.row, cell.row + cell.rowspan);
      grow(own, h - height(own));
    }
    // The table's height: first what the percentages ask for, then the rows of the body.
    const target = (this.options.minHeight ?? 0) - 2 * spacing;
    if (target > height(rows)) {
      const lacks = rows.map((r) => Math.max(0, (r.percent ?? 0) / 100 * target - r.height));
      const part = Math.min(1, (target - height(rows)) / (sum(lacks) || 1));
      rows.forEach((r, i) => { r.height += lacks[i]! * part; });
      const body = rows.filter((r) => !/^table-(header|footer)/.test(r.group?.computedStyle?.get('display') ?? ''));
      grow(body.length > 0 ? body : rows, target - height(rows));
    }
    y = top;
    for (const row of rows) {
      const grown = y - row.y;
      row.y = y;
      for (const cell of row.cells) {
        if (grown !== 0) moveCell?.(cell.element, grown);
        stretchCell?.(cell.element, height(rows.slice(cell.row, cell.row + cell.rowspan)));
      }
      y += row.height + spacing;
    }
    this.totalHeight = rows.length > 0 ? y - contentY : 0;
  }

  getTotalWidth(): number {
    return this.totalWidth;
  }

  getTotalHeight(): number {
    return this.totalHeight;
  }
}
