#!/usr/bin/env python3
"""Builds V8 with the Rust bindings of this repository, from what v8.json, targets.txt and patches/ say.

    v8.py sources             fetches V8 and what it needs into this checkout, and applies the patches
    v8.py cargo build         runs cargo with the settings of v8.json; a first build takes about an hour on 4 cores
    v8.py cargo test --lib    the same for any other cargo command
    v8.py dist TARGET         builds for one line of targets.txt and puts its two files of a release into dist/
    v8.py test TARGET         runs the bindings' own tests on that build, on a machine of that kind
    v8.py licences            writes dist/LICENSES.txt: the licences of all that the library is made of
    v8.py matrix              prints targets.txt as the matrix of a GitHub workflow
    v8.py sums DIR            checks that DIR holds a whole release, and writes its SHA256SUMS; `sums DIR TARGET...` for one of fewer
    v8.py tag                 prints the name of the release that the bindings here download
"""

import gzip
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
PIN = json.loads((HERE / "v8.json").read_text())
TARGETS = dict(line.split() for line in (HERE / "targets.txt").read_text().splitlines())
CHROMIUM = "https://chromium.googlesource.com"
CLANG = ROOT / "third_party" / "llvm-build" / "Release+Asserts"
SUFFIX = "_ptrcomp_sandbox_release_"
LICENCES = "LICENSES.txt"

# The folders beside V8 that its build needs. Which revision of each: V8's own DEPS says it.
FOLDERS = [
    "build",
    "buildtools",
    "tools/clang",
    "third_party/abseil-cpp",
    "third_party/dragonbox/src",
    "third_party/fast_float/src",
    "third_party/fp16/src",
    "third_party/highway/src",
    "third_party/icu",
    "third_party/jinja2",
    "third_party/libc++/src",
    "third_party/libc++abi/src",
    "third_party/libunwind/src",
    "third_party/llvm-libc/src",
    "third_party/markupsafe",
    "third_party/partition_alloc",
    "third_party/rust",
    "third_party/simdutf",
]


def git(folder: Path, *args: str, tries: int = 1) -> str:
    # Windows: V8 has long paths, and a patch fits only files whose lines end as they do in the repository.
    command = ["git", "-c", "core.longpaths=true", "-c", "core.autocrlf=false", *args]
    for left in reversed(range(tries)):
        done = subprocess.run(command, cwd=folder, capture_output=True, text=True)
        if done.returncode == 0:
            return done.stdout.strip()
        if left:
            time.sleep(10 * (tries - left))
    sys.exit(f"git {' '.join(args)} in {folder}:\n{done.stderr}")


def fetch(folder: Path, url: str, revision: str) -> None:
    if (folder / ".git").is_dir() and git(folder, "rev-parse", "HEAD") == revision:
        return
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir(parents=True)
    git(folder, "init", "-q", ".")
    git(folder, "fetch", "-q", "--depth=1", url, revision, tries=5)
    git(folder, "checkout", "-q", "FETCH_HEAD")


def apply_patches(folder: Path, patches: Path) -> None:
    for patch in sorted(patches.glob("*.patch")):
        there = ["git", "-c", "core.autocrlf=false", "apply", "--reverse", "--check", str(patch)]
        if subprocess.run(there, cwd=folder, capture_output=True).returncode != 0:
            git(folder, "apply", str(patch))


def read_deps(text: str) -> dict[str, tuple[str, str]]:
    """The git repositories that V8's DEPS names: folder to URL and revision. DEPS is Python, as gclient reads it."""
    names: dict = {"Str": str}
    own = dict(re.findall(r"^  '(\w+)': '([^']*)',$", text, re.MULTILINE))
    names["Var"] = lambda name: {"chromium_url": CHROMIUM, **own}.get(name, "")
    exec(text, {"__builtins__": {"True": True, "False": False}}, names)
    found = {}
    for folder, entry in names["deps"].items():
        address = entry if isinstance(entry, str) else entry.get("url", "")
        if "@" in address:
            found[folder] = tuple(address.rsplit("@", 1))
    return found


def sources() -> None:
    fetch(ROOT / "v8", f"{CHROMIUM}/v8/v8.git", PIN["revision"])
    deps = read_deps((ROOT / "v8" / "DEPS").read_text(encoding="utf-8"))
    if missing := [folder for folder in FOLDERS if folder not in deps]:
        sys.exit(f"V8's DEPS does not name {', '.join(missing)}")
    with ThreadPoolExecutor(6) as pool:
        list(pool.map(lambda folder: fetch(ROOT / folder, *deps[folder]), FOLDERS))
    apply_patches(ROOT / "v8", HERE / "patches" / "v8")
    apply_patches(ROOT / "build", HERE / "patches" / "build")
    if sys.platform != "win32":
        # On Windows build.rs fetches the compiler, and the libclang that belongs to it.
        subprocess.run([sys.executable, "tools/clang/scripts/update.py"], cwd=ROOT, check=True)
    print(f"V8 {PIN['version']} is ready to be built")


def settings(windows: bool) -> dict:
    return {**PIN["settings"], **(PIN["windows"] if windows else {})}


