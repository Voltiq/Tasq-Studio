import { memo, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { ArrowDown, ArrowUp, ChevronRight, Leaf, Pause, TriangleAlert } from "lucide-react";
import type { Column } from "../lib/columns";
import { t } from "../lib/i18n";
import { heat, type Row, type Sort } from "../lib/processes";
import { D, FLAG_ECO, FLAG_HUNG, FLAG_SUSPENDED, type Proc } from "../lib/types";
import { cx } from "../lib/utils";
import { ProcIcon } from "./ProcIcon";
import { displayName } from "../lib/processes";

export const ROW_HEIGHT = 30;
const OVERSCAN = 8;

const SECTION_LABEL = {
  apps: () => t("Apps"),
  background: () => t("Background processes"),
  windows: () => t("Windows processes"),
};

export interface TableProps {
  rows: Row[];
  columns: Column[];
  widths: Record<string, number>;
  sort: Sort;
  totals: Record<string, string>;
  totalMemory: number;
  showHeat: boolean;
  selected: string | null;
  onSelect: (key: string) => void;
  onToggle: (key: string) => void;
  onSort: (id: string) => void;
  onResize: (id: string, width: number) => void;
  onOpen: (row: Row) => void;
  onMenu: (row: Row, x: number, y: number) => void;
  onKey?: (e: ReactKeyboardEvent, row: Row | null) => void;
  label: string;
}

/**
 * The process list. Only the rows in view (plus a few either side) exist in
 * the page, so a thousand processes cost the same as thirty. The header
 * stays put while the body scrolls under it; both share one grid template.
 */
export function ProcessTable(props: TableProps) {
  const { rows, columns, widths, selected } = props;
  const scroller = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(600);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    setHeight(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  const template = columns
    .map((c) => {
      const w = widths[c.id] ?? c.width;
      return c.id === "name" ? `minmax(${w}px, 1fr)` : `${w}px`;
    })
    .join(" ");

  const index = selected ? rows.findIndex((r) => r.key === selected) : -1;

  // Keep the selected row in view when it moves (keyboard, or a re-sort).
  const scrollToIndex = (i: number) => {
    const el = scroller.current;
    if (!el || i < 0) return;
    const head = 52;
    const top = i * ROW_HEIGHT;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + ROW_HEIGHT > el.scrollTop + el.clientHeight - head) el.scrollTop = top + ROW_HEIGHT - el.clientHeight + head;
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const row = index >= 0 ? rows[index] : null;
    const page = Math.max(1, Math.floor((height - 52) / ROW_HEIGHT) - 1);
    let next = -1;
    switch (e.key) {
      case "ArrowDown":
        next = Math.min(rows.length - 1, index + 1);
        break;
      case "ArrowUp":
        next = Math.max(0, index - 1);
        break;
      case "PageDown":
        next = Math.min(rows.length - 1, index + page);
        break;
      case "PageUp":
        next = Math.max(0, index - page);
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = rows.length - 1;
        break;
      case "ArrowRight":
        if (row?.hasChildren && !row.expanded) props.onToggle(row.key);
        else if (row?.expanded) next = index + 1;
        break;
      case "ArrowLeft":
        if (row?.hasChildren && row.expanded) props.onToggle(row.key);
        else if (row) {
          // To the parent row.
          for (let i = index - 1; i >= 0; i--) {
            if (rows[i].depth < row.depth || (row.kind === "proc" && row.depth === 0 && rows[i].kind === "section")) {
              next = i;
              break;
            }
          }
        }
        break;
      case "Enter":
        if (row) props.onOpen(row);
        break;
      case "ContextMenu":
      case "F10":
        if (row && (e.key === "ContextMenu" || e.shiftKey)) {
          const el = scroller.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(row.key)}"]`);
          const r = el?.getBoundingClientRect();
          props.onMenu(row, (r?.left ?? 0) + 40, (r?.bottom ?? 0) - 4);
        } else return;
        break;
      default:
        props.onKey?.(e, row);
        return;
    }
    e.preventDefault();
    if (next >= 0 && rows[next]) {
      props.onSelect(rows[next].key);
      scrollToIndex(next);
    }
  };

  const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const last = Math.min(rows.length, Math.ceil((scrollTop + height) / ROW_HEIGHT) + OVERSCAN);
  const visible = rows.slice(first, last);

  return (
    <div
      className="ptable"
      ref={scroller}
      role="treegrid"
      aria-label={props.label}
      aria-rowcount={rows.length}
      aria-activedescendant={selected ? `row-${selected}` : undefined}
      tabIndex={0}
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      onKeyDown={onKeyDown}
      style={{ ["--cols" as string]: template }}
    >
      <Header {...props} />
      <div className="ptable-body" style={{ height: rows.length * ROW_HEIGHT }} role="rowgroup">
        {visible.map((row, i) => (
          <RowView
            key={row.key}
            row={row}
            top={(first + i) * ROW_HEIGHT}
            columns={columns}
            selected={row.key === selected}
            totalMemory={props.totalMemory}
            showHeat={props.showHeat}
            onSelect={props.onSelect}
            onToggle={props.onToggle}
            onOpen={props.onOpen}
            onMenu={props.onMenu}
          />
        ))}
      </div>
    </div>
  );
}

