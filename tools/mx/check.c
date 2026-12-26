/* Opens a page with the library of MercuryOS Core, as a program that carries it does, and prints the page's HTML.
 *     check LIBRARY URL
 * It is built with the Core's own header, so a header that says otherwise than the library shows here. */
#include <dlfcn.h>
#include <mx_headless.h>
#include <stdio.h>

#define FROM(library, name) __typeof__(&name) name##_ = (__typeof__(&name))dlsym(library, #name); \
    if (!name##_) { fprintf(stderr, "the library has no %s\n", #name); return 3; }

int main(int count, char **args) {
    if (count != 3) return 2;
    void *library = dlopen(args[1], RTLD_NOW | RTLD_LOCAL);
    if (!library) { fprintf(stderr, "%s\n", dlerror()); return 3; }
    FROM(library, mx_headless_abi_version)
    FROM(library, mx_headless_create)
    FROM(library, mx_headless_render)
    FROM(library, mx_headless_response)
    FROM(library, mx_headless_destroy)
    if (mx_headless_abi_version_() != MX_HEADLESS_ABI_VERSION) {
        fprintf(stderr, "the header is of version %d, the library of %u\n", MX_HEADLESS_ABI_VERSION, mx_headless_abi_version_());
        return 3;
    }
    MxHeadless *job = mx_headless_create_();
    MxHeadlessRequest request = {.url = args[2], .wait_selector = "#ready", .timeout_ms = 30000};
    int32_t code = mx_headless_render_(job, &request, sizeof request);
    MxHeadlessResponse page = mx_headless_response_(job);
    MxHeadlessBytes said = code == MX_HEADLESS_OK ? page.html : page.error;
    fwrite(said.data, 1, said.len, code == MX_HEADLESS_OK ? stdout : stderr);
    mx_headless_destroy_(job);
    return code == MX_HEADLESS_OK ? 0 : 1;
}
