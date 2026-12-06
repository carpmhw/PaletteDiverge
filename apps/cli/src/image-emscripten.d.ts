import '@jsquash/webp/emscripten-types.d.ts';

// jSquash 未從解碼入口載入共用宣告，原宣告也漏列實際支援的 WASM 位元組選項。
declare global {
  namespace EmscriptenWasm {
    interface ModuleOpts {
      wasmBinary?: Uint8Array;
    }
  }
}