function Header({ columns, widths, sort, totals, onSort, onResize }: TableProps) {
  const drag = useRef<{ id: string; x: number; w: number } | null>(null);
  return (
    <div className="ptable-head" role="row">
      {columns.map((c) => {
        const sorted = sort.key === c.id;
        const width = widths[c.id] ?? c.width;
        return (
          <div
            key={c.id}
            role="columnheader"
            aria-sort={sorted ? (sort.desc ? "descending" : "ascending") : "none"}
            className={cx("ptable-th", c.numeric && "is-numeric", sorted && "is-sorted")}
          >
            <button type="button" className="ptable-th-button" onClick={() => onSort(c.id)} data-tooltip={c.tooltip} tabIndex={-1}>
              {totals[c.id] !== undefined && <span className="ptable-total">{totals[c.id]}</span>}
              <span className="ptable-th-label">
                {c.label}
                {sorted && (sort.desc ? <ArrowDown size={12} aria-hidden="true" /> : <ArrowUp size={12} aria-hidden="true" />)}
              </span>
            </button>
            <div
              className="col-resize"
              aria-hidden="true"
              onPointerDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
                (e.target as HTMLElement).setPointerCapture(e.pointerId);
                drag.current = { id: c.id, x: e.clientX, w: width };
              }}
              onPointerMove={(e) => {
                const d = drag.current;
                if (d) onResize(d.id, Math.max(48, Math.round(d.w + e.clientX - d.x)));
              }}
              onPointerUp={() => (drag.current = null)}
              onDoubleClick={() => onResize(c.id, c.width)}
            />
          </div>
        );
      })}
    </div>
  );
}

interface RowProps {
  row: Row;
  top: number;
  columns: Column[];
  selected: boolean;
  totalMemory: number;
  showHeat: boolean;
  onSelect: (key: string) => void;
  onToggle: (key: string) => void;
  onOpen: (row: Row) => void;
  onMenu: (row: Row, x: number, y: number) => void;
}

/** Rows are rebuilt every tick; this keeps the ones whose content didn't change from rendering again. */
function sameRow(a: RowProps, b: RowProps) {
  const x = a.row;
  const y = b.row;
  return (
    a.top === b.top &&
    a.selected === b.selected &&
    a.columns === b.columns &&
    a.showHeat === b.showHeat &&
    a.onSelect === b.onSelect &&
    a.onMenu === b.onMenu &&
    x.key === y.key &&
    x.expanded === y.expanded &&
    x.hasChildren === y.hasChildren &&
    x.match === y.match &&
    x.proc === y.proc &&
    x.proc?.d === y.proc?.d &&
    x.proc?.title === y.proc?.title &&
    x.proc?.engine === y.proc?.engine &&
    x.agg.cpu === y.agg.cpu &&
    x.agg.mem === y.agg.mem &&
    x.agg.disk === y.agg.disk &&
    x.agg.net === y.agg.net &&
    x.agg.gpu === y.agg.gpu &&
    x.agg.gpuMem === y.agg.gpuMem &&
    x.agg.count === y.agg.count
  );
}

