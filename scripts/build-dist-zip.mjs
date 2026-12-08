import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const ALLOWED_ROOT_DOTFILES = new Set(['.env.example', '.gitignore', '.npmignore']);

export const EXCLUDED_TOP_LEVEL_DIRS = new Set([
  'node_modules',
  'dist-bundle',
  'coverage',
  '.git',
  '.aistudio',
  '.soalpintar-backups',
]);

export const FORBIDDEN_ARCHIVE_PATTERNS = [
  /(^|\/)\.soalpintar-backups(\/|$)/i,
  /(^|\/)\.soalpintar-/i,
  /pre-migration-bkp/i,
  /(^|\/)\.aistudio(\/|$)/i,
  /(^|\/)\.git(\/|$)/i,
  /(^|\/)node_modules(\/|$)/i,
  /(^|\/)dist-bundle(\/|$)/i,
  /(^|\/)\.env(?!\.example$)/i,
  /\.(pem|key|p12|pfx)$/i,
  /\.zip$/i,
  /\.log$/i,
];

export const REQUIRED_BUILT_PATHS = [
  'dist/index.html',
  'dist/server.js',
  'src/App.tsx',
  'server.ts',
  'package.json',
  'index.html',
  'public/favicon.ico',
];

function toPosix(relPath) {
  return relPath.split(path.sep).join('/');
}

export function isForbiddenArchivePath(relPath) {
  const posix = toPosix(relPath);
  const segments = posix.split('/').filter(Boolean);
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (seg.startsWith('.')) {
      const isRootAllowedDotfile = i === 0 && segments.length === 1 && ALLOWED_ROOT_DOTFILES.has(seg);
      if (!isRootAllowedDotfile) {
        return true;
      }
    }
  }
  return FORBIDDEN_ARCHIVE_PATTERNS.some((re) => re.test(posix));
}

export function collectDistEntries(rootDir = process.cwd()) {
  const resolvedRoot = path.resolve(rootDir);
  const included = [];
  const excludedSensitive = [];

  function walk(currentDir, relBase) {
    const dirents = fs.readdirSync(currentDir, { withFileTypes: true });
    dirents.sort((a, b) => a.name.localeCompare(b.name));

    for (const dirent of dirents) {
      const relPath = relBase ? `${relBase}/${dirent.name}` : dirent.name;
      const fullPath = path.join(currentDir, dirent.name);
      const stat = fs.lstatSync(fullPath);

      if (stat.isSymbolicLink()) {
        excludedSensitive.push(`${relPath} (symlink)`);
        continue;
      }

      if (dirent.isDirectory()) {
        if (
          EXCLUDED_TOP_LEVEL_DIRS.has(dirent.name) ||
          dirent.name.startsWith('.') ||
          relPath === 'dist-bundle'
        ) {
          excludedSensitive.push(`${relPath}/`);
          continue;
        }
        walk(fullPath, relPath);
        continue;
      }

      if (isForbiddenArchivePath(relPath)) {
        excludedSensitive.push(relPath);
        continue;
      }

      included.push(relPath);
    }
  }

  walk(resolvedRoot, '');

  // Ensure built/public output directories themselves contain no hidden/backup artifacts
  for (const guardedPrefix of ['dist/', 'public/']) {
    const leaked = excludedSensitive.filter(
      (item) => item.startsWith(guardedPrefix) && (item.includes('.soalpintar') || item.includes('/.'))
    );
    if (leaked.length > 0) {
      throw new Error(
        `Terdeteksi file sensitif/tersembunyi di direktori ${guardedPrefix}: ${leaked.join(', ')}`
      );
    }
  }

  return {
    included: included.sort(),
    excludedSensitive: excludedSensitive.sort(),
  };
}

export function verifyArchiveContents(zipPath, requiredPaths = REQUIRED_BUILT_PATHS) {
  const listingJson = execFileSync(
    'python3',
    [
      '-c',
      'import json, sys, zipfile; zf = zipfile.ZipFile(sys.argv[1], "r"); print(json.dumps(zf.namelist()))',
      zipPath,
    ],
    { encoding: 'utf8' }
  );
  const entries = JSON.parse(listingJson);
  const forbiddenMatches = entries.filter((entry) => isForbiddenArchivePath(entry));
  if (forbiddenMatches.length > 0) {
    throw new Error(
      `Arsip ZIP mengandung file terlarang/sensitif: ${forbiddenMatches.join(', ')}`
    );
  }

  const entrySet = new Set(entries);
  const missingRequired = requiredPaths.filter((reqPath) => !entrySet.has(reqPath));
  if (missingRequired.length > 0) {
    throw new Error(
      `Arsip ZIP kehilangan file penting: ${missingRequired.join(', ')}`
    );
  }

  return entries;
}

export function buildDistZip(options = {}) {
  const rootDir = path.resolve(options.rootDir || process.cwd());
  const outputZip = path.resolve(
    rootDir,
    options.outputZip || path.join('dist-bundle', 'cbt-spenpasa-dist.zip')
  );
  const requiredPaths = options.requiredPaths ?? REQUIRED_BUILT_PATHS;

  for (const reqPath of requiredPaths) {
    if (!fs.existsSync(path.join(rootDir, reqPath))) {
      throw new Error(
        `File wajib '${reqPath}' belum tersedia. Jalankan 'npm run build' terlebih dahulu sebelum membuat ZIP distribusi.`
      );
    }
  }

  const { included, excludedSensitive } = collectDistEntries(rootDir);
  if (included.length === 0) {
    throw new Error('Tidak ada file yang lolos penyaringan untuk dikemas ke ZIP.');
  }

  fs.mkdirSync(path.dirname(outputZip), { recursive: true });
  if (fs.existsSync(outputZip)) {
    fs.rmSync(outputZip);
  }

  const payload = JSON.stringify({
    rootDir,
    outputZip,
    files: included,
  });

  execFileSync(
    'python3',
    [
      '-c',
      [
        'import json, os, sys, zipfile',
        'cfg = json.load(sys.stdin)',
        'root = cfg["rootDir"]',
        'out_zip = cfg["outputZip"]',
        'files = cfg["files"]',
        'with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:',
        '    for rel in files:',
        '        zf.write(os.path.join(root, rel), arcname=rel)',
      ].join('\n'),
    ],
    { input: payload, encoding: 'utf8' }
  );

  const verifiedEntries = verifyArchiveContents(outputZip, requiredPaths);
  const sizeBytes = fs.statSync(outputZip).size;

  return {
    outputZip,
    sizeBytes,
    includedCount: verifiedEntries.length,
    excludedSensitive,
    verifiedEntries,
  };
}

const isCli =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isCli) {
  const result = buildDistZip();
  console.log(`ZIP distribusi berhasil dibuat: ${path.relative(process.cwd(), result.outputZip)}`);
  console.log(`Total file di dalam ZIP: ${result.includedCount} (${result.sizeBytes} bytes)`);
  console.log(`Total item sensitif/tersembunyi yang dikecualikan: ${result.excludedSensitive.length}`);
  for (const item of result.excludedSensitive) {
    console.log(`  - [EXCLUDED] ${item}`);
  }
}
