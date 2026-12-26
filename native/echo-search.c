// Rebuild with Clang and wasm-ld (tested with the LLVM tools in Emscripten 5.0.7):
// clang --target=wasm32 -O3 -msimd128 -ffreestanding -nostdlib \
//   -Wl,--no-entry,--export=search,--export=__heap_base,--strip-all,-z,stack-size=4096 \
//   native/echo-search.c -o src/speech/echo-search.wasm
#include <wasm_simd128.h>

// The host packs every eighth mic sample and every fourth playback sample.
// Process adjacent delays in parallel, retaining the JS order of additions
// and double precision within each candidate, including the final partial group.
int search(const double *mic, int length, int count, double energy, double threshold) {
    const double *ref = mic + length;
    double best = 0;
    int offset = -1;
    for (int base = 0; base < count; base += 8) {
        v128_t cross[4] = {0}, power[4] = {0};
        for (int i = 0; i < length; ++i) {
            v128_t sample = wasm_f64x2_splat(mic[i]);
            for (int pair = 0; pair < 4; ++pair) {
                v128_t r = wasm_v128_load(ref + base + 2 * (i + pair));
                cross[pair] = wasm_f64x2_add(cross[pair], wasm_f64x2_mul(sample, r));
                power[pair] = wasm_f64x2_add(power[pair], wasm_f64x2_mul(r, r));
            }
        }
        double products[8], powers[8];
        for (int pair = 0; pair < 4; ++pair) {
            wasm_v128_store(products + 2 * pair, cross[pair]);
            wasm_v128_store(powers + 2 * pair, power[pair]);
        }
        for (int j = 0; j < 8 && base + j < count; ++j) {
            if (powers[j] < 1e-8) continue;
            double score = __builtin_fabs(products[j]) / __builtin_sqrt(energy * powers[j]);
            if (score > best) {
                best = score;
                offset = base + j;
            }
        }
    }
    return best >= threshold ? offset : -1;
}
