import {useEffect, useMemo, useRef, useState} from 'react';
import {Check, ChevronDown, Search, X} from 'lucide-react';

interface MultiSelectFilterProps {
  id: string;
  label: string;
  allLabel: string;
  options: string[];
  selected: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
  className?: string;
}

export function MultiSelectFilter({
  id,
  label,
  allLabel,
  options,
  selected,
  onChange,
  disabled = false,
  className = '',
}: MultiSelectFilterProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [open]);

  const selectedSet = useMemo(
    () => new Set(selected.map((item) => item.toLowerCase())),
    [selected],
  );

  const mergedOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const opt of options) {
      map.set(opt.toLowerCase(), opt);
    }
    for (const sel of selected) {
      if (!map.has(sel.toLowerCase())) {
        map.set(sel.toLowerCase(), sel);
      }
    }
    return Array.from(map.values()).sort((a, b) => a.localeCompare(b));
  }, [options, selected]);

  const filteredOptions = useMemo(() => {
    const q = search.trim().toLowerCase();
    const matched = q
      ? mergedOptions.filter((opt) => opt.toLowerCase().includes(q))
      : mergedOptions;
    if (q || selected.length === 0) return matched;
    const picked: string[] = [];
    const rest: string[] = [];
    for (const opt of matched) {
      if (selectedSet.has(opt.toLowerCase())) picked.push(opt);
      else rest.push(opt);
    }
    return [...picked, ...rest];
  }, [mergedOptions, search, selected.length, selectedSet]);

  const toggleOption = (value: string) => {
    const key = value.toLowerCase();
    if (selectedSet.has(key)) {
      onChange(selected.filter((item) => item.toLowerCase() !== key));
    } else {
      onChange([...selected, value]);
    }
  };

  const selectAllVisible = () => {
    const next = [...selected];
    const nextKeys = new Set(next.map((item) => item.toLowerCase()));
    for (const opt of filteredOptions) {
      if (!nextKeys.has(opt.toLowerCase())) {
        next.push(opt);
        nextKeys.add(opt.toLowerCase());
      }
    }
    onChange(next);
  };

  const summaryText =
    selected.length === 0
      ? `${allLabel} (${mergedOptions.length})`
      : selected.length === 1
        ? selected[0]
        : `${selected.length} selected (${selected[0]} +${selected.length - 1})`;

  return (
    <div ref={containerRef} className={`relative ${className}`.trim()}>
      <div className="flex items-center justify-between gap-1">
        <label htmlFor={id} className="block text-xs font-bold text-slate-600">
          {label}
        </label>
        {selected.length > 0 && !disabled && (
          <button
            type="button"
            onClick={() => onChange([])}
            className="text-xs font-semibold text-[#C8161D] hover:underline whitespace-nowrap shrink-0"
          >
            Clear ({selected.length})
          </button>
        )}
      </div>

      <button
        id={id}
        type="button"
        disabled={disabled}
        aria-expanded={open}
        aria-haspopup="listbox"
        onClick={() => {
          if (!disabled) {
            setOpen((prev) => !prev);
            setSearch('');
          }
        }}
        className={`mt-1 flex min-h-9 w-full items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-left text-xs font-bold transition-colors focus:outline-none disabled:cursor-not-allowed disabled:opacity-60 ${
          selected.length > 0
            ? 'border-[#C8161D] bg-red-50/40 text-[#0B1220]'
            : 'border-slate-200 bg-slate-50 text-slate-900 hover:bg-white'
        }`}
      >
        <span className="min-w-0 truncate">{summaryText}</span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-slate-500 transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open && !disabled && (
        <div className="absolute top-full left-0 z-40 mt-1 w-full min-w-[220px] max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 bg-white p-2 shadow-lg">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={`Search ${label.toLowerCase()}...`}
              aria-label={`Search ${label}`}
              className="min-h-8 w-full rounded-lg border border-slate-200 bg-slate-50 py-1 pr-7 pl-7 text-xs font-medium text-slate-900 placeholder:text-slate-400 focus:border-[#C8161D] focus:bg-white focus:outline-none"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute top-1/2 right-2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                aria-label="Clear filter search"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="mt-1.5 flex items-center justify-between border-b border-slate-100 pb-1.5 text-xs">
            <button
              type="button"
              onClick={selectAllVisible}
              disabled={filteredOptions.length === 0}
              className="font-bold text-[#0B63B8] hover:underline disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              Select All ({filteredOptions.length})
            </button>
            <button
              type="button"
              onClick={() => onChange([])}
              disabled={selected.length === 0}
              className="font-bold text-slate-600 hover:text-[#C8161D] disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              Reset
            </button>
          </div>

          <ul
            role="listbox"
            aria-multiselectable="true"
            className="mt-1 max-h-56 overflow-y-auto divide-y divide-slate-50"
          >
            {filteredOptions.length === 0 ? (
              <li className="px-2 py-3 text-center text-xs text-slate-500">
                No matching {label.toLowerCase()}
              </li>
            ) : (
              filteredOptions.map((opt) => {
                const isChecked = selectedSet.has(opt.toLowerCase());
                return (
                  <li key={opt} role="option" aria-selected={isChecked}>
                    <button
                      type="button"
                      onClick={() => toggleOption(opt)}
                      className={`flex min-h-8 w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors ${
                        isChecked
                          ? 'bg-red-50/70 font-bold text-[#0B1220]'
                          : 'font-medium text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <span
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                          isChecked
                            ? 'border-[#C8161D] bg-[#C8161D] text-white'
                            : 'border-slate-300 bg-white'
                        }`}
                      >
                        {isChecked && <Check className="h-3 w-3 stroke-[3]" />}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{opt}</span>
                    </button>
                  </li>
                );
              })
            )}
          </ul>

          <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-slate-100 pt-2">
            <span className="text-[11px] font-semibold text-slate-500">
              {selected.length === 0 ? 'All selected' : `${selected.length} selected`}
            </span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="inline-flex min-h-8 items-center justify-center rounded-lg bg-[#C8161D] px-4 py-1 text-xs font-extrabold text-white shadow-xs hover:bg-[#a91117] whitespace-nowrap shrink-0"
            >
              OK
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
