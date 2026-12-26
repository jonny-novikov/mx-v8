#!/usr/bin/env -S mx exec
import { die } from 'mx:cli'
import { copy, exists, list, mkdir, read, remove, stat, text, write } from 'mx:fs'
import { serve } from 'mx:http'
import { dirname, join, resolve } from 'mx:path'
import { output, start } from 'mx:proc'
import { mx } from 'mx:runtime'
import { checksums, gather, HERE, joined, main, must, plain, ROOT, Stop, TARGETS } from './v8.ts'

const HOW = `Builds MercuryOS Core, the headless browser on this V8, from a checkout of MercuryOS.

    core.ts build SOURCE TARGET      builds the program and the library for one line of targets.txt
    core.ts check TARGET             opens a page with each of the two, on a machine of that kind; needs a C compiler, CC or cc
    core.ts pack SOURCE TARGET       puts both, their header and all licences into one archive in dist-core/
    core.ts tag SOURCE               prints the name of the release for the commit of the checkout
    core.ts sums TARGET...           checks that dist-core/ holds the archives of these targets, and writes their SHA256SUMS

SOURCE is the folder of the checkout, at a commit that is pushed and with no change of its own.`

const DIST = join(ROOT, 'dist-core')
const BUILT = join(ROOT, 'target/core')
const RELEASES = 'https://github.com/jonny-novikov/mx-v8/releases/download'
const PROGRAM = 'mx-browser-cli'
const PAGE = `<!doctype html><meta charset="utf-8"><title>Check</title><body>
<script>setTimeout(() => { document.body.innerHTML = '<p id="ready">' + 6 * 7 + ' pages</p>' }, 20)</script>`

/** What cargo says of a crate, as far as it is read here. */
export interface Package {
  readonly id?: string
  readonly name: string
  readonly version: string
  readonly license: string | null
  readonly source: string | null
  readonly manifest_path: string
}

function libraryOf(target: string): string {
  return target.includes('apple') ? 'libmx_headless.dylib' : 'libmx_headless.so'
}

/** The commit of the checkout, which has to be what gets built. */
export function revision(source: string): string {
  const git = (...args: string[]): string => output('git', args, { cwd: source }).trimEnd()
  const changed = git('status', '--porcelain', '--', 'crates', 'modules/mx-block', 'modules/mx-v8')
  if (changed) throw new Stop(`${source} has changes that are in no commit:\n${changed}`)
  const commit = git('rev-parse', 'HEAD')
  if (!git('branch', '--remotes', '--contains', commit)) throw new Stop(`${commit} of ${source} is not pushed`)
  return commit
}

function build(source: string, target: string): void {
  const crates = join(source, 'crates')
  must('rustup', ['target', 'add', target], { cwd: crates })
  const into = join(BUILT, target)
  remove(into)
  mkdir(into)
  // A fault ends the program, but in the library it has to unwind to whoever called.
  const parts = [
    { made: PROGRAM, panic: 'abort', command: ['build', '--locked', '--release', '-p', 'mx-browser-cli'] },
    { made: libraryOf(target), panic: 'unwind', command: ['rustc', '--locked', '--release', '-p', 'mx-headless', '--lib', '--crate-type', 'cdylib'] },
  ]
  for (const { made, panic, command } of parts) {
    // The two share nothing, so each has a folder of its own.
    const work = join(ROOT, `target/core-${panic}`)
    must('cargo', [...command, '--target', target], { cwd: crates, env: { ...mx.env, CARGO_TARGET_DIR: work, CARGO_PROFILE_RELEASE_PANIC: panic } })
    copy(join(work, target, 'release', made), join(into, made))
  }
  copy(join(crates, 'headless/include'), join(into, 'include'))
}

async function check(target: string): Promise<void> {
  const built = join(BUILT, target)
  const program = join(built, PROGRAM)
  const checker = join(built, 'check')
  must(mx.env['CC'] || 'cc', ['-I', join(built, 'include'), join(HERE, 'check.c'), '-o', checker, '-ldl'])
  const version = output(program, ['--version']).trim()
  const site = serve(() => [PAGE, 'html'])
  try {
    const opened: [string, string, string[]][] = [
      ['program', program, ['fetch', '--dump', 'markdown', '--wait', 'domstable', `${site.url}/`]],
      ['library', checker, [join(built, libraryOf(target)), `${site.url}/`]],
    ]
    for (const [what, command, args] of opened) {
      const { success, exitCode, signalCode, stdout, stderr } = await start(command, args, { timeout: 120_000 }).done
      if (!success || !stdout.includes('42 pages')) throw new Stop(`the ${what} did not open the page: ${signalCode ?? exitCode}\n${stdout}\n${stderr}`)
    }
  } finally {
    site.close()
  }
  console.log(`${version}: the program and the library open a page and run its script`)
}

function packages(source: string, target: string): Package[] {
  const said = output('cargo', ['metadata', '--locked', '--format-version', '1', '--filter-platform', target], { cwd: join(source, 'crates') })
  const whole = JSON.parse(said) as { packages: Package[]; resolve: { nodes: { id: string }[] } }
  const used = new Set(whole.resolve.nodes.map(({ id }) => id))
  return whole.packages.filter(({ id }) => id && used.has(id))
}