const RowView = memo(function RowView({ row, top, columns, selected, totalMemory, showHeat, onSelect, onToggle, onOpen, onMenu }: RowProps) {
  const p = row.proc;
  const common = {
    id: `row-${row.key}`,
    "data-key": row.key,
    role: "row",
    "aria-selected": selected,
    "aria-level": row.depth + 1,
    "aria-expanded": row.hasChildren ? row.expanded : undefined,
    style: { transform: `translateY(${top}px)` },
    onPointerDown: (e: React.PointerEvent) => {
      if (e.button === 0 || e.button === 2) onSelect(row.key);
    },
    onDoubleClick: () => (row.hasChildren && row.kind === "section" ? onToggle(row.key) : onOpen(row)),
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      onMenu(row, e.clientX, e.clientY);
    },
  };

  if (row.kind === "section") {
    return (
      <div {...common} className={cx("ptable-row is-section", selected && "is-selected", row.totals && "has-totals")}>
        <div className="ptable-td is-name" role="gridcell" style={row.totals ? undefined : { gridColumn: "1 / -1" }}>
          <button type="button" className={cx("twisty", row.expanded && "is-open")} tabIndex={-1} aria-hidden="true" onClick={() => onToggle(row.key)}>
            <ChevronRight size={14} />
          </button>
          <span className="section-label">{row.label ?? SECTION_LABEL[row.category!]()}</span>
          {!row.label && <span className="section-count">({row.agg.count})</span>}
        </div>
        {row.totals &&
          columns.slice(1).map((c) => {
            const v = c.heat ? (c.value as (p: Proc | null, a: typeof row.agg) => number)(null, row.agg) : null;
            const level = showHeat && c.heat && typeof v === "number" ? heat(c.heat, v, totalMemory) : 0;
            return (
              <div key={c.id} role="gridcell" className={cx("ptable-td", c.numeric && "is-numeric", level > 0 && `heat heat-${level}`)}>
                {c.heat ? <span className="cell-text">{(c.text as (p: Proc | null, a: typeof row.agg) => string)(null, row.agg)}</span> : null}
              </div>
            );
          })}
      </div>
    );
  }

  const flags = p!.d[D.flags];
  return (
    <div {...common} className={cx("ptable-row", selected && "is-selected", (flags & FLAG_SUSPENDED) !== 0 && "is-suspended")}>
      {columns.map((c) => {
        if (c.id === "name") return <NameCell key="name" row={row} p={p!} onToggle={onToggle} />;
        const text = c.text(p!, row.agg);
        const v = c.value(p!, row.agg);
        const level = showHeat && c.heat && typeof v === "number" ? heat(c.heat, v, totalMemory) : 0;
        return (
          <div key={c.id} role="gridcell" className={cx("ptable-td", c.numeric && "is-numeric", level > 0 && `heat heat-${level}`)}>
            {c.id === "status" ? <StatusCell p={p!} text={text} /> : <span className="cell-text">{text}</span>}
          </div>
        );
      })}
    </div>
  );
}, sameRow);

function NameCell({ row, p, onToggle }: { row: Row; p: Proc; onToggle: (key: string) => void }) {
  const name = displayName(p);
  const count = row.hasChildren && !row.expanded && row.agg.count > 1 ? row.agg.count : 0;
  return (
    <div className="ptable-td is-name" role="gridcell" style={{ paddingLeft: 8 + row.depth * 18 }}>
      {row.hasChildren ? (
        <button type="button" className={cx("twisty", row.expanded && "is-open")} tabIndex={-1} aria-hidden="true" onClick={() => onToggle(row.key)}>
          <ChevronRight size={14} />
        </button>
      ) : (
        <span className="twisty-space" />
      )}
      <ProcIcon path={p.path} kind={p.d[D.flags] & 8 ? "app" : !p.path || /^[a-z]:\\windows\\/i.test(p.path) ? "windows" : "background"} />
      <span className={cx("cell-text name-text", row.match && "is-match")} data-tooltip={name !== p.name ? `${p.name} · PID ${p.pid}` : `PID ${p.pid}`} data-tooltip-overflow="">
        {name}
        {count > 0 && <span className="name-count"> ({count})</span>}
      </span>
    </div>
  );
}

function StatusCell({ p, text }: { p: Proc; text: string }) {
  const flags = p.d[D.flags];
  if (flags & FLAG_SUSPENDED)
    return (
      <span className="status-chip">
        <Pause size={12} aria-hidden="true" />
        {text}
      </span>
    );
  if (flags & FLAG_HUNG)
    return (
      <span className="status-chip is-warning">
        <TriangleAlert size={12} aria-hidden="true" />
        {text}
      </span>
    );
  if (flags & FLAG_ECO)
    return (
      <span className="status-chip is-eco" data-tooltip={t("Efficiency mode: Windows runs it slower to save power")}>
        <Leaf size={12} aria-hidden="true" />
      </span>
    );
  return null;
}
