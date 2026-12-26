#!/usr/bin/env -S mx exec
import { gunzip, gzip } from 'mx:archive'
import { die } from 'mx:cli'
import { copy, exists, glob, json, list, mkdir, read, remove, stat, text, write } from 'mx:fs'
import { hash } from 'mx:hash'
import { platform } from 'mx:host'
import { join, resolve } from 'mx:path'
import { run, start, which } from 'mx:proc'
import { mx } from 'mx:runtime'
import { readDeps } from './deps.ts'

const HOW = `Builds V8 with the Rust bindings of this repository, from what v8.json, targets.txt and patches/ say.

    v8.ts sources             fetches V8 and what it needs into this checkout, and applies the patches
    v8.ts cargo build         runs cargo with the settings of v8.json; a first build takes about an hour on 4 cores
    v8.ts cargo test --lib    the same for any other cargo command
    v8.ts dist TARGET         builds for one line of targets.txt and puts its two files of a release into dist/
    v8.ts test TARGET         runs the bindings' own tests on that build, on a machine of that kind
    v8.ts licences            writes dist/LICENSES.txt: the licences of all that the library is made of
    v8.ts matrix              prints targets.txt as the matrix of a GitHub workflow
    v8.ts sums DIR            checks that DIR holds a whole release of one V8, and writes its SHA256SUMS; \`sums DIR TARGET...\` for one of fewer
    v8.ts tag                 prints the name of the release that the bindings here download

V8's own build is written in Python, so a python3 has to be there; PYTHON names another.`

/** What a person can mend: main() says it without the place in this script. */
export class Stop extends Error {}

type Settings = Readonly<Record<string, boolean | number>>
interface Pin {
  readonly version: string
  readonly revision: string
  readonly features: readonly string[]
  readonly settings: Settings
  readonly windows: Settings
}

export const HERE = import.meta.dir
export const ROOT = resolve(HERE, '../..')
export const PIN = json(join(HERE, 'v8.json')) as Pin
export const TARGETS = new Map(text(join(HERE, 'targets.txt')).trim().split('\n').map((line) => line.split(/\s+/) as [string, string]))
export const TAG = text(join(HERE, 'release-tag')).trim()
export const LICENCES = 'LICENSES.txt'
const CHROMIUM = 'https://chromium.googlesource.com'
const CLANG = join(ROOT, 'third_party/llvm-build/Release+Asserts')
const SUFFIX = '_ptrcomp_sandbox_release_'
const WINDOWS = platform === 'win32'

// The folders beside V8 that its build needs. Which revision of each: V8's own DEPS says it.
const FOLDERS = [
  'build',
  'buildtools',
  'tools/clang',
  'third_party/abseil-cpp',
  'third_party/dragonbox/src',
  'third_party/fast_float/src',
  'third_party/fp16/src',
  'third_party/highway/src',
  'third_party/icu',
  'third_party/jinja2',
  'third_party/libc++/src',
  'third_party/libc++abi/src',
  'third_party/libunwind/src',
  'third_party/llvm-libc/src',
  'third_party/markupsafe',
  'third_party/partition_alloc',
  'third_party/rust',
  'third_party/simdutf',
]

