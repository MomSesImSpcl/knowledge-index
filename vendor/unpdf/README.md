# Vendored: unpdf's PDF.js build

`pdfjs.mjs` is `dist/pdfjs.mjs` from [unpdf](https://github.com/unjs/unpdf) 3.1.0 (npm `unpdf@3.1.0`, MIT): Mozilla's [PDF.js](https://github.com/mozilla/pdf.js) 6.5.438 (Apache-2.0), bundled by unpdf into one file that runs in Node without a worker file or canvas. `src/pdf.js` loads it on the first PDF, to read the text layer.

It is copied into the repository because the plugin runs as plain `node src/main.js`, with no `npm install`. Only this file is taken; unpdf's wrapper and its image decoders (JBIG2, OpenJPEG) are left out, because text extraction does not decode images.

- `LICENSE`: unpdf's MIT licence.
- `licenses/`: the licences of PDF.js and the code it bundles, copied from unpdf's `dist/licenses/`.
- SHA-256 of `pdfjs.mjs`: `71fed547542efd4d7202ddfde9b0284aa0b96c2713a317e83f57a8fcf63c5a5a`.

## Update

1. `npm pack unpdf@<version>` in an empty folder, then unpack the `.tgz`.
2. Copy `package/dist/pdfjs.mjs` here, `package/LICENSE` to `LICENSE`, and `package/dist/licenses/*` to `licenses/`.
3. Update the versions and the SHA-256 above, then run `node --test`.
