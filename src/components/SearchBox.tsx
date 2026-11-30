import { forwardRef } from "react";
import { Search, X } from "lucide-react";
import { t } from "../lib/i18n";
import { cx } from "../lib/utils";

/** The search field of a page: Escape clears it, ArrowDown/Enter hand over to the list. */
export const SearchBox = forwardRef<
  HTMLInputElement,
  { value: string; onChange: (v: string) => void; placeholder: string; onDown?: () => void; hint?: string }
>(function SearchBox({ value, onChange, placeholder, onDown, hint }, ref) {
  return (
    <div className={cx("search", value && "has-text")}>
      <Search size={16} aria-hidden="true" />
      <input
        ref={ref}
        type="search"
        placeholder={placeholder}
        aria-label={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && value) {
            e.stopPropagation();
            onChange("");
          } else if ((e.key === "ArrowDown" || e.key === "Enter") && onDown) {
            e.preventDefault();
            onDown();
          }
        }}
      />
      {value && (
        <button type="button" className="search-clear" aria-label={t("Clear search")} onClick={() => onChange("")}>
          <X size={14} />
        </button>
      )}
      {hint && (
        <kbd className="search-kbd" aria-hidden="true">
          {hint}
        </kbd>
      )}
    </div>
  );
});
