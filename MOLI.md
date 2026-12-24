# What Lexmount added to the bindings

From [`MOLI.md`](https://github.com/lexmount/moli_v8/blob/ccb36a867f5e67965b760a6d8cd8eea90a18ab37/MOLI.md) of the commit that this
repository starts from, as far as it holds here. "Moli" is Lexmount's browser engine; its tests that are named here are in `lexmount/moli`.

## Moli extensions

- Add each `src/*_ext.cc` translation unit to `BUILD.gn`. GN builds these
  bridges with the same compiler, headers and ABI as V8.
- Windows shims use `clang-cl`, matching V8's supported Windows compiler and
  the MSVC ABI of the prebuilt archive. V8's public headers use Clang builtins
  and cannot be compiled as C++ translation units by `cl.exe`.
- `src/object_template_ext.cc` exposes the template access checks and lazy
  property side-effect options used by the DOM bindings. Object native data
  properties use upstream's `SetAccessor` bridge to V8's setter V2 API.
- `src/context_ext.cc` exposes backup-incumbent-context scopes, cached getter
  templates and receiver access checks. Global detachment and context disposal
  use the upstream bindings.
- `src/inspector_context_ext.cc` and `src/inspector_session_ext.cc` expose the
  inspector context/session operations required by Moli's CDP implementation.
  Keep the session state vector opaque. The archive's CRDTP helpers own its
  storage and copy out the CBOR bytes. Chromium libc++ and the host standard
  library can use different vector layouts.
- `src/inspector_client_ext.cc` exposes the Inspector deep serialization and
  command line API callbacks. Rust exchanges opaque pointers and V8 locals
  with the C++ bridge.
  The bridge matches Chromium's register return for Inspector-owned pointers
  when the local standard library uses an indirect return. The
  `inspector_deep_serialization` test exercises this with the linked archive.
- `src/module_ext.cc` exposes the synthetic-module export hook used to write
  V8's uninitialized binding sentinel for Wasm `v128` namespace cells. Check
  `RootIndex::kTdzHoleValue` in the pinned V8 `src/roots/roots.h` at each
  upgrade. The archive must keep the default `v8_enable_tdz_hole=true`.
- `src/wasm_ext.cc` exposes compile-time imports for JS string builtins and
  imported string constants. Calls without compile options stay on rusty_v8's
  native Rust/C ABI path. This avoids crossing the prebuilt-libc++/host-libstdc++
  `std::span` ABI boundary from the local C++ extension.
- `src/cpu_profiler_ext.cc` and `src/cpu_profiler.rs` expose the sampling
  profiler used by Moli diagnostics.

## Version-specific corrections

- `src/module.rs` requires a `Promise` from synthetic module evaluation steps
  on both callback ABIs. This matches `v8-script.h` and catches invalid return
  types before V8's runtime check aborts the process.
- `src/function.rs` declares `v8::Function::GetName()` as returning `Value`,
  matching V8's public API. Declaring it as `String` is unsound for callable
  proxies and other non-string names.
- The snapshot path in `src/isolate.rs` drops isolate slots and guaranteed
  context-annex finalizers before disposing the isolate handle. This lets their
  `Weak` globals reset while V8 is live and prevents unserialized native-context
  handles from reaching `SnapshotCreator::CreateBlob()`.
- Ordinary isolate teardown uses the same ordering before V8's final teardown
  GC. Weak handles also retain their callback data until V8's second pass has
  run, even when the guaranteed-finalizer map is being drained.
- Ordinary isolate teardown and snapshot-creator teardown are covered by
  `context_annex_weak_handles_are_safe_during_isolate_teardown` and
  `snapshot_creator_cleans_up_context_annex_before_creating_blob` in
  Moli’s `moli-renderer-v8/src/script_vm/document_isolate.rs`.

## Bounded regular expressions

Moli uses upstream's `RegExp::new_with_backtrack_limit` binding and the linked
archive's `RegExp::max_backtrack_limit()`. The Rust wrapper returns `None`
for zero or out-of-range limits and preserves the pending exception for
invalid syntax. `moli-v8-test-util/tests/regexp_bindings.rs` covers these
cases with and without pointer compression.
