import { deepEqual, throws } from 'mx:assert'
import { test } from 'mx:test'
import { readDeps } from './deps.ts'

const DEPS = `
# A note, with 'a text' in it.
use_relative_paths = True
vars = {
  'chromium_url': 'https://chromium.googlesource.com',
  'checkout_ios': False,
  'icu_revision': 'abc123',
  'jetstream_3.0-custom_revision': 'ffde59',
  'ndk': Str('2@30'),
}

deps = {
  'build':
    Var('chromium_url') + '/chromium/src/build.git' + '@' + '0e7665',
  'third_party/icu': {
    'url': Var('chromium_url') + '/chromium/deps/icu.git' + '@' + Var('icu_revision'),
    'condition': 'checkout_icu',
  },
  'test/JetStream3': Var('chromium_url') + '/JetStream.git@' + Var('jetstream_3.0-custom_revision'),
  'third_party/rust-toolchain': {
    'dep_type': 'gcs',
    'bucket': 'chromium-browser-clang',
    'objects': [{'size_bytes': 12, 'sha256sum': 'a' 'b'}],
  },
}
hooks = [{'action': ['python3', """a
b"""]}]
`

test('each repository and its revision', () => {
  const host = 'https://chromium.googlesource.com'
  deepEqual(Object.fromEntries(readDeps(DEPS)), {
    build: [`${host}/chromium/src/build.git`, '0e7665'],
    'third_party/icu': [`${host}/chromium/deps/icu.git`, 'abc123'],
    'test/JetStream3': [`${host}/JetStream.git`, 'ffde59'],
  })
})

test('nothing in it is run, and what is not read stops with its line', () => {
  const last = DEPS.split('\n').length
  throws(() => readDeps(`${DEPS}open('/etc/hostname')\n`), new RegExp(`line ${last}: "\\("`))
  throws(() => readDeps(`${DEPS}more = open('/etc/hostname')\n`), new RegExp(`line ${last}: "open"`))
  throws(() => readDeps(`${DEPS}more = [name for name in vars]\n`), new RegExp(`line ${last}: "name"`))
})

test('a name that vars has not is no empty revision', () => {
  throws(() => readDeps(DEPS.replace("Var('icu_revision')", "Var('icu_version')")), /Var names icu_version/)
})
