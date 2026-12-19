import {
  DEFAULT_STORE_BRANCHES,
  GHANA_STORE_BRANCH_GROUPS,
  getCustomBranchesList,
  resolveKnownOrCustomBranch,
} from '../constants/storeBranches.ts';

export const CUSTOM_SHOP_SENTINEL = '__custom__';

interface ShopBranchSelectProps {
  selection: string;
  customValue: string;
  extraBranches?: readonly string[];
  required?: boolean;
  compact?: boolean;
  onSelectionChange: (nextSelection: string) => void;
  onCustomValueChange: (nextCustom: string) => void;
  placeholder?: string;
}

export function resolveSelectedShopBranch(selection: string, customValue: string): string {
  if (selection === CUSTOM_SHOP_SENTINEL) {
    return resolveKnownOrCustomBranch(customValue);
  }
  return resolveKnownOrCustomBranch(selection);
}

export function ShopBranchSelect({
  selection,
  customValue,
  extraBranches = [],
  required = true,
  compact = false,
  onSelectionChange,
  onCustomValueChange,
  placeholder = 'Enter your store / branch name',
}: ShopBranchSelectProps) {
  const allBranches = [...DEFAULT_STORE_BRANCHES, ...extraBranches];
  const uniqueStoreCount = new Set(
    allBranches.map((b) => b.trim().toLowerCase()).filter(Boolean),
  ).size;
  const customDbBranches = getCustomBranchesList(extraBranches);

  const canonicalMatch =
    selection && selection !== CUSTOM_SHOP_SENTINEL
      ? allBranches.find((b) => b.toLowerCase() === selection.trim().toLowerCase()) ?? ''
      : '';

  const selectValue =
    selection === CUSTOM_SHOP_SENTINEL
      ? CUSTOM_SHOP_SENTINEL
      : canonicalMatch || (selection ? CUSTOM_SHOP_SENTINEL : '');

  const selectHeightClass = compact ? 'min-h-9 py-1.5 text-xs' : 'min-h-10 py-1.5 text-sm';

  return (
    <div className="space-y-2">
      <select
        required={required}
        value={selectValue}
        onChange={(e) => {
          const val = e.target.value;
          onSelectionChange(val);
          if (val !== CUSTOM_SHOP_SENTINEL) {
            onCustomValueChange('');
          }
        }}
        className={`${selectHeightClass} w-full rounded-xl border border-slate-300 bg-slate-50 px-3 font-semibold text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none`}
      >
        <option value="">
          {required
            ? `-- Select your shop / branch (${uniqueStoreCount} stores · Required) --`
            : `-- Select shop / branch (${uniqueStoreCount} stores) --`}
        </option>
        {GHANA_STORE_BRANCH_GROUPS.map((group) => (
          <optgroup key={group.region} label={group.region}>
            {group.branches.map((branch) => (
              <option key={branch} value={branch}>
                {branch}
              </option>
            ))}
          </optgroup>
        ))}
        {customDbBranches.length > 0 && (
          <optgroup label="Added / Custom Shops">
            {customDbBranches.map((branch) => (
              <option key={branch} value={branch}>
                {branch}
              </option>
            ))}
          </optgroup>
        )}
        <option value={CUSTOM_SHOP_SENTINEL}>+ Add New Shop (Not Listed)...</option>
      </select>

      {selectValue === CUSTOM_SHOP_SENTINEL && (
        <input
          type="text"
          required={required}
          value={
            customValue ||
            (selection && selection !== CUSTOM_SHOP_SENTINEL && !canonicalMatch ? selection : '')
          }
          onChange={(e) => onCustomValueChange(e.target.value)}
          placeholder={placeholder}
          className={`${selectHeightClass} w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-slate-900 focus:border-[#C8161D] focus:bg-white focus:outline-none`}
        />
      )}
    </div>
  );
}
