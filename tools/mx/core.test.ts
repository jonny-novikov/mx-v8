import { doesNotMatch, equal, match, throws } from 'mx:assert'
import { mkdir, scratch, write } from 'mx:fs'
import { join } from 'mx:path'
import { output } from 'mx:proc'
import { test } from 'mx:test'
import { licences, mplElsewhere, revision, type Package } from './core.ts'

const CRATES_IO = 'registry+https://github.com/rust-lang/crates.io-index'
const FORK = 'git+https://github.com/somebody/stylo?rev=abc#abc'

function crate(folder: string, name: string, license: string, source: string | null): Package {
  mkdir(folder)
  return { name, version: '1.0.0', license, source, manifest_path: join(folder, 'Cargo.toml') }
}

test('a crate of a repository has its licence', () => {
  const root = scratch('stylo-').path
  mkdir(join(root, '.git'))
  write(join(root, 'LICENSE'), 'Mozilla')
  match(licences([crate(join(root, 'style'), 'stylo', 'MPL-2.0', FORK)]), /stylo 1\.0\.0: LICENSE\n/)
})

test('a crate without a text is named', () => {
  const folder = scratch('void-').path
  write(join(folder, 'LICENSE'), 'of somebody else')
  const said = licences([crate(join(folder, 'void'), 'void', 'MIT', CRATES_IO)])
  match(said, /void 1\.0\.0: MIT, https:\/\/crates\.io\/crates\/void\/1\.0\.0\n/)
  doesNotMatch(said, /somebody else/)
})

test('the source of a fork is the fork', () => {
  const folder = scratch('forks-').path
  const found = [
    crate(join(folder, 'a'), 'stylo', 'MPL-2.0', FORK),
    crate(join(folder, 'b'), 'cssparser', 'MPL-2.0', CRATES_IO),
    crate(join(folder, 'c'), 'void', 'MIT', CRATES_IO),
    crate(join(folder, 'd'), 'mx-xpath', 'MPL-2.0', null),
  ]
  equal(
    mplElsewhere(found),
    'cssparser 1.0.0: https://crates.io/crates/cssparser/1.0.0\nstylo 1.0.0: https://github.com/somebody/stylo?rev=abc',
  )
})

test('only a commit that is pushed gets a name', () => {
  const folder = scratch('core-').path
  const [theirs, ours] = [join(folder, 'theirs.git'), join(folder, 'ours')]
  const git = (...args: string[]): string =>
    output('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: ours, stderr: 'pipe' }).trim()
  output('git', ['init', '-q', '--bare', theirs])
  output('git', ['clone', '-q', theirs, ours], { stderr: 'pipe' })
  write(join(ours, 'crates/a'), 'a', { parents: true })
  write(join(ours, 'modules/mx-block/b'), 'b', { parents: true })
  git('add', '.')
  git('commit', '-q', '-m', 'one')
  throws(() => revision(ours), /is not pushed/)
  git('push', '-q', 'origin', 'HEAD')
  equal(revision(ours), git('rev-parse', 'HEAD'))
  write(join(ours, 'crates/a'), 'changed')
  throws(() => revision(ours), /in no commit:\n M crates\/a/)
})
