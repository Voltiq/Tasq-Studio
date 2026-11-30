import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { cx } from "../lib/utils";

export interface DCol<T> {
  id: string;
  label: string;
  tooltip?: string;
  width: number;
  numeric?: boolean;
  /** Grows to fill the space left. */
  flex?: boolean;
  value: (item: T) => number | string;
  render?: (item: T) => ReactNode;
  descFirst?: boolean;
}

const ROW = 30;
const OVERSCAN = 8;

/**
 * A sortable, virtualized table for the simpler pages (startup apps,
 * services, app history): the same look and keys as the process list.
 */
export function DataTable<T>({
  items,
  columns,
  getKey,
  selected,
  onSelect,
  onOpen,
  onMenu,
  sort,
  onSort,
  label,
  empty,
  dim,
}: {
  items: T[];
  columns: DCol<T>[];
  getKey: (item: T) => string;
  selected: string | null;
  onSelect: (key: string) => void;
  onOpen?: (item: T) => void;
  onMenu?: (item: T, x: number, y: number) => void;
  sort: { key: string; desc: boolean };
  onSort: (s: { key: string; desc: boolean }) => void;
  label: string;
  empty?: ReactNode;
  /** Rows drawn faded (a disabled startup app, a stopped service). */
  dim?: (item: T) => boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(600);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const sorted = useMemo(() => {
    const col = columns.find((c) => c.id === sort.key) ?? columns[0];
    return [...items].sort((a, b) => {
      const va = col.value(a);
      const vb = col.value(b);
      const r = typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb), undefined, { numeric: true, sensitivity: "base" });
      return sort.desc ? -r : r;
    });
  }, [items, columns, sort]);

  const template = columns.map((c) => (c.flex ? `minmax(${c.width}px, 1fr)` : `${c.width}px`)).join(" ");
  const index = selected ? sorted.findIndex((i) => getKey(i) === selected) : -1;
  const first = Math.max(0, Math.floor(scrollTop / ROW) - OVERSCAN);
  const last = Math.min(sorted.length, Math.ceil((scrollTop + height) / ROW) + OVERSCAN);

  const move = (i: number) => {
    const item = sorted[Math.max(0, Math.min(sorted.length - 1, i))];
    if (!item) return;
    onSelect(getKey(item));
    const el = ref.current;
    const top = Math.max(0, Math.min(sorted.length - 1, i)) * ROW;
    if (el) {
      if (top < el.scrollTop) el.scrollTop = top;
      else if (top + ROW > el.scrollTop + el.clientHeight - 44) el.scrollTop = top + ROW - el.clientHeight + 44;
    }
  };

  return (
    <div
      ref={ref}
      className="ptable dtable"
      role="grid"
      aria-label={label}
      aria-rowcount={sorted.length}
      tabIndex={0}
      style={{ ["--cols" as string]: template }}
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      onKeyDown={(e) => {
        const page = Math.max(1, Math.floor(height / ROW) - 2);
        const keys: Record<string, number> = { ArrowDown: index + 1, ArrowUp: index - 1, PageDown: index + page, PageUp: index - page, Home: 0, End: sorted.length - 1 };
        if (e.key in keys) {
          e.preventDefault();
          move(keys[e.key]);
        } else if (e.key === "Enter" && index >= 0 && onOpen) {
          e.preventDefault();
          onOpen(sorted[index]);
        } else if ((e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) && index >= 0 && onMenu) {
          e.preventDefault();
          const r = ref.current?.querySelector(".ptable-row.is-selected")?.getBoundingClientRect();
          onMenu(sorted[index], (r?.left ?? 0) + 40, (r?.bottom ?? 0) - 4);
        }
      }}
    >
      <div className="ptable-head is-single" role="row">
        {columns.map((c) => {
          const on = sort.key === c.id;
          return (
            <div key={c.id} role="columnheader" aria-sort={on ? (sort.desc ? "descending" : "ascending") : "none"} className={cx("ptable-th", c.numeric && "is-numeric", on && "is-sorted")}>
              <button
                type="button"
                tabIndex={-1}
                className="ptable-th-button"
                data-tooltip={c.tooltip}
                onClick={() => onSort(on ? { key: c.id, desc: !sort.desc } : { key: c.id, desc: !!c.descFirst })}
              >
                <span className="ptable-th-label">
                  {c.label}
                  {on && (sort.desc ? <ArrowDown size={12} aria-hidden="true" /> : <ArrowUp size={12} aria-hidden="true" />)}
                </span>
              </button>
            </div>
          );
        })}
      </div>
      <div className="ptable-body" style={{ height: sorted.length * ROW }} role="rowgroup">
        {sorted.slice(first, last).map((item, i) => {
          const key = getKey(item);
          return (
            <div
              key={key}
              role="row"
              aria-selected={key === selected}
              className={cx("ptable-row", key === selected && "is-selected", dim?.(item) && "is-dim")}
              style={{ transform: `translateY(${(first + i) * ROW}px)` }}
              onPointerDown={() => onSelect(key)}
              onDoubleClick={() => onOpen?.(item)}
              onContextMenu={(e) => {
                e.preventDefault();
                onSelect(key);
                onMenu?.(item, e.clientX, e.clientY);
              }}
            >
              {columns.map((c) => (
                <div key={c.id} role="gridcell" className={cx("ptable-td", c.numeric && "is-numeric")}>
                  {c.render ? c.render(item) : <span className="cell-text">{c.value(item)}</span>}
                </div>
              ))}
            </div>
          );
        })}
      </div>
      {sorted.length === 0 && empty && <div className="table-empty">{empty}</div>}
    </div>
  );
}
