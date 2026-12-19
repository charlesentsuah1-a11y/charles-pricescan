export interface StoreBranchGroup {
  region: string;
  branches: readonly string[];
}

export const GHANA_STORE_BRANCH_GROUPS: readonly StoreBranchGroup[] = [
  {
    region: '1. Greater Accra Region',
    branches: [
      'Accra Central – Opera Square',
      'Accra Mall',
      'Adabraka',
      'East Legon',
      'Kaneshie Plus',
      'Dansoman',
      'Lapaz',
      'Spintex Mall',
      'Madina',
      'Kisseman',
      'West Hills Mall',
      'Ashongman',
      'Tema – Community 1 Plus',
      'Tema Plus',
      'Community 25',
      'Ashaiman',
      'Teshie-Nungua',
      'Lashibi',
      'Labadi',
      'Labone',
      'Mataheko',
      'Achimota',
      'Achimota Mall',
      'Nanakrom',
      'Gbawe',
      'Ablekuma Olebu',
      'La',
      'Frafraha',
      'Afienya',
      'Boundary Road',
      'Kass',
    ],
  },
  {
    region: '2. Central Region',
    branches: ['Cape Coast', 'Kasoa', 'Assin Fosu', 'Swedru'],
  },
  {
    region: '3. Ashanti Region',
    branches: [
      'Kumasi Mall',
      'Kumasi Adum',
      'Kumasi Adiebeba',
      'Kumasi Manhyia',
      'Kumasi Tanoso (Abuakhwa)',
      'Kumasi Hene',
      'Kumasi Santasi',
      'Kumasi Suame',
      'Obuasi',
    ],
  },
  {
    region: '4. Eastern Region',
    branches: ['Koforidua 1', 'Koforidua 2', 'Nkawkaw'],
  },
  {
    region: '5. Volta Region',
    branches: ['Ho', 'Hohoe', 'Aflao'],
  },
  {
    region: '6. Bono Region',
    branches: ['Sunyani', 'Techiman'],
  },
  {
    region: '7. Western Region',
    branches: ['Takoradi', 'Takoradi Mall', 'Tarkwa'],
  },
  {
    region: '8. Western North Region',
    branches: ['Bibiani'],
  },
  {
    region: '9. Northern Region',
    branches: ['Tamale'],
  },
  {
    region: '10. Upper East Region',
    branches: ['Bolgatanga', 'Bawku'],
  },
  {
    region: '11. Upper West Region',
    branches: ['Wa'],
  },
  {
    region: '12. Specialty & Food Sections',
    branches: ['Art Kitchen', 'Fruit and Vegetables'],
  },
];

// Deduplicate while preserving master group order
export const DEFAULT_STORE_BRANCHES: readonly string[] = Array.from(
  new Map(
    GHANA_STORE_BRANCH_GROUPS.flatMap((group) => group.branches).map((branch) => [
      branch.toLowerCase(),
      branch,
    ]),
  ).values(),
);

export const REMOVED_STORE_BRANCHES = new Set<string>([
  'east legon american house',
  'east legon - american house area',
  'east legon – american house area',
]);

export const RENAMED_STORE_BRANCH_ALIASES: Record<string, string> = {
  weija: 'West Hills Mall',
  'spintex road': 'Spintex Mall',
};

const CANONICAL_BRANCH_MAP = new Map<string, string>(
  DEFAULT_STORE_BRANCHES.map((branch) => [branch.toLowerCase(), branch]),
);

export function normalizeBranchLabel(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, 80);
}

export function isRemovedStoreBranch(raw: string): boolean {
  const clean = normalizeBranchLabel(raw).toLowerCase();
  return REMOVED_STORE_BRANCHES.has(clean);
}

export function resolveKnownOrCustomBranch(raw: unknown): string {
  if (typeof raw !== 'string') {
    return '';
  }
  const clean = normalizeBranchLabel(raw);
  if (!clean) {
    return '';
  }
  const lower = clean.toLowerCase();
  const renamed = RENAMED_STORE_BRANCH_ALIASES[lower];
  if (renamed) {
    return renamed;
  }
  if (REMOVED_STORE_BRANCHES.has(lower)) {
    return '';
  }
  return CANONICAL_BRANCH_MAP.get(lower) ?? clean;
}

export function getCustomBranchesList(extraBranches: readonly string[] = []): string[] {
  const customMap = new Map<string, string>();
  for (const raw of extraBranches) {
    if (typeof raw !== 'string') continue;
    const clean = resolveKnownOrCustomBranch(raw);
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (CANONICAL_BRANCH_MAP.has(lower)) continue;
    if (!customMap.has(lower)) {
      customMap.set(lower, clean);
    }
  }
  return Array.from(customMap.values()).sort((a, b) => a.localeCompare(b));
}