/** Its own licence files, or for a crate of a larger repository that repository's. */
function licenceFiles({ manifest_path, source }: Package): string[] {
  for (let folder = dirname(manifest_path); ; folder = dirname(folder)) {
    const files = list(folder)
      .filter(({ name }) => /^(LICEN[SC]E|COPYING|NOTICE|COPYRIGHT)/i.test(name) && stat(join(folder, name))?.kind === 'file')
      .map(({ name }) => join(folder, name))
    if (files.length) return files.sort()
    if (exists(join(folder, '.git')) || !source?.startsWith('git+') || folder === dirname(folder)) return []
  }
}

function published({ name, version, source }: Package): string {
  return source?.startsWith('git+') ? source.slice('git+'.length).split('#')[0]! : `https://crates.io/crates/${name}/${version}`
}

/** The licence texts of all crates, each text once, and the crates that name a licence and bring no text. */
export function licences(found: readonly Package[]): string {
  const texts = new Map<string, string[]>()
  const without: string[] = []
  for (const one of found) {
    const files = licenceFiles(one)
    if (!files.length && one.source) without.push(`${one.name} ${one.version}: ${one.license}, ${published(one)}`)
    for (const file of files) gather(texts, plain(file), `${one.name} ${one.version}: ${file.slice(dirname(file).length + 1)}`)
  }
  return `These crates name their licence and bring no text of it:\n\n${without.join('\n')}\n\n${joined(texts)}`
}

/** The crates under MPL-2.0 that others publish, and where. */
export function mplElsewhere(found: readonly Package[]): string {
  return found
    .filter(({ source, license }) => source && license?.includes('MPL-2.0'))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((one) => `${one.name} ${one.version}: ${published(one)}`)
    .join('\n')
}

/** Of the release that the Core's own V8 bindings download. */
async function v8Licences(found: readonly Package[]): Promise<Uint8Array> {
  const [v8, ...more] = found.filter(({ name }) => name === 'v8')
  if (!v8 || more.length) throw new Stop(`the Core has ${more.length + (v8 ? 1 : 0)} crates v8, and not one`)
  const folder = mx.env['RUSTY_V8_ARCHIVE']
  if (folder) return read(join(folder, 'LICENSES.txt'))
  const url = `${RELEASES}/${text(join(dirname(v8.manifest_path), 'tools/mx/release-tag')).trim()}/LICENSES.txt`
  const answer = await fetch(url, { signal: AbortSignal.timeout(60_000) })
  if (!answer.ok) throw new Stop(`${url}: ${answer.status}`)
  return new Uint8Array(await answer.arrayBuffer())
}

const archive = (target: string): string => `mercuryos-core-${target}.tar.gz`

async function pack(source: string, target: string): Promise<void> {
  const built = join(BUILT, target)
  const name = `mercuryos-core-${target}`
  const folder = join(built, name)
  remove(folder)
  mkdir(folder)
  const crates = join(source, 'crates')
  for (const file of [PROGRAM, libraryOf(target)]) copy(join(built, file), join(folder, file))
  for (const [from, to] of [['headless/include', 'include'], ['licenses', 'licenses']] as const) copy(join(crates, from), join(folder, to))
  for (const file of ['LICENSE-MIT', 'LICENSE-APACHE', 'NOTICE']) copy(join(crates, file), join(folder, file))
  write(join(folder, 'REVISION'), `${revision(source)}\n`)
  const found = packages(source, target)
  write(join(folder, 'licenses/V8.txt'), await v8Licences(found))
  write(join(folder, 'licenses/crates.txt'), licences(found))

  // Two parts of the Core's own source are under the Mozilla Public License, which asks for their source.
  copy(join(crates, 'xpath'), join(folder, 'source/xpath'))
  for (const file of ['LICENSE-MPL-2.0', 'src/data/public_domains.txt']) copy(join(crates, 'site', file), join(folder, 'source/site', file))
  write(
    join(folder, 'source/README.txt'),
    `The source of the parts of MercuryOS Core that are under the Mozilla Public License 2.0:

xpath/ and site/ are here. These are published by others, and unchanged:

${mplElsewhere(found)}
`,
  )
  mkdir(DIST)
  const packed = join(DIST, archive(target))
  // COPYFILE_DISABLE: macOS's tar would add a ._ file of its own for each.
  must('tar', ['-czf', packed, '-C', built, name], { env: { ...mx.env, COPYFILE_DISABLE: '1' } })
  console.log(`${packed}: ${stat(packed)!.size >> 20} MB`)
}

if (import.meta.main) {
  await main(async () => {
    const [verb, ...rest] = mx.argv.slice(2)
    const [first = '', target = ''] = rest
    if (verb === 'build' && rest.length === 2 && TARGETS.has(target)) build(resolve(first), target)
    else if (verb === 'check' && rest.length === 1 && TARGETS.has(first)) await check(first)
    else if (verb === 'pack' && rest.length === 2 && TARGETS.has(target)) await pack(resolve(first), target)
    else if (verb === 'tag' && rest.length === 1) console.log(`core-${revision(resolve(first)).slice(0, 12)}`)
    else if (verb === 'sums' && rest.length && rest.every((one) => TARGETS.has(one))) checksums(DIST, rest.map(archive))
    else die(HOW, 2)
  })
}