const SHOWN = { stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' } as const

/** Runs a program in sight of the person, and stops when it fails. */
export function must(command: string, args: readonly string[], options: { cwd?: string; env?: Record<string, string | undefined> } = {}): void {
  const { exitCode, signalCode } = run(command, args, { cwd: ROOT, ...options, ...SHOWN })
  if (exitCode !== 0) throw new Stop(`${command} ${args.join(' ')}: ended with ${signalCode ?? exitCode}`)
}

function python(): string {
  const found = mx.env['PYTHON'] || which('python3') || which('python')
  return found || die('V8 is built with Python: there is no python3 on PATH, and PYTHON names none')
}

// Windows: V8 has long paths, and a patch fits only files whose lines end as they do in the repository.
const GIT = ['-c', 'core.longpaths=true', '-c', 'core.autocrlf=false']

async function git(folder: string, args: readonly string[], tries = 1): Promise<string> {
  for (let left = tries - 1; ; left--) {
    const { success, stdout, stderr } = await start('git', [...GIT, ...args], { cwd: folder }).done
    if (success) return stdout.trim()
    if (left <= 0) throw new Stop(`git ${args.join(' ')} in ${folder}:\n${stderr}`)
    await mx.sleep(10_000 * (tries - left))
  }
}

/** A folder at one revision of a repository. What a fetch that was cut off left there has no HEAD, and is fetched again. */
export async function fetchInto(folder: string, url: string, revision: string): Promise<void> {
  if (exists(join(folder, '.git')) && run('git', [...GIT, 'rev-parse', '--verify', '-q', 'HEAD'], { cwd: folder }).stdout.trim() === revision) return
  remove(folder)
  mkdir(folder)
  await git(folder, ['init', '-q', '.'])
  await git(folder, ['fetch', '-q', '--depth=1', url, revision], 5)
  await git(folder, ['checkout', '-q', 'FETCH_HEAD'])
}

export async function applyPatches(folder: string, patches: string): Promise<void> {
  for (const patch of glob('*.patch', { cwd: patches }).sort()) {
    const path = join(patches, patch)
    const there = run('git', [...GIT, 'apply', '--reverse', '--check', path], { cwd: folder }).success
    if (!there) await git(folder, ['apply', path])
  }
}

async function sources(): Promise<void> {
  await fetchInto(join(ROOT, 'v8'), `${CHROMIUM}/v8/v8.git`, PIN.revision)
  const deps = readDeps(text(join(ROOT, 'v8/DEPS')))
  const missing = FOLDERS.filter((folder) => !deps.has(folder))
  if (missing.length) throw new Stop(`V8's DEPS does not name ${missing.join(', ')}`)
  const left = [...FOLDERS]
  const worker = async (): Promise<void> => {
    for (let folder = left.shift(); folder; folder = left.shift()) await fetchInto(join(ROOT, folder), ...deps.get(folder)!)
  }
  await Promise.all(Array.from({ length: 6 }, worker))
  await applyPatches(join(ROOT, 'v8'), join(HERE, 'patches/v8'))
  await applyPatches(join(ROOT, 'build'), join(HERE, 'patches/build'))
  // On Windows build.rs fetches the compiler, and the libclang that belongs to it.
  if (!WINDOWS) must(python(), ['tools/clang/scripts/update.py'])
  console.log(`V8 ${PIN.version} is ready to be built`)
}

export function settings(windows: boolean): Settings {
  return { ...PIN.settings, ...(windows ? PIN.windows : {}) }
}

/** The program cargo with its arguments and its environment. */
export function cargoCall(args: readonly string[], target = ''): { args: string[]; env: Record<string, string | undefined> } {
  const windows = target ? target.includes('windows') : WINDOWS
  const env: Record<string, string | undefined> = {
    ...mx.env,
    V8_FROM_SOURCE: '1',
    GN_ARGS: Object.entries(settings(windows))
      .map(([name, value]) => `${name}=${value}`)
      .join(' '),
    PYTHON: python(),
    PYTHONDONTWRITEBYTECODE: '1',
  }
  if (!WINDOWS) {
    // One compiler for V8 and for the bindings: a system's own may be too old for V8's headers.
    const own = join(CLANG, 'lib/clang')
    const [version] = exists(own) ? list(own) : []
    if (!version) throw new Stop(`${own} is not there. Run \`mx exec tools/mx/v8.ts sources\` first`)
    env['CLANG_BASE_PATH'] = CLANG
    env['CLANG_PATH'] = join(CLANG, 'bin/clang')
    env['LIBCLANG_PATH'] = join(ROOT, 'third_party/llvm-libclang/lib')
    env['RUSTY_V8_BINDGEN_RESOURCE_DIR'] = join(own, version.name)
  }
  if (platform === 'linux' && target.startsWith('aarch64')) {
    env['RUSTY_V8_GLIBC_PREFIX'] = '/usr/aarch64-linux-gnu'
    env['CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER'] = 'aarch64-linux-gnu-gcc'
  }
  const [command = '', ...rest] = args
  const place = target ? ['--target', target] : []
  return { args: [command, '--locked', '--release', '--features', PIN.features.join(','), ...place, ...rest], env }
}

function cargo(args: readonly string[], target = ''): void {
  const call = cargoCall(args, target)
  must('cargo', call.args, { env: call.env })
}

export function assets(target: string): readonly [library: string, binding: string] {
  const library = target.includes('windows') ? `rusty_v8${SUFFIX}${target}.lib.gz` : `librusty_v8${SUFFIX}${target}.a.gz`
  return [library, `src_binding${SUFFIX}${target}.rs`]
}

/** What a build has otherwise than v8.json asks for. */
export function wrongSettings(argsGn: string, target: string): string[] {
  const there = new Map([...argsGn.matchAll(/^(\w+) = (\S+)\s*$/gm)].map(([, name, value]) => [name, value]))
  const wanted = { v8_enable_sandbox: true, is_debug: false, ...settings(target.includes('windows')) }
  return Object.entries(wanted).flatMap(([name, value]) => (there.get(name) === String(value) ? [] : [name]))
}

export function dist(target: string): void {
  if (!TARGETS.has(target)) throw new Stop(`targets.txt does not name ${target}`)
  must('rustup', ['target', 'add', target])
  cargo(['build'], target)
  const place = join(mx.env['CARGO_TARGET_DIR'] || join(ROOT, 'target'), target, 'release')
  const built = [join(place, 'gn_out'), join(place, 'build/gn_out')].find((folder) => exists(join(folder, 'args.gn')))
  if (!built) throw new Stop(`${place} has no gn_out with the settings of the build`)
  const wrong = wrongSettings(text(join(built, 'args.gn')), target)
  if (wrong.length) throw new Stop(`${built} was not built with these settings of v8.json: ${wrong.join(', ')}`)
  const into = join(ROOT, 'dist')
  mkdir(into)
  const [library, binding] = assets(target)
  const made = read(join(built, 'obj', target.includes('windows') ? 'rusty_v8.lib' : 'librusty_v8.a'))
  if (!holdsVersion(made, PIN.version)) throw new Stop(`${built} holds another V8 than ${PIN.version}`)
  write(join(into, library), gzip(made, { level: 9 }))
  copy(join(built, 'src_binding.rs'), join(into, binding))
  console.log(`${join(into, library)}: ${stat(join(into, library))!.size >> 20} MB`)
}

/** Whether a library says this version of V8, and not one that only starts or ends the same. */
export function holdsVersion(library: Uint8Array, version: string): boolean {
  return new RegExp(`(?<!\\d)${version.replaceAll('.', '[.]')}(?!\\d)`).test(new TextDecoder('latin1').decode(library))
}

/** Every licence text once, with the folders that it stands in. */
function licences(): void {
  const own = ['.', 'tools', 'v8', ...FOLDERS.filter((folder) => folder.startsWith('third_party'))]
  const files = [
    ...own.flatMap((folder) => inOrder(glob('LICENSE*', { cwd: join(ROOT, folder) })).map((name) => join(folder, name))),
    ...inOrder(glob('**/LICENSE*', { cwd: join(ROOT, 'v8/third_party') })).map((name) => join('v8/third_party', name)),
    ...inOrder(glob('*/LICENSE*', { cwd: join(ROOT, 'third_party/rust/chromium_crates_io/vendor') })).map((name) =>
      join('third_party/rust/chromium_crates_io/vendor', name),
    ),
  ]
  const texts = new Map<string, string[]>()
  for (const file of files) gather(texts, plain(join(ROOT, file)), file)
  mkdir(join(ROOT, 'dist'))
  write(join(ROOT, 'dist', LICENCES), joined(texts))
  console.log(`${[...texts.keys()].filter(Boolean).length} licences of ${files.length} files`)
}

/** Paths as a person sorts them: folder by folder, and not by the slash between. */
function inOrder(paths: readonly string[]): string[] {
  const key = (path: string): string => path.replaceAll('/', '\0')
  return [...paths].sort((a, b) => (key(a) < key(b) ? -1 : 1))
}

/** A text of somebody else, whatever ends its lines and whether or not all of it is UTF-8. */
export function plain(file: string): string {
  return read(file).toString().replace(/\r\n?/g, '\n').trim()
}

export function gather(texts: Map<string, string[]>, said: string, where: string): void {
  const places = texts.get(said)
  if (places) places.push(where)
  else texts.set(said, [where])
}

export function joined(texts: ReadonlyMap<string, readonly string[]>): string {
  const line = '='.repeat(80)
  return [...texts].map(([said, places]) => (said ? `${line}\n${places.join('\n')}\n${line}\n\n${said}\n\n` : '')).join('')
}

/** Holds a folder to the files that it should have, and writes their SHA256SUMS. What starts with a dot is the system's, and is not published. */
export function checksums(folder: string, wanted: readonly string[]): void {
  const there = list(folder)
    .map(({ name }) => name)
    .filter((name) => !name.startsWith('.') && name !== 'SHA256SUMS' && stat(join(folder, name))!.size > 0)
  const missing = wanted.filter((name) => !there.includes(name)).sort()
  const more = there.filter((name) => !wanted.includes(name)).sort()
  if (missing.length || more.length) throw new Stop(`missing: ${missing.join(', ') || 'none'}; too many: ${more.join(', ') || 'none'}`)
  const lines = [...wanted].sort().map((name) => `${hash('sha256', read(join(folder, name)))}  ${name}\n`)
  write(join(folder, 'SHA256SUMS'), lines.join(''))
}

export function sums(folder: string, targets: readonly string[]): void {
  remove(join(folder, 'SHA256SUMS'))
  checksums(folder, [LICENCES, ...targets.flatMap(assets)])
  // The name of a file says nothing of the V8 in it, and one of another version links and then reads its objects wrongly.
  const others = targets.map((target) => assets(target)[0]).filter((name) => !holdsVersion(gunzip(read(join(folder, name))), PIN.version))
  if (others.length) {
    remove(join(folder, 'SHA256SUMS'))
    throw new Stop(`not V8 ${PIN.version}: ${others.join(', ')}`)
  }
}

/** Starts a script's work, and says in one line what a person can mend. */
export async function main(work: () => void | Promise<void>): Promise<void> {
  try {
    await work()
  } catch (error) {
    if (error instanceof Stop) die(error.message)
    throw error
  }
}

if (import.meta.main) {
  await main(async () => {
    const [verb, ...rest] = mx.argv.slice(2)
    const [first, ...targets] = rest
    if (verb === 'sources' && !rest.length) await sources()
    else if (verb === 'cargo' && first) cargo(rest)
    else if (verb === 'dist' && first && !targets.length) dist(first)
    // `ui` holds rustc's error messages word by word, which change with rustc.
    else if (verb === 'test' && first && !targets.length) cargo(['test', '--lib', '--tests', '--', '--exact', '--skip', 'ui'], first)
    else if (verb === 'licences' && !rest.length) licences()
    else if (verb === 'tag' && !rest.length) console.log(TAG)
    else if (verb === 'matrix' && !rest.length) console.log(JSON.stringify({ include: [...TARGETS].map(([target, runner]) => ({ target, runner })) }))
    else if (verb === 'sums' && first && targets.every((target) => TARGETS.has(target))) sums(resolve(first), targets.length ? targets : [...TARGETS.keys()])
    else die(HOW, 2)
  })
}
