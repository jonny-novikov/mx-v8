#!/usr/bin/env python3
"""Builds MercuryOS Core, the headless browser on this V8, from a checkout of MercuryOS.

    core.py build SOURCE TARGET      builds the program and the library for one line of targets.txt
    core.py check TARGET             opens a page with each of the two, on a machine of that kind
    core.py pack SOURCE TARGET       puts both, their header and all licences into one archive in dist-core/
    core.py tag SOURCE               prints the name of the release for the commit of the checkout
    core.py sums TARGET...           checks that dist-core/ holds the archives of these targets, and writes their SHA256SUMS

SOURCE is the folder of the checkout, at a commit that is pushed and with no change of its own.
"""

import ctypes
import hashlib
import http.server
import json
import os
import shutil
import subprocess
import sys
import tarfile
import threading
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
TARGETS = [line.split()[0] for line in (HERE / "targets.txt").read_text().splitlines()]
DIST = ROOT / "dist-core"
BUILT = ROOT / "target" / "core"
RELEASES = "https://github.com/jonny-novikov/mx-v8/releases/download"
LINE = "=" * 80

PAGE = b"""<!doctype html><meta charset="utf-8"><title>Check</title><body>
<script>setTimeout(() => { document.body.innerHTML = '<p id="ready">' + 6 * 7 + ' pages</p>' }, 20)</script>"""


def names(target: str) -> tuple[str, str]:
    if "windows" in target:
        return "mx-browser-cli.exe", "mx_headless.dll"
    return "mx-browser-cli", "libmx_headless.dylib" if "apple" in target else "libmx_headless.so"


def revision(source: Path) -> str:
    """The commit of the checkout, which has to be what gets built."""

    def git(*args: str) -> str:
        return subprocess.check_output(["git", *args], cwd=source, text=True).rstrip()

    if changed := git("status", "--porcelain", "--", "crates", "modules/mx-block", "modules/mx-v8"):
        sys.exit(f"{source} has changes that are in no commit:\n{changed}")
    commit = git("rev-parse", "HEAD")
    if not git("branch", "--remotes", "--contains", commit):
        sys.exit(f"{commit} of {source} is not pushed")
    return commit


def build(source: Path, target: str) -> None:
    program, library = names(target)
    subprocess.run(["rustup", "target", "add", target], cwd=source / "crates", check=True)
    into = BUILT / target
    shutil.rmtree(into, ignore_errors=True)
    into.mkdir(parents=True)
    # A fault ends the program, but in the library it has to unwind to whoever called.
    for made, panic, command in (
        (program, "abort", ["build", "--locked", "--release", "-p", "mx-browser-cli"]),
        (library, "unwind", ["rustc", "--locked", "--release", "-p", "mx-headless", "--lib", "--crate-type", "cdylib"]),
    ):
        # The two share nothing, so each has a folder of its own.
        work = ROOT / "target" / f"core-{panic}"
        env = {**os.environ, "CARGO_TARGET_DIR": str(work), "CARGO_PROFILE_RELEASE_PANIC": panic}
        subprocess.run(["cargo", *command, "--target", target], cwd=source / "crates", env=env, check=True)
        shutil.copy2(work / target / "release" / made, into / made)


class Bytes(ctypes.Structure):
    _fields_ = [("data", ctypes.POINTER(ctypes.c_uint8)), ("len", ctypes.c_size_t)]

    def text(self) -> str:
        return ctypes.string_at(self.data, self.len).decode() if self.len else ""


class Request(ctypes.Structure):
    _fields_ = [
        ("url", ctypes.c_char_p),
        ("wait_selector", ctypes.c_char_p),
        ("temporary_root", ctypes.c_char_p),
        ("ca_bundle", ctypes.c_char_p),
        ("timeout_ms", ctypes.c_uint32),
        ("javascript", ctypes.c_char_p),
    ]


class Response(ctypes.Structure):
    _fields_ = [
        ("html", Bytes),
        ("final_url", Bytes),
        ("error", Bytes),
        ("header_count", ctypes.c_size_t),
        ("http_status", ctypes.c_uint16),
    ]


def render(library: Path, url: str) -> str:
    """The page as the library has it once its script has run, or what went wrong."""
    core = ctypes.CDLL(str(library))
    core.mx_headless_create.restype = ctypes.c_void_p
    core.mx_headless_render.argtypes = [ctypes.c_void_p, ctypes.POINTER(Request), ctypes.c_size_t]
    core.mx_headless_response.argtypes = [ctypes.c_void_p]
    core.mx_headless_response.restype = Response
    core.mx_headless_destroy.argtypes = [ctypes.c_void_p]
    job = core.mx_headless_create()
    request = Request(url=url.encode(), wait_selector=b"#ready", timeout_ms=30000)
    code = core.mx_headless_render(job, ctypes.byref(request), ctypes.sizeof(request))
    page = core.mx_headless_response(job)
    said = page.html.text() if code == 0 else f"error {code}: {page.error.text()}"
    core.mx_headless_destroy(job)
    return said


def check(target: str) -> None:
    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.send_header("Content-Length", str(len(PAGE)))
            self.end_headers()
            self.wfile.write(PAGE)

        def log_message(self, *args) -> None:
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_port}/"
    program, library = (BUILT / target / name for name in names(target))
    version = subprocess.run([program, "--version"], capture_output=True, text=True, check=True).stdout.strip()
    fetched = subprocess.run(
        [program, "fetch", "--dump", "markdown", "--wait", "domstable", url], capture_output=True, text=True, timeout=120
    )
    if "42 pages" not in fetched.stdout:
        sys.exit(f"the program did not open the page: {fetched.returncode}\n{fetched.stdout}\n{fetched.stderr}")
    if "42 pages" not in (said := render(library, url)):
        sys.exit(f"the library did not open the page: {said}")
    server.shutdown()
    print(f"{version}: the program and the library open a page and run its script")


