import fs from 'fs';
import path from 'path';

const root = process.cwd();
const pkgPath = path.join(root, 'package.json');
const versionJsonPath = path.join(root, 'public', 'version.json');
const releaseConstPath = path.join(root, 'src', 'constants', 'appRelease.ts');

const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
const parts = String(pkg.version || '2.5.0')
  .split('.')
  .map((n) => Number.parseInt(n, 10) || 0);
while (parts.length < 3) parts.push(0);
parts[2] += 1;
const nextVersion = `${parts[0]}.${parts[1]}.${parts[2]}`;

pkg.version = nextVersion;
fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');

let whatsNew = [
  'Improved report filtering.',
  'Added price-change monitoring.',
  'Added promotional tracking.',
  'Added additional report export formats.',
  'Improved application performance.',
];
if (fs.existsSync(versionJsonPath)) {
  try {
    const cur = JSON.parse(fs.readFileSync(versionJsonPath, 'utf8'));
    if (Array.isArray(cur?.whatsNew) && cur.whatsNew.length > 0) {
      whatsNew = cur.whatsNew;
    }
  } catch {
    // keep default highlights
  }
}

fs.writeFileSync(
  versionJsonPath,
  `${JSON.stringify(
    {
      version: nextVersion,
      releasedAt: new Date().toISOString(),
      whatsNew,
      recommendedAction: 'We recommend upgrading to enjoy the latest improvements.',
    },
    null,
    2,
  )}\n`,
  'utf8',
);

if (fs.existsSync(releaseConstPath)) {
  const src = fs.readFileSync(releaseConstPath, 'utf8');
  const updated = src.replace(
    /(typeof __APP_VERSION__ !== 'undefined' && __APP_VERSION__ \? __APP_VERSION__ : )'[^']+'/,
    `$1'${nextVersion}'`,
  );
  fs.writeFileSync(releaseConstPath, updated, 'utf8');
}

console.log(`Bumped Demaadi version to ${nextVersion}`);
