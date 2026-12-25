// Copyright 2026 the Moli authors. MIT license.

#include "support.h"
#include "v8.h"

using namespace support;

extern "C" {

const v8::Value* v8__Module__GetResourceName(const v8::Module& self) {
  return local_to_ptr(self.GetResourceName());
}

MaybeBool v8__Module__SetSyntheticModuleExportUninitialized(
    const v8::Module& self,
    v8::Isolate* isolate,
    const v8::String* export_name) {
  // V8 15.8 checks IsTdzHole for uninitialized namespace bindings. The public
  // headers only expose kTheHoleValueRootIndex, which is a different root.
  // RootIndex::kTdzHoleValue is entry 40 in src/roots/roots.h with the pinned
  // build's default v8_enable_tdz_hole=true. Recheck it on every V8 update.
  // src/binding.cc, which sees V8's own headers, holds the number to them.
  static_assert(V8_MAJOR_VERSION == 16 && V8_MINOR_VERSION == 0 &&
                V8_BUILD_NUMBER == 141 && V8_PATCH_LEVEL == 32);
  constexpr int kTdzHoleValueRootIndex = 40;
  // Use the isolate's root slot directly, including on static-roots builds.
  auto root_slot = reinterpret_cast<const v8::Value* const*>(
      v8::internal::Internals::GetRootSlot(isolate, kTdzHoleValueRootIndex));
  auto value = *reinterpret_cast<const v8::Local<v8::Value>*>(&root_slot);
  return maybe_to_maybe_bool(ptr_to_local(&self)->SetSyntheticModuleExport(
      isolate, ptr_to_local(export_name), value));
}

}  // extern "C"
