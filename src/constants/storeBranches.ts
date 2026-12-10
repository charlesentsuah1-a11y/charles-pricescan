export interface StoreBranchGroup {
  region: string;
  branches: readonly string[];
}

export const GHANA_STORE_BRANCH_GROUPS: readonly StoreBranchGroup[] = [
  {
    region: '1. Greater Accra Region',
    branches: [
      'Accra Central – Opera Square',
      'Adabraka',
      'East Legon',
      'Kaneshie Plus',
      'Dansoman',
      'Lapaz',
      'Spintex Road',
      'Madina',
      'Kisseman',
      'Weija',
      'Ashongman',
      'Tema – Community 1 Plus',
      'Ashaiman',
      'Teshie-Nungua',
      'Achimota',
      'Nanakrom',
      'Gbawe',
      'Ablekuma Olebu',
      'La',
      'Frafraha',
      'Afienya',
      'Boundary Road',
      'East Legon – American House area',
    ],
  },
  {
    region: '2. Central Region',
    branches: ['Cape Coast', 'Kasoa', 'Assin Fosu', 'Swedru'],
  },
  {
    region: '3. Ashanti Region',
    branches: [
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
    branches: ['Takoradi', 'Tarkwa'],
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
];

export const DEFAULT_STORE_BRANCHES: readonly string[] = GHANA_STORE_BRANCH_GROUPS.flatMap(
  (group) => group.branches,
);

const CANONICAL_BRANCH_MAP = new Map<string, string>(
  DEFAULT_STORE_BRANCHES.map((branch) => [branch.toLowerCase(), branch]),
);

export function normalizeBranchLabel(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, 80);
}

export function resolveKnownOrCustomBranch(raw: unknown): string {
  if (typeof raw !== 'string') {
    return '';
  }
  const clean = normalizeBranchLabel(raw);
  if (!clean) {
    return '';
  }
  return CANONICAL_BRANCH_MAP.get(clean.toLowerCase()) ?? clean;
}

export function getCustomBranchesList(extraBranches: readonly string[] = []): string[] {
  const customMap = new Map<string, string>();
  for (const raw of extraBranches) {
    if (typeof raw !== 'string') continue;
    const clean = normalizeBranchLabel(raw);
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (CANONICAL_BRANCH_MAP.has(lower)) continue;
    if (!customMap.has(lower)) {
      customMap.set(lower, clean);
    }
  }
  return Array.from(customMap.values()).sort((a, b) => a.localeCompare(b));
}
