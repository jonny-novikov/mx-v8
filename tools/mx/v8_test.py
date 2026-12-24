import json
import tempfile
import unittest
from pathlib import Path

import v8

DEPS = """
vars = {
  'chromium_url': 'https://chromium.googlesource.com',
  'checkout_ios': False,
  'icu_revision': 'abc123',
}

deps = {
  'build':
    Var('chromium_url') + '/chromium/src/build.git' + '@' + '0e7665',
  'third_party/icu': {
    'url': Var('chromium_url') + '/chromium/deps/icu.git' + '@' + Var('icu_revision'),
    'condition': 'checkout_icu',
  },
  'third_party/rust-toolchain': {
    'dep_type': 'gcs',
    'bucket': 'chromium-browser-clang',
    'objects': [],
  },
}
"""

LINUX = "x86_64-unknown-linux-gnu"
WINDOWS = "x86_64-pc-windows-msvc"


def args_gn(windows: bool) -> str:
    wanted = {"is_debug": False, "v8_enable_sandbox": True, **v8.settings(windows)}
    return "".join(f"{name} = {json.dumps(value)}\n" for name, value in wanted.items())


class V8Test(unittest.TestCase):
    def test_deps_names_each_repository_and_its_revision(self):
        host = "https://chromium.googlesource.com"
        self.assertEqual(
            v8.read_deps(DEPS),
            {
                "build": (f"{host}/chromium/src/build.git", "0e7665"),
                "third_party/icu": (f"{host}/chromium/deps/icu.git", "abc123"),
            },
        )

    def test_deps_reaches_nothing_but_its_own_names(self):
        with self.assertRaises(NameError):
            v8.read_deps(DEPS + "\nopen('/etc/hostname')\n")

    def test_the_release_is_named_after_its_v8(self):
        tag = (v8.HERE / "release-tag").read_text().strip()
        self.assertRegex(tag, rf"^v8-{v8.PIN['version'].replace('.', '[.]')}-r[1-9][0-9]*$")

    def test_a_build_with_other_settings_is_refused(self):
        self.assertEqual(v8.wrong_settings(args_gn(False), LINUX), [])
        self.assertEqual(v8.wrong_settings(args_gn(True), WINDOWS), [])
        self.assertEqual(v8.wrong_settings(args_gn(False), WINDOWS), ["v8_enable_partition_alloc"])
        without = args_gn(False).replace("v8_enable_sandbox = true", "v8_enable_sandbox = false")
        self.assertEqual(v8.wrong_settings(without, LINUX), ["v8_enable_sandbox"])
        self.assertIn("v8_typed_array_max_size_in_heap", v8.wrong_settings("", LINUX))

    def test_a_release_is_whole_or_refused(self):
        with tempfile.TemporaryDirectory() as folder:
            names = [name for target in v8.TARGETS for name in v8.assets(target)] + [v8.LICENCES]
            for name in names:
                Path(folder, name).write_text(name)
            v8.sums(Path(folder), list(v8.TARGETS))
            lines = Path(folder, "SHA256SUMS").read_text().splitlines()
            self.assertEqual([line.split("  ")[1] for line in lines], sorted(names))
            v8.sums(Path(folder), list(v8.TARGETS))
            Path(folder, names[0]).write_text("")
            with self.assertRaisesRegex(SystemExit, f"missing: .*{names[0]}"):
                v8.sums(Path(folder), list(v8.TARGETS))
            Path(folder, names[0]).write_text("back")
            Path(folder, "other").write_text("other")
            with self.assertRaisesRegex(SystemExit, "too many: .*other"):
                v8.sums(Path(folder), list(v8.TARGETS))

    def test_a_release_of_one_target_has_its_two_files_and_the_licences(self):
        linux = "x86_64-unknown-linux-gnu"
        with tempfile.TemporaryDirectory() as folder:
            for name in (names := sorted([*v8.assets(linux), v8.LICENCES])):
                Path(folder, name).write_text(name)
            v8.sums(Path(folder), [linux])
            lines = Path(folder, "SHA256SUMS").read_text().splitlines()
            self.assertEqual([line.split("  ")[1] for line in lines], names)
            with self.assertRaisesRegex(SystemExit, "missing: .*apple"):
                v8.sums(Path(folder), list(v8.TARGETS))

    def test_a_target_that_is_not_listed_is_not_built(self):
        with self.assertRaisesRegex(SystemExit, "does not name aarch64-apple-ios"):
            v8.dist("aarch64-apple-ios")


if __name__ == "__main__":
    unittest.main()
