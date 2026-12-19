export function deriveStoreFromZone(zone: string): string {
  const clean = (zone || '').trim();
  const u = clean.toUpperCase();
  if (!clean || u === 'UNSPECIFIED') return 'Unspecified';
  if (u.includes('ACCRA MALL') || u.includes('ACCRAMALL') || u.includes('ACCCRA MALL')) {
    return 'Accra Mall';
  }
  if (u.includes('ACHIMOTA MALL')) return 'Achimota Mall';
  if (u.includes('ACHIMOTA')) return 'Achimota';
  if (u.includes('SPINTEX') || /\bSPN\b/.test(u)) return 'Spintex Mall';
  if (u.includes('EAST LEGON') || u.includes('EASTLEGON')) return 'East Legon';
  if (u.includes('WEIJA') || u.includes('WEST HILL') || u.includes('WESTHILL')) return 'West Hills Mall';
  if (u.includes('KASS')) return 'Kass';
  if (u.includes('KASOA')) return 'Kasoa';
  if (u.includes('KUMASI MALL')) return 'Kumasi Mall';
  if (u.includes('KUMASI')) return 'Kumasi';
  if (u.includes('KANESHI')) return 'Kaneshie Plus';
  if (u.includes('COMM 25') || u.includes('COMMUNITY 25') || u.endsWith(' - 25')) return 'Community 25';
  if (u.includes('TAKORADI MALL')) return 'Takoradi Mall';
  if (u.includes('TAKORADI')) return 'Takoradi';
  if (u.includes('DANSOMAN')) return 'Dansoman';
  if (u.includes('ASHAIMAN')) return 'Ashaiman';
  if (u.includes('LABADI')) return 'Labadi';
  if (u.includes('LABONE')) return 'Labone';
  if (u.includes('MATAHEKO')) return 'Mataheko';
  if (u.includes('NANAKROM')) return 'Nanakrom';
  if (u.includes('TEMA PLUS')) return 'Tema Plus';
  if (u.includes('DOME')) return 'Dome';
  if (u.includes('LASHIBI')) return 'Lashibi';
  if (u.includes('FRAFRAH')) return 'Frafraha';
  if (u.includes('TECHIMAN')) return 'Techiman';
  if (u.includes('ART KITCHEN')) return 'Art Kitchen';
  if (u.includes('FRUIT AND VEG') || u.includes('FRUIT & VEG')) return 'Fruit and Vegetables';
  if (u.includes('SOROMALL')) return 'Soro Mall';
  if (/\bLFS\b/.test(u)) return 'LFS';
  if (u.includes('HEAD OFFICE')) return 'Head Office';
  if (u.includes('ONLINE')) return 'Demaadi Online';
  if (u.includes('PLUS')) return 'Demaadi Plus';
  if (u.includes('CASH VAN')) return 'Cash Van Sales';
  return 'Central Warehouse & Zones';
}
