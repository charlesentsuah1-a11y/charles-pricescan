export function deriveStoreFromZone(zone: string): string {
  const clean = (zone || '').trim();
  const u = clean.toUpperCase();
  if (!clean || u === 'UNSPECIFIED') return 'Unspecified';
  if (u.includes('ACCRA MALL') || u.includes('ACCRAMALL') || u.includes('ACCCRA MALL')) {
    return 'Accra Mall';
  }
  if (u.includes('ACHIMOTA')) return 'Achimota Mall';
  if (u.includes('SPINTEX') || /\bSPN\b/.test(u)) return 'Spintex';
  if (u.includes('EAST LEGON') || u.includes('EASTLEGON')) return 'East Legon';
  if (u.includes('WEST HILL') || u.includes('WESTHILL')) return 'West Hills Mall';
  if (u.includes('KASOA') || u.includes('KASS')) return 'Kasoa';
  if (u.includes('KUMASI')) return 'Kumasi';
  if (u.includes('KANESHI')) return 'Kaneshie';
  if (u.includes('COMM 25') || u.endsWith(' - 25')) return 'Community 25';
  if (u.includes('TAKORADI')) return 'Takoradi';
  if (u.includes('DANSOMAN')) return 'Dansoman';
  if (u.includes('ASHAIMAN')) return 'Ashaiman';
  if (u.includes('LABONE')) return 'Labone';
  if (u.includes('DOME')) return 'Dome';
  if (u.includes('LASHIBI')) return 'Lashibi';
  if (u.includes('FRAFRAH')) return 'Frafraha';
  if (u.includes('SOROMALL')) return 'Soro Mall';
  if (/\bLFS\b/.test(u)) return 'LFS';
  if (u.includes('HEAD OFFICE')) return 'Head Office';
  if (u.includes('MELCOM ONLINE')) return 'Melcom Online';
  if (u.includes('MELCOM PLUS')) return 'Melcom Plus';
  if (u.includes('CASH VAN')) return 'Cash Van Sales';
  return 'Central Warehouse & Zones';
}
