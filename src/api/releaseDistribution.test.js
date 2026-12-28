import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  findPrivateIdentity,
  listPublicCandidateFiles,
  privateIdentityMatchers,
  scanPublicFiles,
} from '../../scripts/check-public-release-hygiene.mjs'

const root = new URL('../..', import.meta.url)
const rootPath = fileURLToPath(root)
const readText = (path) => readFile(new URL(path, root), 'utf8')

describe('release distribution safeguards', () => {
  it('keeps every public version declaration and documentation example aligned', async () => {
    const [packageJson, packageLock, tauriConfig, cargoManifest, cargoLock, readme] = await Promise.all([
      readText('package.json'),
      readText('package-lock.json'),
      readText('src-tauri/tauri.conf.json'),
      readText('src-tauri/Cargo.toml'),
      readText('src-tauri/Cargo.lock'),
      readText('README.md'),
    ])
    const version = JSON.parse(packageJson).version

    assert.equal(version, '0.1.6')
    const parsedPackageLock = JSON.parse(packageLock)
    assert.equal(parsedPackageLock.version, version)
    assert.equal(parsedPackageLock.packages[''].version, version)
    assert.match(tauriConfig, new RegExp(`"version": "${version}"`))
    assert.match(cargoManifest, new RegExp(`^version = "${version}"$`, 'm'))
    const appEntries = [...cargoLock.matchAll(/^name = "app"\nversion = "([^"]+)"$/gm)]
    assert.equal(appEntries.length, 1)
    assert.equal(appEntries[0][1], version)
    assert.match(readme, new RegExp(`DevDiary_${version}_aarch64\\.dmg`))
    assert.doesNotMatch(readme, /DevDiary_0\.1\.1_aarch64\.dmg/)
  })

  it('keeps public source free of machine-specific checkout and production demo home paths', async () => {
    const violations = await scanPublicFiles(listPublicCandidateFiles(rootPath), { root: rootPath })
    assert.deepEqual(violations, [])

    const [appSource, seedSource] = await Promise.all([
      readText('src/App.jsx'),
      readText('core/src/db/seed.ts'),
    ])
    assert.doesNotMatch(appSource, /\/Users\/[A-Za-z0-9._-]+\//)
    assert.doesNotMatch(seedSource, /\/Users\/[A-Za-z0-9._-]+\//)
  })

  it('uses the same derived privacy boundary for release notes without embedding a maintainer identity', () => {
    const matchers = privateIdentityMatchers({
      root: rootPath,
      home: '/Users/release-owner',
      worktrees: ['/private/build/devdiary'],
    })
    assert.equal(findPrivateIdentity('DevDiary v0.1.4 improves local providers.', matchers), null)
    assert.notEqual(findPrivateIdentity('Built from /private/build/devdiary', matchers), null)
    assert.notEqual(findPrivateIdentity('Owner path /Users/release-owner/project', matchers), null)
    assert.notEqual(findPrivateIdentity('Volume /Volumes/Build/release-owner/project', matchers), null)
  })

  it('selects and verifies only the exact versioned DMG', async () => {
    const [packager, verifier] = await Promise.all([
      readText('scripts/package-mac-release.sh'),
      readText('scripts/verify-macos-release.sh'),
    ])
    const corePackage = JSON.parse(await readText('core/package.json'))

    assert.match(packager, /expected_dmg=/)
    assert.match(packager, /target_dir="\$\{CARGO_TARGET_DIR:-\$root_dir\/src-tauri\/target\}"/)
    assert.match(packager, /expected_dmg="\$target_dir\/release\/bundle\/dmg\/DevDiary_\$\{app_version\}_aarch64\.dmg"/)
    assert.match(packager, /app_path="\$target_dir\/release\/bundle\/macos\/DevDiary\.app"/)
    assert.doesNotMatch(packager, /find .*\.dmg.*head -n 1/)
    assert.match(packager, /npx tauri build --bundles app --no-sign/)
    assert.doesNotMatch(packager, /npx tauri build --bundles dmg --no-sign/)
    assert.equal(corePackage.dependencies.tsx, '^4.19.2')
    assert.equal(corePackage.devDependencies.tsx, undefined)
    assert.match(packager, /npm ci --omit=dev --ignore-scripts/)
    assert.doesNotMatch(packager, /npm prune --omit=dev/)
    assert.match(packager, /npm ls --omit=dev --depth=0/)
    assert.match(packager, /for module in vitest vite typescript/)
    assert.match(packager, /node_modules\/tsx\/dist\/cli\.mjs/)
    const installIndex = packager.indexOf('npm ci --omit=dev --ignore-scripts')
    const nativeRebuildIndex = packager.indexOf('"$runtime_node" "$node_gyp_path" rebuild')
    assert.ok(
      installIndex > packager.indexOf('npx tauri build --bundles app --no-sign') && nativeRebuildIndex > installIndex,
      'replace inherited Core modules with a clean production-only install before native rebuild and signing',
    )
    assert.match(packager, /node_gyp_version="11\.5\.0"/)
    assert.match(packager, /node_gyp_path="\$node_root\/lib\/node_modules\/npm\/node_modules\/node-gyp\/bin\/node-gyp\.js"/)
    assert.match(packager, /"node-v\$\{node_version\}-darwin-arm64\/lib\/node_modules\/npm"/)
    assert.match(packager, /lib\/node_modules\/npm\/node_modules\/node-gyp/)
    assert.match(packager, /--nodedir="\$node_root"/)
    assert.match(packager, /"\$runtime_node" "\$node_gyp_path" --version/)
    assert.doesNotMatch(packager, /npm exec --yes node-gyp|--dist-url=.*nodejs\.org/)
    assert.match(packager, /node_sha256="ef28d8fab2c0e4314522d4bb1b7173270aa3937e93b92cb7de79c112ac1fa953"/)
    const checksumIndex = packager.indexOf('shasum -a 256 -c -')
    const extractionIndex = packager.indexOf('tar -xzf "$node_archive_path"')
    assert.ok(checksumIndex >= 0 && extractionIndex > checksumIndex, 'verify the pinned Node archive before extracting it')
    assert.match(packager, /mkdir -p "\$\(dirname "\$dmg_path"\)"/)
    assert.match(packager, /hdiutil create -srcfolder/)
    assert.match(packager, /configure-dmg-finder-layout\.py/)
    assert.match(verifier, /CFBundleShortVersionString/)
    assert.match(verifier, /DevDiary_\$\{expected_version\}_aarch64\.dmg/)
  })

  it('keeps GitHub Actions verification-only and unable to publish or overwrite a release', async () => {
    const workflow = await readText('.github/workflows/macos-release.yml')

    assert.match(workflow, /workflow_dispatch:/)
    assert.doesNotMatch(workflow, /^\s*push:/m)
    assert.match(workflow, /contents: read/)
    assert.doesNotMatch(workflow, /contents: write/)
    assert.doesNotMatch(workflow, /gh release (?:create|upload)/)
    assert.doesNotMatch(workflow, /--clobber/)
  })
})