def packages(source: Path, target: str) -> list[dict]:
    command = ["cargo", "metadata", "--locked", "--format-version", "1", "--filter-platform", target]
    whole = json.loads(subprocess.check_output(command, cwd=source / "crates"))
    used = {node["id"] for node in whole["resolve"]["nodes"]}
    return [package for package in whole["packages"] if package["id"] in used]


def is_licence(file: Path) -> bool:
    return file.is_file() and file.name.upper().startswith(("LICENSE", "LICENCE", "COPYING", "NOTICE", "COPYRIGHT"))


def licence_files(package: dict) -> list[Path]:
    """Its own, or for a crate of a larger repository that repository's."""
    folder = Path(package["manifest_path"]).parent
    while True:
        if files := sorted(filter(is_licence, folder.iterdir())):
            return files
        if (folder / ".git").exists() or not (package["source"] or "").startswith("git+"):
            return []
        folder = folder.parent


def published(package: dict) -> str:
    if package["source"].startswith("git+"):
        return package["source"].removeprefix("git+").split("#")[0]
    return f"https://crates.io/crates/{package['name']}/{package['version']}"


def licences(found: list[dict]) -> str:
    """The licence texts of all crates, each text once, and the crates that name a licence and bring no text."""
    texts: dict[str, list[str]] = {}
    without = []
    for package in found:
        files = licence_files(package)
        if not files and package["source"]:
            without.append(f"{package['name']} {package['version']}: {package['license']}, {published(package)}")
        for file in files:
            text = file.read_text(encoding="utf-8", errors="replace").strip()
            texts.setdefault(text, []).append(f"{package['name']} {package['version']}: {file.name}")
    head = "These crates name their licence and bring no text of it:\n\n" + "\n".join(without) + "\n\n"
    return head + "".join(f"{LINE}\n" + "\n".join(whose) + f"\n{LINE}\n\n{text}\n\n" for text, whose in texts.items() if text)


def mpl_elsewhere(found: list[dict]) -> str:
    """The crates under MPL-2.0 that others publish, and where."""
    return "\n".join(
        f"{package['name']} {package['version']}: {published(package)}"
        for package in sorted(found, key=lambda package: package["name"])
        if package["source"] and "MPL-2.0" in (package["license"] or "")
    )


def v8_licences(found: list[dict]) -> bytes:
    """Of the release that the Core's own V8 bindings download."""
    (v8,) = (package for package in found if package["name"] == "v8")
    tag = (Path(v8["manifest_path"]).parent / "tools" / "mx" / "release-tag").read_text().strip()
    if folder := os.environ.get("RUSTY_V8_ARCHIVE"):
        return Path(folder, "LICENSES.txt").read_bytes()
    with urllib.request.urlopen(f"{RELEASES}/{tag}/LICENSES.txt", timeout=60) as answer:
        return answer.read()


def archive(target: str) -> str:
    return f"mercuryos-core-{target}.tar.gz"


def pack(source: Path, target: str) -> None:
    folder = BUILT / target / f"mercuryos-core-{target}"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir()
    crates = source / "crates"
    for name in names(target):
        shutil.copy2(BUILT / target / name, folder / name)
    shutil.copytree(crates / "headless" / "include", folder / "include")
    shutil.copytree(crates / "licenses", folder / "licenses")
    for name in ("LICENSE-MIT", "LICENSE-APACHE", "NOTICE"):
        shutil.copy2(crates / name, folder / name)
    (folder / "REVISION").write_text(revision(source) + "\n", newline="\n")
    found = packages(source, target)
    (folder / "licenses" / "V8.txt").write_bytes(v8_licences(found))
    (folder / "licenses" / "crates.txt").write_text(licences(found), encoding="utf-8", newline="\n")

    # Two parts of the Core's own source are under the Mozilla Public License, which asks for their source.
    shutil.copytree(crates / "xpath", folder / "source" / "xpath")
    for name in ("LICENSE-MPL-2.0", "src/data/public_domains.txt"):
        (folder / "source" / "site" / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(crates / "site" / name, folder / "source" / "site" / name)
    (folder / "source" / "README.txt").write_text(
        "The source of the parts of MercuryOS Core that are under the Mozilla Public License 2.0:\n\n"
        "xpath/ and site/ are here. These are published by others, and unchanged:\n\n" + mpl_elsewhere(found) + "\n",
        encoding="utf-8",
        newline="\n",
    )
    DIST.mkdir(exist_ok=True)
    with tarfile.open(DIST / archive(target), "w:gz") as packed:
        packed.add(folder, folder.name)
    print(f"{DIST / archive(target)}: {(DIST / archive(target)).stat().st_size >> 20} MB")


def sums(folder: Path, targets: list[str]) -> None:
    wanted = {archive(target) for target in targets}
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
        case ["build", source, target] if target in TARGETS:
            build(Path(source).resolve(), target)
        case ["check", target] if target in TARGETS:
            check(target)
        case ["pack", source, target] if target in TARGETS:
            pack(Path(source).resolve(), target)
        case ["tag", source]:
            print(f"core-{revision(Path(source).resolve())[:12]}")
        case ["sums", *targets] if targets and set(targets) <= set(TARGETS):
            sums(DIST, targets)
        case _:
            sys.exit(__doc__)


if __name__ == "__main__":
    main()
