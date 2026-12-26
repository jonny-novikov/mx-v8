import { deepEqual, equal, match, throws } from 'mx:assert'
import { gzip } from 'mx:archive'
import { exists, lines, mkdir, scratch, text, write } from 'mx:fs'
import { join } from 'mx:path'
import { output } from 'mx:proc'
import { test } from 'mx:test'
import { applyPatches, assets, dist, fetchInto, holdsVersion, LICENCES, PIN, settings, sums, TAG, TARGETS, wrongSettings } from './v8.ts'

const LINUX = 'x86_64-unknown-linux-gnu'
const WINDOWS = 'x86_64-pc-windows-msvc'
const ALL = [...TARGETS.keys()]

const argsGn = (windows: boolean): string =>
  Object.entries({ is_debug: false, v8_enable_sandbox: true, ...settings(windows) })
    .map(([name, value]) => `${name} = ${value}\n`)
    .join('')

/** A folder with the files of a release, whose libraries say a version of V8. */
function release(targets: readonly string[], version = PIN.version): string {
  const folder = scratch('release-').path
  for (const target of targets) {
    const [library, binding] = assets(target)
    write(join(folder, library), gzip(`${target}\0${version}-rusty\0`))
    write(join(folder, binding), binding)
  }
  write(join(folder, LICENCES), LICENCES)
  return folder
}
const named = (folder: string): string[] => lines(join(folder, 'SHA256SUMS')).map((line) => line.split('  ')[1]!)

test('the release is named after its V8', () => {
  match(TAG, new RegExp(`^v8-${PIN.version.replaceAll('.', '[.]')}-r[1-9][0-9]*$`))
})

test('a build with other settings is refused', () => {
  deepEqual(wrongSettings(argsGn(false), LINUX), [])
  deepEqual(wrongSettings(argsGn(true), WINDOWS), [])
  deepEqual(wrongSettings(argsGn(false), WINDOWS), ['v8_enable_partition_alloc'])
  deepEqual(wrongSettings(argsGn(false).replace('v8_enable_sandbox = true', 'v8_enable_sandbox = false'), LINUX), ['v8_enable_sandbox'])
  equal(wrongSettings('', LINUX).includes('v8_typed_array_max_size_in_heap'), true)
})

test('a release is whole or refused', () => {
  const folder = release(ALL)
  const [first] = assets(ALL[0]!)
  sums(folder, ALL)
  deepEqual(named(folder), [...ALL.flatMap(assets), LICENCES].sort())
  write(join(folder, '.DS_Store'), 'of the system')
  sums(folder, ALL)
  write(join(folder, first), '')
  throws(() => sums(folder, ALL), new RegExp(`missing: ${first}; too many: none`))
  write(join(folder, first), gzip(PIN.version))
  mkdir(join(folder, 'other'))
  throws(() => sums(folder, ALL), /missing: none; too many: other/)
  equal(exists(join(folder, 'SHA256SUMS')), false)
})

test('a release has one V8', () => {
  const folder = release(ALL)
  const [library] = assets(LINUX)
  write(join(folder, library), gzip(`${LINUX}\x0016.0.141.27-rusty\0`))
  throws(() => sums(folder, ALL), new RegExp(`not V8 ${PIN.version}: ${library}$`))
  equal(exists(join(folder, 'SHA256SUMS')), false)
})

test('a version is not one that only starts or ends the same', () => {
  const holds = (said: string): boolean => holdsVersion(new TextEncoder().encode(said), '16.0.141.3')
  equal(holds('V8 16.0.141.32 and 116.0.141.3'), false)
  equal(holds('V8 16.0.141.32 and 16.0.141.3-rusty'), true)
  equal(holds('16.0.141.3'), true)
})

test('a release of one target has its two files and the licences', () => {
  const folder = release([LINUX])
  sums(folder, [LINUX])
  deepEqual(named(folder), [...assets(LINUX), LICENCES].sort())
  throws(() => sums(folder, ALL), /missing: .*apple/)
})

test('a target that is not listed is not built', () => {
  throws(() => dist('aarch64-apple-ios'), /does not name aarch64-apple-ios/)
})

test('a patch is applied once, and one that does not fit stops', async () => {
  const folder = scratch('patched-').path
  const patches = scratch('patches-').path
  output('git', ['init', '-q', folder])
  write(join(folder, 'a'), 'one\n')
  write(join(patches, '01.patch'), '--- a/a\n+++ b/a\n@@ -1 +1 @@\n-one\n+two\n')
  await applyPatches(folder, patches)
  await applyPatches(folder, patches)
  equal(text(join(folder, 'a')), 'two\n')
  write(join(folder, 'a'), 'three\n')
  const failed = await applyPatches(folder, patches).then(() => '', String)
  match(failed, /patch does not apply/)
})

test('a fetch that was cut off is done again, and one that is there is kept', async () => {
  const [theirs, ours] = [scratch('theirs-').path, join(scratch('ours-').path, 'folder')]
  const git = (...args: string[]): string => output('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: theirs }).trim()
  git('init', '-q', '.')
  write(join(theirs, 'a'), 'one\n')
  git('add', 'a')
  git('commit', '-q', '-m', 'one')
  const revision = git('rev-parse', 'HEAD')
  output('git', ['init', '-q', ours])
  await fetchInto(ours, theirs, revision)
  equal(text(join(ours, 'a')), 'one\n')
  write(join(ours, 'a'), 'patched\n')
  await fetchInto(ours, theirs, revision)
  equal(text(join(ours, 'a')), 'patched\n')
})
