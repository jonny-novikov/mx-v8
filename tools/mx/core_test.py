import subprocess
import tempfile
import unittest
from pathlib import Path

import core

CRATES_IO = "registry+https://github.com/rust-lang/crates.io-index"
FORK = "git+https://github.com/somebody/stylo?rev=abc#abc"


def package(folder: Path, name: str, licence: str, source: str | None) -> dict:
    folder.mkdir(parents=True, exist_ok=True)
    return {
        "name": name,
        "version": "1.0.0",
        "license": licence,
        "source": source,
        "manifest_path": str(folder / "Cargo.toml"),
    }


class CoreTest(unittest.TestCase):
    def test_a_crate_of_a_repository_has_its_licence(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder, "stylo")
            Path(root, ".git").mkdir(parents=True)
            Path(root, "LICENSE").write_text("Mozilla")
            inner = package(root / "style", "stylo", "MPL-2.0", FORK)
            self.assertIn("stylo 1.0.0: LICENSE", core.licences([inner]))

    def test_a_crate_without_a_text_is_named(self):
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, "LICENSE").write_text("of somebody else")
            alone = package(Path(folder, "void"), "void", "MIT", CRATES_IO)
            said = core.licences([alone])
            self.assertIn("void 1.0.0: MIT, https://crates.io/crates/void/1.0.0", said)
            self.assertNotIn("somebody else", said)

    def test_the_source_of_a_fork_is_the_fork(self):
        with tempfile.TemporaryDirectory() as folder:
            found = [
                package(Path(folder, "a"), "stylo", "MPL-2.0", FORK),
                package(Path(folder, "b"), "cssparser", "MPL-2.0", CRATES_IO),
                package(Path(folder, "c"), "void", "MIT", CRATES_IO),
                package(Path(folder, "d"), "mx-xpath", "MPL-2.0", None),
            ]
            self.assertEqual(
                core.mpl_elsewhere(found),
                "cssparser 1.0.0: https://crates.io/crates/cssparser/1.0.0\n"
                "stylo 1.0.0: https://github.com/somebody/stylo?rev=abc",
            )

    def test_only_a_commit_that_is_pushed_gets_a_name(self):
        with tempfile.TemporaryDirectory() as folder:
            theirs, ours = Path(folder, "theirs.git"), Path(folder, "ours")

            def git(*args: str) -> str:
                who = ["-c", "user.name=Test", "-c", "user.email=test@example.com"]
                return subprocess.check_output(["git", *who, *args], cwd=ours, text=True, stderr=subprocess.DEVNULL).strip()

            subprocess.run(["git", "init", "-q", "--bare", theirs], check=True)
            subprocess.run(["git", "clone", "-q", theirs, ours], check=True, stderr=subprocess.DEVNULL)
            (ours / "crates").mkdir()
            (ours / "modules" / "mx-block").mkdir(parents=True)
            (ours / "crates" / "a").write_text("a")
            (ours / "modules" / "mx-block" / "b").write_text("b")
            git("add", ".")
            git("commit", "-q", "-m", "one")
            with self.assertRaisesRegex(SystemExit, "is not pushed"):
                core.revision(ours)
            git("push", "-q", "origin", "HEAD")
            self.assertEqual(core.revision(ours), git("rev-parse", "HEAD"))
            (ours / "crates" / "a").write_text("changed")
            with self.assertRaisesRegex(SystemExit, "in no commit:\n M crates/a"):
                core.revision(ours)


if __name__ == "__main__":
    unittest.main()
