// Takes V8 and its bindings from this repository's release. There is no other
// source: a V8 of another version or with other settings would link, and then
// read its objects wrongly.
use super::*;

const TARGETS: &str = include_str!("targets.txt");
const TAG: &str = include_str!("release-tag");
const FEATURES: &str = "_ptrcomp_sandbox";
const RELEASES: &str =
  "https://github.com/jonny-novikov/mx-v8/releases/download";

fn supported(target: &str) -> bool {
  TARGETS
    .lines()
    .any(|line| line.split_whitespace().next() == Some(target))
}

fn checksum<'a>(manifest: &'a str, name: &str) -> &'a str {
  let mut matches = manifest.lines().filter_map(|line| {
    let (digest, file) = line.split_once("  ")?;
    (file == name).then_some(digest)
  });
  let digest = matches
    .next()
    .unwrap_or_else(|| panic!("Missing {name} in SHA256SUMS"));
  assert!(
    matches.next().is_none()
      && digest.len() == 64
      && digest.bytes().all(|b| b.is_ascii_hexdigit()),
    "Invalid SHA256SUMS entry for {name}"
  );
  digest
}

/// What the release holds, or why there is nothing in it for this build.
fn check(target: &str, features: &str, others: bool) -> Result<(), String> {
  const HOW: &str = "Build V8 from source with tools/mx/v8.py, or name your \
                     own library in RUSTY_V8_ARCHIVE and its bindings in \
                     RUSTY_V8_SRC_BINDING_PATH.";
  if features != FEATURES || others {
    Err(format!(
      "The V8 of the release has the feature v8_enable_sandbox and no other \
       v8_enable feature. {HOW}"
    ))
  } else if !supported(target) {
    Err(format!("The release has no V8 for {target}. {HOW}"))
  } else {
    Ok(())
  }
}

fn existing_file(key: &str) -> PathBuf {
  let path = env::var_os(key).map(PathBuf::from).unwrap_or_default();
  assert!(
    path.is_absolute() && path.is_file(),
    "A V8 of your own needs both RUSTY_V8_ARCHIVE and \
     RUSTY_V8_SRC_BINDING_PATH, each the absolute path of a file. {key} is \
     {path:?}"
  );
  println!("cargo:rerun-if-changed={}", path.display());
  path
}

/// `RUSTY_V8_ARCHIVE` is a library, or a folder with the files of a release.
pub(super) fn install() {
  let local = env::var_os("RUSTY_V8_ARCHIVE").map(PathBuf::from);
  let folder = local.filter(|path| path.join("SHA256SUMS").is_file());
  let own = ["RUSTY_V8_ARCHIVE", "RUSTY_V8_SRC_BINDING_PATH"]
    .iter()
    .any(|key| env::var_os(key).is_some());
  if own && folder.is_none() {
    let library = existing_file("RUSTY_V8_ARCHIVE");
    let binding = existing_file("RUSTY_V8_SRC_BINDING_PATH");
    link(&binding, |to| {
      copy_archive_to(&library.to_string_lossy(), to)
    });
    return;
  }

  let target = env::var("TARGET").unwrap();
  let others = prebuilt_profile() != "release"
    || multi_cage_requested()
    || env::var_os("CARGO_FEATURE_V8_ENABLE_V8_CHECKS").is_some();
  check(&target, &prebuilt_features_suffix(), others)
    .unwrap_or_else(|why| panic!("{why}"));

  let tag = TAG.trim();
  let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
  let url = |file: &str| match &folder {
    Some(folder) => {
      let path = folder.join(file);
      println!("cargo:rerun-if-changed={}", path.display());
      path.to_string_lossy().into_owned()
    }
    None => format!("{RELEASES}/{tag}/{file}"),
  };
  let manifest = out.join("SHA256SUMS");
  try_download_artifact(
    &[url("SHA256SUMS")],
    &manifest,
    Some(&format!("{tag}/SHA256SUMS")),
    None,
  )
  .unwrap_or_else(|why| panic!("Cannot load V8 {tag}: {why}"));
  let sums = fs::read_to_string(manifest).expect("read SHA256SUMS");

  let suffix = format!("{FEATURES}_release_{target}");
  let fetch = |file: String, to: &Path| {
    download_artifact(
      &[url(&file)],
      to,
      Some(&format!("{tag}/{file}")),
      Some(checksum(&sums, &file)),
    );
  };
  let binding = out.join("src_binding.rs");
  fetch(format!("src_binding{suffix}.rs"), &binding);
  link(&binding, |to| {
    fetch(format!("{}.gz", static_lib_name(&suffix)), to);
    Ok(())
  });
}

fn link(binding: &Path, place: impl FnOnce(&Path) -> Result<(), String>) {
  let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
  println!(
    "cargo:rustc-env=RUSTY_V8_SRC_BINDING_PATH={}",
    binding.display()
  );
  println!("cargo:rustc-link-search=native={}", out.display());
  // For `cargo check` and rust-analyzer, which link nothing.
  if !env_bool("RUSTY_V8_SKIP_DOWNLOAD") {
    place(&out.join(static_lib_name("")))
      .unwrap_or_else(|why| panic!("Cannot place the V8 library: {why}"));
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  const LINUX: &str = "x86_64-unknown-linux-gnu";

  #[test]
  fn the_release_has_the_sandbox_and_nothing_else() {
    for line in TARGETS.lines() {
      let target = line.split_whitespace().next().unwrap();
      assert_eq!(check(target, FEATURES, false), Ok(()));
    }
    for features in ["", "_ptrcomp"] {
      let why = check(LINUX, features, false).unwrap_err();
      assert!(why.contains("v8_enable_sandbox"), "{why}");
    }
    assert!(check(LINUX, FEATURES, true).is_err());
  }

  #[test]
  fn a_target_without_a_library_is_refused() {
    let why = check("aarch64-apple-ios", FEATURES, false).unwrap_err();
    assert!(why.contains("aarch64-apple-ios"), "{why}");
  }

  #[test]
  fn exact_filename() {
    let hash = "a".repeat(64);
    let sums = format!("{}  file.gz\n{hash}  file\n", "f".repeat(64));
    assert_eq!(checksum(&sums, "file"), hash);
  }

  #[test]
  #[should_panic(expected = "Invalid SHA256SUMS")]
  fn reject_duplicate_digest() {
    checksum(&format!("{}  file\n", "a".repeat(64)).repeat(2), "file");
  }
}