def cargo(args: list[str], target: str = "") -> int:
    windows = "windows" in target if target else sys.platform == "win32"
    env = {
        **os.environ,
        "V8_FROM_SOURCE": "1",
        "GN_ARGS": " ".join(f"{name}={json.dumps(value)}" for name, value in settings(windows).items()),
        "PYTHON": sys.executable,
        "PYTHONDONTWRITEBYTECODE": "1",
    }
    if sys.platform != "win32":
        # One compiler for V8 and for the bindings: a system's own may be too old for V8's headers.
        env["CLANG_BASE_PATH"] = str(CLANG)
        env["CLANG_PATH"] = str(CLANG / "bin" / "clang")
        env["LIBCLANG_PATH"] = str(ROOT / "third_party" / "llvm-libclang" / "lib")
        env["RUSTY_V8_BINDGEN_RESOURCE_DIR"] = str(next((CLANG / "lib" / "clang").iterdir()))
    if sys.platform == "linux" and target.startswith("aarch64"):
        env["RUSTY_V8_GLIBC_PREFIX"] = "/usr/aarch64-linux-gnu"
        env["CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER"] = "aarch64-linux-gnu-gcc"
    command, *rest = args
    if target:
        rest = ["--target", target, *rest]
    features = ["--features", ",".join(PIN["features"])]
    return subprocess.call(["cargo", command, "--locked", "--release", *features, *rest], cwd=ROOT, env=env)


def assets(target: str) -> tuple[str, str]:
    library = "rusty_v8{}.lib.gz" if "windows" in target else "librusty_v8{}.a.gz"
    return library.format(SUFFIX + target), f"src_binding{SUFFIX}{target}.rs"


def wrong_settings(args_gn: str, target: str) -> list[str]:
    """What a build has otherwise than v8.json asks for."""
    there = dict(re.findall(r"^(\w+) = (\S+)\s*$", args_gn, re.MULTILINE))
    wanted = {"v8_enable_sandbox": True, "is_debug": False, **settings("windows" in target)}
    return [name for name, value in wanted.items() if there.get(name) != json.dumps(value)]


def dist(target: str) -> None:
    if target not in TARGETS:
        sys.exit(f"targets.txt does not name {target}")
    subprocess.run(["rustup", "target", "add", target], cwd=ROOT, check=True)
    if code := cargo(["build"], target):
        sys.exit(code)
    place = Path(os.environ.get("CARGO_TARGET_DIR", ROOT / "target")) / target / "release"
    built = next(folder for folder in (place / "gn_out", place / "build" / "gn_out") if (folder / "args.gn").is_file())
    if wrong := wrong_settings((built / "args.gn").read_text(), target):
        sys.exit(f"{built} was not built with these settings of v8.json: {', '.join(wrong)}")
    into = ROOT / "dist"
    into.mkdir(exist_ok=True)
    library, binding = assets(target)
    name = "rusty_v8.lib" if "windows" in target else "librusty_v8.a"
    with (built / "obj" / name).open("rb") as source, gzip.GzipFile(into / library, "wb", 9, mtime=0) as packed:
        shutil.copyfileobj(source, packed, 1 << 20)
    shutil.copyfile(built / "src_binding.rs", into / binding)
    print(f"{into / library}: {(into / library).stat().st_size >> 20} MB")


def licences() -> None:
    """Every licence text once, with the folders that it stands in."""
    folders = [ROOT, ROOT / "tools", ROOT / "v8", *(ROOT / folder for folder in FOLDERS if folder.startswith("third_party"))]
    files = [file for folder in folders for file in sorted(folder.glob("LICENSE*"))]
    files += sorted((ROOT / "v8" / "third_party").rglob("LICENSE*"))
    files += sorted((ROOT / "third_party" / "rust" / "chromium_crates_io" / "vendor").glob("*/LICENSE*"))
    texts: dict[str, list[str]] = {}
    for file in files:
        text = file.read_text(encoding="utf-8", errors="replace").strip()
        texts.setdefault(text, []).append(file.relative_to(ROOT).as_posix())
    line = "=" * 80
    whole = [f"{line}\n" + "\n".join(places) + f"\n{line}\n\n{text}\n\n" for text, places in texts.items() if text]
    into = ROOT / "dist"
    into.mkdir(exist_ok=True)
    (into / LICENCES).write_text("".join(whole), encoding="utf-8", newline="\n")
    print(f"{len(whole)} licences of {len(files)} files")


def sums(folder: Path, targets: list[str]) -> None:
    wanted = {LICENCES, *(name for target in targets for name in assets(target))}
    there = {file.name for file in folder.iterdir() if file.stat().st_size} - {"SHA256SUMS"}
    if wanted != there:
        sys.exit(f"missing: {sorted(wanted - there)}, too many: {sorted(there - wanted)}")
    lines = []
    for name in sorted(wanted):
        with (folder / name).open("rb") as file:
            lines.append(f"{hashlib.file_digest(file, 'sha256').hexdigest()}  {name}\n")
    (folder / "SHA256SUMS").write_text("".join(lines), newline="\n")


def main() -> None:
    match sys.argv[1:]:
        case ["sources"]:
            sources()
        case ["cargo", *args] if args:
            sys.exit(cargo(args))
        case ["dist", target]:
            dist(target)
        case ["test", target]:
            # `ui` holds rustc's error messages word by word, which change with rustc.
            sys.exit(cargo(["test", "--lib", "--tests", "--", "--exact", "--skip", "ui"], target))
        case ["licences"]:
            licences()
        case ["tag"]:
            print((HERE / "release-tag").read_text().strip())
        case ["matrix"]:
            print(json.dumps({"include": [{"target": target, "runner": runner} for target, runner in TARGETS.items()]}))
        case ["sums", folder, *targets] if set(targets) <= set(TARGETS):
            sums(Path(folder), targets or list(TARGETS))
        case _:
            sys.exit(__doc__)


if __name__ == "__main__":
    main()
